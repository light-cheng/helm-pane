import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { QuestionSource, Snapshot, Target } from '../types'
import { isConfigured, loadMaster, refreshSecondsOf, loadProjectRules, loadSnapshot, newQuestionId, QUESTIONS_DIR, questionRecord, statusRoot, writeAtomic } from './data'
import { HELM_BUILD } from './build'
import { nudgeSend } from './send'
import { attachInbox } from './inbox'
import { type BeaconWriter, beaconAttach, beaconEnd, beaconEnsure, beaconHeartbeat, beaconStart, beaconTurnComplete, beaconTurnStart, buildShown, CLEAN_EVERY_MS, loadAuto, newWriter } from './auto'
import { configureHint, homeDir, pluginId } from './home'
import { drawPane } from './view'
import { parseChoice, resolveLang, setLang, t, type Lang, type LangChoice } from './i18n'

const PANE = 'helm'
const TITLE = 'Helm Pane'
const DEFAULT_LINK = 'claude://claude.ai/epitaxy/'

// Bump a shape tag when that value's fields change: it declines what an
// earlier version stored, which outlives a reload.
const snapshot = atom({ plugin: 'helm', key: 'snapshot' } as const, null, { shape: 'snapshot-7' })
const collapsed = atom({ plugin: 'helm', key: 'collapsed' } as const, {}, { shape: 'collapsed-2' })
const draft = atom({ plugin: 'helm', key: 'draft' } as const, '')
const askSource = atom({ plugin: 'helm', key: 'askSource' } as const, null, { shape: 'source-1' })
const notice = atom({ plugin: 'helm', key: 'notice' } as const, '')
const showAllQuestions = atom({ plugin: 'helm', key: 'showAllQuestions' } as const, false)
const isDemo = atom({ plugin: 'helm', key: 'isDemo' } as const, false)

// The way to set the status folder names this install's id, read once per load.
let hint: Promise<string> | undefined
const setupHint = ($: EngineInterface) => (hint ??= pluginId($).catch(() => undefined).then(configureHint))

// The language this load speaks, resolved once from the `language`
// option (hooks/i18n.ts, pickLang), before any hook below writes a word.
let langChoice: LangChoice = 'auto'
let lang: Promise<Lang> | undefined
const useLang = async ($: EngineInterface) => {
  setLang(await (lang ??= resolveLang($, langChoice).catch((): Lang => 'en')))
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err))

type Config = {
  statusRoot: unknown
  refreshMs: number
  staleMinutes: number
  linkPrefix: string
  isDebug: boolean
  // docs/design.md §1: the beacons, written and read
  isAuto: boolean
  heartbeatSeconds: number
}

// `/helm demo` is on: debug only.
const isDemoShown = async ($: EngineInterface, cfg: Config) => cfg.isDebug && (await read($, isDemo))

// One refresh: helm.json when a status folder is set (or the samples, with
// auto mode off or `/helm demo`), then the beacons over it, or alone (docs/design.md §1).
// `isClean` also removes old beacons (docs/design.md §2.3).
async function refresh($: EngineInterface, cfg: Config, isClean = false) {
  const rules = await loadProjectRules($)
  const isOwn = isConfigured(cfg.statusRoot)
  const showDemo = await isDemoShown($, cfg)
  let next: Snapshot
  if (isOwn || !cfg.isAuto || showDemo) {
    // `/helm demo` always shows the shipped samples, whatever statusRoot says,
    // and lays no beacons over them (isSample).
    const root = await statusRoot($, showDemo ? '' : cfg.statusRoot)
    next = { ...(await loadSnapshot($, root, await read($, snapshot), showDemo || !isOwn)), projectRules: rules, ...(showDemo ? { isDemo: true } : {}) }
  } else {
    next = { root: '', loadedAt: await $.clock.now(), questions: [], projectRules: rules, isAuto: true }
  }
  if (cfg.isAuto && !next.isSample) {
    const now = await $.clock.now()
    const home = await homeDir($)
    const found = await loadAuto($, { now, isClean })
    const base = next.isAuto ? undefined : next.status
    const shown = next.isAuto || base ? buildShown({ sessions: found.sessions, status: base, rules: rules.rules, home, now }) : undefined
    if (shown) next.shown = shown.status
    next.auto = {
      isEnabled: true,
      ...(found.unavailable ? { unavailable: found.unavailable } : {}),
      ...(found.recordsMissing ? { recordsMissing: found.recordsMissing } : {}),
      ...(found.recordsError ? { recordsError: true } : {}),
      liveCount: shown?.liveCount ?? found.sessions.filter(s => s.liveness === 'fresh').length,
      sessions: found.sessions,
      stuck: shown?.stuck ?? [],
    }
  }
  await update($, snapshot, () => next)
}

// A timed refresh; once an hour it also cleans the beacons (docs/design.md §2.3).
async function tick($: EngineInterface, cfg: Config, clean: { lastAt: number }) {
  await useLang($)
  const now = await $.clock.now()
  const isClean = cfg.isAuto && now - clean.lastAt >= CLEAN_EVERY_MS
  if (isClean) clean.lastAt = now
  await refresh($, cfg, isClean)
}

// Hands a URL to the operating system, which routes claude:// to the app.
async function openExternal($: EngineInterface, url: string) {
  const { sysname } = await $.session.machine()
  const argv =
    sysname === 'Darwin'
      ? ['open', url]
      : sysname.startsWith('Windows')
        ? ['cmd', '/c', 'start', '', url]
        : ['xdg-open', url]
  try {
    const ran = await $.process.run(argv, { timeoutMs: 10_000 })
    if (ran.exitCode !== 0) throw new Error(ran.stderr.trim() || t().exitCode(ran.exitCode))
  } catch (err) {
    $.ui.toast(t().cannotOpen(message(err)))
  }
}

async function go($: EngineInterface, cfg: Config, target: Target) {
  await openExternal($, target.type === 'session' ? `${cfg.linkPrefix}${encodeURIComponent(target.sessionId)}` : target.url)
}

// Schema §5: the question file is written (pending, delivery null)
// and that is the hand-over: the current master's own Helm adds the pending
// questions to its next turn (hooks/inbox.ts). A send to the master follows
// as an optional speed-up; whatever the engine answers, nothing is recorded.
async function ask($: EngineInterface, cfg: Config, text: string) {
  const question = text.trim()
  if (question === '') return
  // Samples are shown, not a real folder: write nothing, send nothing.
  if (!isConfigured(cfg.statusRoot)) {
    const how = await setupHint($)
    await update($, notice, () => t().askNoRoot(how))

    return
  }
  if (await isDemoShown($, cfg)) {
    await update($, notice, () => t().askDemo)

    return
  }
  await update($, notice, () => t().saving)
  const root = await statusRoot($, cfg.statusRoot)
  const source: QuestionSource = (await read($, askSource)) ?? { type: 'input' }
  const now = await $.clock.now()
  const id = newQuestionId(now)
  const path = `${root}/${QUESTIONS_DIR}/${id}.json`
  try {
    await writeAtomic($, path, `${JSON.stringify(questionRecord({ id, now, text: question, source }), null, 2)}\n`)
  } catch (err) {
    await update($, notice, () => t().notSaved(message(err)))
    await refresh($, cfg)

    return
  }
  await clearDraft($)

  let sessionId: string | undefined
  try {
    sessionId = (await loadMaster($, root)).sessionId
  } catch {
    sessionId = undefined
  }
  await update($, notice, () =>
    sessionId ? t().savedForMaster(id) : t().savedNoMaster(id),
  )
  // the speed-up, after the notice is set; its answer is never written back
  if (sessionId) await nudgeSend($, sessionId, t().nudge(id, question)).catch(() => undefined)
  await refresh($, cfg)
}

async function clearDraft($: EngineInterface) {
  await update($, draft, () => '')
  await update($, askSource, () => null)
}

// `/helm demo` draws the samples as a still picture: its clock stands two
// minutes after they were written, so they never read as stale.
const DEMO_AGE_MS = 2 * 60_000
const drawnNow = async ($: EngineInterface, shot: Snapshot | null) => {
  const at = shot?.isDemo && shot.status ? Date.parse(shot.status.updatedAt) : NaN

  return Number.isNaN(at) ? await $.clock.now() : at + DEMO_AGE_MS
}

async function drawHelm($: EngineInterface, e: Parameters<EngineInterface['ui']['resolve']>[0], cfg: Config) {
  const shot = await read($, snapshot)

  return drawPane($.ui.resolve(e), {
    snapshot: shot,
    collapsed: await read($, collapsed),
    draft: await read($, draft),
    notice: await read($, notice),
    showAllQuestions: await read($, showAllQuestions),
    setupHint: await setupHint($),
    now: await drawnNow($, shot),
    staleThresholdMinutes: cfg.staleMinutes,
    actions: {
      toggle: (id, isOpen) => void update($, collapsed, map => ({ ...map, [id]: isOpen })),
      go: target => void go($, cfg, target),
      askAbout: (p, issue) => {
        void update($, draft, () => t().askAboutDraft(issue.title, issue.detail))
        void update($, askSource, () => ({ type: 'discussion' as const, projectId: p.id, issueId: issue.id }))
      },
      draftChange: text => {
        void update($, draft, () => text)
        if (text.trim() === '') void update($, askSource, () => null)
      },
      ask: text => void ask($, cfg, text),
      toggleQuestions: () => void update($, showAllQuestions, v => !v),
    },
  })
}

async function describeProjects($: EngineInterface, cfg: Config) {
  const r = await loadProjectRules($)
  await refresh($, cfg)
  const w = t()
  const lines = [
    w.projBuild(HELM_BUILD),
    w.projRulesFile(r.path),
    w.projExists(r.isPresent),
    !r.isPresent ? w.projValidAbsent : r.invalid ? w.projValidNo(r.invalid) : w.projValidYes,
  ]
  const auto = (await read($, snapshot))?.auto
  lines.push(
    !cfg.isAuto
      ? w.projAutoOff
      : auto?.unavailable
        ? w.projAutoUnavailable(auto.unavailable)
        : w.projAutoOn(auto?.sessions.length ?? 0, auto?.liveCount ?? 0, auto?.stuck.length ?? 0),
  )
  // debug: without a session's record, what spawned it is unknown too
  if (cfg.isDebug && auto?.recordsMissing) lines.push(w.projRecordsMissing(auto.recordsMissing))
  if (r.isPresent && !r.invalid)
    lines.push(
      r.rules.length === 0
        ? w.projRulesNone
        : [w.projRules(r.rules.length), ...r.rules.map((rule, i) => w.projRule(i + 1, rule.name, rule.match.length))].join('\n'),
    )

  // the id projects.json's `master` takes for this session
  const host = await $.env.get('CLAUDE_CODE_HOST_SESSION_ID').catch(() => undefined)
  lines.push(w.projThisSession(host && /^local_[A-Za-z0-9_-]{1,200}$/.test(host) ? host : await $.session.id()))

  return lines.join('\n')
}

// The stuck list a submission attaches is never the timer's old
// one. With any stuck entry in a snapshot older than STUCK_FRESH_MS, the
// beacons are read again first, so a worker running again or stopped later
// drops out and the minutes are counted from what was just read. A read
// that fails attaches nothing.
const STUCK_FRESH_MS = 5_000
async function freshStuck($: EngineInterface, cfg: Config) {
  const last = await read($, snapshot)
  const stuck = last?.auto?.stuck ?? []
  if (stuck.length === 0) return []
  if ((await $.clock.now()) - last!.loadedAt <= STUCK_FRESH_MS) return stuck
  try {
    await refresh($, cfg)
  } catch {
    return []
  }

  return (await read($, snapshot))?.auto?.stuck ?? []
}

type Timers = { isHeartbeating: boolean; isTicking: boolean; clean: { lastAt: number } }

// The beacon's heartbeat and the pane's refresh, once per load.
function startTimers($: EngineInterface, cfg: Config, writer: BeaconWriter, t: Timers) {
  if (cfg.isAuto && !t.isHeartbeating) {
    t.isHeartbeating = true
    $.clock.every(cfg.heartbeatSeconds * 1000, () => void beaconHeartbeat($, writer))
  }
  if (!t.isTicking) {
    t.isTicking = true
    $.clock.every(cfg.refreshMs, () => void tick($, cfg, t.clean))
  }
}

// A module (re)loaded with no session.start before its first hook
// starts here, so the beacon and its heartbeat never wait for a turn.
function ensureStarted($: EngineInterface, cfg: Config, writer: BeaconWriter, t: Timers) {
  if (!cfg.isAuto || writer.isStarted || writer.isOff) return
  void beaconEnsure($, writer)
  startTimers($, cfg, writer, t)
  void tick($, cfg, t.clean)
}

export const register: Register = (on, options) => {
  const cfg: Config = {
    statusRoot: options.statusRoot,
    refreshMs: refreshSecondsOf(options.refreshSeconds) * 1000,
    staleMinutes: Math.max(1, Number(options.staleMinutes) || 30),
    linkPrefix:
      typeof options.sessionLinkPrefix === 'string' && options.sessionLinkPrefix !== ''
        ? options.sessionLinkPrefix
        : DEFAULT_LINK,
    // `/helm demo` answers only with this on.
    isDebug: options.debug === true || options.debug === 'true',
    isAuto: options.autoMode !== false && options.autoMode !== 'false',
    heartbeatSeconds: Math.max(15, Math.floor(Number(options.heartbeatSeconds) || 60)),
  }
  const writer = newWriter({ heartbeatSeconds: cfg.heartbeatSeconds })
  if (!cfg.isAuto) writer.isOff = true
  const timers: Timers = { isHeartbeating: false, isTicking: false, clean: { lastAt: 0 } }
  hint = undefined
  langChoice = parseChoice(options.language)
  lang = undefined

  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await useLang($)
    await $.command.register({ name: 'helm', description: t().commandDescription, argumentHint: cfg.isDebug ? t().argumentHintDebug : t().argumentHint })
    // this session's beacon (docs/design.md §2.3); a failure is the writer's, never the session's
    if (cfg.isAuto) await beaconStart($, writer, e)
    await tick($, cfg, timers.clean)
    startTimers($, cfg, writer, timers)
    void $.ui.open({ id: PANE, title: TITLE })

    return started
  })

  on('command.run', { command: 'helm' }, async ($, e) => {
    await useLang($)
    ensureStarted($, cfg, writer, timers)
    const args = cfg.isDebug ? e.args.trim() : ''
    // `/helm projects`: where projects.json is and what it holds, never the match paths.
    if (e.args.trim() === 'projects') return { text: await describeProjects($, cfg) }
    // `/helm demo` (debug): the shipped samples in place of the live sessions, and back
    if (args === 'demo') {
      await update($, isDemo, v => !v)
      await refresh($, cfg)

      return { text: (await read($, isDemo)) ? t().demoOn : t().demoOff }
    }
    await refresh($, cfg)
    const { isPlaced } = await $.ui.open({ id: PANE, title: TITLE, focus: true })

    return { text: isPlaced ? t().opened : t().openedNoPlace }
  })

  // In a verified master session, what waits for it rides along with
  // each submission as context. Only context: nothing here starts a turn.
  on('prompt.submit', async ($, e, next) => {
    await useLang($)
    ensureStarted($, cfg, writer, timers)
    const own = writer.beacon
    const ownActivityAt = own ? Math.max(...[own.turnStartedAt, own.turnEndedAt].map(t => (t ? Date.parse(t) : 0))) : undefined
    const auto = { stuck: cfg.isAuto ? await freshStuck($, cfg) : [], ...(ownActivityAt ? { ownActivityAt } : {}) }
    const extra = await attachInbox($, e, cfg.statusRoot, auto).catch(() => [])

    return next(extra.length === 0 ? e : { ...e, context: [...(e.context ?? []), ...extra] })
  })

  // the beacon's events: the main loop only (docs/design.md §2.3); never awaited by the session
  on('session.attach', async ($, e, next) => {
    ensureStarted($, cfg, writer, timers)
    void beaconAttach($, writer)

    return next(e)
  })
  on('turn.start', async ($, e, next) => {
    ensureStarted($, cfg, writer, timers)
    if (e.agentId === undefined) void beaconTurnStart($, writer)

    return next(e)
  })
  on('turn.complete', async ($, e, next) => {
    ensureStarted($, cfg, writer, timers)
    if (e.agentId === undefined) void beaconTurnComplete($, writer, e.reason)

    return next(e)
  })
  on('session.end', async ($, e, next) => {
    await beaconEnd($, writer, e, Math.max(0, next.budget.remainingMs - 200)).catch(() => undefined)

    return next(e)
  })

  // a surface drawing the pane is attached too, should no session.attach come
  // first (a `-p` run never draws)
  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    ensureStarted($, cfg, writer, timers)
    void beaconAttach($, writer)
    await useLang($)

    return drawHelm($, e, cfg)
  })
}
