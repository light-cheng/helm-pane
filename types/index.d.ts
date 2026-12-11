// What Helm draws: the shape the reader in hooks/data.ts turns the status
// files (schema v1.0, see schema/README.md) into. The renderer reads only this.

export type FeatureStatus = 'shipped' | 'needs-verification' | 'planned'
export type Feature = { id: string; title: string; status: FeatureStatus | 'unknown'; note?: string }

export type SessionStatus = 'running' | 'waiting' | 'external' | 'stopped'
export type WorkSession = {
  sessionId: string
  title: string
  role: 'project-master' | 'worker' | 'unknown'
  // 'dormant' only from a beacon (auto mode, docs/design.md §3.1)
  status: SessionStatus | 'dormant' | 'unknown'
  doing?: string
  nextDeliverable?: string
  isStuck: boolean
  // the project master this worker reports to (helm.json sessions[].masterSessionId)
  masterSessionId?: string
  // stuck.workerStoppedAt, for the master's own nudge (hooks/inbox.ts)
  stuckSince?: string
  // what the beacons add (docs/design.md §3.3); absent in master mode alone
  live?: SessionLive
}

// The live facts a session row shows beside helm.json's words (ms times).
export type SessionLive = {
  runningSince?: number
  stoppedAt?: number
  staleMinutes?: number
  // overlay mode: helm.json lists it, no beacon does
  isUnreported?: boolean
}

export type Change = { date: string; description: string; source: string; url?: string }

export type Issue = { id: string; kind: 'bug' | 'discussion'; title: string; detail?: string; url?: string }

export type Target = { type: 'session'; sessionId: string } | { type: 'url'; url: string }

export type AttentionType = 'card' | 'pr-merge' | 'decision' | 'possibly-stuck'
export type Attention = {
  id: string
  type: AttentionType | 'unknown'
  projectId?: string
  title: string
  detail?: string
  target?: Target
}

export type Project = {
  id: string
  name: string
  version?: string
  collapsedByDefault: boolean
  masterSessionId?: string
  features: Feature[]
  sessions: WorkSession[]
  recentChanges: Change[]
  issues: Issue[]
}

export type HelmStatus = {
  schemaVersion: string
  updatedAt: string
  writerSessionId: string
  refreshIntervalSeconds?: number
  attention: Attention[]
  projects: Project[]
}

export type Master = { sessionId: string; isHandingOver: boolean }

export type QuestionSource =
  | { type: 'input'; projectId?: string }
  | { type: 'discussion'; projectId: string; issueId: string }

export type Question = {
  id: string
  createdAt: string
  text: string
  status: 'pending' | 'answered'
  answer?: string
  answeredAt?: string
}

// auto/projects.json (schema §10.3): the user's rules for the auto grouping.
export type ProjectMatch = { git: string } | { cwd: string } | { session: string }
export type ProjectRule = {
  match: ProjectMatch[]
  name?: string
  version?: string
  statusProjectId?: string
  order?: number
  hidden?: boolean
  master?: string
}
// `path` is absent when the data folder is unknown; `invalid` holds the first
// error, and then `rules` is empty: an invalid file is ignored whole.
export type ProjectRules = { path?: string; isPresent: boolean; rules: ProjectRule[]; invalid?: string }

// ---- auto mode (docs/design.md) ----
export type BeaconState = 'running' | 'idle' | 'ended'
export type TurnReason = 'answer' | 'aborted' | 'refusal' | 'error'
export type EndReason = 'prompt_input_exit' | 'clear' | 'resume' | 'logout' | 'other'
// A beacon file's whitelisted fields (docs/design.md §2.2, schema §10.1), times as written.
export type Beacon = {
  kind: 'beacon'
  schemaVersion: string
  sessionId: string
  hostSessionId?: string
  isChild?: boolean
  entrypoint?: 'cli' | 'desktop' | 'sdk' | 'other'
  pid?: number
  cwd: string
  git?: { commonDir: string; topLevel: string }
  state: BeaconState
  startedAt: string
  turnStartedAt?: string
  turnEndedAt?: string
  lastTurnReason?: TurnReason
  completedTurns: number
  endedAt?: string
  endReason?: EndReason
  heartbeatAt: string
  heartbeatSeconds: number
  helmVersion: string
}
// fresh: heartbeat within 3 beats; stale: state unknown; dormant: a desktop
// session with no engine (app quit); dead: gone (docs/design.md §3.1).
export type Liveness = 'fresh' | 'stale' | 'dormant' | 'dead'
// One session after the beacons of a desktop session are merged (docs/design.md §2.4).
export type AutoSession = {
  sessionId: string
  // only once the desktop record names this engine, or for display alone
  hostSessionId?: string
  isVerified: boolean
  isChild: boolean
  cwd: string
  git?: { commonDir: string; topLevel: string }
  state: BeaconState
  liveness: Liveness
  startedAt: number
  turnStartedAt?: number
  turnEndedAt?: number
  lastTurnReason?: TurnReason
  lastActivityAt: number
  heartbeatAt: number
  completedTurns: number
  // from the desktop record (whitelisted fields only, docs/design.md §6.2)
  title?: string
  parentId?: string
  recordActivityAt?: number
  // the desktop record says the session is archived: it holds no group up
  isArchived?: boolean
  // from the pid file, read only while the beacon is stale (docs/design.md §4.1)
  isAlive?: boolean
  pidStatus?: string
  pidUpdatedAt?: number
}
// A worker the self check finds stuck (docs/design.md §4.1); for the pane and the master's
// own prompt.submit, never written to disk.
export type AutoStuck = {
  workerId: string
  workerTitle: string
  masterId: string
  projectKey: string
  workerStoppedAt: number
  masterLastActivityAt: number
  masterBeacon: 'fresh' | 'stale-alive' | 'dormant'
}
export type AutoInfo = {
  // false when autoMode is off; then nothing below is filled
  isEnabled: boolean
  // set when the data folder is unknown: auto mode is off for this read
  unavailable?: string
  // the desktop records folder is there but a record would not read
  recordsError?: boolean
  // live desktop sessions whose record was not found or read; `/helm projects` with debug on
  recordsMissing?: number
  // merged sessions with a fresh beacon
  liveCount: number
  sessions: AutoSession[]
  stuck: AutoStuck[]
}

// One read of the status folder. `status` may be from an earlier read when
// this one failed (`error` then says why and `statusReadAt` when it was).
export type Snapshot = {
  root: string
  // True while the shipped samples are shown: no status folder is configured, or `/helm demo`.
  isSample?: boolean
  // shown by `/helm demo` (debug), in place of a configured statusRoot or the live sessions
  isDemo?: boolean
  loadedAt: number
  status?: HelmStatus
  statusReadAt?: number
  isMissing?: boolean
  error?: string
  // The status file broke schema v1.x: its first error. `status` is then the
  // last good one, if any.
  invalid?: string
  versionTooNew?: string
  master?: Master
  masterError?: string
  questions: Question[]
  // auto/projects.json, read beside the status folder on every refresh
  projectRules?: ProjectRules
  // true with no status folder and auto mode on: the pane shows the beacons alone
  isAuto?: boolean
  auto?: AutoInfo
  // what the pane draws: helm.json with the beacons laid over it, or the
  // beacons alone; absent in master mode without auto
  shown?: HelmStatus
}

declare module 'claude-code' {
  interface PluginState {
    helm: {
      snapshot: Shaped<Snapshot | null>
      collapsed: Shaped<Record<string, boolean>>
      draft: string
      askSource: Shaped<QuestionSource | null>
      showAllQuestions: boolean
      isDemo: boolean
      notice: string
    }
  }
}
