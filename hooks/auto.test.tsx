// Auto mode (docs/design.md §8).
import { expect, mock, test } from 'claude-code/testing'

import {
  BEACON_VERSION,
  buildShown,
  findStuck,
  groupSessions,
  isAutoReadable,
  isSpareDir,
  masterIdOf,
  isInProject,
  isLive,
  livenessOf,
  mergeBeacons,
  shortHash,
  toAutoSession,
} from './auto'
import { baseName, configDir, configureHint, dirName, expandHome, homeDir, isUnder, normPath, pathKey, pluginId } from './home'
import { isDesktopRecord, pickRecord, recordReader } from './send'
import { HELM_BUILD } from './build'
import { check, SCHEMA_FILE, statusRoot, SUPPORTED_MINOR, ValidationError } from './data'
import { stuckContext } from './inbox'
import { EXAMPLES, INVALID, SCHEMA_TEXT } from './schema-examples'
import { firstError } from './validate'
import { setLang } from './i18n'
import type { AutoSession, Beacon, HelmStatus, ProjectRule } from '../types'

const SCHEMA = JSON.parse(SCHEMA_TEXT)
const T0 = Date.parse('2026-03-05T09:00:00Z')
const MIN = 60_000
const HOME = '/home/test'
const DATA = `${HOME}/.claude/plugins/data/helm-example-mods`
const BEACONS = `${DATA}/auto/beacons`
const RECORDS = `${HOME}/Library/Application Support/Claude/claude-code-sessions/acct-0/org-0`
const ROOT = '/status-root'
const SENTINEL = 'SENTINEL-7f3a-never-on-disk'
const ENGINE = '00000000-0000-4000-8000-0000000000e1'
const OTHER = '00000000-0000-4000-8000-0000000000e2'
const MASTER_HOST = 'local_00000000-0000-4000-8000-00000000aa00'
const WORKER_HOST = 'local_00000000-0000-4000-8000-00000000aa01'
// A Chinese locale, so `language: auto` (the default) speaks Chinese and
// the expectations below stay as they were.
const BASE_ENV: Record<string, string | undefined> = { HOME, LANG: 'zh_CN.UTF-8', CLAUDE_CODE_ACCOUNT_UUID: 'acct-0', CLAUDE_CODE_ORGANIZATION_UUID: 'org-0' }
const WHITELIST = ['kind', 'schemaVersion', 'sessionId', 'hostSessionId', 'isChild', 'entrypoint', 'pid', 'cwd', 'git', 'state', 'startedAt', 'turnStartedAt', 'turnEndedAt', 'lastTurnReason', 'completedTurns', 'endedAt', 'endReason', 'heartbeatAt', 'heartbeatSeconds', 'helmVersion']

const iso = (ms: number) => new Date(ms).toISOString().replace('.000Z', 'Z')

type Over = {
  env?: Record<string, string | undefined>
  sessionId?: () => string
  isHosted?: boolean
  surfaces?: string[]
  pid?: string
  failWrites?: boolean
  noDataDir?: boolean
  git?: { commonDir: string; topLevel: string }
  cwd?: () => string
}

// An in-memory disk with `mv` and `rm -f`, a clock the test moves, and a
// record of every path read, listed, checked or written.
function engine(on: any, seed: Record<string, unknown> = {}, over: Over = {}) {
  const env = { ...BASE_ENV, ...over.env }
  const clock = mock.clock(on, { now: T0 })
  const files = new Map<string, string>(Object.entries(seed).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]))
  const mtimes = new Map<string, number>()
  const writes: { path: string; text: string }[] = []
  const runs: string[][] = []
  const touched: string[] = []
  const hasDir = (p: string) => [...files.keys()].some(k => k.startsWith(`${p}/`))
  on('command.register', () => ({ value: { command: 'helm' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('session.attach', (_: unknown, e: { clientId: string }) => ({ clientId: e.clientId }))
  on('session.end', (_: unknown, e: { sessionId: string }) => ({ sessionId: e.sessionId }))
  on('turn.start', (_: unknown, e: { turnId: string }) => ({ turnId: e.turnId }))
  on('turn.complete', (_: unknown, e: { answer: string }) => ({ text: e.answer }))
  on('process.hookEnv', () => {
    if (over.noDataDir) throw new Error('no data dir')

    return { value: { CLAUDE_PLUGIN_DATA: DATA, CLAUDE_PID: over.pid ?? '4242' } }
  })
  on('env.get', (_: unknown, e: { name: string }) => ({ value: env[e.name] }))
  on('session.id', () => ({ value: over.sessionId?.() ?? ENGINE }))
  on('session.cwd', () => ({ value: over.cwd?.() ?? '/work/alpha' }))
  on('session.info', () => ({ value: { platform: 'macos', isHosted: over.isHosted === true } }))
  on('session.surfaces', () => ({ value: over.surfaces ?? ['desktop'] }))
  on('session.machine', () => ({ value: { sysname: 'Darwin', release: '24.0.0', machine: 'arm64', packageManagers: [], runtimes: [] } }))
  on('fs.read', (_: unknown, e: { path: string }) => {
    touched.push(e.path)
    if (e.path.endsWith(`/${SCHEMA_FILE}`)) return { value: SCHEMA_TEXT }
    const text = files.get(e.path)
    if (text === undefined) throw new Error(`ENOENT ${e.path}`)

    return { value: text }
  })
  on('fs.exists', (_: unknown, e: { path: string }) => {
    touched.push(e.path)

    return { value: files.has(e.path) || hasDir(e.path) }
  })
  on('fs.stat', (_: unknown, e: { path: string }) => {
    touched.push(e.path)
    throw new Error('ENOENT')
  })
  on('fs.list', (_: unknown, e: { path: string }) => {
    touched.push(e.path)
    const dir = `${e.path}/`
    const names = new Map<string, 'file' | 'dir'>()
    for (const k of files.keys())
      if (k.startsWith(dir)) {
        const rest = k.slice(dir.length)
        const cut = rest.indexOf('/')
        names.set(cut < 0 ? rest : rest.slice(0, cut), cut < 0 ? 'file' : 'dir')
      }
    if (names.size === 0) throw new Error('ENOENT')

    return { value: [...names].map(([name, kind]) => ({ name, kind, size: 1, mtimeMs: mtimes.get(`${dir}${name}`) ?? clock.now(), isLink: false })) }
  })
  on('fs.write', (_: unknown, e: { path: string; text: string }) => {
    if (over.failWrites) throw new Error('EACCES')
    writes.push({ path: e.path, text: e.text })
    files.set(e.path, e.text)
    mtimes.set(e.path, clock.now())

    return { value: undefined }
  })
  on('process.run', (_: unknown, e: { argv: readonly string[] }) => {
    const argv = [...e.argv]
    runs.push(argv)
    if (argv[0] === 'mv') {
      files.set(argv[3]!, files.get(argv[2]!)!)
      files.delete(argv[2]!)
    }
    if (argv[0] === 'rm') files.delete(argv[2]!)
    if (argv[0] === 'git') {
      return over.git
        ? { value: { exitCode: 0, stdout: `${over.git.commonDir}\n${over.git.topLevel}\n`, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
        : { value: { exitCode: 128, stdout: '', stderr: 'not a git repository', isStdoutTruncated: false, isStderrTruncated: false } }
    }

    return { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  const beaconOf = (id = ENGINE) => {
    const text = files.get(`${BEACONS}/b-${id}.json`)

    return text === undefined ? undefined : (JSON.parse(text) as Beacon)
  }

  return { files, mtimes, writes, runs, touched, clock, beaconOf }
}

const settle = () => new Promise(r => (globalThis as unknown as { setTimeout: (f: () => void, ms: number) => void }).setTimeout(() => r(undefined), 30))
const start = async ($: any, isInteractive = true) => {
  await $.session.start({ cwd: '/work/alpha', surface: isInteractive ? 'terminal' : null, isInteractive })
  await settle()
}
const turnStart = async ($: any, agentId?: string) => {
  await $.turn.start({ text: `${SENTINEL} prompt`, turnId: 't1', ...(agentId ? { agentId } : {}) })
  await settle()
}
const turnEnd = async ($: any, reason = 'answer', agentId?: string) => {
  await $.turn.complete({ answer: `${SENTINEL} answer`, durationMs: 1000, isAborted: reason === 'aborted', turnId: 't1', reason, ...(agentId ? { agentId } : {}) })
  await settle()
}
const end = async ($: any, reason = 'prompt_input_exit', sessionId = ENGINE) => {
  await $.session.end({ reason, sessionId, resume: { id: sessionId } })
  await settle()
}

const OPTS = { statusRoot: '', refreshSeconds: 30, staleMinutes: 30, sessionLinkPrefix: 'claude://claude.ai/epitaxy/', autoMode: true, heartbeatSeconds: 60 }
const PANE = {
  plugin: 'helm',
  component: 'Pane',
  requestId: 'helm',
  props: { title: 'Helm Pane', isFocused: false, bodyColumns: 48, placement: 'dock', scroll: { offset: 0, bodyRows: 60 }, view: {} },
} as const

type Node = { type?: string; props?: Record<string, unknown>; children?: unknown[] } | string | null | undefined | boolean
const shown = (n: Node): string[] => {
  if (typeof n === 'string') return [n]
  if (!n || typeof n !== 'object') return []
  if (n.type === 'Markdown') return [String(n.props?.text ?? ''), '\n']
  const inner = (n.children ?? []).flatMap(c => shown(c as Node))

  return n.type === 'Text' || n.type === 'Link' ? inner : ['\n', ...inner, '\n']
}
const texts = async (ui: { drawn: () => Promise<unknown> }) => shown((await ui.drawn()) as Node).join('').replace(/\n+/g, '\n')
const pillText = (label: string) => [...label].join('⁠')
// the same row rule as helm.test.tsx's overflowRisks: no long text beside another node
const textOf = (n: Node): string =>
  typeof n === 'string' ? n : n && typeof n === 'object' ? (n.type === 'Markdown' ? String(n.props?.text ?? '') : (n.children ?? []).map(c => textOf(c as Node)).join('')) : ''
function overflowRisks(n: Node, path = 'root'): string[] {
  if (!n || typeof n !== 'object') return []
  const props = n.props ?? {}
  const kids = (n.children ?? []) as Node[]
  const found: string[] = []
  const isRow = n.type === 'Box' && (props.flexDirection ?? 'row') === 'row' && props.flexWrap !== 'wrap' && props.display !== 'none'
  if (isRow && kids.filter(k => k && typeof k === 'object').length > 1)
    kids.forEach((k, i) => {
      const t = textOf(k).replace(/\]\(https?:[^)]*\)/g, ']')
      if ([...t].length > 8) found.push(`${path}/${i}: ${t.slice(0, 24)}`)
    })
  kids.forEach((k, i) => found.push(...overflowRisks(k, `${path}/${i}`)))

  return found
}

// A beacon as another session would have written it.
const beacon = (over: Partial<Beacon> & { sessionId: string }): Beacon => ({
  kind: 'beacon',
  schemaVersion: BEACON_VERSION,
  cwd: '/work/alpha',
  state: 'idle',
  startedAt: iso(T0 - 60 * MIN),
  completedTurns: 1,
  heartbeatAt: iso(T0),
  heartbeatSeconds: 60,
  helmVersion: HELM_BUILD,
  ...over,
})
const put = (seed: Record<string, unknown>, b: Beacon) => {
  seed[`${BEACONS}/b-${b.sessionId}.json`] = b
}
const record = (seed: Record<string, unknown>, host: string, r: Record<string, unknown>) => {
  seed[`${RECORDS}/${host}.json`] = { sessionId: host, lastTurnReport: SENTINEL, ...r }
}

// ---- 1. schema ----

test('schema 1.3: stuck-incident takes masterBeacon dormant, refuses an unknown one; Helm reads 1.3 strictly', () => {
  expect(SUPPORTED_MINOR).toBe(3)
  expect(SCHEMA.description).toContain('1.3')
  const dormant = JSON.parse(EXAMPLES.auto!['stuck/dormant-master.json']!)
  expect(dormant.masterBeacon).toBe('dormant')
  expect(firstError(SCHEMA, dormant)).toBe(undefined)
  for (const name of ['stuck-incident-master-beacon-asleep.json', 'beacon-is-child-not-boolean.json', 'beacon-heartbeat-below-15.json', 'beacon-extra-field-title.json'])
    expect(() => check(SCHEMA, JSON.parse(INVALID[name]!), name)).toThrow(ValidationError)
  // the shipped beacon example: isChild and an aborted turn, written as 1.3
  const b = JSON.parse(EXAMPLES.auto!['beacons/b-00000000-0000-4000-8000-00000000d001.json']!)
  expect(b.schemaVersion).toBe('1.3')
  expect(firstError(SCHEMA, b)).toBe(undefined)
})

// ---- 2. writing the beacon ----

test('beacon life: start idle, a main turn runs and stops, a subagent changes nothing, the end is ended', { options: OPTS }, async ($, on) => {
  const d = engine(on, {}, { env: { CLAUDE_CODE_HOST_SESSION_ID: MASTER_HOST, CLAUDE_CODE_ENTRYPOINT: 'claude-desktop' }, git: { commonDir: '/work/alpha/.git', topLevel: '/work/alpha' } })
  await start($)
  let b = d.beaconOf()!
  expect(b).toMatchObject({ kind: 'beacon', schemaVersion: '1.3', sessionId: ENGINE, hostSessionId: MASTER_HOST, entrypoint: 'desktop', pid: 4242, cwd: '/work/alpha', state: 'idle', completedTurns: 0, heartbeatSeconds: 60, helmVersion: HELM_BUILD })
  expect(b.git).toEqual({ commonDir: '/work/alpha/.git', topLevel: '/work/alpha' })
  expect(firstError(SCHEMA, b)).toBe(undefined)

  await d.clock.advance(MIN)
  await turnStart($)
  expect(d.beaconOf()).toMatchObject({ state: 'running', turnStartedAt: iso(T0 + MIN) })
  const before = d.writes.length
  await turnStart($, 'agent-1')
  await turnEnd($, 'answer', 'agent-1')
  expect(d.writes.length).toBe(before)
  expect(d.beaconOf()!.state).toBe('running')

  await d.clock.advance(MIN)
  await turnEnd($, 'answer')
  b = d.beaconOf()!
  expect(b).toMatchObject({ state: 'idle', turnEndedAt: iso(T0 + 2 * MIN), lastTurnReason: 'answer', completedTurns: 1 })

  await d.clock.advance(MIN)
  await end($)
  b = d.beaconOf()!
  expect(b).toMatchObject({ state: 'ended', endedAt: iso(T0 + 3 * MIN), endReason: 'prompt_input_exit' })
  expect(firstError(SCHEMA, b)).toBe(undefined)
})

test('every beacon write goes to a dot-named temp file in the same folder, then mv -f over the target', { options: OPTS }, async ($, on) => {
  const d = engine(on)
  await start($)
  await turnStart($)
  await turnEnd($)
  const beaconWrites = d.writes.filter(w => w.path.includes('/auto/beacons/'))
  expect(beaconWrites.length).toBe(3)
  for (const w of beaconWrites) expect(w.path).toMatch(new RegExp(`^${BEACONS}/\\.b-${ENGINE}\\.json\\.tmp-[a-z0-9]{8}$`))
  const moves = d.runs.filter(r => r[0] === 'mv')
  expect(moves).toHaveLength(3)
  for (const m of moves) expect(m.slice(0, 2)).toEqual(['mv', '-f'])
  expect([...d.files.keys()].filter(k => k.includes('.tmp-'))).toEqual([])
})

test('/clear: the old beacon is ended, the next main turn starts a new one under the new id', { options: OPTS }, async ($, on) => {
  let id = ENGINE
  const d = engine(on, {}, { sessionId: () => id })
  await start($)
  await turnStart($)
  await turnEnd($)
  await end($, 'clear', ENGINE)
  id = OTHER
  await d.clock.advance(MIN)
  await turnStart($)
  expect(d.beaconOf(ENGINE)).toMatchObject({ state: 'ended', endReason: 'clear', completedTurns: 1 })
  expect(d.beaconOf(OTHER)).toMatchObject({ sessionId: OTHER, state: 'running', completedTurns: 0, startedAt: iso(T0 + MIN) })
})

test('a reload reads its beacon back: start and turns stay, version and heartbeat move', { options: OPTS }, async ($, on) => {
  const seed: Record<string, unknown> = {}
  put(seed, beacon({ sessionId: ENGINE, startedAt: iso(T0 - 300 * MIN), completedTurns: 9, turnEndedAt: iso(T0 - 5 * MIN), helmVersion: '0.1.6', heartbeatAt: iso(T0 - 2 * MIN) }))
  const d = engine(on, seed)
  await start($)
  expect(d.beaconOf()).toMatchObject({ startedAt: iso(T0 - 300 * MIN), completedTurns: 9, turnEndedAt: iso(T0 - 5 * MIN), helmVersion: HELM_BUILD, heartbeatAt: iso(T0) })
})

test('-p: no beacon while no surface attached; the first attach writes it. A hosted session never writes one', { options: OPTS }, async ($, on) => {
  const d = engine(on, {}, { surfaces: [] })
  await start($, false)
  await turnStart($)
  await turnEnd($)
  expect(d.beaconOf()).toBe(undefined)
  expect(d.writes.filter(w => w.path.includes('/beacons/'))).toEqual([])
  await $.session.attach({ surface: 'desktop', clientId: 'desktop:default' } as any)
  await settle()
  expect(d.beaconOf()?.state).toBe('idle')
})

test('-p with no attach event: the pane drawing on a surface starts the beacon', { options: OPTS }, async ($, on) => {
  const d = engine(on, {}, { surfaces: [] })
  await start($, false)
  expect(d.beaconOf()).toBe(undefined)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await settle()
  await ui.unmount()
  expect(d.beaconOf()?.state).toBe('idle')
})

test('a hosted session writes no beacon', { options: OPTS }, async ($, on) => {
  const d = engine(on, {}, { isHosted: true })
  await start($)
  await turnStart($)
  expect(d.writes.filter(w => w.path.includes('/beacons/'))).toEqual([])
})

test('a child session is marked isChild; the entrypoint is mapped, never copied', { options: OPTS }, async ($, on) => {
  const d = engine(on, {}, { env: { CLAUDE_CODE_CHILD_SESSION: '1', CLAUDE_CODE_ENTRYPOINT: 'sdk-ts' } })
  await start($)
  expect(d.beaconOf()).toMatchObject({ isChild: true, entrypoint: 'sdk' })
})

test('no content on disk: prompts and answers carry a sentinel, no write holds it; a beacon\'s keys are the whitelist\'s', { options: OPTS }, async ($, on) => {
  const d = engine(on, {}, { env: { CLAUDE_CODE_HOST_SESSION_ID: MASTER_HOST } })
  await start($)
  await turnStart($)
  await turnEnd($)
  await end($)
  expect(d.writes.length).toBeGreaterThan(0)
  for (const w of d.writes) expect(w.text).not.toContain(SENTINEL)
  for (const w of d.writes.filter(x => x.path.includes('/beacons/'))) for (const key of Object.keys(JSON.parse(w.text))) expect(WHITELIST).toContain(key)
})

test('a failed write never blocks the session: every hook still returns', { options: OPTS }, async ($, on) => {
  const d = engine(on, {}, { failWrites: true })
  await start($)
  await turnStart($)
  await turnEnd($)
  await end($)
  expect(d.beaconOf()).toBe(undefined)
})

test('autoMode off: no beacon is written and none is read', { options: { ...OPTS, statusRoot: ROOT, autoMode: false } }, async ($, on) => {
  const d = engine(on)
  await start($)
  await turnStart($)
  expect(d.writes.filter(w => w.path.includes('/auto/'))).toEqual([])
  expect(d.touched.some(p => p.includes('/auto/beacons'))).toBe(false)
})

// ---- 3. reading, merging, liveness, cleanup ----

const merged = (bs: Beacon[], recs: Record<string, { cliSessionId?: string; isArchived?: boolean; lastActivityAt?: number }>) =>
  mergeBeacons(bs, new Map(Object.entries(recs).map(([k, v]) => [k, { isArchived: false, ...v }])))

test('merge by hostSessionId: the record\'s engine and its older beacons are one session; a newer impostor is cut loose', () => {
  const old = beacon({ sessionId: OTHER, hostSessionId: MASTER_HOST, heartbeatAt: iso(T0 - 90 * MIN), completedTurns: 3 })
  const cur = beacon({ sessionId: ENGINE, hostSessionId: MASTER_HOST, heartbeatAt: iso(T0), completedTurns: 2 })
  const m = merged([old, cur], { [MASTER_HOST]: { cliSessionId: ENGINE } })
  expect(m).toHaveLength(1)
  expect(m[0]!.current.sessionId).toBe(ENGINE)
  expect(m[0]!.history.map(b => b.sessionId)).toEqual([OTHER])
  expect(m[0]!.isVerified).toBe(true)

  // a -p child: same HOST id, newer heartbeat, not the record's engine
  const child = beacon({ sessionId: OTHER, hostSessionId: MASTER_HOST, heartbeatAt: iso(T0 + MIN) })
  const m2 = merged([cur, child], { [MASTER_HOST]: { cliSessionId: ENGINE } })
  expect(m2).toHaveLength(2)
  const cut = m2.find(x => x.current.sessionId === OTHER)!
  expect(cut.hostSessionId).toBe(undefined)
  expect(cut.isVerified).toBe(false)

  // no record: one claim is shown as is, unverified; two claims drop it
  expect(merged([cur], {})[0]).toMatchObject({ hostSessionId: MASTER_HOST, isVerified: false })
  expect(merged([cur, child], {}).every(x => x.hostSessionId === undefined)).toBe(true)
})

test('liveness: fresh, stale after 3 beats, dormant for a desktop session with no process, dead once archived; a CLI one dies', () => {
  const desk = (b: Partial<Beacon>, rec: { isArchived?: boolean } = {}) => merged([beacon({ sessionId: ENGINE, hostSessionId: MASTER_HOST, ...b })], { [MASTER_HOST]: { cliSessionId: ENGINE, ...rec } })[0]!
  const cli = (b: Partial<Beacon>) => merged([beacon({ sessionId: ENGINE, ...b })], {})[0]!
  expect(livenessOf(desk({}), {}, T0 + 3 * MIN)).toBe('fresh')
  expect(livenessOf(desk({}), { isAlive: true }, T0 + 3 * MIN + 1000)).toBe('stale')
  expect(livenessOf(desk({}), { isAlive: false }, T0 + 3 * MIN + 1000)).toBe('dormant')
  expect(livenessOf(desk({ state: 'ended', endedAt: iso(T0), endReason: 'prompt_input_exit' }), { isAlive: false }, T0 + MIN)).toBe('dormant')
  expect(livenessOf(desk({ state: 'ended', endedAt: iso(T0), endReason: 'clear' }), { isAlive: false }, T0 + MIN)).toBe('dead')
  expect(livenessOf(desk({}, { isArchived: true }), { isAlive: false }, T0 + 4 * MIN)).toBe('dead')
  expect(livenessOf(cli({}), { isAlive: false }, T0 + 4 * MIN)).toBe('dead')
  expect(livenessOf(cli({}), { isAlive: true }, T0 + 4 * MIN)).toBe('stale')
  expect(livenessOf(cli({}), { isAlive: true }, T0 + 31 * MIN)).toBe('dead')
  expect(livenessOf(cli({ state: 'ended', endedAt: iso(T0) }), {}, T0 + MIN)).toBe('dead')
})

test('the pane: stale shows 状态未知 with N 分钟无心跳, dormant shows 休眠, archived and dead CLI sessions are gone', { options: OPTS }, async ($, on) => {
  const seed: Record<string, unknown> = {}
  const host = (n: number) => `local_00000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`
  const eng = (n: number) => `00000000-0000-4000-8000-0000000001${String(n).padStart(2, '0')}`
  // 1: this session, fresh; 2: stale, process alive; 3: dormant; 4: archived; 5: CLI, process gone
  put(seed, beacon({ sessionId: ENGINE, cwd: '/work/beta', heartbeatAt: iso(T0) }))
  put(seed, beacon({ sessionId: eng(2), hostSessionId: host(2), pid: 502, heartbeatAt: iso(T0 - 5 * MIN), turnEndedAt: iso(T0 - 6 * MIN) }))
  seed[`${HOME}/.claude/sessions/502.json`] = { status: 'idle', updatedAt: T0 - 5 * MIN }
  put(seed, beacon({ sessionId: eng(3), hostSessionId: host(3), pid: 503, heartbeatAt: iso(T0 - 50 * MIN), turnEndedAt: iso(T0 - 55 * MIN) }))
  put(seed, beacon({ sessionId: eng(4), hostSessionId: host(4), pid: 504, heartbeatAt: iso(T0 - 50 * MIN) }))
  put(seed, beacon({ sessionId: eng(5), pid: 505, heartbeatAt: iso(T0 - 5 * MIN) }))
  record(seed, host(2), { cliSessionId: eng(2), title: '慢慢跑的' })
  record(seed, host(3), { cliSessionId: eng(3), title: '睡着的' })
  record(seed, host(4), { cliSessionId: eng(4), title: '归档的', isArchived: true })
  const d = engine(on, seed)
  await start($)
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    const all = await texts(ui)
    expect(all).toContain('慢慢跑的')
    expect(all).toContain('5 分钟无心跳')
    expect(all).toContain('睡着的')
    expect(all).toContain(pillText('休眠'))
    expect(all).not.toContain('归档的')
    expect(all).not.toContain('0105')
    expect(all).toContain('实时 · 1 个会话')
    expect(overflowRisks((await ui.drawn()) as Node)).toEqual([])
    await ui.unmount()
  }
  // the records' other fields never reach the screen
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await texts(ui)).not.toContain(SENTINEL)
  await ui.unmount()
  expect(d.files.size).toBeGreaterThan(0)
})

test('cleanup: ended and dead beacons go 24 h on, history 24 h after it was superseded, the newest and the dormant stay', { options: OPTS }, async ($, on) => {
  const seed: Record<string, unknown> = {}
  const old = T0 - 30 * 3600_000
  const e = (n: number) => `00000000-0000-4000-8000-0000000002${String(n).padStart(2, '0')}`
  put(seed, beacon({ sessionId: e(1), state: 'ended', endedAt: iso(old), heartbeatAt: iso(old) }))
  put(seed, beacon({ sessionId: e(2), state: 'ended', endedAt: iso(T0 - 3600_000), heartbeatAt: iso(T0 - 3600_000) }))
  put(seed, beacon({ sessionId: e(3), pid: 9003, heartbeatAt: iso(old) }))
  // history: e(4) superseded by e(5) 30 h ago
  put(seed, beacon({ sessionId: e(4), hostSessionId: WORKER_HOST, heartbeatAt: iso(old - 3600_000) }))
  put(seed, beacon({ sessionId: e(5), hostSessionId: WORKER_HOST, startedAt: iso(old), heartbeatAt: iso(T0) }))
  record(seed, WORKER_HOST, { cliSessionId: e(5) })
  // dormant for 30 h: kept
  put(seed, beacon({ sessionId: e(6), hostSessionId: MASTER_HOST, pid: 9006, heartbeatAt: iso(old) }))
  record(seed, MASTER_HOST, { cliSessionId: e(6) })
  // an old temp file; and something that is not Helm's
  seed[`${BEACONS}/.b-${e(7)}.json.tmp-abcdefgh`] = '{'
  seed[`${BEACONS}/notes.txt`] = 'keep'
  const d = engine(on, seed)
  d.mtimes.set(`${BEACONS}/.b-${e(7)}.json.tmp-abcdefgh`, T0 - 2 * 3600_000)
  await start($)
  const rms = d.runs.filter(r => r[0] === 'rm').map(r => r[2]!.slice(BEACONS.length + 1))
  expect(rms.sort()).toEqual([`.b-${e(7)}.json.tmp-abcdefgh`, `b-${e(1)}.json`, `b-${e(3)}.json`, `b-${e(4)}.json`].sort())
  for (const r of d.runs.filter(x => x[0] === 'rm')) expect(r.slice(0, 2)).toEqual(['rm', '-f'])
  expect(d.files.has(`${BEACONS}/b-${e(5)}.json`)).toBe(true)
  expect(d.files.has(`${BEACONS}/b-${e(6)}.json`)).toBe(true)
  expect(d.files.has(`${BEACONS}/notes.txt`)).toBe(true)
})

test('desktop records: none on the machine is silent; a folder whose record does not parse shows the amber note', { options: OPTS }, async ($, on) => {
  const seed: Record<string, unknown> = {}
  put(seed, beacon({ sessionId: OTHER, hostSessionId: WORKER_HOST }))
  seed[`${RECORDS}/${WORKER_HOST}.json`] = '{ not json'
  engine(on, seed)
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await texts(ui)).toContain('读不到桌面会话记录')
  await ui.unmount()
})

test('desktop records: no folder at all, no note', { options: OPTS }, async ($, on) => {
  const seed: Record<string, unknown> = {}
  put(seed, beacon({ sessionId: OTHER, hostSessionId: WORKER_HOST }))
  engine(on, seed)
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const all = await texts(ui)
  expect(all).not.toContain('读不到桌面会话记录')
  expect(all).toContain('实时 · 2 个会话')
  await ui.unmount()
})

test('no data folder: auto mode says so in the corner and draws the empty state', { options: OPTS }, async ($, on) => {
  engine(on, {}, { noDataDir: true })
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const all = await texts(ui)
  expect(all).toContain('自动模式不可用：没有数据目录')
  expect(all).toContain('还没有会话上报')
  await ui.unmount()
})

// ---- 4. grouping (§5) ----

const sess = (o: Partial<AutoSession> & { sessionId: string }): AutoSession => ({
  isVerified: true,
  isChild: false,
  cwd: '/work/alpha',
  state: 'idle',
  liveness: 'fresh',
  startedAt: T0 - 60 * MIN,
  lastActivityAt: T0 - 30 * MIN,
  heartbeatAt: T0,
  completedTurns: 1,
  ...o,
})
const ALPHA_GIT = { commonDir: '/work/alpha/.git', topLevel: '/work/alpha' }

test('grouping: worktrees of one repository are one project; the chain breaks where the place changes; home never swallows', () => {
  const global = sess({ sessionId: 'g', hostSessionId: 'local_g', cwd: HOME })
  const pm = sess({ sessionId: 'pm', hostSessionId: 'local_pm', git: ALPHA_GIT, parentId: 'local_g' })
  const wt = sess({ sessionId: 'w1', hostSessionId: 'local_w1', cwd: '/work/alpha-wt/fix', git: { commonDir: '/work/alpha/.git', topLevel: '/work/alpha-wt/fix' }, parentId: 'local_pm' })
  const tmp = sess({ sessionId: 'w2', hostSessionId: 'local_w2', cwd: '/work/alpha/tmp-notes', parentId: 'local_pm' })
  const other = sess({ sessionId: 'b', cwd: '/work/beta' })
  const homeChild = sess({ sessionId: 'hc', cwd: `${HOME}/scratch`, parentId: 'local_g' })
  const g = groupSessions({ sessions: [global, pm, wt, tmp, other, homeChild], rules: [], home: HOME })
  const key = (s: AutoSession) => g.keyOf.get(s)
  expect(key(pm)).toBe('git:/work/alpha/.git')
  expect(key(wt)).toBe(key(pm))
  expect(key(tmp)).toBe(key(pm))
  expect(key(global)).toBe(`cwd:${HOME}`)
  expect(key(other)).toBe('cwd:/work/beta')
  // home does not hold its children: the child keeps its own place
  expect(key(homeChild)).toBe(`cwd:${HOME}/scratch`)
  expect(isInProject(homeChild, global, HOME)).toBe(false)
})

test('grouping: projects.json merges, renames, orders, versions and hides', () => {
  const a = sess({ sessionId: 'a', cwd: '/work/alpha', lastActivityAt: T0 - 50 * MIN })
  const b = sess({ sessionId: 'b', cwd: '/notes/alpha', lastActivityAt: T0 - 40 * MIN })
  const c = sess({ sessionId: 'c', cwd: '/work/gamma', lastActivityAt: T0 - MIN })
  const h = sess({ sessionId: 'h', cwd: '/tmp/x' })
  const rules: ProjectRule[] = [
    { name: 'Alpha', version: 'v1', order: 1, match: [{ cwd: '/work/alpha' }, { cwd: '/notes/alpha' }] },
    { name: 'Scratch', hidden: true, match: [{ cwd: '/tmp' }] },
  ]
  const out = buildShown({ sessions: [a, b, c, h], rules, home: HOME, now: T0 })
  expect(out.status.projects.map(p => p.name)).toEqual(['Alpha', 'gamma'])
  const alpha = out.status.projects[0]!
  expect(alpha.version).toBe('v1')
  expect(alpha.sessions.map(s => s.sessionId).sort()).toEqual(['a', 'b'])
  expect(alpha.id).toBe(`auto-${shortHash('rule:0')}`)
})

test('grouping: names come from the main repository; a repeated name gains its parent folder', () => {
  const x = sess({ sessionId: 'x', cwd: '/a/docs' })
  const y = sess({ sessionId: 'y', cwd: '/b/docs' })
  const r = sess({ sessionId: 'r', cwd: '/w/alpha-wt/fix', git: { commonDir: '/w/alpha/.git', topLevel: '/w/alpha-wt/fix' } })
  const names = buildShown({ sessions: [x, y, r], rules: [], home: HOME, now: T0 }).status.projects.map(p => p.name).sort()
  expect(names).toEqual(['alpha', 'docs（a）', 'docs（b）'])
})

// ---- 4a. only a live session holds a group up (§5.5) ----

test('live groups: a group of ended or dead sessions alone is not shown', () => {
  const ended = sess({ sessionId: 'e1', cwd: '/tmp/helm-test', state: 'ended', liveness: 'dead' })
  const ended2 = sess({ sessionId: 'e2', cwd: '/tmp/helm-test', state: 'ended', liveness: 'dead' })
  const dead = sess({ sessionId: 'd1', cwd: '/tmp/beta', liveness: 'dead' })
  const live = sess({ sessionId: 'l1', cwd: '/work/gamma' })
  const out = buildShown({ sessions: [ended, ended2, dead, live], rules: [], home: HOME, now: T0 })
  expect(out.status.projects.map(p => p.name)).toEqual(['gamma'])
  expect(isLive(ended)).toBe(false)
  expect(isLive(dead)).toBe(false)
})

test('live groups: an archived session holds no group up, fresh or stale', () => {
  const a = sess({ sessionId: 'a1', hostSessionId: 'local_a1', cwd: '/tmp/alpha', isArchived: true })
  const b = sess({ sessionId: 'b1', hostSessionId: 'local_b1', cwd: '/tmp/alpha', liveness: 'stale', isArchived: true })
  expect(buildShown({ sessions: [a, b], rules: [], home: HOME, now: T0 }).status.projects).toEqual([])
  // the record's flag reaches the session
  const m = { current: beacon({ sessionId: 'a1', hostSessionId: 'local_a1' }), history: [], hostSessionId: 'local_a1', isVerified: true, record: { isArchived: true, cliSessionId: 'a1' } }
  expect(toAutoSession(m, {}, T0).isArchived).toBe(true)
  expect(toAutoSession({ ...m, record: { isArchived: false, cliSessionId: 'a1' } }, {}, T0).isArchived).toBe(undefined)
})

test('live groups: one live session keeps the group, and only live sessions are listed in it', () => {
  const live = sess({ sessionId: 'l1', cwd: '/work/alpha', state: 'running', turnStartedAt: T0 - MIN })
  const dormant = sess({ sessionId: 'z1', hostSessionId: 'local_z1', cwd: '/work/alpha', liveness: 'dormant', turnEndedAt: T0 - 5 * MIN })
  const ended = sess({ sessionId: 'e1', cwd: '/work/alpha', state: 'ended', liveness: 'dead' })
  const archived = sess({ sessionId: 'r1', hostSessionId: 'local_r1', cwd: '/work/alpha', isArchived: true })
  const out = buildShown({ sessions: [live, dormant, ended, archived], rules: [], home: HOME, now: T0 })
  expect(out.status.projects.map(p => p.name)).toEqual(['alpha'])
  expect(out.status.projects[0]!.sessions.map(s => s.sessionId).sort()).toEqual(['l1', 'local_z1'])
})

test('live groups: a dormant session the app left ended (the app quit, the record open) still holds its group up', () => {
  const quit = sess({ sessionId: 'q1', hostSessionId: 'local_q1', cwd: '/work/alpha', state: 'ended', liveness: 'dormant' })
  expect(isLive(quit)).toBe(true)
  expect(buildShown({ sessions: [quit], rules: [], home: HOME, now: T0 }).status.projects.map(p => p.name)).toEqual(['alpha'])
})

test('live groups: a CLI beacon past DEAD_CLI_MS with its process gone is dead and holds nothing up', () => {
  const old = beacon({ sessionId: 'c1', pid: 4242, heartbeatAt: iso(T0 - 31 * MIN) })
  const m = { current: old, history: [], isVerified: false }
  expect(livenessOf(m, { isAlive: false }, T0)).toBe('dead')
  expect(livenessOf(m, {}, T0)).toBe('dead')
  const s = toAutoSession(m, { isAlive: false }, T0)
  expect(buildShown({ sessions: [s], rules: [], home: HOME, now: T0 }).status.projects).toEqual([])
})

test('live groups: helm.json projects keep every row they list; a session they do not list joins only while live', () => {
  const status: HelmStatus = {
    schemaVersion: '1.0',
    updatedAt: '2026-03-05T08:50:00Z',
    writerSessionId: 'local_global',
    attention: [],
    projects: [
      {
        id: 'alpha',
        name: 'Alpha',
        collapsedByDefault: false,
        features: [],
        sessions: [{ sessionId: 'local_e1', title: '写过的', role: 'worker', status: 'stopped', isStuck: false }],
        recentChanges: [],
        issues: [],
      },
      { id: 'quiet', name: 'Quiet', collapsedByDefault: false, features: [], sessions: [], recentChanges: [], issues: [] },
    ],
  }
  const listedEnded = sess({ sessionId: 'e1', hostSessionId: 'local_e1', cwd: '/work/alpha', state: 'ended', liveness: 'dead' })
  const unlistedEnded = sess({ sessionId: 'e2', hostSessionId: 'local_e2', cwd: '/work/alpha', state: 'ended', liveness: 'dead' })
  const unlistedLive = sess({ sessionId: 'l2', hostSessionId: 'local_l2', cwd: '/work/alpha' })
  const out = buildShown({ sessions: [listedEnded, unlistedEnded, unlistedLive], status, rules: [], home: HOME, now: T0 })
  expect(out.status.projects.map(p => p.name)).toEqual(['Alpha', 'Quiet'])
  expect(out.status.projects[0]!.sessions.map(s => s.sessionId)).toEqual(['local_e1', 'local_l2'])
})

test('pane: the cwd groups of archived, ended test sessions are gone; a live one stays', { options: OPTS }, async ($, on) => {
  const seed: Record<string, unknown> = {}
  const T1 = 'local_00000000-0000-4000-8000-00000000ab01'
  const T2 = 'local_00000000-0000-4000-8000-00000000ab02'
  put(seed, beacon({ sessionId: ENGINE, hostSessionId: MASTER_HOST }))
  put(seed, beacon({ sessionId: '00000000-0000-4000-8000-0000000000f1', hostSessionId: T1, cwd: '/tmp/helm-test', entrypoint: 'desktop', state: 'ended', endedAt: iso(T0 - 50 * MIN), endReason: 'other', heartbeatAt: iso(T0 - 50 * MIN) }))
  put(seed, beacon({ sessionId: '00000000-0000-4000-8000-0000000000f2', hostSessionId: T2, cwd: '/tmp/beta', entrypoint: 'desktop', state: 'ended', endedAt: iso(T0 - 40 * MIN), endReason: 'other', heartbeatAt: iso(T0 - 40 * MIN) }))
  put(seed, beacon({ sessionId: '00000000-0000-4000-8000-0000000000f3', cwd: '/tmp/alpha', state: 'ended', endedAt: iso(T0 - 30 * MIN), endReason: 'prompt_input_exit', heartbeatAt: iso(T0 - 30 * MIN) }))
  record(seed, MASTER_HOST, { cliSessionId: ENGINE })
  record(seed, T1, { cliSessionId: '00000000-0000-4000-8000-0000000000f1', isArchived: true })
  record(seed, T2, { cliSessionId: '00000000-0000-4000-8000-0000000000f2', isArchived: true })
  engine(on, seed, { env: { CLAUDE_CODE_HOST_SESSION_ID: MASTER_HOST } })
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const all = await texts(ui)
  // that one session is idle: it waits, it does not work
  expect(all).toContain('● alpha\n1 个在等')
  expect(all).not.toContain('helm-test')
  expect(all).not.toContain('beta')
  // the ended /tmp/alpha group is gone, and its name no longer makes the live one alpha（work）
  expect(all).not.toContain('alpha（')
  await ui.unmount()
})

// ---- 5. the pane ----

test('pure auto: one block per project, only the title row and 谁在干活; the master is not listed; no empty section titles', { options: OPTS }, async ($, on) => {
  const seed: Record<string, unknown> = {}
  const W2 = 'local_00000000-0000-4000-8000-00000000aa02'
  put(seed, beacon({ sessionId: ENGINE, hostSessionId: MASTER_HOST, git: ALPHA_GIT }))
  put(seed, beacon({ sessionId: OTHER, hostSessionId: WORKER_HOST, isChild: true, git: ALPHA_GIT, state: 'running', turnStartedAt: iso(T0 - 7 * MIN) }))
  put(seed, beacon({ sessionId: '00000000-0000-4000-8000-0000000000e3', hostSessionId: W2, cwd: '/work/beta', turnEndedAt: iso(T0 - 3 * MIN) }))
  record(seed, MASTER_HOST, { cliSessionId: ENGINE, title: '★ Alpha 主控' })
  record(seed, WORKER_HOST, { cliSessionId: OTHER, title: '补测修复', spawnedFrom: { sessionId: MASTER_HOST } })
  record(seed, W2, { cliSessionId: '00000000-0000-4000-8000-0000000000e3', title: 'Beta 小活' })
  engine(on, seed, { env: { CLAUDE_CODE_HOST_SESSION_ID: MASTER_HOST } })
  await start($)
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    const all = await texts(ui)
    expect(all).toContain('alpha')
    expect(all).toContain('beta')
    expect(all).toContain('1 个会话在干活')
    expect(all).toContain('谁在干活 · 1')
    expect(all).toContain('补测修复')
    expect(all).toContain('已跑 7 分钟')
    expect(all).toContain('Beta 小活')
    expect(all).toMatch(/停于 \d{2}:\d{2}/)
    expect(all).not.toContain('★ Alpha 主控')
    for (const empty of ['它要解决什么', '近期优化与修复', 'Bug 与分歧点', '等你处理']) expect(all).not.toContain(empty)
    expect(all).toContain('实时 · 3 个会话')
    expect(all).not.toContain('主控数据')
    expect(await ui.find({ key: 'ask' })).toBe(undefined)
    expect(all).toContain('未配置状态目录，暂时不能问主控。')
    expect(overflowRisks((await ui.drawn()) as Node)).toEqual([])
    await ui.unmount()
  }
})

test('pure auto with no beacon at all: the empty state, not the samples', { options: OPTS }, async ($, on) => {
  engine(on, {}, { failWrites: true })
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const all = await texts(ui)
  expect(all).toContain('还没有会话上报。已经开着的会话执行 /reload-plugins 后会出现在这里')
  expect(all).not.toContain('示例')
  await ui.unmount()
})

const STATUS: HelmStatus & { kind: string } = {
  kind: 'status',
  schemaVersion: '1.0',
  updatedAt: '2026-03-05T08:50:00Z',
  writerSessionId: 'local_global',
  attention: [],
  projects: [
    {
      id: 'alpha',
      name: 'Alpha',
      collapsedByDefault: false,
      masterSessionId: MASTER_HOST,
      features: [{ id: 'f', title: '按标签筛选', status: 'shipped' }],
      sessions: [
        { sessionId: MASTER_HOST, title: '★ Alpha 主控', role: 'project-master', status: 'waiting' },
        { sessionId: WORKER_HOST, title: '补测修复', role: 'worker', masterSessionId: MASTER_HOST, status: 'waiting', doing: '在跑 CI' },
        { sessionId: 'local_unreported', title: '没装新版的', role: 'worker', masterSessionId: MASTER_HOST, status: 'external' },
      ],
      recentChanges: [],
      issues: [],
    } as any,
  ],
}
const STATUS_FILE = { ...STATUS, projects: STATUS.projects.map(p => ({ ...p, sessions: p.sessions.map(({ isStuck, ...s }) => s) })) }

test('overlay: helm.json keeps its content, a fresh beacon sets running, 未上报 marks the rest, an unmatched group follows', { options: { ...OPTS, statusRoot: ROOT } }, async ($, on) => {
  const seed: Record<string, unknown> = { [`${ROOT}/helm.json`]: STATUS_FILE }
  put(seed, beacon({ sessionId: ENGINE, hostSessionId: MASTER_HOST }))
  put(seed, beacon({ sessionId: OTHER, hostSessionId: WORKER_HOST, state: 'running', turnStartedAt: iso(T0 - 2 * MIN) }))
  put(seed, beacon({ sessionId: '00000000-0000-4000-8000-0000000000e3', cwd: '/work/gamma' }))
  record(seed, MASTER_HOST, { cliSessionId: ENGINE })
  record(seed, WORKER_HOST, { cliSessionId: OTHER })
  engine(on, seed, { env: { CLAUDE_CODE_HOST_SESSION_ID: MASTER_HOST } })
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const all = await texts(ui)
  expect(all).toContain('按标签筛选')
  expect(all).toContain('在跑 CI')
  expect(all).toContain('没装新版的')
  expect(all).toContain('未上报')
  // external stays external: the beacon cannot tell what the session waits for
  expect(all).toContain(pillText('等外部'))
  expect(all).toContain('gamma')
  expect(all.indexOf('Alpha')).toBeLessThan(all.indexOf('gamma'))
  expect(all).toContain('主控数据 · 更新于 10 分钟前 · 实时 · 3 个会话')
  expect(overflowRisks((await ui.drawn()) as Node)).toEqual([])
  await ui.unmount()
})

// ---- 6. the stuck self check ----

const master = sess({ sessionId: ENGINE, hostSessionId: MASTER_HOST, git: ALPHA_GIT, lastActivityAt: T0 - 30 * MIN, title: '★ 主控' })
const worker = sess({ sessionId: OTHER, hostSessionId: WORKER_HOST, git: ALPHA_GIT, parentId: MASTER_HOST, turnEndedAt: T0 - 20 * MIN, lastActivityAt: T0 - 20 * MIN, lastTurnReason: 'answer', title: '补测修复' })
const stuckOf = (sessions: AutoSession[], status?: HelmStatus, rules: ProjectRule[] = []) => findStuck({ sessions, status, rules, home: HOME, now: T0 })

test('stuck: a worker stopped over 10 minutes with its master idle since is found, once, with the master and the times', () => {
  const found = stuckOf([master, worker])
  expect(found).toEqual([
    { workerId: WORKER_HOST, workerTitle: '补测修复', masterId: MASTER_HOST, projectKey: 'git:/work/alpha/.git', workerStoppedAt: T0 - 20 * MIN, masterLastActivityAt: T0 - 30 * MIN, masterBeacon: 'fresh' },
  ])
  // at 10 minutes exactly, not yet
  expect(stuckOf([master, { ...worker, turnEndedAt: T0 - 10 * MIN }])).toEqual([])
  // the master acted after the worker stopped
  expect(stuckOf([{ ...master, lastActivityAt: T0 - 5 * MIN }, worker])).toEqual([])
  // the master is running a turn
  expect(stuckOf([{ ...master, state: 'running' }, worker])).toEqual([])
})

test('stuck: not judged when the person stopped it, the worker is stale, dormant, or running, or no master is found', () => {
  expect(stuckOf([master, { ...worker, lastTurnReason: 'aborted' }])).toEqual([])
  expect(stuckOf([master, { ...worker, liveness: 'stale' }])).toEqual([])
  expect(stuckOf([master, { ...worker, liveness: 'dormant' }])).toEqual([])
  expect(stuckOf([master, { ...worker, state: 'running' }])).toEqual([])
  expect(stuckOf([master, { ...worker, parentId: undefined }])).toEqual([])
  // a child with no known parent is listed but never checked
  expect(stuckOf([master, { ...worker, parentId: undefined, isChild: true }])).toEqual([])
  // a master that is not among the beacons
  expect(stuckOf([worker])).toEqual([])
})

test('stuck: an ended, dead or archived session is judged neither as a worker nor as a master', () => {
  expect(stuckOf([master, worker])).toHaveLength(1)
  // as a worker
  expect(stuckOf([master, { ...worker, state: 'ended', liveness: 'dead' }])).toEqual([])
  expect(stuckOf([master, { ...worker, isArchived: true }])).toEqual([])
  // as a master
  expect(stuckOf([{ ...master, state: 'ended', liveness: 'dead' }, worker])).toEqual([])
  expect(stuckOf([{ ...master, liveness: 'dead' }, worker])).toEqual([])
  expect(stuckOf([{ ...master, isArchived: true }, worker])).toEqual([])
  expect(stuckOf([{ ...master, liveness: 'stale', isAlive: true, isArchived: true }, worker])).toEqual([])
})

test('stuck: a dormant master is judged by its record\'s lastActivityAt; with none, not at all; a dead one never', () => {
  const dormant = { ...master, liveness: 'dormant' as const, lastActivityAt: T0 - 60 * MIN }
  expect(stuckOf([{ ...dormant, recordActivityAt: T0 - 25 * MIN }, worker])[0]).toMatchObject({ masterBeacon: 'dormant', masterLastActivityAt: T0 - 25 * MIN })
  expect(stuckOf([{ ...dormant, recordActivityAt: T0 - 15 * MIN }, worker])).toEqual([])
  expect(stuckOf([dormant, worker])).toEqual([])
  expect(stuckOf([{ ...master, liveness: 'dead' }, worker])).toEqual([])
})

test('stuck: a stale master with its pid file: busy is not judged, idle is judged by the latest time it left', () => {
  const stale = { ...master, liveness: 'stale' as const }
  expect(stuckOf([{ ...stale, isAlive: false }, worker])).toEqual([])
  expect(stuckOf([{ ...stale, isAlive: true, pidStatus: 'busy' }, worker])).toEqual([])
  expect(stuckOf([{ ...stale, isAlive: true, pidStatus: 'idle', pidUpdatedAt: T0 - 22 * MIN }, worker])[0]).toMatchObject({ masterBeacon: 'stale-alive', masterLastActivityAt: T0 - 22 * MIN })
  expect(stuckOf([{ ...stale, isAlive: true, pidStatus: 'idle', pidUpdatedAt: T0 - 18 * MIN }, worker])).toEqual([])
})

test('stuck: helm.json\'s master and projects.json\'s master count; a worker helm.json already marks is left to helm.json', () => {
  const orphan = { ...worker, parentId: undefined }
  const status = { ...STATUS, projects: [{ ...STATUS.projects[0]!, sessions: [{ sessionId: WORKER_HOST, title: '补测修复', role: 'worker' as const, status: 'stopped' as const, isStuck: false, masterSessionId: MASTER_HOST }] }] }
  expect(stuckOf([master, orphan], status)).toHaveLength(1)
  expect(stuckOf([master, orphan], undefined, [{ master: MASTER_HOST, match: [{ cwd: '/work/alpha' }] }])).toHaveLength(1)
  const marked = { ...status, projects: [{ ...status.projects[0]!, sessions: [{ ...status.projects[0]!.sessions[0]!, isStuck: true }] }] }
  expect(stuckOf([master, orphan], marked)).toEqual([])
})

// Seeds a master idle for 30 minutes and its worker stopped 20 minutes ago.
const stuckSeed = (extra: Record<string, unknown> = {}) => {
  const seed: Record<string, unknown> = { ...extra }
  put(seed, beacon({ sessionId: ENGINE, hostSessionId: MASTER_HOST, git: ALPHA_GIT, turnStartedAt: iso(T0 - 32 * MIN), turnEndedAt: iso(T0 - 30 * MIN), startedAt: iso(T0 - 60 * MIN) }))
  put(seed, beacon({ sessionId: OTHER, hostSessionId: WORKER_HOST, isChild: true, git: ALPHA_GIT, turnStartedAt: iso(T0 - 25 * MIN), turnEndedAt: iso(T0 - 20 * MIN), lastTurnReason: 'answer', startedAt: iso(T0 - 40 * MIN) }))
  record(seed, MASTER_HOST, { cliSessionId: ENGINE, title: '★ Alpha 主控' })
  record(seed, WORKER_HOST, { cliSessionId: OTHER, title: '补测修复', spawnedFrom: { sessionId: MASTER_HOST } })

  return seed
}

test('the pane shows one 可能卡住 under 等你处理, from Helm Pane 检测, with a link to the master', { options: OPTS }, async ($, on) => {
  engine(on, stuckSeed(), { env: { CLAUDE_CODE_HOST_SESSION_ID: MASTER_HOST } })
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const all = await texts(ui)
  expect(all).toContain('等你处理 · 1')
  expect(all).toContain('补测修复 可能卡住')
  expect(all).toContain('Helm Pane 检测')
  expect(all).toContain(`https://helm.invalid/session/${MASTER_HOST}`)
  expect(all).toContain(pillText('可能卡住'))
  expect(all.split('补测修复 可能卡住').length - 1).toBe(1)
  await ui.unmount()
})

test('overlay: a worker helm.json already marks stuck shows one entry, not two', { options: { ...OPTS, statusRoot: ROOT } }, async ($, on) => {
  const status = {
    ...STATUS_FILE,
    attention: [{ id: 'helm-stuck', type: 'possibly-stuck', projectId: 'alpha', title: '补测修复 可能卡住', target: { type: 'session', sessionId: MASTER_HOST }, createdAt: '2026-03-05T08:45:00Z' }],
    projects: [
      {
        ...STATUS_FILE.projects[0]!,
        sessions: [
          STATUS_FILE.projects[0]!.sessions[0]!,
          { ...STATUS_FILE.projects[0]!.sessions[1]!, status: 'stopped', stuck: { detectedAt: '2026-03-05T08:45:00Z', workerStoppedAt: '2026-03-05T08:40:00Z', masterLastActivityAt: '2026-03-05T08:30:00Z', nudged: false, escalated: false } },
        ],
      },
    ],
  }
  engine(on, stuckSeed({ [`${ROOT}/helm.json`]: status }), { env: { CLAUDE_CODE_HOST_SESSION_ID: MASTER_HOST } })
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const all = await texts(ui)
  expect(all).toContain('等你处理 · 1')
  expect(all).not.toContain('Helm Pane 检测')
  await ui.unmount()
})

// ---- 7. the master's own injection ----

const submits = (on: any) => {
  const seen: { text: string; context?: readonly string[]; origin?: unknown }[] = []
  on('prompt.submit', (_: unknown, e: { text: string; context?: readonly string[]; origin?: unknown }) => {
    seen.push({ text: e.text, context: e.context, origin: e.origin })

    return { text: e.text, context: e.context }
  })

  return seen
}
const typed = (text: string) => ({ text, wait: false, origin: { kind: 'composer' as const } })

test('the verified project master gets exactly one stuck line on its next submission, with no status folder', { options: OPTS }, async ($, on) => {
  const d = engine(on, stuckSeed(), { env: { CLAUDE_CODE_HOST_SESSION_ID: MASTER_HOST } })
  const seen = submits(on)
  await start($)
  await $.prompt.submit(typed('随便一句'))
  expect(seen).toHaveLength(1)
  expect(seen[0]!.context).toEqual(['Helm Pane：worker 补测修复 已停 20 分钟，你之后还没有动作。'])
  // nothing was sent to anyone, and nothing about it was written
  expect(d.writes.some(w => w.path.includes('/stuck/'))).toBe(false)
  expect(d.runs.some(r => r[0] === 'mkdir')).toBe(false)
  await settle()
})

test('the injection skips a -p child that inherited the master\'s HOST id', { options: OPTS }, async ($, on) => {
  engine(on, stuckSeed(), { env: { CLAUDE_CODE_HOST_SESSION_ID: MASTER_HOST }, sessionId: () => '00000000-0000-4000-8000-0000000000e9' })
  const seen = submits(on)
  await start($)
  await $.prompt.submit(typed('继续'))
  expect(seen[0]!.context ?? []).toEqual([])
  await settle()
})

test('the injection skips the worker itself', { options: OPTS }, async ($, on) => {
  engine(on, stuckSeed(), { env: { CLAUDE_CODE_HOST_SESSION_ID: WORKER_HOST }, sessionId: () => OTHER })
  const seen = submits(on)
  await start($)
  await $.prompt.submit(typed('继续'))
  expect(seen[0]!.context ?? []).toEqual([])
  await settle()
})

// ---- no stale or wrong stuck lines ----
const SLOW = { ...OPTS, refreshSeconds: 600 }
const workerBeacon = (over: Partial<Beacon>) =>
  JSON.stringify(beacon({ sessionId: OTHER, hostSessionId: WORKER_HOST, isChild: true, git: ALPHA_GIT, turnStartedAt: iso(T0 - 25 * MIN), turnEndedAt: iso(T0 - 20 * MIN), lastTurnReason: 'answer', startedAt: iso(T0 - 40 * MIN), ...over }))

test('a stuck entry of the old snapshot is not attached once the worker runs again', { options: SLOW }, async ($, on) => {
  const d = engine(on, stuckSeed(), { env: { CLAUDE_CODE_HOST_SESSION_ID: MASTER_HOST } })
  const seen = submits(on)
  await start($)
  await d.clock.advance(10_000)
  // the worker started a new turn after the last refresh
  d.files.set(`${BEACONS}/b-${OTHER}.json`, workerBeacon({ state: 'running', turnStartedAt: iso(d.clock.now() - 2_000), heartbeatAt: iso(d.clock.now()) }))
  await $.prompt.submit(typed('随便一句'))
  expect(seen[0]!.context ?? []).toEqual([])
  await settle()
})

test('the stuck minutes are counted from the beacons read at submission, not the old snapshot', { options: SLOW }, async ($, on) => {
  const d = engine(on, stuckSeed(), { env: { CLAUDE_CODE_HOST_SESSION_ID: MASTER_HOST } })
  const seen = submits(on)
  await start($)
  await d.clock.advance(7 * MIN)
  // since the snapshot, the worker ran one more turn, which ended at T0 − 12 min
  d.files.set(`${BEACONS}/b-${OTHER}.json`, workerBeacon({ turnStartedAt: iso(T0 - 15 * MIN), turnEndedAt: iso(T0 - 12 * MIN), heartbeatAt: iso(d.clock.now()) }))
  await $.prompt.submit(typed('随便一句'))
  // 19 minutes (T0 + 7 − (T0 − 12)), not the old snapshot's 27
  expect(seen[0]!.context).toEqual(['Helm Pane：worker 补测修复 已停 19 分钟，你之后还没有动作。'])
  await settle()
})

test('stuck: a master that answered the worker mid-turn is not judged', () => {
  // W started at −25, messaged M; M ran −24…−23 and went idle; W ended at −20
  const w = { ...worker, turnStartedAt: T0 - 25 * MIN }
  const answered = { ...master, turnStartedAt: T0 - 24 * MIN, turnEndedAt: T0 - 23 * MIN, lastActivityAt: T0 - 23 * MIN }
  expect(stuckOf([answered, w])).toEqual([])
  // M's last turn began before W's: judged as before
  const before = { ...master, turnStartedAt: T0 - 32 * MIN, turnEndedAt: T0 - 30 * MIN }
  expect(stuckOf([before, w])).toHaveLength(1)
  // no turn start known on either side: judged as before
  expect(stuckOf([master, worker])).toHaveLength(1)
})

test('stuck: a session that others were spawned from is a coordinator, never judged as a worker', () => {
  // the coordinating master G spawned the project master PM, which spawned a worker of its own
  const g = sess({ sessionId: 'g', hostSessionId: 'local_g', cwd: HOME, lastActivityAt: T0 - 60 * MIN })
  const pm = { ...worker, parentId: 'local_g', title: '★ Alpha 主控' }
  const own = sess({ sessionId: 'pw', hostSessionId: 'local_pw', git: ALPHA_GIT, parentId: WORKER_HOST, state: 'running', title: '手下' })
  expect(stuckOf([g, pm, own])).toEqual([])
  // judged by spawning alone, not by the title: the same PM without a child is a worker
  expect(stuckOf([g, pm]).map(x => x.workerId)).toEqual([WORKER_HOST])
  expect(stuckOf([g, { ...pm, title: '补测修复' }, own])).toEqual([])
})

test('stuckContext names only this master\'s workers and keeps helm.json\'s line for a worker both mark', () => {
  const auto = [
    { workerId: WORKER_HOST, workerTitle: '补测修复', masterId: MASTER_HOST, projectKey: 'k', workerStoppedAt: T0 - 20 * MIN, masterLastActivityAt: T0 - 30 * MIN, masterBeacon: 'fresh' as const },
    { workerId: 'local_x', workerTitle: '别人的', masterId: 'local_other', projectKey: 'k', workerStoppedAt: T0 - 20 * MIN, masterLastActivityAt: T0 - 30 * MIN, masterBeacon: 'fresh' as const },
  ]
  expect(stuckContext(undefined, MASTER_HOST, T0, auto)).toBe('Helm Pane：worker 补测修复 已停 20 分钟，你之后还没有动作。')
  const status = { ...STATUS, projects: [{ ...STATUS.projects[0]!, sessions: [{ sessionId: WORKER_HOST, title: '补测修复（主控）', role: 'worker' as const, status: 'stopped' as const, isStuck: true, masterSessionId: MASTER_HOST, stuckSince: iso(T0 - 40 * MIN) }] }] }
  expect(stuckContext(status, MASTER_HOST, T0, auto)).toBe('Helm Pane：worker 补测修复（主控） 已停 40 分钟，你之后还没有动作。')
  expect(stuckContext(undefined, 'local_nobody', T0, auto)).toBe(undefined)
})

test('Helm never submits a prompt of its own in auto mode: turns, heartbeats and submissions raise none', { options: OPTS }, async ($, on) => {
  engine(on, stuckSeed(), { env: { CLAUDE_CODE_HOST_SESSION_ID: MASTER_HOST } })
  const seen = submits(on)
  on('session.send', () => ({ isDelivered: true }))
  await start($)
  await $.prompt.submit(typed('一'))
  await turnStart($)
  await turnEnd($)
  await $.prompt.submit(typed('二'))
  expect(seen.map(s => s.text)).toEqual(['一', '二'])
  expect(seen.some(s => (s.origin as { kind?: string } | undefined)?.kind === 'plugin')).toBe(false)
  // the master's own turn after the worker stopped: no longer news
  expect(seen[1]!.context ?? []).toEqual([])
  await settle()
})

// ---- 8. the read whitelist ----

test('every path auto mode reads is on the whitelist: no .key, no .jsonl, the pid folder never listed', { options: OPTS }, async ($, on) => {
  const seed = stuckSeed()
  seed[`${HOME}/.claude/projects/-work-alpha/${ENGINE}.jsonl`] = SENTINEL
  seed[`${DATA}/secret.key`] = SENTINEL
  seed[`${HOME}/.claude/sessions/4242.json`] = { status: 'idle' }
  const d = engine(on, seed, { env: { CLAUDE_CODE_HOST_SESSION_ID: MASTER_HOST } })
  submits(on)
  await start($)
  await $.prompt.submit(typed('继续'))
  await turnStart($)
  await turnEnd($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.unmount()
  await settle()
  expect(d.touched.length).toBeGreaterThan(0)
  for (const p of d.touched) {
    expect(p.endsWith('.key')).toBe(false)
    expect(p.endsWith('.jsonl')).toBe(false)
  }
  expect(d.touched.some(p => p === `${HOME}/.claude/sessions`)).toBe(false)
  const ours = d.touched.filter(p => !p.endsWith(`/${SCHEMA_FILE}`) && !p.startsWith(`${HOME}/Library/Application Support/Claude/claude-code-sessions`))
  for (const p of ours) expect(isAutoReadable(p)).toBe(true)
  expect(isAutoReadable(`${HOME}/.claude/projects/x/y.jsonl`)).toBe(false)
  expect(isAutoReadable(`${DATA}/auto/beacons/b-x.key`)).toBe(false)
  expect(isAutoReadable(`${HOME}/.claude/sessions`)).toBe(false)
})

// ---- 9. heartbeat, commands ----

const run = (args: string) => ({ command: 'helm', args, origin: { kind: 'composer' as const }, presentation: { isFullscreen: false, columns: 80 } })

test('the heartbeat rewrites heartbeatAt every heartbeatSeconds, and nothing else', { options: { ...OPTS, heartbeatSeconds: 20 } }, async ($, on) => {
  const d = engine(on)
  await start($)
  const first = d.beaconOf()!
  expect(first.heartbeatSeconds).toBe(20)
  await d.clock.advance(20_000)
  await settle()
  const next = d.beaconOf()!
  expect(next.heartbeatAt).toBe(iso(T0 + 20_000))
  expect({ ...next, heartbeatAt: first.heartbeatAt }).toEqual(first)
})

// r32: the manifest bounds refreshSeconds to 10–600; both ends load (a stored
// value outside them is refused by the engine before the module loads)
for (const refreshSeconds of [10, 600])
  test(`refreshSeconds ${refreshSeconds} is inside the manifest's bounds and loads`, { options: { ...OPTS, refreshSeconds } }, async ($, on) => {
    const d = engine(on)
    await start($)
    expect(d.beaconOf()!.heartbeatSeconds).toBe(60)
  })

// r32: heartbeatSeconds stays as it was, 60 by default and at least 15
const { heartbeatSeconds: _hb, ...NO_HEARTBEAT } = OPTS
test('with heartbeatSeconds unset the beacon promises the manifest default of 60', { options: NO_HEARTBEAT }, async ($, on) => {
  const d = engine(on)
  await start($)
  expect(d.beaconOf()!.heartbeatSeconds).toBe(60)
})

test('a heartbeatSeconds under 15 is raised to 15', { options: { ...OPTS, heartbeatSeconds: 5 } }, async ($, on) => {
  const d = engine(on)
  await start($)
  expect(d.beaconOf()!.heartbeatSeconds).toBe(15)
})

test('/helm projects names the build and the auto mode count; /helm demo (debug) swaps in the samples and back', { options: { ...OPTS, debug: true } }, async ($, on) => {
  engine(on, stuckSeed(), { env: { CLAUDE_CODE_HOST_SESSION_ID: MASTER_HOST } })
  await start($)
  const reply = await $.command.run(run('projects'))
  expect(reply.text).toContain(`Helm Pane 构建：${HELM_BUILD}`)
  expect(reply.text).toContain('自动模式：开 · 会话 2 个（实时 2）· 可能卡住 1')
  expect((await $.command.run(run('demo'))).text).toContain('示例数据')
  let ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ key: 'ask' }))?.props?.placeholder).toBe('示例数据，不会送达')
  await ui.unmount()
  expect((await $.command.run(run('demo'))).text).toContain('实时')
  ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await texts(ui)).toContain('补测修复 可能卡住')
  await ui.unmount()
})

// `/helm demo` shows the shipped samples even with a statusRoot set, and
// lays no beacons over them; asking writes nothing to the configured folder.
const overlaySeed = () => {
  const seed: Record<string, unknown> = { [`${ROOT}/helm.json`]: STATUS_FILE }
  put(seed, beacon({ sessionId: ENGINE, hostSessionId: MASTER_HOST }))
  put(seed, beacon({ sessionId: OTHER, hostSessionId: WORKER_HOST, state: 'running', turnStartedAt: iso(T0 - 2 * MIN) }))
  put(seed, beacon({ sessionId: '00000000-0000-4000-8000-0000000000e3', cwd: '/work/gamma' }))
  record(seed, MASTER_HOST, { cliSessionId: ENGINE })
  record(seed, WORKER_HOST, { cliSessionId: OTHER })

  return seed
}

test('demo with statusRoot set: the samples alone, no beacons, nothing read from or written to statusRoot', { options: { ...OPTS, statusRoot: ROOT, debug: true } }, async ($, on) => {
  const d = engine(on, overlaySeed(), { env: { CLAUDE_CODE_HOST_SESSION_ID: MASTER_HOST } })
  await start($)
  const mark = d.touched.length
  expect((await $.command.run(run('demo'))).text).toContain('示例数据')
  await settle()
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const all = await texts(ui)
  expect(all).not.toContain('gamma')
  expect(all).not.toContain('未上报')
  expect(all).not.toContain('实时 · 3 个会话')
  expect(all).not.toContain('主控数据')
  expect((await ui.find({ key: 'ask' }))?.props?.placeholder).toBe('示例数据，不会送达')
  const since = d.touched.slice(mark)
  expect(since.filter(p => p.startsWith(`${ROOT}/`))).toEqual([])
  expect(since.filter(p => p.startsWith(`${BEACONS}`))).toEqual([])
  expect(since.some(p => p.endsWith('/fixtures/helm.json'))).toBe(true)
  const before = d.writes.length
  await ui.input({ key: 'ask', text: 'demo question' })
  await settle()
  expect(d.writes.slice(before).filter(w => !w.path.startsWith(`${BEACONS}/`))).toEqual([])
  expect(await texts(ui)).toContain('/helm demo')
  await ui.unmount()
})

test('demo off with statusRoot set: helm.json with the beacons laid over it, as before', { options: { ...OPTS, statusRoot: ROOT, debug: true } }, async ($, on) => {
  engine(on, overlaySeed(), { env: { CLAUDE_CODE_HOST_SESSION_ID: MASTER_HOST } })
  await start($)
  // on and off again: back to exactly the overlay
  expect((await $.command.run(run('demo'))).text).toContain('示例数据')
  expect((await $.command.run(run('demo'))).text).toContain('实时')
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const all = await texts(ui)
  expect(all).toContain('按标签筛选')
  expect(all).toContain('未上报')
  expect(all).toContain('gamma')
  expect(all).toContain('主控数据 · 更新于 10 分钟前 · 实时 · 3 个会话')
  expect((await ui.find({ key: 'ask' }))?.props?.placeholder).not.toBe('示例数据，不会送达')
  await ui.unmount()
})

// ---- a reload with no session.start or attach still reports ----

const beaconFiles = (d: { files: Map<string, string> }) => [...d.files.keys()].filter(k => k.startsWith(`${BEACONS}/b-`))
const DESKTOP = { env: { CLAUDE_CODE_HOST_SESSION_ID: MASTER_HOST }, surfaces: [] as string[] }

test('reload: a module loaded with no session.start and no attach writes its beacon at its first hook, and beats', { options: OPTS }, async ($, on) => {
  const seed: Record<string, unknown> = {}
  record(seed, MASTER_HOST, { cliSessionId: ENGINE })
  const d = engine(on, seed, DESKTOP)
  expect(d.beaconOf()).toBe(undefined)
  await $.turn.complete({ answer: `${SENTINEL} answer`, durationMs: 1000, isAborted: false, turnId: 't0', reason: 'answer', agentId: 'sub-1' })
  await settle()
  expect(d.beaconOf()).toMatchObject({ state: 'idle', hostSessionId: MASTER_HOST, heartbeatAt: iso(T0) })
  await d.clock.advance(MIN)
  await settle()
  expect(d.beaconOf()?.heartbeatAt).toBe(iso(T0 + MIN))
})

test('reload: the pane drawn first after a reload writes the beacon too', { options: OPTS }, async ($, on) => {
  const d = engine(on, {}, DESKTOP)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await settle()
  await ui.unmount()
  expect(d.beaconOf()?.state).toBe('idle')
})

test('reload: not interactive, no surface, but the desktop app has this engine\'s record: a beacon at start', { options: OPTS }, async ($, on) => {
  const seed: Record<string, unknown> = {}
  record(seed, MASTER_HOST, { cliSessionId: ENGINE })
  const d = engine(on, seed, DESKTOP)
  await start($, false)
  expect(d.beaconOf()).toMatchObject({ state: 'idle', hostSessionId: MASTER_HOST })
})

test('reload: not interactive and no record of this engine (`-p`, or a child under a desktop host): no beacon', { options: OPTS }, async ($, on) => {
  const seed: Record<string, unknown> = {}
  // the host's record names its own engine, not this child's
  record(seed, MASTER_HOST, { cliSessionId: OTHER })
  const d = engine(on, seed, DESKTOP)
  await start($, false)
  await turnStart($)
  await turnEnd($)
  expect(beaconFiles(d)).toEqual([])
})

test('reload: not interactive with no host id at all (`-p` from a terminal): no beacon', { options: OPTS }, async ($, on) => {
  const d = engine(on, {}, { surfaces: [] })
  await start($, false)
  await turnStart($)
  expect(beaconFiles(d)).toEqual([])
})

test('reload: start, attach and a pane draw all firing build one beacon, written once', { options: OPTS }, async ($, on) => {
  const seed: Record<string, unknown> = {}
  record(seed, MASTER_HOST, { cliSessionId: ENGINE })
  const d = engine(on, seed, DESKTOP)
  await start($, false)
  const first = d.writes.filter(w => w.path.includes('/beacons/')).length
  await $.session.attach({ surface: 'desktop', clientId: 'desktop:default' } as any)
  await settle()
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await settle()
  await ui.unmount()
  await $.session.start({ cwd: '/work/alpha', surface: null, isInteractive: false })
  await settle()
  expect(beaconFiles(d)).toEqual([`${BEACONS}/b-${ENGINE}.json`])
  expect(d.writes.filter(w => w.path.includes('/beacons/')).length).toBe(first)
  expect(d.beaconOf()?.startedAt).toBe(iso(T0))
})

test('reload: record times count only as milliseconds; seconds and ISO text are missing', () => {
  expect(pickRecord({ lastActivityAt: T0 })?.lastActivityAt).toBe(T0)
  expect(pickRecord({ lastActivityAt: Math.floor(T0 / 1000) })?.lastActivityAt).toBe(undefined)
  expect(pickRecord({ lastActivityAt: iso(T0) })?.lastActivityAt).toBe(undefined)
  expect(pickRecord({ lastActivityAt: -1 })?.lastActivityAt).toBe(undefined)
  expect(pickRecord({ spawnedFrom: { sessionId: MASTER_HOST } })?.parentId).toBe(MASTER_HOST)
  expect(pickRecord({ spawnedFrom: { sessionId: 'session_abc' } })?.parentId).toBe(undefined)
})

// ---- the desktop's spare folder, and projects.json's master ----

// As a real run found them: the app starts a session in its spare folder and
// moves it to the person's folder once it is used.
const SPARE = `${HOME}/Library/Application Support/Claude/claude-code-spare/spare-PoAxFV`
const REAL_GIT = { commonDir: '/work/alpha/.git', topLevel: '/work/alpha' }

test('spare folder: isSpareDir knows the app\'s spare folder and nothing else', () => {
  for (const [path, is] of [
    [SPARE, true],
    [`${HOME}/Library/Application Support/Claude/claude-code-spare`, true],
    ['/work/alpha', false],
    ['/work/claude-code-spare-notes', false],
    ['C:\\Users\\x\\AppData\\Claude\\claude-code-spare\\spare-1', true],
  ] as const)
    expect([path, isSpareDir(path)]).toEqual([path, is])
})

test('spare folder: a session started in the spare folder takes its real folder and git at the next beat', { options: OPTS }, async ($, on) => {
  let cwd = SPARE
  const d = engine(on, {}, { cwd: () => cwd, git: REAL_GIT })
  await $.session.start({ cwd: SPARE, surface: 'terminal', isInteractive: true })
  await settle()
  expect(d.beaconOf()?.cwd).toBe(SPARE)
  cwd = '/work/alpha'
  await d.clock.advance(MIN)
  await settle()
  expect(d.beaconOf()).toMatchObject({ cwd: '/work/alpha', git: REAL_GIT })
})

test('spare folder: still in the spare folder, the app\'s own record names the real one', { options: OPTS }, async ($, on) => {
  const seed: Record<string, unknown> = {}
  record(seed, MASTER_HOST, { cliSessionId: ENGINE, cwd: '/work/alpha' })
  const d = engine(on, seed, { cwd: () => SPARE, env: { CLAUDE_CODE_HOST_SESSION_ID: MASTER_HOST } })
  await $.session.start({ cwd: SPARE, surface: 'terminal', isInteractive: true })
  await settle()
  expect(d.beaconOf()?.cwd).toBe('/work/alpha')
})

test('spare folder: a reload in a new folder does not keep the old folder\'s git', { options: OPTS }, async ($, on) => {
  const seed: Record<string, unknown> = {}
  put(seed, beacon({ sessionId: ENGINE, cwd: SPARE }))
  const d = engine(on, seed, { git: REAL_GIT })
  await start($)
  expect(d.beaconOf()).toMatchObject({ cwd: '/work/alpha', git: REAL_GIT })
})

// The shapes a real run wrote (ids replaced): AM in alpha, AW spawned from
// AM or opened on its own, BW in beta with no git.
const AM = sess({ sessionId: ENGINE, hostSessionId: MASTER_HOST, cwd: '/work/alpha', git: REAL_GIT, title: 'Helm projects', lastActivityAt: T0 - 30 * MIN })
const AW = sess({ sessionId: OTHER, hostSessionId: WORKER_HOST, cwd: '/work/alpha', git: REAL_GIT, title: 'AW', turnEndedAt: T0 - 20 * MIN, lastActivityAt: T0 - 20 * MIN, lastTurnReason: 'answer' })
const BW = sess({ sessionId: 'beta-engine', hostSessionId: 'local_beta', cwd: '/work/beta', title: 'BW' })
const ALPHA_RULE: ProjectRule = { name: 'alpha', match: [{ cwd: '/work/alpha' }], master: MASTER_HOST }

for (const c of [
  { name: 'AW spawned from AM', sessions: [AM, { ...AW, parentId: MASTER_HOST }, BW], rules: [] as ProjectRule[], listed: ['AW'], stuck: 1 },
  { name: 'AW on its own, projects.json names AM', sessions: [AM, AW, BW], rules: [ALPHA_RULE], listed: ['AW'], stuck: 1 },
  { name: 'AW on its own, no rule: one project, no master, nothing checked', sessions: [AM, AW, BW], rules: [] as ProjectRule[], listed: ['Helm projects', 'AW'], stuck: 0 },
  { name: 'AM still in the spare folder (an older beacon)', sessions: [{ ...AM, cwd: SPARE, git: undefined }, { ...AW, parentId: MASTER_HOST }, BW], rules: [] as ProjectRule[], listed: ['AW'], stuck: 1, isApart: true },
])
  test(`spare folder table: ${c.name}`, () => {
    const g = groupSessions({ sessions: c.sessions, rules: c.rules, home: HOME })
    const [am, aw, bw] = c.sessions
    expect(g.keyOf.get(bw!)).not.toBe(g.keyOf.get(aw!))
    expect(g.keyOf.get(am!) === g.keyOf.get(aw!)).toBe(!c.isApart)
    const shown = buildShown({ sessions: c.sessions, rules: c.rules, home: HOME, now: T0 })
    const alpha = shown.status.projects.find(p => p.sessions.some(s => s.sessionId === WORKER_HOST))!
    const workers = alpha.sessions.filter(s => s.role !== 'project-master').map(s => s.title)
    if (!c.isApart) expect(workers).toEqual(c.listed)
    expect(shown.stuck.length).toBe(c.stuck)
    if (c.stuck) expect(masterIdOf(aw!, undefined, c.rules, HOME)).toBe(MASTER_HOST)
  })

// ---- home on Windows, the config folder, no desktop app on Linux ----
// The test disk resolves `C:/…` against the plugin folder, so the disk tests
// spell the Windows home without its drive; homeDir's own test keeps it.
const WIN_HOME = '\\Users\\wintest'
const WIN_ENV = { HOME: undefined, USERPROFILE: WIN_HOME, APPDATA: `${WIN_HOME}\\AppData\\Roaming` }
const WIN_RECORDS = '/Users/wintest/AppData/Roaming/Claude/claude-code-sessions/acct-0/org-0'
const STALE_HOST = 'local_00000000-0000-4000-8000-0000000000b2'
const STALE_ENGINE = '00000000-0000-4000-8000-0000000001b2'
const staleSeed = (pidFile: string, recordsDir = RECORDS) => {
  const seed: Record<string, unknown> = {}
  put(seed, beacon({ sessionId: STALE_ENGINE, hostSessionId: STALE_HOST, pid: 502, heartbeatAt: iso(T0 - 5 * MIN), turnEndedAt: iso(T0 - 6 * MIN) }))
  seed[pidFile] = { status: 'idle', updatedAt: T0 - 5 * MIN }
  seed[`${recordsDir}/${STALE_HOST}.json`] = { sessionId: STALE_HOST, cliSessionId: STALE_ENGINE, title: '慢慢跑的', lastTurnReport: SENTINEL }

  return seed
}

// home.ts's helpers take only $.env, $.process.hookEnv and $.plugin.name.
const fake$ = (env: Record<string, string | undefined>, hookEnv: () => Record<string, string> = () => ({})) =>
  ({ env: { get: async (name: string) => env[name] }, process: { hookEnv: async () => hookEnv() }, plugin: { name: 'helm', root: '/plugin' } }) as any

test('homeDir falls back to USERPROFILE with `/` separators; configDir prefers CLAUDE_CONFIG_DIR', async () => {
  const env: Record<string, string | undefined> = { HOME: undefined, USERPROFILE: 'C:\\Users\\test' }
  const $ = fake$(env)
  expect(await homeDir($)).toBe('C:/Users/test')
  expect(await configDir($)).toBe('C:/Users/test/.claude')
  env.HOME = '/home/test/'
  expect(await homeDir($)).toBe('/home/test')
  env.CLAUDE_CONFIG_DIR = 'D:\\cfg\\claude\\'
  expect(await configDir($)).toBe('D:/cfg/claude')
  env.HOME = undefined
  env.USERPROFILE = undefined
  env.CLAUDE_CONFIG_DIR = undefined
  expect(await homeDir($)).toBe('')
})

test('on Windows with USERPROFILE alone, the pid file and the desktop records are found', { options: OPTS }, async ($, on) => {
  const pidFile = '/Users/wintest/.claude/sessions/502.json'
  const d = engine(on, staleSeed(pidFile, WIN_RECORDS), { env: WIN_ENV })
  await start($)
  expect(d.touched).toContain(pidFile)
  expect(d.touched).toContain(`${WIN_RECORDS}/${STALE_HOST}.json`)
  expect(d.touched.some(p => p.includes('\\'))).toBe(false)
  expect(d.touched.some(p => p.startsWith('/.claude') || p.startsWith('undefined'))).toBe(false)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const all = await texts(ui)
  expect(all).toContain('慢慢跑的')
  expect(all).toContain('5 分钟无心跳')
  expect(all).not.toContain('读不到桌面会话记录')
  await ui.unmount()
})

test('CLAUDE_CONFIG_DIR wins over home for the pid file', { options: OPTS }, async ($, on) => {
  const pidFile = '/cfg/claude/sessions/502.json'
  const d = engine(on, staleSeed(pidFile), { env: { CLAUDE_CONFIG_DIR: '/cfg/claude/' } })
  await start($)
  expect(d.touched).toContain(pidFile)
  expect(d.touched).not.toContain(`${HOME}/.claude/sessions/502.json`)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await texts(ui)).toContain('5 分钟无心跳')
  await ui.unmount()
})

test('on Linux with no desktop records, nothing errs and no records note shows', { options: OPTS }, async ($, on) => {
  const seed: Record<string, unknown> = {}
  put(seed, beacon({ sessionId: OTHER, cwd: '/work/beta', heartbeatAt: iso(T0) }))
  const d = engine(on, seed)
  await start($)
  expect(d.touched.some(p => p.includes('claude-code-sessions/'))).toBe(false)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const all = await texts(ui)
  expect(all).not.toContain('读不到桌面会话记录')
  expect(all).toContain('实时 · 2 个会话')
  await ui.unmount()
})

test('the plugin id comes from the data folder; with none, the hint names the menu', async () => {
  let data: string | undefined = DATA
  const $ = fake$({}, (): Record<string, string> => (data === undefined ? {} : { CLAUDE_PLUGIN_DATA: data }))
  expect(await pluginId($)).toBe('helm@example-mods')
  data = 'C:\\Users\\test\\.claude\\plugins\\data\\helm-other-market\\'
  expect(await pluginId($)).toBe('helm@other-market')
  data = '/somewhere/not-ours'
  expect(await pluginId($)).toBeUndefined()
  data = undefined
  expect(await pluginId($)).toBeUndefined()
  expect(configureHint(undefined)).toBe('在 /plugin 菜单里给 Helm Pane 设置 statusRoot。')
  expect(configureHint('helm@example-mods')).toContain('claude plugin configure helm@example-mods')
})

// ── auto mode in English ──────────────────────────────────────

const EN_OPTS = { ...OPTS, language: 'en' }
const enPill = (label: string) => [...label.replace(/ /g, ' ')].join('⁠')

test('language en: auto mode\'s stuck entry, its corner note and the empty state are in English', { options: EN_OPTS }, async ($, on) => {
  engine(on, stuckSeed(), { env: { CLAUDE_CODE_HOST_SESSION_ID: MASTER_HOST } })
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const all = await texts(ui)
  expect(all).toContain('Needs you · 1')
  // the session's own title (from the desktop record) stays as the user named it
  expect(all).toContain('补测修复 may be stuck')
  expect(all).toContain('Detected by Helm Pane')
  expect(all).toContain(enPill('maybe stuck'))
  expect(all).toContain('Live · 2 sessions')
  expect(all).not.toContain('可能卡住')
  expect(all).not.toContain('实时')
  expect(overflowRisks((await ui.drawn()) as Node)).toEqual([])
  await ui.unmount()
  setLang('zh')
})

test('language en: with no data folder, the corner note and the empty state are in English', { options: EN_OPTS }, async ($, on) => {
  engine(on, {}, { noDataDir: true })
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const all = await texts(ui)
  expect(all).toContain('Auto mode unavailable: no data folder')
  expect(all).toContain('No sessions reporting yet. Sessions already open show up after /reload-plugins')
  expect(await ui.find({ key: 'ask' })).toBe(undefined)
  expect(all).toContain("No status folder set, so you can't ask the master yet.")
  await ui.unmount()
  setLang('zh')
})

test('language en: the stuck line a verified project master gets is in English', { options: EN_OPTS }, async ($, on) => {
  engine(on, stuckSeed(), { env: { CLAUDE_CODE_HOST_SESSION_ID: MASTER_HOST } })
  const seen = submits(on)
  await start($)
  await $.prompt.submit(typed('随便一句'))
  expect(seen[0]!.context).toEqual(['Helm Pane: worker 补测修复 stopped 20 min ago and you have not acted since.'])
  await settle()
  setLang('zh')
})

// ── Windows: the packaged app's records, one spelling per path ─

const LOCALAPPDATA = '\\Users\\wintest\\AppData\\Local'
const PKG_ENV = { ...WIN_ENV, LOCALAPPDATA }
const CLAUDE_DATA = '/Users/wintest/AppData/Local/Claude-Data'
const PKG = 'Claude_0example0hash'
const pkgRecords = (family = PKG) => `${CLAUDE_DATA}/${family}/claude-code-sessions/acct-0/org-0`
// stuckSeed's two sessions, their records (if any) where `dir` says
const winSeed = (dir?: string) => {
  const seed: Record<string, unknown> = {}
  put(seed, beacon({ sessionId: ENGINE, hostSessionId: MASTER_HOST, cwd: 'C:\\dev\\Example', turnStartedAt: iso(T0 - 32 * MIN), turnEndedAt: iso(T0 - 30 * MIN) }))
  put(seed, beacon({ sessionId: OTHER, hostSessionId: WORKER_HOST, isChild: true, cwd: 'c:/dev/example/', turnStartedAt: iso(T0 - 25 * MIN), turnEndedAt: iso(T0 - 20 * MIN), lastTurnReason: 'answer' }))
  if (dir) {
    seed[`${dir}/${MASTER_HOST}.json`] = { cliSessionId: ENGINE, title: 'Example master' }
    seed[`${dir}/${WORKER_HOST}.json`] = { cliSessionId: OTHER, title: 'Example child', spawnedFrom: { sessionId: MASTER_HOST }, lastTurnReport: SENTINEL }
  }

  return seed
}
const winEngine = (on: any, seed: Record<string, unknown>) =>
  engine(on, seed, { env: { ...PKG_ENV, CLAUDE_CODE_HOST_SESSION_ID: MASTER_HOST }, cwd: () => 'C:\\dev\\Example' })

test('Windows packaged app: titles and the parent come from %LOCALAPPDATA%\\Claude-Data, and the child reaches the stuck check', { options: { ...OPTS, debug: true } }, async ($, on) => {
  const seed = winSeed(pkgRecords())
  // another session's record in the same folder is never opened, nor a folder that is not Claude's listed
  seed[`${pkgRecords()}/local_00000000-0000-4000-8000-00000000ffff.json`] = SENTINEL
  seed[`${CLAUDE_DATA}/Other_0example0hash/claude-code-sessions/acct-0/org-0/${WORKER_HOST}.json`] = { cliSessionId: OTHER, title: 'WRONG' }
  const d = winEngine(on, seed)
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const all = await texts(ui)
  expect(all).toContain('● Example\n1 个在等')
  expect(all).toContain('Example child 可能卡住')
  expect(all).toContain(`https://helm.invalid/session/${MASTER_HOST}`)
  expect(all).not.toContain('WRONG')
  expect(all).not.toContain('Example master')
  expect(d.touched.some(p => p.includes('ffff'))).toBe(false)
  expect(d.touched.some(p => p.includes('/Other_'))).toBe(false)
  expect(d.touched.some(p => p.includes('\\'))).toBe(false)
  const { text } = (await $.command.run({ command: 'helm', args: 'projects' } as any)) as any
  expect(text).not.toContain('桌面记录不可用')
  await ui.unmount()
})

for (const isDebug of [true, false])
  test(`Windows with no readable record: rows show the short folder name and the id; the missing parents show in /helm projects only with debug (${isDebug})`, { options: { ...OPTS, debug: isDebug } }, async ($, on) => {
    winEngine(on, winSeed())
    await start($)
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
    const all = await texts(ui)
    expect(all).toContain('● Example\n2 个在等')
    expect(all).toContain('● Example · 00aa01')
    expect(all).not.toMatch(/dev[\\/]/)
    expect(all).not.toContain('可能卡住')
    expect(all).not.toContain('桌面记录')
    const { text } = (await $.command.run({ command: 'helm', args: 'projects' } as any)) as any
    expect(text.includes('桌面记录不可用，父会话关系缺失：2 个会话')).toBe(isDebug)
    await ui.unmount()
  })

// recordReader's whole world: an env, and a disk of files.
const reader$ = (env: Record<string, string | undefined>, files: Record<string, unknown>) => {
  const reads: string[] = []
  const under = (p: string) => Object.keys(files).filter(k => k.startsWith(`${p}/`))
  const $ = {
    env: { get: async (n: string) => env[n] },
    fs: {
      exists: async (p: string) => p in files || under(p).length > 0,
      read: async (p: string) => (reads.push(p), JSON.stringify(files[p])),
      list: async (p: string) => [...new Set(under(p).map(k => k.slice(p.length + 1).split('/')[0]!))].map(name => ({ name, kind: 'dir' })),
    },
  } as any

  return { $, reads }
}

test('records order: macOS, APPDATA, then the packaged folders; a record an earlier folder lacks is found in a later one', async () => {
  const env = { HOME: 'C:\\Users\\wintest', APPDATA: 'c:\\Users\\wintest\\AppData\\Roaming\\', LOCALAPPDATA: 'C:\\Users\\wintest\\AppData\\Local' }
  const mac = `C:/Users/wintest/Library/Application Support/Claude/claude-code-sessions/a/o/${WORKER_HOST}.json`
  const roaming = `C:/Users/wintest/AppData/Roaming/Claude/claude-code-sessions/a/o`
  const packaged = (f: string) => `C:/Users/wintest/AppData/Local/Claude-Data/${f}/claude-code-sessions/a/o/${WORKER_HOST}.json`
  const files: Record<string, unknown> = {
    [mac]: { title: 'mac' },
    [`${roaming}/${WORKER_HOST}.json`]: { title: 'roaming' },
    [`${roaming}/${MASTER_HOST}.json`]: { title: 'left over' },
    [packaged('Claude.Beta')]: { title: 'odd name' },
    [packaged('Claude_abcdefghijklm')]: { title: 'family' },
    [packaged('Zed_abcdefghijklm')]: { title: 'not ours' },
  }
  for (const [want, path] of [
    ['mac', mac],
    ['roaming', `${roaming}/${WORKER_HOST}.json`],
    ['family', packaged('Claude_abcdefghijklm')],
    ['odd name', packaged('Claude.Beta')],
  ] as const) {
    const { $, reads } = reader$(env, files)
    expect((await recordReader($).get(WORKER_HOST))?.title).toBe(want)
    expect(reads).toEqual([path])
    delete files[path]
  }
  const { $, reads } = reader$(env, files)
  expect(await recordReader($).get(WORKER_HOST)).toBe(undefined)
  expect(reads).toEqual([])
})

test('isDesktopRecord takes the packaged location and nothing looser', () => {
  const base = 'C:\\Users\\wintest\\AppData\\Local\\Claude-Data\\Claude_0example0hash'
  expect(isDesktopRecord(`${base}\\claude-code-sessions\\a\\o\\local_1.json`)).toBe(true)
  expect(isAutoReadable(`${base}\\claude-code-sessions\\a\\o\\local_1.json`)).toBe(true)
  expect(isDesktopRecord(`${CLAUDE_DATA}/AnthropicPBC.Claude_x/claude-code-sessions/a/o/local_1.json`)).toBe(true)
  for (const bad of [
    `${base}\\claude-code-sessions\\a\\local_1.json`,
    `${base}\\claude-code-sessions\\a\\o\\x\\local_1.json`,
    `${base}\\claude-code-sessions\\..\\o\\local_1.json`,
    `${base}\\claude-code-sessions\\a\\o\\other_1.json`,
    `${base}\\claude-code-sessions\\a\\o\\local_1.jsonl`,
    `${base}\\config\\a\\o\\local_1.json`,
    `${CLAUDE_DATA}/Other_x/claude-code-sessions/a/o/local_1.json`,
    `${CLAUDE_DATA}/claude-code-sessions/a/o/local_1.json`,
    `/x/Elsewhere/Claude_x/claude-code-sessions/a/o/local_1.json`,
  ])
    expect(isDesktopRecord(bad)).toBe(false)
})

test('paths: Windows spellings of one folder are one; macOS and Linux keep case and backslashes', () => {
  for (const p of ['C:\\dev\\App', 'c:/dev/App/', 'C:\\dev/App\\\\']) expect(normPath(p)).toBe('C:/dev/App')
  for (const p of ['C:', 'c:\\', 'C:/']) expect(normPath(p)).toBe('C:/')
  expect(normPath('\\\\srv\\share\\x\\')).toBe('//srv/share/x')
  expect(normPath('/work/App/')).toBe('/work/App')
  expect(normPath('/')).toBe('/')
  expect(normPath('/work/a\\b')).toBe('/work/a\\b')
  expect(pathKey('C:\\Dev\\App')).toBe(pathKey('c:/dev/app/'))
  expect(pathKey('/Work')).not.toBe(pathKey('/work'))

  for (const p of ['C:/dev/Example/child', 'C:\\dev\\Example\\child', 'c:\\DEV\\example\\child\\', 'c:/dev/Example'])
    for (const dir of ['C:/dev/Example', 'c:\\dev\\example\\', 'C:\\']) expect(isUnder(p, dir)).toBe(true)
  expect(isUnder('C:\\dev\\Example2', 'C:/dev/Example')).toBe(false)
  expect(isUnder('D:\\dev\\Example', 'C:\\')).toBe(false)
  expect(isUnder('/work/alpha/x', '/work/alpha/')).toBe(true)
  expect(isUnder('/work/Alpha/x', '/work/alpha')).toBe(false)

  for (const p of ['C:\\dev\\Example\\child', 'c:/dev/Example/child/']) {
    expect(baseName(p)).toBe('child')
    expect(dirName(p)).toBe('C:/dev/Example')
  }
  expect(dirName('C:\\dev')).toBe('C:/')
  expect(dirName('C:\\')).toBe('C:/')
  expect(dirName('/work')).toBe('/')
  expect(baseName('/work/alpha/')).toBe('alpha')
  for (const p of ['~/dev', '~\\dev', '~\\dev\\']) expect(expandHome(p, 'C:/Users/me')).toBe('C:/Users/me/dev')
  expect(expandHome('~', '/home/me')).toBe('/home/me')
})

test('home and the status folder on Windows: Git Bash\'s HOME, `~\\`, a trailing backslash', async () => {
  const $ = fake$({ HOME: '/c/Users/me', USERPROFILE: 'c:\\Users\\me' })
  expect(await homeDir($)).toBe('C:/Users/me')
  expect(await statusRoot($, '~\\helm\\')).toBe('C:/Users/me/helm')
  expect(await statusRoot($, '~/helm')).toBe('C:/Users/me/helm')
  expect(await statusRoot($, 'd:\\helm\\')).toBe('D:/helm')
  expect(await homeDir(fake$({ HOME: '/home/me', USERPROFILE: 'C:\\Users\\me' }))).toBe('/home/me')
})

test('grouping on Windows: one folder spelt three ways is one project, matched by one rule; on macOS case still parts two', () => {
  const at = (cwd: string, i: number) => sess({ sessionId: `s${i}-abcdef`, cwd })
  const win = ['C:\\dev\\Example', 'c:/dev/example', 'C:/dev/Example/'].map(at)
  const out = buildShown({ sessions: win, rules: [], home: 'C:/Users/me', now: T0 }).status.projects
  expect(out.map(p => p.name)).toEqual(['Example'])
  expect(out[0]!.sessions).toHaveLength(3)
  const named = buildShown({ sessions: win, rules: [{ match: [{ cwd: 'c:\\DEV' }], name: 'Dev' }], home: 'C:/Users/me', now: T0 }).status.projects
  expect(named.map(p => p.name)).toEqual(['Dev'])
  const gits = [{ commonDir: 'C:/dev/Example/.git', topLevel: 'C:/dev/Example' }, { commonDir: 'c:\\dev\\example\\.git', topLevel: 'c:\\dev\\example' }]
  const repos = buildShown({ sessions: gits.map((git, i) => sess({ sessionId: `g${i}-abcdef`, cwd: git.topLevel, git })), rules: [], home: '', now: T0 }).status.projects
  expect(repos.map(p => p.name)).toEqual(['Example'])
  // a home or drive root never holds others, however it is spelt
  expect(isInProject(at('C:\\Users\\me\\x', 0), at('c:/users/ME', 1), 'C:/Users/me')).toBe(false)
  expect(isInProject(at('C:\\x', 0), at('c:\\', 1), 'C:/Users/me')).toBe(false)
  expect(isInProject(at('C:\\dev\\app\\x', 0), at('c:/dev/app', 1), 'C:/Users/me')).toBe(true)
  const mac = ['/work/Alpha', '/work/alpha'].map(at)
  expect(buildShown({ sessions: mac, rules: [], home: HOME, now: T0 }).status.projects.map(p => p.name).sort()).toEqual(['Alpha', 'alpha'])
})

// ── the title row: running apart from waiting ─────────────────

const TITLE_ROWS = [
  { name: 'all running', states: ['running', 'running'], zh: '2 个会话在干活', en: '2 sessions working' },
  { name: 'running and waiting', states: ['running', 'waiting'], zh: '1 个在跑 · 1 个在等', en: '1 running · 1 waiting' },
  { name: 'all waiting', states: ['waiting', 'waiting'], zh: '2 个在等', en: '2 waiting' },
] as const
for (const language of ['zh', 'en'] as const)
  for (const c of TITLE_ROWS) {
    test(`title row from the beacons, ${c.name}, ${language}`, { options: { ...OPTS, language } }, async ($, on) => {
      const seed: Record<string, unknown> = {}
      // the session drawing the pane is one of the two
      c.states.forEach((s, i) => put(seed, beacon({ sessionId: i ? OTHER : ENGINE, turnEndedAt: iso(T0 - 2 * MIN), ...(s === 'running' ? { state: 'running', turnStartedAt: iso(T0 - MIN) } : {}) })))
      engine(on, seed)
      await start($)
      const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
      expect(await texts(ui)).toContain(`● alpha\n${c[language]}\n`)
      await ui.unmount()
      setLang('zh')
    })
    test(`title row from helm.json, ${c.name}, ${language}`, { options: { ...OPTS, language, autoMode: false, statusRoot: ROOT } }, async ($, on) => {
      const sessions = c.states.map((status, i) => ({ sessionId: `local_t${i}`, title: `T${i}`, role: 'worker', masterSessionId: 'local_m', status }))
      engine(on, { [`${ROOT}/helm.json`]: { ...STATUS, attention: [], projects: [{ id: 'alpha', name: 'Alpha', version: 'v1', collapsedByDefault: false, features: [], sessions, recentChanges: [], issues: [] }] } })
      await start($)
      const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
      expect(await texts(ui)).toContain(`● Alpha\nv1 · ${c[language]}\n`)
      await ui.unmount()
      setLang('zh')
    })
  }
