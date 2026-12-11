// Auto mode (docs/design.md): each session's Helm writes a small
// beacon of its own state into Helm's data folder, every Helm reads them all,
// merges a desktop session's beacons, tells fresh from stale, dormant and
// dead, groups the sessions into projects and runs the stuck check. Nothing
// here starts a turn or sends a message: the stuck check is for the pane and
// for the master's own prompt.submit (hooks/inbox.ts).
//
// Privacy (§6): a beacon holds the whitelisted fields alone, built field by
// field; no prompt, answer, title or transcript ever reaches a file. Every
// path read here passes isAutoReadable first.
import type { EngineInterface } from 'claude-code'

import type {
  Attention,
  AutoSession,
  AutoStuck,
  Beacon,
  BeaconState,
  EndReason,
  HelmStatus,
  Liveness,
  Project,
  ProjectRule,
  TurnReason,
  WorkSession,
} from '../types'
import { HELM_BUILD } from './build'
import { check, loadSchema, writeAtomic } from './data'
import { baseName, configDir as engineConfigDir, dirName, expandHome, isUnder, normPath, pathKey } from './home'
import { t } from './i18n'
import { isDesktopRecord, recordReader, type DesktopRecord } from './send'

// ---- constants (§2.3, §3.1, §4.1); only autoMode and heartbeatSeconds are options ----
export const BEACON_VERSION = '1.3'
export const STALE_BEATS = 3
export const DEAD_CLI_MS = 30 * 60_000
export const IDLE_HIDE_MS = 120 * 60_000
export const STUCK_MS = 10 * 60_000
export const KEEP_MS = 24 * 3600_000
export const TMP_MAX_AGE_MS = 3600_000
export const CLEAN_EVERY_MS = 3600_000
const MAX_BEACONS = 500
const GIT_TIMEOUT_MS = 3000

export const BEACONS_DIR = 'auto/beacons'
const LOCAL_ID = /^local_[A-Za-z0-9_-]{1,200}$/
const BEACON_NAME = /^b-[A-Za-z0-9_-]{1,200}\.json$/
const TMP_NAME = /^\.b-[A-Za-z0-9_-]{1,200}\.json\.tmp-[a-z0-9]{1,16}$/
const TURN_REASONS: readonly TurnReason[] = ['answer', 'aborted', 'refusal', 'error']
const END_REASONS: readonly EndReason[] = ['prompt_input_exit', 'clear', 'resume', 'logout', 'other']

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined)
export const iso = (ms: number) => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace('.000Z', 'Z')
const ms = (v: string | undefined): number | undefined => {
  if (!v) return undefined
  const at = Date.parse(v)

  return Number.isNaN(at) ? undefined : at
}
export const safeId = (id: string) => id.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 200) || 'unknown'

// ---- the read whitelist (§6.1) ----
// Helm's own beacons and projects.json, one desktop record by name, one pid
// file by number. Never a key, a credential, a transcript.
export function isAutoReadable(path: string): boolean {
  const p = path.replaceAll('\\', '/')
  const lower = p.toLowerCase()
  if (/\.(key|jsonl)$/.test(lower) || /credential|\.env$|token|\/projects\/.*\.jsonl/.test(lower)) return false
  if (/\/auto\/beacons(\/b-[A-Za-z0-9_-]+\.json)?$/.test(p)) return true
  if (/\/auto\/projects\.json$/.test(p)) return true
  if (/\/sessions\/\d+\.json$/.test(p)) return true

  return isDesktopRecord(p)
}
async function readChecked($: EngineInterface, path: string): Promise<string> {
  if (!isAutoReadable(path)) throw new Error(t().notReadingPath(path))

  return $.fs.read(path)
}

// Helm's data folder; undefined when the engine gives none (§2.1).
export async function dataDir($: EngineInterface): Promise<string | undefined> {
  try {
    const dir = (await $.process.hookEnv()).CLAUDE_PLUGIN_DATA

    return dir ? normPath(dir) : undefined
  } catch {
    return undefined
  }
}

// ---- writing this session's beacon (§2.3) ----

// The beacon as written: the whitelisted fields alone, in the table's order.
export function beaconRecord(b: Beacon): Beacon {
  const out: Record<string, unknown> = { kind: 'beacon', schemaVersion: b.schemaVersion, sessionId: b.sessionId }
  if (b.hostSessionId) out.hostSessionId = b.hostSessionId
  if (b.isChild) out.isChild = true
  if (b.entrypoint) out.entrypoint = b.entrypoint
  if (b.pid) out.pid = b.pid
  out.cwd = b.cwd
  if (b.git) out.git = { commonDir: b.git.commonDir, topLevel: b.git.topLevel }
  out.state = b.state
  out.startedAt = b.startedAt
  if (b.turnStartedAt) out.turnStartedAt = b.turnStartedAt
  if (b.turnEndedAt) out.turnEndedAt = b.turnEndedAt
  if (b.lastTurnReason) out.lastTurnReason = b.lastTurnReason
  out.completedTurns = b.completedTurns
  if (b.endedAt) out.endedAt = b.endedAt
  if (b.endReason) out.endReason = b.endReason
  out.heartbeatAt = b.heartbeatAt
  out.heartbeatSeconds = b.heartbeatSeconds
  out.helmVersion = b.helmVersion

  return out as Beacon
}

const isAbsolute = (p: string) => p.startsWith('/') || /^[A-Za-z]:[\\/]/.test(p) || p.startsWith('\\\\')
const entrypointOf = (raw: string | undefined): Beacon['entrypoint'] => {
  if (!raw) return undefined
  if (raw === 'cli') return 'cli'
  if (raw === 'claude-desktop' || raw === 'desktop') return 'desktop'
  if (raw.startsWith('sdk')) return 'sdk'

  return 'other'
}

async function gitOf($: EngineInterface, cwd: string): Promise<Beacon['git']> {
  try {
    const ran = await $.process.run(['git', '-C', cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir', '--show-toplevel'], { timeoutMs: GIT_TIMEOUT_MS })
    if (ran.exitCode !== 0) return undefined
    const [commonDir, topLevel] = ran.stdout.split(/\r?\n/).map(l => l.trim())
    if (!commonDir || !topLevel || !isAbsolute(commonDir) || !isAbsolute(topLevel)) return undefined

    return { commonDir: normPath(commonDir), topLevel: normPath(topLevel) }
  } catch {
    return undefined
  }
}

export type WriterOptions = { heartbeatSeconds: number }

// One per load of the module (register makes it). All its work runs on one
// chain, so a turn's start and end never interleave; every failure is
// swallowed: a beacon is never worth blocking the session for.
export type BeaconWriter = {
  opts: WriterOptions
  // this session's beacon as last written; the inbox checks its own activity
  beacon?: Beacon
  path?: string
  cwd: string
  ops: Promise<unknown>
  // waiting for a surface: `-p` or the SDK, not yet attached (§2.3)
  isPending: boolean
  // hosted, or auto mode off: never writes
  isOff: boolean
  // a start ran (session.start, or the first hook after a reload that had
  // none): the three ways in (start, attach, a pane draw) build one beacon
  isStarted: boolean
  // a surface attached (session.attach, or the pane drawn): never `-p`
  isAttached: boolean
  lastError?: string
}

export const newWriter = (opts: WriterOptions): BeaconWriter => ({ opts, cwd: '', ops: Promise.resolve(), isPending: false, isOff: false, isStarted: false, isAttached: false })

function enqueue<T>(w: BeaconWriter, fn: () => Promise<T>): Promise<T | undefined> {
  const next = w.ops.then(fn).catch((err: unknown) => {
    w.lastError = err instanceof Error ? err.message : String(err)

    return undefined
  })
  w.ops = next

  return next
}

export function beaconStart($: EngineInterface, w: BeaconWriter, e: { cwd: string; isInteractive: boolean }) {
  w.isStarted = true

  return enqueue(w, () => startBody($, w, e))
}

// The first hook of a module whose reload brought no session.start: start
// as session.start would have, the session's own answers standing for `e`.
export function beaconEnsure($: EngineInterface, w: BeaconWriter) {
  if (w.isStarted || w.isOff) return Promise.resolve(undefined)
  w.isStarted = true

  return enqueue(w, async () => {
    const surfaces = await $.session.surfaces().catch(() => [] as const)
    await startBody($, w, { cwd: '', isInteractive: surfaces.some(s => s === 'terminal') })
  })
}

async function startBody($: EngineInterface, w: BeaconWriter, e: { cwd: string; isInteractive: boolean }) {
  if (w.isOff) return
  if (e.cwd) w.cwd = e.cwd
  const info = await $.session.info().catch(() => undefined)
  if (info?.isHosted === true) {
    w.isOff = true

    return
  }
  // a second way in for an engine that has its beacon: nothing to build
  if (w.beacon && w.beacon.sessionId === (await $.session.id())) return
  // A desktop session is not interactive and may have no surface yet after
  // a reload, but the app has a record of it; a `-p` run has none (§2.3).
  if (!e.isInteractive && !w.isAttached && !(await hasOwnRecord($))) {
    w.isPending = true

    return
  }
  w.isPending = false
  await beaconCreate($, w, true)
}

// Whether the desktop app keeps a record of this very engine: the host id
// names the record, and its cliSessionId must be this session's id (a `-p`
// child inherits the host id of the session that ran it, never its id).
export async function hasOwnRecord($: EngineInterface): Promise<boolean> {
  return (await ownRecord($)) !== undefined
}

async function ownRecord($: EngineInterface): Promise<DesktopRecord | undefined> {
  const host = await $.env.get('CLAUDE_CODE_HOST_SESSION_ID').catch(() => undefined)
  if (!host || !LOCAL_ID.test(host)) return undefined
  const rec = await recordReader($)
    .get(host)
    .catch(() => undefined)

  return rec?.cliSessionId !== undefined && rec.cliSessionId === (await $.session.id()) ? rec : undefined
}

// The desktop app starts a session ahead of time in a spare
// folder of its own (`…/Claude/claude-code-spare/spare-XXXXXX`) and moves it
// to the person's folder when it is used, so the start's cwd is not the
// session's. The beacon follows the cwd the session has now; while that is
// still the spare folder, the app's record names the real one.
export const isSpareDir = (p: string) => /\/claude-code-spare(\/|$)/.test(p.replace(/\\/g, '/'))

async function cwdNow($: EngineInterface, w: BeaconWriter): Promise<string> {
  const live = await $.session.cwd().catch(() => '')
  let cwd = normPath(live && isAbsolute(live) ? live : w.cwd)
  if (cwd && !isSpareDir(cwd)) return cwd
  const rec = await ownRecord($).catch(() => undefined)
  if (rec?.cwd && isAbsolute(rec.cwd) && !isSpareDir(rec.cwd)) cwd = normPath(rec.cwd)

  return cwd
}

// A beacon whose session moved since it was written takes the new cwd and its git.
async function followCwd($: EngineInterface, w: BeaconWriter) {
  if (!w.beacon) return
  const cwd = await cwdNow($, w)
  if (!cwd || cwd === w.beacon.cwd) return
  w.cwd = cwd
  const git = await gitOf($, cwd)
  const { git: _old, ...rest } = w.beacon
  w.beacon = { ...rest, cwd, ...(git ? { git } : {}) }
}

// The first surface joined a session started without one.
export function beaconAttach($: EngineInterface, w: BeaconWriter) {
  w.isAttached = true
  if (!w.isPending || w.isOff) return Promise.resolve(undefined)
  w.isPending = false

  return enqueue(w, () => beaconCreate($, w, true))
}

// A new beacon for the current engine id. On a reload the one on disk is
// read back: its start, turns and git stay, only the version and the
// heartbeat move. After a /clear (`isReload` false) it starts afresh.
async function beaconCreate($: EngineInterface, w: BeaconWriter, isReload: boolean) {
  const id = await $.session.id()
  const dir = await dataDir($)
  if (!dir) throw new Error(t().noDataDir)
  const path = `${dir}/${BEACONS_DIR}/b-${safeId(id)}.json`
  const now = await $.clock.now()
  let kept: Beacon | undefined
  if (isReload && (await $.fs.exists(path).catch(() => false))) {
    try {
      const parsed = parseBeacon(JSON.parse(await readChecked($, path)))
      if (parsed && parsed.sessionId === id) kept = parsed
    } catch {
      kept = undefined
    }
  }
  const env = await $.process.hookEnv().catch(() => ({}) as Record<string, string>)
  const host = await $.env.get('CLAUDE_CODE_HOST_SESSION_ID')
  const child = await $.env.get('CLAUDE_CODE_CHILD_SESSION')
  const entry = entrypointOf((await $.env.get('CLAUDE_CODE_ENTRYPOINT')) ?? env.CLAUDE_CODE_ENTRYPOINT)
  const pid = Number(env.CLAUDE_PID)
  const cwd = await cwdNow($, w)
  const git = kept?.git && kept.cwd === cwd ? kept.git : await gitOf($, cwd)
  w.beacon = {
    kind: 'beacon',
    schemaVersion: BEACON_VERSION,
    sessionId: id,
    ...(host && LOCAL_ID.test(host) ? { hostSessionId: host } : {}),
    ...(child === '1' ? { isChild: true } : {}),
    ...(entry ? { entrypoint: entry } : {}),
    ...(Number.isInteger(pid) && pid >= 1 ? { pid } : {}),
    cwd,
    ...(git ? { git } : {}),
    state: kept && kept.state !== 'ended' ? kept.state : 'idle',
    startedAt: kept?.startedAt ?? iso(now),
    ...(kept?.turnStartedAt ? { turnStartedAt: kept.turnStartedAt } : {}),
    ...(kept?.turnEndedAt ? { turnEndedAt: kept.turnEndedAt } : {}),
    ...(kept?.lastTurnReason ? { lastTurnReason: kept.lastTurnReason } : {}),
    completedTurns: kept?.completedTurns ?? 0,
    heartbeatAt: iso(now),
    heartbeatSeconds: w.opts.heartbeatSeconds,
    helmVersion: HELM_BUILD,
  }
  w.path = path
  await beaconWrite($, w)
}

// A /clear or resume gave the process a new id: a fresh beacon for it.
async function beaconFollow($: EngineInterface, w: BeaconWriter): Promise<boolean> {
  if (w.isOff || w.isPending) return false
  if (!w.beacon) {
    await beaconCreate($, w, true)

    return w.beacon !== undefined
  }
  const id = await $.session.id()
  if (id !== w.beacon.sessionId) await beaconCreate($, w, false)

  return true
}

async function beaconWrite($: EngineInterface, w: BeaconWriter) {
  if (!w.beacon || !w.path || !isAbsolute(w.beacon.cwd)) return
  await writeAtomic($, w.path, `${JSON.stringify(beaconRecord(w.beacon), null, 2)}\n`)
}

export function beaconTurnStart($: EngineInterface, w: BeaconWriter) {
  return enqueue(w, async () => {
    if (!(await beaconFollow($, w)) || !w.beacon) return
    await followCwd($, w)
    const now = iso(await $.clock.now())
    w.beacon = { ...w.beacon!, state: 'running', turnStartedAt: now, heartbeatAt: now }
    await beaconWrite($, w)
  })
}

export function beaconTurnComplete($: EngineInterface, w: BeaconWriter, reason: unknown) {
  return enqueue(w, async () => {
    if (!(await beaconFollow($, w)) || !w.beacon) return
    await followCwd($, w)
    const now = iso(await $.clock.now())
    const r = TURN_REASONS.includes(reason as TurnReason) ? (reason as TurnReason) : undefined
    w.beacon = {
      ...w.beacon,
      state: 'idle',
      turnEndedAt: now,
      ...(r ? { lastTurnReason: r } : {}),
      completedTurns: w.beacon.completedTurns + 1,
      heartbeatAt: now,
    }
    await beaconWrite($, w)
  })
}

export function beaconHeartbeat($: EngineInterface, w: BeaconWriter) {
  return enqueue(w, async () => {
    if (!(await beaconFollow($, w)) || !w.beacon || w.beacon.state === 'ended') return
    await followCwd($, w)
    w.beacon = { ...w.beacon!, heartbeatAt: iso(await $.clock.now()) }
    await beaconWrite($, w)
  })
}

// session.end: one write, bounded by the chain's short budget.
export async function beaconEnd($: EngineInterface, w: BeaconWriter, e: { reason: unknown; sessionId: string }, budgetMs: number) {
  const job = enqueue(w, async () => {
    if (!w.beacon || w.beacon.sessionId !== e.sessionId) return
    const now = iso(await $.clock.now())
    const reason = END_REASONS.includes(e.reason as EndReason) ? (e.reason as EndReason) : 'other'
    w.beacon = { ...w.beacon, state: 'ended', endedAt: now, endReason: reason, heartbeatAt: now }
    await beaconWrite($, w)
  })
  await Promise.race([job, $.clock.sleep(Math.max(0, budgetMs)).catch(() => undefined)])
}

// ---- reading the beacons (§2.4, §3.1) ----

// A checked beacon's whitelisted fields; anything else is ignored.
export function parseBeacon(raw: unknown): Beacon | undefined {
  if (!isObj(raw) || raw.kind !== 'beacon') return undefined
  const sessionId = str(raw.sessionId)
  const cwd = str(raw.cwd)
  const state = raw.state === 'running' || raw.state === 'idle' || raw.state === 'ended' ? (raw.state as BeaconState) : undefined
  const startedAt = str(raw.startedAt)
  const heartbeatAt = str(raw.heartbeatAt)
  if (!sessionId || !cwd || !state || !startedAt || !heartbeatAt) return undefined
  const git = isObj(raw.git) && str(raw.git.commonDir) && str(raw.git.topLevel) ? { commonDir: normPath(String(raw.git.commonDir)), topLevel: normPath(String(raw.git.topLevel)) } : undefined
  const hb = typeof raw.heartbeatSeconds === 'number' && raw.heartbeatSeconds >= 15 ? Math.floor(raw.heartbeatSeconds) : 60

  return {
    kind: 'beacon',
    schemaVersion: String(raw.schemaVersion ?? BEACON_VERSION),
    sessionId,
    ...(str(raw.hostSessionId) ? { hostSessionId: String(raw.hostSessionId) } : {}),
    ...(raw.isChild === true ? { isChild: true } : {}),
    ...(typeof raw.pid === 'number' && Number.isInteger(raw.pid) && raw.pid >= 1 ? { pid: raw.pid } : {}),
    cwd: normPath(cwd),
    ...(git ? { git } : {}),
    state,
    startedAt,
    ...(str(raw.turnStartedAt) ? { turnStartedAt: String(raw.turnStartedAt) } : {}),
    ...(str(raw.turnEndedAt) ? { turnEndedAt: String(raw.turnEndedAt) } : {}),
    ...(TURN_REASONS.includes(raw.lastTurnReason as TurnReason) ? { lastTurnReason: raw.lastTurnReason as TurnReason } : {}),
    completedTurns: typeof raw.completedTurns === 'number' && raw.completedTurns >= 0 ? Math.floor(raw.completedTurns) : 0,
    ...(str(raw.endedAt) ? { endedAt: String(raw.endedAt) } : {}),
    ...(END_REASONS.includes(raw.endReason as EndReason) ? { endReason: raw.endReason as EndReason } : {}),
    heartbeatAt,
    heartbeatSeconds: hb,
    helmVersion: str(raw.helmVersion) ?? '',
  }
}

const activityOf = (b: Beacon) => Math.max(ms(b.startedAt) ?? 0, ms(b.turnStartedAt) ?? 0, ms(b.turnEndedAt) ?? 0)

// The beacons of one session: `current` is the newest heartbeat, `history`
// the ones an engine restart left behind (§2.4).
export type MergedBeacons = { current: Beacon; history: Beacon[]; hostSessionId?: string; isVerified: boolean; record?: DesktopRecord }

// §2.4's cross-check. Rule 1: the record of the claimed local id names this
// engine. Rule 2: an older beacon under a verified id is history; a newer
// one, or one under an id no beacon verifies, inherited the variable and
// keeps no host id. Rule 3: no record: the id is for display alone, and
// dropped when several beacons claim it.
export function mergeBeacons(beacons: readonly Beacon[], records: ReadonlyMap<string, DesktopRecord | undefined>): MergedBeacons[] {
  const out: MergedBeacons[] = []
  const byHost = new Map<string, Beacon[]>()
  const single = (b: Beacon) => out.push({ current: b, history: [], isVerified: false })
  for (const b of beacons) {
    if (b.hostSessionId && LOCAL_ID.test(b.hostSessionId)) byHost.set(b.hostSessionId, [...(byHost.get(b.hostSessionId) ?? []), b])
    else single(b)
  }
  const hb = (b: Beacon) => ms(b.heartbeatAt) ?? 0
  for (const [host, group] of byHost) {
    const record = records.get(host)
    const verified = group.filter(b => record?.cliSessionId !== undefined && record.cliSessionId === b.sessionId)
    if (verified.length > 0) {
      const newest = Math.max(...verified.map(hb))
      const trusted = group.filter(b => verified.includes(b) || hb(b) < newest)
      for (const b of group) if (!trusted.includes(b)) single({ ...b, hostSessionId: undefined })
      const sorted = [...trusted].sort((a, b) => hb(b) - hb(a))
      out.push({ current: sorted[0]!, history: sorted.slice(1), hostSessionId: host, isVerified: true, record })
    } else if (record !== undefined || group.length > 1) {
      for (const b of group) single({ ...b, hostSessionId: undefined })
    } else {
      out.push({ current: group[0]!, history: [], hostSessionId: host, isVerified: false })
    }
  }

  return out
}

export type PidFacts = { isAlive?: boolean; status?: string; updatedAt?: number }

// §3.1: fresh, stale, dormant or dead, from the current beacon, the pid file
// and the desktop record.
export function livenessOf(m: MergedBeacons, pid: PidFacts, now: number): Liveness {
  const b = m.current
  const isStale = now - (ms(b.heartbeatAt) ?? 0) > STALE_BEATS * b.heartbeatSeconds * 1000
  if (b.state === 'ended' && (b.endReason === 'clear' || b.endReason === 'resume')) return 'dead'
  if (b.state !== 'ended' && !isStale) return 'fresh'
  if (m.isVerified) {
    if (pid.isAlive !== true && m.record && !m.record.isArchived) return 'dormant'
    if (pid.isAlive === true && b.state !== 'ended') return 'stale'

    return 'dead'
  }
  if (b.state === 'ended' || pid.isAlive === false) return 'dead'
  if (now - (ms(b.heartbeatAt) ?? 0) > DEAD_CLI_MS) return 'dead'

  return 'stale'
}

export function toAutoSession(m: MergedBeacons, pid: PidFacts, now: number): AutoSession {
  const all = [m.current, ...m.history]
  const b = m.current
  const rec = m.record

  return {
    sessionId: b.sessionId,
    ...(m.hostSessionId ? { hostSessionId: m.hostSessionId } : {}),
    isVerified: m.isVerified,
    isChild: b.isChild === true,
    cwd: b.cwd,
    ...(b.git ? { git: b.git } : {}),
    state: b.state,
    liveness: livenessOf(m, pid, now),
    startedAt: ms(b.startedAt) ?? 0,
    ...(ms(b.turnStartedAt) !== undefined ? { turnStartedAt: ms(b.turnStartedAt) } : {}),
    ...(ms(b.turnEndedAt) !== undefined ? { turnEndedAt: ms(b.turnEndedAt) } : {}),
    ...(b.lastTurnReason ? { lastTurnReason: b.lastTurnReason } : {}),
    lastActivityAt: Math.max(...all.map(activityOf)),
    heartbeatAt: ms(b.heartbeatAt) ?? 0,
    completedTurns: all.reduce((n, x) => n + x.completedTurns, 0),
    ...(m.isVerified && rec?.title ? { title: rec.title } : {}),
    ...(m.isVerified && rec?.parentId ? { parentId: rec.parentId } : {}),
    ...(m.isVerified && rec?.lastActivityAt !== undefined ? { recordActivityAt: rec.lastActivityAt } : {}),
    ...(m.isVerified && rec?.isArchived === true ? { isArchived: true } : {}),
    ...(pid.isAlive !== undefined ? { isAlive: pid.isAlive } : {}),
    ...(pid.status ? { pidStatus: pid.status } : {}),
    ...(pid.updatedAt !== undefined ? { pidUpdatedAt: pid.updatedAt } : {}),
  }
}

// What one read of the beacons found.
export type AutoRead = { sessions: AutoSession[]; unavailable?: string; recordsError?: boolean; recordsMissing?: number; removed: string[] }

// Reads every beacon, the records that verify them and the pid files that
// tell their process, then (with `isClean`) removes what §2.3 lets go.
export async function loadAuto($: EngineInterface, args: { now: number; isClean: boolean; readRecords?: boolean }): Promise<AutoRead> {
  const dir = await dataDir($)
  if (!dir) return { sessions: [], unavailable: t().autoNoDataDir, removed: [] }
  const folder = `${dir}/${BEACONS_DIR}`
  let entries: { name: string; kind: string; mtimeMs: number }[]
  try {
    if (!isAutoReadable(folder)) throw new Error('not readable')
    entries = (await $.fs.list(folder)) as typeof entries
  } catch {
    entries = []
  }
  const schema = await loadSchema($)
  const files = entries
    .filter(f => f.kind === 'file' && BEACON_NAME.test(f.name))
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, MAX_BEACONS)
  const beacons: { b: Beacon; path: string }[] = []
  for (const f of files) {
    const path = `${folder}/${f.name}`
    try {
      const raw: unknown = JSON.parse(await readChecked($, path))
      check(schema, raw, f.name)
      const b = parseBeacon(raw)
      if (b) beacons.push({ b, path })
    } catch {
      // a broken or newer-major beacon is skipped, never removed
    }
  }

  const reader = recordReader($)
  const records = new Map<string, DesktopRecord | undefined>()
  if (args.readRecords !== false)
    for (const { b } of beacons) if (b.hostSessionId && !records.has(b.hostSessionId)) records.set(b.hostSessionId, await reader.get(b.hostSessionId))

  const configDir = await engineConfigDir($)
  const merged = mergeBeacons(
    beacons.map(x => x.b),
    records,
  )
  const sessions: AutoSession[] = []
  const pathOf = new Map(beacons.map(x => [x.b, x.path]))
  const removed: string[] = []
  for (const m of merged) {
    const b = m.current
    const isFresh = b.state !== 'ended' && args.now - (ms(b.heartbeatAt) ?? 0) <= STALE_BEATS * b.heartbeatSeconds * 1000
    const pid: PidFacts = {}
    if (!isFresh && b.pid) {
      // one file, named by the beacon's pid; the folder is never listed
      const pidFile = `${configDir}/sessions/${b.pid}.json`
      pid.isAlive = await $.fs.exists(pidFile).catch(() => false)
      if (pid.isAlive && b.state !== 'ended') {
        try {
          const raw: unknown = JSON.parse(await readChecked($, pidFile))
          if (isObj(raw)) {
            if (typeof raw.status === 'string') pid.status = raw.status.slice(0, 20)
            const at = typeof raw.updatedAt === 'number' ? raw.updatedAt : ms(str(raw.updatedAt))
            if (at !== undefined) pid.updatedAt = at
          }
        } catch {
          // alive, its file unread: no status, no time
        }
      }
    }
    const s = toAutoSession(m, pid, args.now)
    sessions.push(s)
    if (!args.isClean) continue
    // §2.3: an ended or dead beacon 24 h on; history 24 h after it was
    // superseded, the newest always kept; a dormant one never.
    if (s.liveness === 'dead') {
      const at = ms(b.state === 'ended' ? b.endedAt : b.heartbeatAt) ?? 0
      if (args.now - at > KEEP_MS) removed.push(pathOf.get(b)!)
    }
    for (const h of m.history) if (args.now - (ms(b.startedAt) ?? 0) > KEEP_MS) removed.push(pathOf.get(h)!)
  }
  if (args.isClean) {
    for (const f of entries) if (f.kind === 'file' && TMP_NAME.test(f.name) && f.mtimeMs > 0 && args.now - f.mtimeMs > TMP_MAX_AGE_MS) removed.push(`${folder}/${f.name}`)
    await removeFiles($, removed)
  }

  // the live sessions that name a desktop record Helm could not get
  const liveIds = new Set(sessions.filter(isLive).map(s => s.sessionId))
  const missing = new Set(beacons.flatMap(({ b }) => (b.hostSessionId && liveIds.has(b.sessionId) && records.has(b.hostSessionId) && !records.get(b.hostSessionId) ? [b.hostSessionId] : [])))

  return { sessions, ...(missing.size > 0 ? { recordsMissing: missing.size } : {}), ...(reader.hasError ? { recordsError: true } : {}), removed }
}

// `rm -f` (or `del /q`) on files of auto/beacons alone, by Helm's own names.
async function removeFiles($: EngineInterface, paths: readonly string[]) {
  if (paths.length === 0) return
  const safe = paths.filter(p => {
    const name = p.slice(p.lastIndexOf('/') + 1)

    return p.includes(`/${BEACONS_DIR}/`) && (BEACON_NAME.test(name) || TMP_NAME.test(name))
  })
  const { sysname } = await $.session.machine().catch(() => ({ sysname: 'Darwin' }))
  for (const p of safe) {
    const argv = sysname.startsWith('Windows') ? ['cmd', '/c', 'del', '/q', p.replaceAll('/', '\\')] : ['rm', '-f', p]
    await $.process.run(argv, { timeoutMs: 10_000 }).catch(() => undefined)
  }
}

// ---- grouping (§3.2) ----

// Only a live session holds a project group up (§3.2): fresh, stale or
// dormant, not archived in the desktop record, and not ended unless it is
// dormant (the app quit, its record still open). An ended, dead or archived
// session leaves no group behind and is never judged by the stuck check.
export const isLive = (s: AutoSession) =>
  (s.liveness === 'fresh' || s.liveness === 'stale' || s.liveness === 'dormant') && s.isArchived !== true && (s.state !== 'ended' || s.liveness === 'dormant')

const idsOf = (s: AutoSession) => [s.hostSessionId, s.sessionId].filter((x): x is string => x !== undefined)
// The key a session's own folder groups it by.
const ownKey = (s: AutoSession) => (s.git ? `git:${pathKey(s.git.commonDir)}` : `cwd:${pathKey(s.cwd)}`)

export type GroupInput = {
  sessions: readonly AutoSession[]
  status?: HelmStatus
  rules: readonly ProjectRule[]
  home: string
}

// helm.json's word on a session: its row (by host or engine id).
function helmRow(status: HelmStatus | undefined, s: AutoSession): WorkSession | undefined {
  if (!status) return undefined
  const ids = idsOf(s)
  for (const p of status.projects) for (const row of p.sessions) if (ids.includes(row.sessionId)) return row

  return undefined
}

// The first rule whose match takes the session (§3.4).
export function ruleOf(rules: readonly ProjectRule[], s: AutoSession, home: string): number | undefined {
  for (const [i, r] of rules.entries())
    for (const m of r.match) {
      if ('session' in m && idsOf(s).includes(m.session)) return i
      if ('git' in m && s.git && pathKey(s.git.commonDir) === pathKey(expandHome(m.git, home))) return i
      if ('cwd' in m && isUnder(s.cwd, expandHome(m.cwd, home))) return i
    }

  return undefined
}

// "S is in P's project" (§3.2). A home or root folder never holds others.
export function isInProject(s: AutoSession, p: AutoSession, home: string): boolean {
  const isWide = (dir: string) => normPath(dir) === '/' || pathKey(dir) === pathKey(home) || /^[A-Z]:\/$/.test(normPath(dir))
  if (s.git) return p.git !== undefined && pathKey(p.git.commonDir) === pathKey(s.git.commonDir)
  if (p.git && !isWide(p.git.topLevel) && isUnder(s.cwd, p.git.topLevel)) return true

  return pathKey(s.cwd) === pathKey(p.cwd) || (!isWide(p.cwd) && isUnder(s.cwd, p.cwd))
}

export type Grouping = {
  keyOf: Map<AutoSession, string>
  // the parent each session reports to, as a session in the list
  parentOf: Map<AutoSession, AutoSession>
  ruleIndex: Map<string, number>
}

export function groupSessions(input: GroupInput): Grouping {
  const { sessions, status, rules, home } = input
  const byId = new Map<string, AutoSession>()
  for (const s of sessions) for (const id of idsOf(s)) if (!byId.has(id)) byId.set(id, s)
  const parentOf = new Map<AutoSession, AutoSession>()
  for (const s of sessions) {
    const named = helmRow(status, s)?.masterSessionId ?? s.parentId
    const p = named ? byId.get(named) : undefined
    if (p && p !== s) parentOf.set(s, p)
  }
  const keyOf = new Map<AutoSession, string>()
  const ruleIndex = new Map<string, number>()
  const keyFor = (s: AutoSession, seen: Set<AutoSession>): string => {
    const known = keyOf.get(s)
    if (known) return known
    let key: string
    const rule = ruleOf(rules, s, home)
    const p = parentOf.get(s)
    if (rule !== undefined) key = `rule:${rule}`
    else if (p && !seen.has(p) && isInProject(s, p, home)) key = keyFor(p, new Set([...seen, s]))
    else key = ownKey(s)
    if (rule !== undefined) ruleIndex.set(key, rule)
    keyOf.set(s, key)

    return key
  }
  for (const s of sessions) keyFor(s, new Set([s]))

  return { keyOf, parentOf, ruleIndex }
}

// FNV-1a, base 36: a project id that outlives a rename (§3.2).
export const shortHash = (text: string) => {
  let h = 0x811c9dc5
  for (const ch of text) {
    h ^= ch.codePointAt(0)!
    h = Math.imul(h, 0x01000193) >>> 0
  }

  return h.toString(36)
}

// The folder a project is named after: git's main repository, else the cwd.
function nameDir(key: string, members: readonly AutoSession[]): string {
  // the key may have lost the folder's case (Windows): name it from a member
  const s = members.find(m => ownKey(m) === key) ?? members.find(m => m.git) ?? members[0]
  if (key.startsWith('git:')) {
    const common = normPath(s?.git?.commonDir ?? key.slice(4))
    if (common.endsWith('/.git')) return dirName(common)

    return s?.git?.topLevel ?? common
  }
  if (key.startsWith('cwd:')) return s?.cwd ?? key.slice(4)
  if (s?.git) return normPath(s.git.commonDir).endsWith('/.git') ? dirName(s.git.commonDir) : s.git.topLevel

  return s?.cwd ?? '/'
}

// ---- the stuck check (§4.1: each master checks for itself, no lock) ----

// Who W reports to: helm.json's masterSessionId, the desktop record's
// spawnedFrom, projects.json's master. None: W is not checked.
export function masterIdOf(s: AutoSession, status: HelmStatus | undefined, rules: readonly ProjectRule[], home: string): string | undefined {
  const helm = helmRow(status, s)?.masterSessionId
  if (helm) return helm
  if (s.parentId) return s.parentId
  const rule = ruleOf(rules, s, home)
  const master = rule === undefined ? undefined : rules[rule]?.master

  return master && !idsOf(s).includes(master) ? master : undefined
}

export type StuckInput = GroupInput & { now: number; titleOf?: (s: AutoSession) => string; keyOf?: ReadonlyMap<AutoSession, string> }

// Pure: every worker that stopped over 10 minutes ago while its master has
// done nothing since. Not judged: W stale, dormant or dead; W stopped by the
// person (aborted); W not idle; W a coordinator (some session was spawned
// from it); no master found; M dead, or stale with no process, or
// busy; M dormant with no record time; M started a turn after W's last one
// started (it answered W mid-turn). A worker whose helm.json row
// already carries `stuck` is left to helm.json.
export function findStuck(input: StuckInput): AutoStuck[] {
  const { sessions, status, rules, home, now } = input
  const byId = new Map<string, AutoSession>()
  for (const s of sessions) for (const id of idsOf(s)) if (!byId.has(id)) byId.set(id, s)
  // a session others were spawned from waits for them: never judged as a worker
  const parents = new Set(sessions.flatMap(s => (s.parentId ? [s.parentId] : [])))
  const out: AutoStuck[] = []
  for (const w of sessions) {
    if (!isLive(w) || w.liveness !== 'fresh' || w.state !== 'idle' || w.turnEndedAt === undefined) continue
    if (w.lastTurnReason === 'aborted') continue
    if (idsOf(w).some(id => parents.has(id))) continue
    if (now - w.turnEndedAt <= STUCK_MS) continue
    if (helmRow(status, w)?.isStuck) continue
    const masterId = masterIdOf(w, status, rules, home)
    const m = masterId ? byId.get(masterId) : undefined
    if (!m || m === w || !isLive(m)) continue
    let last: number | undefined
    let masterBeacon: AutoStuck['masterBeacon']
    if (m.liveness === 'fresh') {
      if (m.state === 'running') continue
      last = m.lastActivityAt
      masterBeacon = 'fresh'
    } else if (m.liveness === 'dormant') {
      last = m.recordActivityAt
      masterBeacon = 'dormant'
    } else if (m.liveness === 'stale' && m.isAlive === true) {
      if (m.pidStatus === 'busy') continue
      last = Math.max(m.lastActivityAt, m.pidUpdatedAt ?? 0, m.recordActivityAt ?? 0)
      masterBeacon = 'stale-alive'
    } else continue
    if (last === undefined || last >= w.turnEndedAt) continue
    // M's latest turn began after W's last turn began: M has seen W's latest
    // news (W messaged it mid-turn), so M owes W nothing yet
    if (m.turnStartedAt !== undefined && w.turnStartedAt !== undefined && m.turnStartedAt > w.turnStartedAt) continue
    out.push({
      workerId: w.hostSessionId ?? w.sessionId,
      workerTitle: input.titleOf?.(w) ?? w.title ?? t().sessionTitle(t().sessionWord, tail(w)),
      masterId: m.hostSessionId ?? m.sessionId,
      projectKey: input.keyOf?.get(w) ?? ownKey(w),
      workerStoppedAt: w.turnEndedAt,
      masterLastActivityAt: last,
      masterBeacon,
    })
  }

  return out
}

const tail = (s: AutoSession) => (s.hostSessionId ?? s.sessionId).slice(-6)

// ---- the pane's projects (§3.3, §4.2) ----

export type ShownInput = GroupInput & { now: number }
export type Shown = { status: HelmStatus; stuck: AutoStuck[]; liveCount: number }

function liveOf(s: AutoSession, now: number): Pick<WorkSession, 'status' | 'live'> {
  const stoppedAt = s.turnEndedAt ?? s.startedAt
  const idle = now - stoppedAt
  switch (s.liveness) {
    case 'dead':
      return { status: 'stopped' }
    case 'stale':
      return { status: 'unknown', live: { staleMinutes: Math.max(1, Math.floor((now - s.heartbeatAt) / 60000)) } }
    case 'dormant':
      return { status: idle > IDLE_HIDE_MS ? 'stopped' : 'dormant', live: { stoppedAt } }
    default:
      return s.state === 'running'
        ? { status: 'running', live: { runningSince: s.turnStartedAt ?? s.startedAt } }
        : { status: idle > IDLE_HIDE_MS ? 'stopped' : 'waiting', live: { stoppedAt } }
  }
}

// helm.json with the beacons laid over it (`status` given), or the beacons
// alone. Projects of helm.json keep their order and content; a group that
// matches one joins it; the rest follow, newest activity first.
export function buildShown(input: ShownInput): Shown {
  const { sessions, status, rules, home, now } = input
  const g = groupSessions(input)
  const groups = new Map<string, AutoSession[]>()
  for (const s of sessions) {
    const key = g.keyOf.get(s)!
    groups.set(key, [...(groups.get(key) ?? []), s])
  }

  // names: projects.json, the matched helm.json project, then the folder
  const helmMatch = (key: string, members: readonly AutoSession[]): Project | undefined => {
    if (!status) return undefined
    const rule = g.ruleIndex.has(key) ? rules[g.ruleIndex.get(key)!] : undefined
    if (rule?.statusProjectId) {
      const p = status.projects.find(x => x.id === rule.statusProjectId)
      if (p) return p
    }
    const ids = members.flatMap(idsOf)

    return status.projects.find(p => p.sessions.some(row => ids.includes(row.sessionId)) || (p.masterSessionId !== undefined && ids.includes(p.masterSessionId)))
  }
  type Group = { key: string; members: AutoSession[]; rule?: ProjectRule; helm?: Project; name: string; dir: string; activity: number }
  const all: Group[] = [...groups].map(([key, members]) => {
    const rule = g.ruleIndex.has(key) ? rules[g.ruleIndex.get(key)!] : undefined
    const helm = helmMatch(key, members)
    const dir = nameDir(key, members)

    return { key, members, rule, helm, name: rule?.name ?? helm?.name ?? baseName(dir), dir, activity: Math.max(...members.map(m => m.lastActivityAt)) }
  })
  const count = new Map<string, number>()
  // a group no live session holds up is not shown, so its name clashes with none
  for (const x of all) if (!x.rule?.name && !x.helm && x.members.some(isLive)) count.set(x.name, (count.get(x.name) ?? 0) + 1)
  for (const x of all) if (!x.rule?.name && !x.helm && (count.get(x.name) ?? 0) > 1) x.name = t().nameWithParent(x.name, baseName(dirName(x.dir)))
  const groupOf = new Map<AutoSession, Group>()
  for (const x of all) for (const m of x.members) groupOf.set(m, x)

  const titleOf = (s: AutoSession) => helmRow(status, s)?.title ?? s.title ?? t().sessionTitle(groupOf.get(s)?.name ?? t().sessionWord, tail(s))
  const stuck = findStuck({ ...input, titleOf, keyOf: g.keyOf })
  const stuckIds = new Set(stuck.map(x => x.workerId))
  // a session that someone in its own group reports to is that group's master
  const masters = new Set<AutoSession>()
  for (const [s, p] of g.parentOf) if (g.keyOf.get(s) === g.keyOf.get(p)) masters.add(p)
  for (const x of all) for (const m of x.members) {
    const named = x.rule?.master
    if (named && idsOf(m).includes(named)) masters.add(m)
  }

  const row = (s: AutoSession): WorkSession => {
    const id = s.hostSessionId ?? s.sessionId
    const isStuck = stuckIds.has(id)
    const { status: st, live } = liveOf(s, now)
    const master = masterIdOf(s, status, rules, home)

    return {
      sessionId: id,
      title: titleOf(s),
      role: masters.has(s) ? 'project-master' : 'worker',
      status: st,
      isStuck,
      ...(master ? { masterSessionId: master } : {}),
      ...(isStuck ? { stuckSince: iso(s.turnEndedAt!) } : {}),
      ...(live ? { live } : {}),
    }
  }

  const projectId = (key: string) => `auto-${shortHash(key)}`
  const attentionFor = (x: AutoStuck, projectId: string): Attention => ({
    id: `auto-stuck-${x.workerId}`,
    type: 'possibly-stuck',
    projectId,
    title: t().stuckTitle(x.workerTitle),
    detail: t().stuckDetail,
    target: { type: 'session', sessionId: x.masterId },
  })

  const overlay = (p: Project, members: readonly AutoSession[]): Project => {
    const bySession = new Map<string, AutoSession>()
    for (const m of members) for (const id of idsOf(m)) bySession.set(id, m)
    const listed = new Set<AutoSession>()
    const sessionsOut = p.sessions.map(r => {
      const s = bySession.get(r.sessionId) ?? sessions.find(x => idsOf(x).includes(r.sessionId))
      if (!s) return { ...r, live: { isUnreported: true } }
      listed.add(s)
      if (s.liveness === 'dead') return r
      if (s.liveness === 'stale') return { ...r, live: liveOf(s, now).live }
      const l = liveOf(s, now)
      const st = r.status === 'external' && l.status === 'waiting' ? 'external' : l.status
      const id = s.hostSessionId ?? s.sessionId

      return { ...r, status: st, live: l.live, ...(stuckIds.has(id) && !r.isStuck ? { isStuck: true, stuckSince: iso(s.turnEndedAt!) } : {}) }
    })
    // a session helm.json does not list joins only while it is live
    const added = members.filter(m => !listed.has(m) && isLive(m)).map(row)

    return { ...p, sessions: [...sessionsOut, ...added] }
  }

  const projects: Project[] = []
  const attention: Attention[] = [...(status?.attention ?? [])]
  const used = new Set<Group>()
  if (status)
    for (const p of status.projects) {
      const joined = all.filter(x => x.helm === p && !x.rule?.hidden)
      joined.forEach(x => used.add(x))
      projects.push(joined.length === 0 ? p : overlay(p, joined.flatMap(x => x.members)))
    }
  // a group of the beacons alone shows while one of its sessions is live
  const rest = all
    .filter(x => !used.has(x) && !x.rule?.hidden && x.members.some(isLive))
    .sort((a, b) => (a.rule?.order ?? Infinity) - (b.rule?.order ?? Infinity) || b.activity - a.activity)
  for (const x of rest)
    projects.push({
      id: projectId(x.key),
      name: x.name,
      ...(x.rule?.version ? { version: x.rule.version } : {}),
      collapsedByDefault: false,
      ...(() => {
        const m = x.members.find(s => masters.has(s))

        return m ? { masterSessionId: m.hostSessionId ?? m.sessionId } : {}
      })(),
      features: [],
      sessions: x.members.filter(isLive).map(row),
      recentChanges: [],
      issues: [],
    })
  const projectOfWorker = new Map<string, string>()
  for (const p of projects) for (const s of p.sessions) projectOfWorker.set(s.sessionId, p.id)
  const hidden = new Set(all.filter(x => x.rule?.hidden).flatMap(x => x.members.map(m => m.hostSessionId ?? m.sessionId)))
  const shownStuck = stuck.filter(x => !hidden.has(x.workerId))
  for (const x of shownStuck) attention.push(attentionFor(x, projectOfWorker.get(x.workerId) ?? ''))

  return {
    status: {
      schemaVersion: status?.schemaVersion ?? BEACON_VERSION,
      updatedAt: status?.updatedAt ?? '',
      writerSessionId: status?.writerSessionId ?? '',
      ...(status?.refreshIntervalSeconds !== undefined ? { refreshIntervalSeconds: status.refreshIntervalSeconds } : {}),
      attention,
      projects,
    },
    stuck,
    liveCount: sessions.filter(s => s.liveness === 'fresh').length,
  }
}
