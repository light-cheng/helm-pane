// Reading and writing the status folder, schema v1.0 (schema/README.md).
// Everything about the files' format is here; view.tsx sees only ../types.
import type { EngineInterface } from 'claude-code'

import type {
  Attention,
  AttentionType,
  Change,
  Feature,
  FeatureStatus,
  HelmStatus,
  Issue,
  Master,
  Project,
  ProjectMatch,
  ProjectRule,
  ProjectRules,
  Question,
  QuestionSource,
  SessionStatus,
  Snapshot,
  Target,
  WorkSession,
} from '../types'
import { expandHome, homeDir, normPath } from './home'
import { firstError, type Schema } from './validate'
import { t } from './i18n'

export const STATUS_FILE = 'helm.json'
export const MASTER_FILE = 'current-master.json'
export const QUESTIONS_DIR = 'questions'
export const SUPPORTED_MAJOR = 1
// The shipped schema is v1.3 (schema/README.md §7): a 1.4 or later is read leniently.
export const SUPPORTED_MINOR = 3
// Shipped in the plugin's own folder, read at run time: a mod loads code
// files only, so the schema cannot be imported.
export const SCHEMA_FILE = 'schema/helm-status.schema.json'

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v : undefined)
const list = (v: unknown): Obj[] => (Array.isArray(v) ? v.filter(isObj) : [])
// An enum value this version does not know is drawn with the fallback style.
const pick = <T extends string>(v: unknown, allowed: readonly T[]): T | 'unknown' =>
  allowed.includes(v as T) ? (v as T) : 'unknown'

const FEATURE: readonly FeatureStatus[] = ['shipped', 'needs-verification', 'planned']
const STATUS: readonly SessionStatus[] = ['running', 'waiting', 'external', 'stopped']
const ATTENTION: readonly AttentionType[] = ['card', 'pr-merge', 'decision', 'possibly-stuck']

export const isConfigured = (configured: unknown) => str(configured) !== undefined

// The folder Helm reads: the configured one, `~` expanded, or the samples.
export async function statusRoot($: EngineInterface, configured: unknown): Promise<string> {
  const raw = str(configured)?.trim()
  if (!raw) return `${$.plugin.root}/fixtures`
  const dir = /^~($|[\\/])/.test(raw) ? expandHome(raw, await homeDir($)) : normPath(raw)

  return dir.replace(/\/+$/, '')
}

export const majorOf = (version: unknown) => {
  const m = typeof version === 'string' ? /^(\d+)\.(\d+)$/.exec(version) : null

  return m ? Number(m[1]) : undefined
}
const minorOf = (version: unknown) => {
  const m = typeof version === 'string' ? /^(\d+)\.(\d+)$/.exec(version) : null

  return m ? Number(m[2]) : undefined
}

// A file that does not fit schema v1.x; the message is its first error.
export class ValidationError extends Error {}

// The schema, read once per load of the module. Unreadable, nothing is
// checked beyond what parsing needs, as before validation existed.
let schemaCache: { root: string; schema: Schema | undefined } | undefined
export async function loadSchema($: EngineInterface): Promise<Schema | undefined> {
  const root = $.plugin.root
  if (schemaCache?.root === root) return schemaCache.schema
  let schema: Schema | undefined
  try {
    const parsed: unknown = JSON.parse(await $.fs.read(`${root}/${SCHEMA_FILE}`))
    schema = isObj(parsed) ? parsed : undefined
  } catch {
    schema = undefined
  }
  schemaCache = { root, schema }

  return schema
}

// Throws VersionError for a major Helm does not know, ValidationError for a
// file that breaks the schema. A newer minor is checked leniently: unknown
// fields and enum values pass, and parsing draws them with the fallback style.
export function check(schema: Schema | undefined, raw: unknown, name: string) {
  if (isObj(raw)) {
    const major = majorOf(raw.schemaVersion)
    if (major !== undefined && major !== SUPPORTED_MAJOR) throw new VersionError(String(raw.schemaVersion))
  }
  if (!schema) return
  const isLenient = isObj(raw) && (minorOf(raw.schemaVersion) ?? 0) > SUPPORTED_MINOR
  const error = firstError(schema, raw, isLenient)
  if (error !== undefined) throw new ValidationError(`${name} · ${error}`)
}

function parseTarget(v: unknown): Target | undefined {
  if (!isObj(v)) return undefined
  const sessionId = str(v.sessionId)
  const url = str(v.url)
  if (v.type === 'session' && sessionId) return { type: 'session', sessionId }
  if (v.type === 'url' && url) return { type: 'url', url }

  return undefined
}

export class VersionError extends Error {}

export function parseStatus(raw: unknown): HelmStatus {
  if (!isObj(raw)) throw new Error(t().notObject)
  if (raw.kind !== 'status') throw new Error(t().kindNotStatus)
  const major = majorOf(raw.schemaVersion)
  if (major === undefined) throw new Error(t().badSchemaVersion)
  if (major !== SUPPORTED_MAJOR) throw new VersionError(String(raw.schemaVersion))

  const projects: Project[] = list(raw.projects).map((p, i) => ({
    id: str(p.id) ?? `project-${i}`,
    name: str(p.name) ?? str(p.id) ?? t().projectN(i + 1),
    version: str(p.version),
    collapsedByDefault: p.collapsedByDefault === true,
    masterSessionId: str(p.masterSessionId),
    features: list(p.features).map(
      (f, j): Feature => ({
        id: str(f.id) ?? `f-${j}`,
        title: str(f.title) ?? t().untitled,
        status: pick(f.status, FEATURE),
        note: str(f.note),
      }),
    ),
    sessions: list(p.sessions).flatMap((s): WorkSession[] => {
      const sessionId = str(s.sessionId)
      if (!sessionId) return []

      return [
        {
          sessionId,
          title: str(s.title) ?? sessionId,
          role: s.role === 'worker' || s.role === 'project-master' ? s.role : 'unknown',
          status: pick(s.status, STATUS),
          doing: str(s.doing),
          nextDeliverable: str(s.nextDeliverable),
          isStuck: isObj(s.stuck),
          ...(str(s.masterSessionId) ? { masterSessionId: str(s.masterSessionId) } : {}),
          ...(isObj(s.stuck) && str(s.stuck.workerStoppedAt) ? { stuckSince: str(s.stuck.workerStoppedAt) } : {}),
        },
      ]
    }),
    recentChanges: list(p.recentChanges)
      .map(
        (c): Change => ({
          date: str(c.date) ?? '',
          description: str(c.description) ?? '',
          source: str(c.source) ?? '',
          url: str(c.url),
        }),
      )
      .filter(c => c.description !== '')
      .sort((a, b) => b.date.localeCompare(a.date)),
    issues: list(p.issues).map(
      (x, j): Issue => ({
        id: str(x.id) ?? `i-${j}`,
        kind: x.kind === 'discussion' ? 'discussion' : 'bug',
        title: str(x.title) ?? t().untitled,
        detail: str(x.detail),
        url: str(x.url),
      }),
    ),
  }))

  const attention: Attention[] = list(raw.attention).map((n, i) => ({
    id: str(n.id) ?? `a-${i}`,
    type: pick(n.type, ATTENTION),
    projectId: str(n.projectId),
    title: str(n.title) ?? t().untitled,
    detail: str(n.detail),
    target: parseTarget(n.target),
  }))

  return {
    schemaVersion: String(raw.schemaVersion),
    updatedAt: str(raw.updatedAt) ?? '',
    writerSessionId: str(raw.writerSessionId) ?? '',
    refreshIntervalSeconds: typeof raw.refreshIntervalSeconds === 'number' ? raw.refreshIntervalSeconds : undefined,
    attention,
    projects,
  }
}

export function parseMaster(raw: unknown): Master {
  if (!isObj(raw) || raw.kind !== 'current-master') throw new Error(t().masterInvalid(MASTER_FILE))
  const sessionId = str(raw.sessionId)
  if (!sessionId) throw new Error(t().masterNoSession(MASTER_FILE))
  const handover = isObj(raw.handover) ? raw.handover : undefined

  return { sessionId, isHandingOver: handover !== undefined && handover.completedAt === null }
}

export function parseQuestion(raw: unknown): Question | undefined {
  if (!isObj(raw) || raw.kind !== 'question') return undefined
  const id = str(raw.id)
  const text = str(raw.text)
  if (!id || !text) return undefined
  const answer = isObj(raw.answer) ? str(raw.answer.text) : undefined
  const answeredAt = isObj(raw.answer) ? str(raw.answer.answeredAt) : undefined

  return {
    id,
    createdAt: str(raw.createdAt) ?? '',
    text,
    status: raw.status === 'answered' && answer ? 'answered' : 'pending',
    answer,
    answeredAt,
  }
}

async function readJson($: EngineInterface, path: string): Promise<unknown> {
  let text: string
  try {
    text = await $.fs.read(path)
  } catch {
    throw new Error(t().cannotReadPath(path))
  }
  try {
    return JSON.parse(text.replace(/^﻿/, ''))
  } catch {
    throw new Error(t().notJson(path))
  }
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err))

export async function loadMaster($: EngineInterface, root: string): Promise<Master> {
  const raw = await readJson($, `${root}/${MASTER_FILE}`)
  try {
    check(await loadSchema($), raw, MASTER_FILE)
  } catch (err) {
    throw new Error(err instanceof VersionError ? t().masterTooNew(MASTER_FILE, err.message) : `${message(err)}`)
  }

  return parseMaster(raw)
}

// The newest `limit` question files; a file that does not parse or fit the
// schema is skipped, and the others still show.
export async function loadQuestions($: EngineInterface, root: string, limit = 5): Promise<Question[]> {
  let names: string[]
  try {
    names = (await $.fs.list(`${root}/${QUESTIONS_DIR}`))
      .filter(f => f.kind === 'file' && !f.name.startsWith('.') && /^q-.*\.json$/.test(f.name))
      .map(f => f.name)
      .sort()
      .reverse()
      .slice(0, limit)
  } catch {
    return []
  }
  const schema = await loadSchema($)
  const found: Question[] = []
  for (const name of names) {
    try {
      const raw = await readJson($, `${root}/${QUESTIONS_DIR}/${name}`)
      check(schema, raw, `${QUESTIONS_DIR}/${name}`)
      const q = parseQuestion(raw)
      if (q) found.push(q)
    } catch {
      // one bad file does not hide the others
    }
  }

  return found
}

// helm.json alone, checked and parsed; throws as loadSnapshot's read does.
export async function loadStatus($: EngineInterface, root: string): Promise<HelmStatus> {
  const raw = await readJson($, `${root}/${STATUS_FILE}`)
  check(await loadSchema($), raw, STATUS_FILE)

  return parseStatus(raw)
}

// One read of the folder. A failed read keeps the last good status.
export async function loadSnapshot(
  $: EngineInterface,
  root: string,
  previous: Snapshot | null,
  isSample = false,
): Promise<Snapshot> {
  const loadedAt = await $.clock.now()
  const kept = previous?.root === root ? previous : null
  const base: Snapshot = { root, loadedAt, isSample, questions: await loadQuestions($, root) }

  try {
    base.master = await loadMaster($, root)
  } catch (err) {
    base.masterError = message(err)
  }

  const path = `${root}/${STATUS_FILE}`
  if (!(await $.fs.exists(path).catch(() => false))) return { ...base, isMissing: true }
  try {
    const raw = await readJson($, path)
    check(await loadSchema($), raw, STATUS_FILE)

    return { ...base, status: parseStatus(raw), statusReadAt: loadedAt }
  } catch (err) {
    if (err instanceof VersionError) return { ...base, versionTooNew: err.message }
    // the last good status stays on screen, the error beside it
    if (err instanceof ValidationError) return { ...base, status: kept?.status, statusReadAt: kept?.statusReadAt, invalid: message(err) }

    return { ...base, status: kept?.status, statusReadAt: kept?.statusReadAt, error: message(err) }
  }
}

// ---- auto/projects.json (docs/design.md §3.4, schema §10.3) ----
// Read on every refresh, held for the auto grouping that comes later; nothing
// is drawn from it yet but the corner note when it is invalid.
export const PROJECTS_FILE = 'auto/projects.json'

const parseMatch = (m: Obj): ProjectMatch | undefined => {
  const git = str(m.git)
  const cwd = str(m.cwd)
  const session = str(m.session)

  return git ? { git } : cwd ? { cwd } : session ? { session } : undefined
}

// The rules of a checked helm-projects file, in file order.
export function parseProjectRules(raw: unknown): ProjectRule[] {
  if (!isObj(raw)) return []

  return list(raw.projects).map(p => {
    const rule: ProjectRule = { match: list(p.match).map(parseMatch).filter((m): m is ProjectMatch => m !== undefined) }
    const name = str(p.name)
    const version = str(p.version)
    const statusProjectId = str(p.statusProjectId)
    const master = str(p.master)
    if (name) rule.name = name
    if (version) rule.version = version
    if (statusProjectId) rule.statusProjectId = statusProjectId
    if (typeof p.order === 'number' && Number.isInteger(p.order)) rule.order = p.order
    if (p.hidden === true) rule.hidden = true
    if (master) rule.master = master

    return rule
  })
}

// Reads that one file and no other. Absent: no rules, no note. Invalid: the
// whole file is ignored and `invalid` says why.
export async function loadProjectRules($: EngineInterface): Promise<ProjectRules> {
  let dataDir: string | undefined
  try {
    dataDir = (await $.process.hookEnv()).CLAUDE_PLUGIN_DATA
  } catch {
    dataDir = undefined
  }
  if (!dataDir) return { isPresent: false, rules: [] }
  const path = `${normPath(dataDir)}/${PROJECTS_FILE}`
  if (!(await $.fs.exists(path).catch(() => false))) return { path, isPresent: false, rules: [] }
  try {
    const raw = await readJson($, path)
    if (!isObj(raw) || raw.kind !== 'helm-projects') throw new ValidationError(t().projectsKind)
    check(await loadSchema($), raw, 'projects.json')

    return { path, isPresent: true, rules: parseProjectRules(raw) }
  } catch (err) {
    const why = err instanceof VersionError ? t().projectsTooNew(err.message) : message(err)

    return { path, isPresent: true, rules: [], invalid: why.startsWith('projects.json') ? why : `projects.json · ${why}` }
  }
}

// The workers that keep a project in play: running, waiting or external.
export const busyCount = (p: Project) =>
  p.sessions.filter(s => s.role === 'worker' && (s.status === 'running' || s.status === 'waiting' || s.status === 'external'))
    .length

// The same workers told apart, for the title row: a waiting one is not working.
export function workCounts(p: Project) {
  const of = (status: WorkSession['status']) => p.sessions.filter(s => s.role === 'worker' && s.status === status).length

  return { running: of('running'), external: of('external'), waiting: of('waiting') }
}

// What "谁在干活" lists: the busy workers, and stopped ones with a stuck mark.
export const shownSessions = (p: Project) =>
  p.sessions.filter(s => s.role === 'worker' && (s.status !== 'stopped' || s.isStuck))

// The pane's refresh interval in seconds (the refreshSeconds option): 30 by
// default, held to 10–600. It times only the pane's rereads; whoever writes
// helm.json (the tick) keeps its own interval.
export const REFRESH_DEFAULT_S = 30
export const REFRESH_MIN_S = 10
export const REFRESH_MAX_S = 600
export function refreshSecondsOf(raw: unknown): number {
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN
  if (!Number.isFinite(n)) return REFRESH_DEFAULT_S
  return Math.min(REFRESH_MAX_S, Math.max(REFRESH_MIN_S, Math.floor(n)))
}

// Stale once older than max(the configured threshold, 3 × the writer's interval).
export function staleMinutes(status: HelmStatus, now: number, thresholdMinutes: number): number | undefined {
  const at = Date.parse(status.updatedAt)
  if (Number.isNaN(at)) return undefined
  const limit = Math.max(thresholdMinutes * 60, 3 * (status.refreshIntervalSeconds ?? 0)) * 1000
  const age = now - at

  return age > limit ? Math.floor(age / 60000) : undefined
}

const pad = (n: number) => String(n).padStart(2, '0')
const utcStamp = (ms: number) => {
  const d = new Date(ms)

  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`
}
const iso = (ms: number) => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace('.000Z', 'Z')
const randomTag = (n: number) => {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789'
  const bytes = crypto.getRandomValues(new Uint8Array(n))

  return Array.from(bytes, b => alphabet[b % alphabet.length]).join('')
}

export const newQuestionId = (now: number) => `q-${utcStamp(now)}-${randomTag(6)}`

export function questionRecord(args: {
  id: string
  now: number
  text: string
  source: QuestionSource
}) {
  return {
    kind: 'question',
    schemaVersion: '1.2',
    id: args.id,
    createdAt: iso(args.now),
    text: args.text,
    source: args.source,
    status: 'pending',
    // a send is never taken as delivered, so Helm always writes null;
    // the master pulls pending questions into its own turn (hooks/inbox.ts)
    delivery: null,
    answer: null,
  }
}

// $.fs has no rename: the temporary file is written with $.fs.write, then
// renamed over the target by the system's own move, in the same folder.
export async function writeAtomic($: EngineInterface, path: string, text: string): Promise<void> {
  const cut = path.lastIndexOf('/')
  const dir = path.slice(0, cut)
  const name = path.slice(cut + 1)
  const tmp = `${dir}/.${name}.tmp-${randomTag(8)}`
  await $.fs.write(tmp, text)
  const { sysname } = await $.session.machine()
  const argv = sysname.startsWith('Windows')
    ? ['cmd', '/c', 'move', '/y', tmp.replaceAll('/', '\\'), path.replaceAll('/', '\\')]
    : ['mv', '-f', tmp, path]
  const ran = await $.process.run(argv, { timeoutMs: 10_000 })
  if (ran.exitCode !== 0) throw new Error(t().renameFailed(ran.stderr.trim() || t().exitCode(ran.exitCode)))
}
