// The receiving side of 问主控 and the stuck nudge:
// a master session's own Helm adds what waits for it to each prompt it
// submits, as context the model reads and the user never sees. Pull only:
// nothing here sends a message or starts a turn (never `$.prompt.submit`), so
// it waits for the master's next turn of its own (docs/design.md §4.3).
//
// Only in a verified master session (docs/design.md §2.4's rule 1, applied to this side):
//   1. CLAUDE_CODE_HOST_SESSION_ID starts with `local_`;
//   2. the desktop record of that id names this process: its `cliSessionId`
//      equals `$.session.id()`. A `claude -p` started from a desktop session
//      inherits the variable but has an engine id of its own, so it fails here;
//   3. that id is the current master (current-master.json) for the
//      pending questions, or some worker's `masterSessionId` in helm.json for
//      that worker's stuck mark.
// The auto mode's own stuck check (hooks/auto.ts, findStuck) adds
// its workers to the same stuck entry, in the same words, for the verified
// master they report to; helm.json's mark wins for a worker it already has.
// This works with no status folder too: rules 1 and 2 still apply.
// The context is a summary: counts, ids, a question's first 40 characters and
// a worker's title, never a question in full (docs/design.md §4.3).
import type { EngineInterface } from 'claude-code'

import type { AutoStuck, HelmStatus, Question } from '../types'
import { isConfigured, loadMaster, loadQuestions, loadStatus, statusRoot } from './data'
import { addressesOf } from './send'
import { t } from './i18n'

const LOCAL_ID = /^local_[A-Za-z0-9_-]{1,200}$/
// How many question files the pull looks at, newest first.
const PENDING_SCAN = 50
const HEAD = 40

type SubmitLike = { command?: unknown; agentId?: unknown }

const head = (text: string) => {
  const flat = text.replace(/\s+/g, ' ').trim()
  const chars = [...flat]

  return chars.length > HEAD ? `${chars.slice(0, HEAD).join('')}…` : flat
}

// The summary of the pending questions, or nothing when none waits.
export function questionsContext(pending: readonly Question[]): string | undefined {
  if (pending.length === 0) return undefined

  return [
    t().ctxQuestions(pending.length),
    ...pending.map(q => t().ctxQuestion(q.id, head(q.text))),
    t().ctxQuestionsHow,
  ].join('\n')
}

const stuckLine = (title: string, minutes: number | undefined) => t().ctxStuck(title, minutes)

// The helm.json workers of the project this session is master of.
const helmStuck = (status: HelmStatus, hostId: string) =>
  status.projects.flatMap(p => p.sessions).filter(s => s.role === 'worker' && s.isStuck && s.masterSessionId === hostId)

// One line per stuck worker of the project this session is master of:
// helm.json's first, then the auto check's for workers helm.json does not mark.
export function stuckContext(status: HelmStatus | undefined, hostId: string, now: number, auto: readonly AutoStuck[] = []): string | undefined {
  const fromHelm = status ? helmStuck(status, hostId) : []
  const lines = fromHelm.map(s => {
    const since = s.stuckSince ? Date.parse(s.stuckSince) : NaN

    return stuckLine(s.title, Number.isNaN(since) ? undefined : Math.max(0, Math.floor((now - since) / 60000)))
  })
  const marked = new Set(fromHelm.map(s => s.sessionId))
  for (const x of auto)
    if (x.masterId === hostId && !marked.has(x.workerId)) {
      marked.add(x.workerId)
      lines.push(stuckLine(x.workerTitle, Math.max(0, Math.floor((now - x.workerStoppedAt) / 60000))))
    }

  return lines.length === 0 ? undefined : lines.join('\n')
}

// Whether rules 1 and 2 hold for the claimed desktop id.
// The desktop record is read only once `claimed` already names a master.
async function verifiedHostId($: EngineInterface, claimed: string): Promise<boolean> {
  const { engineId } = await addressesOf($, claimed)

  return engineId !== undefined && engineId === (await $.session.id())
}

// The context entries to add to this submission, oldest concern first.
// `auto` is the latest self check's list; `ownActivityAt` this session's own
// last turn by its beacon: a worker that stopped before it is no longer news.
export async function attachInbox(
  $: EngineInterface,
  e: SubmitLike,
  configured: unknown,
  auto: { stuck: readonly AutoStuck[]; ownActivityAt?: number } = { stuck: [] },
): Promise<string[]> {
  // subagents and slash commands carry nothing
  if (e.agentId !== undefined || e.command !== undefined) return []
  const hostId = await $.env.get('CLAUDE_CODE_HOST_SESSION_ID')
  if (!hostId || !LOCAL_ID.test(hostId)) return []
  const mine = auto.stuck.filter(x => x.masterId === hostId && (auto.ownActivityAt === undefined || x.workerStoppedAt > auto.ownActivityAt))
  const isOn = isConfigured(configured)
  if (!isOn && mine.length === 0) return []
  const root = isOn ? await statusRoot($, configured) : undefined

  const master = root ? await loadMaster($, root).catch(() => undefined) : undefined
  const status = root ? await loadStatus($, root).catch(() => undefined) : undefined
  const isGlobalMaster = master?.sessionId === hostId
  const isProjectMaster = status?.projects.some(p => p.sessions.some(s => s.role === 'worker' && s.masterSessionId === hostId)) === true
  if (!isGlobalMaster && !isProjectMaster && mine.length === 0) return []
  if (!(await verifiedHostId($, hostId))) return []

  const out: string[] = []
  if (isGlobalMaster && root) {
    const pending = (await loadQuestions($, root, PENDING_SCAN)).filter(q => q.status === 'pending')
    const text = questionsContext(pending)
    if (text) out.push(text)
  }
  const text = stuckContext(isProjectMaster ? status : undefined, hostId, await $.clock.now(), mine)
  if (text) out.push(text)

  return out
}
