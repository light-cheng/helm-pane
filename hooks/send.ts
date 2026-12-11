// Sending to another session: only an optional speed-up. Since a
// send can answer isDelivered=true and still never reach the master
// (docs/design.md §4.3), the master's own Helm pulls what waits for
// it into its next turn (hooks/inbox.ts); nothing here is taken as delivered
// and nothing is written back. The Remote Control (bridge) branch is gone:
// two spellings only, the engine id from the desktop record first, then the
// `local_` id as a string (the SendMessage tool's spelling).
//
// Also holds the desktop-record reader the identity check uses.
import type { EngineInterface } from 'claude-code'

import { homeDir, normPath } from './home'
import { t } from './i18n'

export type SendWay = 'engine-id' | 'local-string'
export type SendTry = { way: SendWay; isAccepted: boolean; reason?: string }
const LOCAL_ID = /^local_[A-Za-z0-9_-]{1,200}$/
const RECORDS = 'Claude/claude-code-sessions'
// The packaged Windows app: %LOCALAPPDATA%\Claude-Data\<package family>\claude-code-sessions.
const PACKAGED = 'Claude-Data'
const FAMILY = /^(Claude|Anthropic)[A-Za-z0-9._-]*$/
// a whole family name ends in `_` and its publisher's 13-character hash
const isFullFamily = (name: string) => /_[a-z0-9]{13}$/i.test(name)

const message = (err: unknown) => (err instanceof Error ? err.message : String(err))

// The only desktop files this module opens: one session's record, by name.
export function isDesktopRecord(path: string): boolean {
  const p = path.replaceAll('\\', '/')
  if (p.split('/').some(part => part === '.' || part === '..')) return false

  return /\/(Claude|Claude-Data\/(Claude|Anthropic)[A-Za-z0-9._-]*)\/claude-code-sessions\/[^/]+\/[^/]+\/local_[A-Za-z0-9_-]+\.json$/.test(p)
}

// Every records folder there is, in the order they are tried: macOS, Windows,
// then the packaged Windows app's. None on Linux. A package family is only
// known by looking, so Claude-Data's own folder names are listed, no deeper.
async function recordsRoots($: EngineInterface): Promise<string[]> {
  const home = await homeDir($)
  const appData = await $.env.get('APPDATA').catch(() => undefined)
  const local = await $.env.get('LOCALAPPDATA').catch(() => undefined)
  const candidates = [home && `${home}/Library/Application Support/${RECORDS}`, appData && `${normPath(appData)}/${RECORDS}`]
  if (local) {
    const packaged = `${normPath(local)}/${PACKAGED}`
    const listed = (await $.fs.list(packaged).catch(() => [])) as { name: string; kind: string }[]
    const families = listed.filter(e => e.kind === 'dir' && FAMILY.test(e.name)).map(e => e.name)
    families.sort((a, b) => Number(isFullFamily(b)) - Number(isFullFamily(a)) || (a < b ? -1 : 1))
    for (const f of families) candidates.push(`${packaged}/${f}/claude-code-sessions`)
  }
  const found: string[] = []
  for (const dir of candidates) if (dir && (await $.fs.exists(dir).catch(() => false))) found.push(dir)

  return found
}

// The record of one session, found by name: straight through the account and
// organization the engine names, else one folder level at a time (folders
// only), one records folder after another.
async function findRecord($: EngineInterface, localId: string): Promise<string | undefined> {
  const name = `${localId}.json`
  const account = await $.env.get('CLAUDE_CODE_ACCOUNT_UUID')
  const org = await $.env.get('CLAUDE_CODE_ORGANIZATION_UUID')
  const dirs = async (path: string) => ((await $.fs.list(path).catch(() => [])) as { name: string; kind: string }[]).filter(e => e.kind === 'dir')
  for (const root of await recordsRoots($)) {
    if (account && org) {
      const direct = `${root}/${account}/${org}/${name}`
      if (await $.fs.exists(direct).catch(() => false)) return direct
    }
    for (const a of await dirs(root))
      for (const b of await dirs(`${root}/${a.name}`)) {
        const path = `${root}/${a.name}/${b.name}/${name}`
        if (await $.fs.exists(path).catch(() => false)) return path
      }
  }

  return undefined
}

// One field of that record and nothing else: `cliSessionId` (the engine's id
// of the session's current process, what its `$.session.id()` answers). The
// parsed record is dropped at once.
const ENGINE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
export async function addressesOf($: EngineInterface, localId: string): Promise<{ engineId?: string }> {
  if (!LOCAL_ID.test(localId)) return {}
  const path = await findRecord($, localId)
  if (!path || !isDesktopRecord(path)) return {}
  let raw: { cliSessionId?: unknown }
  try {
    raw = JSON.parse(await $.fs.read(path)) as typeof raw
  } catch {
    return {}
  }
  const engineId = typeof raw.cliSessionId === 'string' && ENGINE_ID.test(raw.cliSessionId) ? raw.cliSessionId : undefined

  return engineId ? { engineId } : {}
}

// `to` as a bare string is the SendMessage tool's spelling; an id goes as { sessionId }.
async function sendOnce($: EngineInterface, sessionId: string, text: string, isToolSpelling = false): Promise<string | undefined> {
  try {
    const sent = await $.session.send({ to: isToolSpelling ? sessionId : { sessionId }, text })

    return sent.isDelivered ? undefined : sent.reason || t().notDelivered
  } catch (err) {
    return message(err) || t().notDelivered
  }
}

// The optional speed-up: { sessionId: the record's cliSessionId } first, then
// the local id as a string; stops at the first the engine accepts. An accepted
// send is not proof the master read it, so callers record nothing from it.
export async function nudgeSend($: EngineInterface, localId: string, text: string): Promise<SendTry[]> {
  if (!LOCAL_ID.test(localId)) return []
  const tries: SendTry[] = []
  const { engineId } = await addressesOf($, localId)
  const ways: { way: SendWay; to?: string; isToolSpelling?: boolean }[] = [
    { way: 'engine-id', to: engineId },
    { way: 'local-string', to: localId, isToolSpelling: true },
  ]
  for (const w of ways) {
    if (!w.to) continue
    const reason = await sendOnce($, w.to, text, w.isToolSpelling)
    tries.push({ way: w.way, isAccepted: reason === undefined, ...(reason === undefined ? {} : { reason }) })
    if (reason === undefined) break
  }

  return tries
}

// ---- auto mode: the desktop records, read for many sessions at once ----
// The fields docs/design.md §6.2 allows and nothing else, picked
// right after parsing; the parsed record is dropped at once.
export type DesktopRecord = {
  cliSessionId?: string
  isArchived: boolean
  lastActivityAt?: number
  parentId?: string
  title?: string
  cwd?: string
}

// A record's time: a number in ms, as the desktop app writes it;
// anything else (seconds, ISO text) counts as missing.
const timeOf = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) && v >= 1e12 ? v : undefined
const textOf = (v: unknown, max: number): string | undefined =>
  typeof v === 'string' && v.trim() !== '' ? [...v.trim()].slice(0, max).join('') : undefined

export function pickRecord(raw: unknown): DesktopRecord | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined
  const r = raw as Record<string, unknown>
  const spawned = typeof r.spawnedFrom === 'object' && r.spawnedFrom !== null ? (r.spawnedFrom as Record<string, unknown>).sessionId : undefined
  const out: DesktopRecord = { isArchived: r.isArchived === true }
  if (typeof r.cliSessionId === 'string' && ENGINE_ID.test(r.cliSessionId)) out.cliSessionId = r.cliSessionId
  const last = timeOf(r.lastActivityAt)
  if (last !== undefined) out.lastActivityAt = last
  if (typeof spawned === 'string' && LOCAL_ID.test(spawned)) out.parentId = spawned
  const title = textOf(r.title, 120)
  if (title) out.title = title
  const cwd = textOf(r.cwd, 1000)
  if (cwd) out.cwd = cwd

  return out
}

// One reader per refresh: finds the records folders and their account folders
// once, then each record by its name. `hasRoot` is false where there is no
// desktop app (silent); `hasError` is set when the folder is there but a
// record found by name would not read or parse (the pane's amber note).
export function recordReader($: EngineInterface) {
  let dirs: Promise<string[]> | undefined
  let hasRoot = false
  let hasError = false
  const findDirs = async (): Promise<string[]> => {
    const roots = await recordsRoots($)
    hasRoot = roots.length > 0
    const found: string[] = []
    const account = await $.env.get('CLAUDE_CODE_ACCOUNT_UUID')
    const org = await $.env.get('CLAUDE_CODE_ORGANIZATION_UUID')
    const sub = async (path: string) => {
      try {
        return ((await $.fs.list(path)) as { name: string; kind: string }[]).filter(e => e.kind === 'dir')
      } catch {
        hasError = true

        return []
      }
    }
    for (const root of roots) {
      if (account && org && (await $.fs.exists(`${root}/${account}/${org}`).catch(() => false))) found.push(`${root}/${account}/${org}`)
      for (const a of await sub(root))
        for (const b of await sub(`${root}/${a.name}`)) {
          const dir = `${root}/${a.name}/${b.name}`
          if (!found.includes(dir)) found.push(dir)
        }
    }

    return found
  }
  const cache = new Map<string, DesktopRecord | undefined>()

  return {
    get hasRoot() {
      return hasRoot
    },
    get hasError() {
      return hasError
    },
    async get(localId: string): Promise<DesktopRecord | undefined> {
      if (!LOCAL_ID.test(localId)) return undefined
      if (cache.has(localId)) return cache.get(localId)
      dirs ??= findDirs()
      let record: DesktopRecord | undefined
      for (const dir of await dirs) {
        const path = `${dir}/${localId}.json`
        if (!isDesktopRecord(path) || !(await $.fs.exists(path).catch(() => false))) continue
        try {
          record = pickRecord(JSON.parse(await $.fs.read(path)))
        } catch {
          hasError = true
        }
        break
      }
      cache.set(localId, record)

      return record
    },
  }
}
