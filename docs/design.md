# Helm design

How Helm gets its data, how it decides what to show, and what it will and will not touch. The status file format itself is in [`schema/README.md`](../schema/README.md) and [`schema/helm-status.schema.json`](../schema/helm-status.schema.json). The code lives in `hooks/`. Most of the rules below are in `hooks/auto.ts`.

## 0. Why

Several Claude Code sessions often run side by side: a coordinating session (the *master*) starts *workers*, and each worker does one task and stops. The weak point comes after that. A worker can finish and wait while nobody picks up its result. Helm keeps one pane beside the chat that shows every session grouped by project, and flags a worker that stopped while its master has not moved since.

Helm never reports progress as a percentage, never wakes a session, and does not depend on messages between sessions to deliver anything (§4.3).

## 1. Two modes

| | Auto mode (default) | Master mode |
| --- | --- | --- |
| Turned on by | `autoMode` (on by default) | Setting `statusRoot` |
| Data | Each session's own Helm writes a small status file, the *beacon* (§2) | A status folder kept by you, a script or a master session: `helm.json`, `current-master.json`, `questions/` |
| Pane | Projects grouped automatically (§3), who is running or waiting, and possibly stuck workers | Everything in `helm.json`: items that need you, what each project solves, sessions, recent changes, bugs and open questions, plus **Ask the master** |

The two modes stack. With `statusRoot` set and auto mode on, `helm.json` supplies the meaning and the beacons supply live state:

- **Projects:** `helm.json`'s projects come first, in their own order. An auto-grouped project that matches one of them is merged into it. A project matches through `projects.json`'s `statusProjectId`, through a session listed in its `sessions[]`, or because the group's root is its master. Auto projects that match nothing are appended, most recently active first.
- **Sessions:** a beacon matches a `helm.json` session by `sessionId` or desktop session id.
- **Precedence:**
  - Running or stopped, and the stop time: taken from a fresh beacon. When the beacon is stale or missing, `helm.json` is used.
  - `external` (waiting on something outside the session): taken from `helm.json`. A beacon only knows that the turn ended, not why.
  - Role, master, what the session is doing, its next deliverable, title and project: taken from `helm.json`.
  - A worker marked `stuck` in `helm.json` is shown, and named to its master, once, using `helm.json`'s entry.
- **Sources line:** the pane's footer names both sources: `master data · updated N min ago · live · M sessions`.

**Two intervals.** The pane's refresh interval (`refreshSeconds`, 30 by default, 10–600) and the interval of whatever writes `helm.json` (a tick, a script, a master session) are separate settings. Helm never sets the writer's interval; it only reads the writer's declared `refreshIntervalSeconds` to judge staleness, together with `staleMinutes`.

With `autoMode` off, Helm neither writes nor reads beacons. Without `statusRoot`, the pane shows auto mode alone. The sample data in `fixtures/` appears only through `/helm demo`, which needs the `debug` option.

## 2. Beacons

### 2.1 Where

All auto-mode files live in Helm's own data folder, `CLAUDE_PLUGIN_DATA` (under the Claude Code config folder). Helm never writes into a project or into `statusRoot` for auto mode.

```
<Helm data folder>/auto/
├── beacons/b-<sessionId>.json   one per engine instance, written only by that instance
└── projects.json                 the user's renames, merges and hides (§3.4); Helm only reads it
```

If the data folder cannot be created, auto mode turns itself off and the pane shows one amber line. Master mode keeps working.

### 2.2 Fields (`kind: "beacon"`, `schemaVersion: "1.3"`)

| Field | Meaning |
| --- | --- |
| `sessionId` | The engine's session id |
| `hostSessionId` | `CLAUDE_CODE_HOST_SESSION_ID`, the desktop app's `local_…` id. It is inherited by child processes, so readers trust it only after the cross-check in §2.4 |
| `isChild` | `true` when `CLAUDE_CODE_CHILD_SESSION` is `1`. The environment carries no parent id, so this is a flag only |
| `entrypoint` | `cli`, `desktop`, `sdk` or `other`, mapped from `CLAUDE_CODE_ENTRYPOINT`. Informational only, since it is inherited too |
| `pid` | The session's process id, used to tell whether the process is alive |
| `cwd`, `git` | The working folder, and `{ commonDir, topLevel }` from one `git rev-parse` at start (3 s timeout) |
| `state` | `running` (a main-loop turn is running), `idle` (the turn ended, waiting for input) or `ended` |
| `startedAt`, `turnStartedAt`, `turnEndedAt` | When the beacon was created, and the last main-loop turn's start and end |
| `lastTurnReason` | `answer`, `aborted`, `refusal` or `error` |
| `completedTurns` | Main-loop turns completed under this beacon |
| `endedAt`, `endReason` | Set when the session ends (`endReason` is `session.end`'s reason) |
| `heartbeatAt`, `heartbeatSeconds` | The last heartbeat, and the interval the writer promises |
| `helmVersion` | Helm's version, to spot mixed versions |

Times are UTC RFC 3339, to the second. There is no title and no free-text field. The last activity time is not stored. Readers compute it as `max(turnStartedAt, turnEndedAt, startedAt)`.

### 2.3 Writing

- **Events:** `session.start` creates or re-reads the beacon. A main-loop `turn.start` sets `running`, `turn.complete` sets `idle` and records the reason, and `session.end` sets `ended`. Turns of sub-agents (`agentId` set) are ignored.
- **Heartbeat:** the beacon is rewritten every `heartbeatSeconds` (default 60, at least 15), and at every turn start and end.
- **Atomic writes:** each write goes to `.<name>.tmp-<random>` in the same folder and is then moved over the target with `mv -f` (`move /y` on Windows). Every beacon has exactly one writer, so no lock is needed.
- **Never blocking:** writes are fire-and-forget. A failure is logged once and never reaches the user.
- **`/clear` and resume:** the old id is marked `ended`. When `$.session.id()` changes, the next turn or heartbeat creates the new beacon.
- **Reload:** the existing beacon is read back, keeping `startedAt` and `completedTurns`.
- **No beacon:**
  - for hosted sessions;
  - for non-interactive runs (`claude -p`). A session that starts non-interactive writes its first beacon only when a surface attaches or the pane is first drawn, and `-p` never does either. This also stops a `-p` child of a desktop session from claiming its parent's desktop id.
- **Cleanup:** at session start and hourly, any Helm instance deletes:
  - `ended` and dead beacons 24 h after they end or stop beating;
  - superseded history beacons 24 h after they are superseded, always keeping each session's newest;
  - temp files older than 1 h.

  Dormant beacons are kept. Only names matching `b-*.json` and `.b-*.json.tmp-*` are ever deleted.

### 2.4 One session, several beacons

When the desktop app quits, running sessions are handed to the background, and every engine restart brings a new engine id. So one desktop session can leave several beacons. Files stay keyed by engine id, which keeps one writer per file. Readers merge them by `hostSessionId`, but only after a cross-check:

1. If `hostSessionId` starts with `local_`, the desktop record `local_<…>.json` exists, and its `cliSessionId` equals the beacon's `sessionId`, then the beacon is a verified desktop session.
2. If the id matches but `cliSessionId` does not:
   - if another beacon with the same id passed rule 1 and this one has an older heartbeat, this one is the same session's history and is merged;
   - otherwise the id was inherited by a child process. It is dropped, and the beacon counts as a CLI session.
3. If there are no desktop records, `hostSessionId` is used only for display and links. If several beacons claim the same id, every one of those claims is dropped.

After merging, the beacon with the newest heartbeat is the session's state, and `completedTurns` is summed.

## 3. State and grouping

### 3.1 Session state

| State | Rule | Pane |
| --- | --- | --- |
| Running | Fresh beacon, `state = running` | Green dot, "running for N min" |
| Waiting | Fresh, `idle`, idle for no more than 120 min | Amber, "stopped at HH:MM" |
| Stopped | Idle for more than 120 min, or `ended` | Not listed, unless flagged stuck |
| Unknown | Heartbeat older than 3 × `heartbeatSeconds` | Grey dot, "N min without heartbeat" |
| Dormant | Stale or ended, process gone, but a verified desktop session whose record still exists and is not archived. An `endReason` of `clear` or `resume` does not count | Grey, "dormant" |
| Dead | Process gone and not a live desktop session, or a CLI session that is `ended` or stale for more than 30 min | Not listed |

"Process gone" means `<config folder>/sessions/<pid>.json` does not exist. Helm checks that one name. It never lists that folder.

While the desktop app is open, idle sessions keep beating. When the app quits, idle sessions stop until they next run, and Helm shows them as dormant. A laptop that sleeps pauses everything: beacons show *unknown* briefly, then recover by themselves.

### 3.2 Grouping

Each session has a *place*: its `git.commonDir` if it has one, otherwise its `cwd`. Its project key is found in this order:

1. **Spawn chain:** if the session has a known parent and sits inside the parent's project, it takes the parent's key, recursively. The parent comes from `helm.json`'s `masterSessionId` or the desktop record's `spawnedFrom`.
2. **Git:** otherwise `git:<commonDir>`. Worktrees and subfolders of one repository end up together.
3. **Folder:** otherwise `cwd:<cwd>`.

A session is inside its parent's project when:
- both have git and share a `commonDir`;
- it has no git and its `cwd` is under the parent's `topLevel`;
- or its `cwd` is the parent's `cwd` or under it.

A parent whose `cwd` is the home folder or the root does not contain anything. Walking up the chain stops where the place changes. So in a chain of coordinator → project master → worker, each project master and its workers form one group, and a top-level coordinator does not swallow every project.

**Names:**
1. `projects.json`'s `name`.
2. The matched `helm.json` project's name.
3. The repository folder's name.
4. The `cwd` folder's name.

Duplicate names get their parent folder's name appended. The project id is `auto-` plus a short hash of the key, so a rename keeps the fold state.

**Live sessions hold a project up.** A session is *live* when it is fresh, unknown (stale) or dormant, its desktop record is not archived, and it has not ended. The one ended session that still counts is a dormant one: the app quit while its record stays open. Quitting the app ends every engine, so without this exception each project master would vanish from the pane after the app reopens, until it runs another turn. A group made only of ended, dead or archived sessions is not shown, and its name no longer clashes with others. Inside a shown group, only live sessions are listed. Projects from `helm.json` are unaffected: they show as written and keep every row they list; a session they do not list joins them only while it is live. Cleaning stays as it is (24 h after a beacon dies).

### 3.3 Pane in auto mode alone

A project block shows its title row and *Who is working* only. Sections without a data source (what it solves, recent changes, bugs) are not drawn at all. *Needs you* holds stuck entries only. *Ask the master* stays visible but disabled, with a hint that it needs a status folder. With no beacons yet, the pane says that sessions already open show up after `/reload-plugins`.

### 3.4 `projects.json`

The file sits in the data folder, and `/helm projects` prints its path. Each rule's `match` holds entries of `git` (a common dir), `cwd` (a folder and everything under it) or `session` (one id). Paths may start with `~`. A rule can also set:
- `name`;
- `version` (up to 32 characters);
- `order`;
- `hidden`;
- `statusProjectId`;
- `master`, a session id for the stuck check.

Rules win over automatic grouping. An invalid file is ignored as a whole, and the pane shows one line whose arrow opens the first error.

## 4. Stuck check

### 4.1 The rule

`findStuck` is a pure function. Its inputs are the merged beacons, the parent links from desktop records, `helm.json` and `projects.json`. It runs on every refresh in every pane and needs no lock: every Helm gets the same answer.

With T = 10 minutes, a worker W with project master M *may be stuck* when all of these hold:

- W's beacon is fresh and `idle`, has a `turnEndedAt`, and its `lastTurnReason` is not `aborted`;
- now − W.`turnEndedAt` > T;
- M is found among the beacons, is not running, and M's last activity time is earlier than W.`turnEndedAt`. M's last activity time depends on M's state:
  - **fresh:** the merged last activity time;
  - **dormant:** the desktop record's `lastActivityAt`, and no verdict without it;
  - **stale with its process alive:** no verdict if the process status is `busy`, otherwise the latest of the beacon time, the process file's `updatedAt` and the record's `lastActivityAt`;
  - **dead, or stale with the process gone:** no verdict;
- **(B)** M's last turn did not start after W's last turn started. A worker that messages its master mid-turn sees the master answer and go idle before the worker's own turn ends. The master has seen the latest, so this is not "nothing since". If either side lacks `turnStartedAt`, this condition is skipped;
- **(C)** W is not a coordinator: no session has W as its parent. A session with children is waiting on them, not stuck. Only spawn links count, never titles. Children still in the beacon list count, including ended ones not yet cleaned up;
- `helm.json` has no `stuck` entry for W. If it has one, that entry is used instead.
- W and M are both live (3.2). An ended, dead or archived session is judged neither as a worker nor as a master.

Helm never flags a worker it cannot be sure about: a worker that is stale, unknown, dormant, aborted by the user, a coordinator, or whose master cannot be found or judged.

**Who is the master,** in order:
1. `helm.json`'s `masterSessionId` for W;
2. the desktop record's `spawnedFrom`;
3. `projects.json`'s `master`.

If none applies, W is not checked. That is typical for CLI-only sessions. A session without a parent is never treated as a worker.

**Clearing:** nothing is stored. Each refresh recomputes the list, so an entry disappears as soon as M acts, W runs again, or any condition stops holding.

### 4.2 Pane

A stuck worker is marked in *Who is working*. *Needs you* gets one entry, "<worker> may be stuck", with the detail "Detected by Helm" and a link to the master.

### 4.3 Telling the master: pulled by the receiver, never waking it

Messages sent from a mod to another session are not guaranteed to arrive, so Helm does not rely on sending. Instead, the master's own Helm pulls what waits for it:

- On the master's `prompt.submit`, Helm appends a short context entry to that turn. The model reads it; it is not shown as a message. This happens only on the master's **next** turn, whether the user typed it or the turn started for another reason. Helm never calls `$.prompt.submit` and never starts a turn.
- **(A) Re-read before attaching:** the pane's list can be up to `refreshSeconds` old. If the snapshot holds a stuck entry and is more than 5 s old, Helm refreshes first and attaches the new result. A worker that is running again is dropped, and the minutes are recomputed. If the refresh fails, nothing is attached that turn.
- **Identity:** context is attached only in a verified master session:
  1. its `CLAUDE_CODE_HOST_SESSION_ID` starts with `local_`;
  2. its desktop record's `cliSessionId` equals this session's own id. A `-p` child that inherited the host id fails this check;
  3. the id is the master of a stuck worker (from `helm.json` or the stuck list) or the `current-master.json` session.

  Sub-agent submissions and slash commands get nothing.
- **Content:**
  - stuck workers: the worker's title and how many minutes it has been stopped, one line each;
  - pending questions (master mode): their count, their ids and the first 40 characters of each.

  Never a transcript, a report or any other session content.
- A worker whose stop is already followed by a turn of this master is not repeated.

### 4.4 Ask the master (master mode)

Helm writes the question atomically to `questions/<id>.json` as `pending` with `delivery: null`. Writing the file is the hand-over. The current master's Helm lists pending questions in that master's next turn (§4.3). The master answers by rewriting the file as `answered`, and the pane shows the answer.

As an optional speed-up, Helm also sends the question's full text once with `$.session.send` to the current master. The message stays on this machine. Its result is not recorded.

### 4.5 Gaps

While no session is running (for example after the app quits), nothing checks. A notice reaches a master only when that master runs again.

## 5. Language

The `language` option is `auto`, `en` or `zh`. `en` and `zh` are used as given. For `auto`, Helm checks these signals in order:

1. **Claude Code's `language` setting.** Chinese if it starts with `zh`, or names Chinese in English or Chinese (for example `chinese`, `mandarin`, `中文`, `简体`). Any other non-empty value means English.
2. **The first of `LC_ALL`, `LC_MESSAGES`, `LANG` that is set.** `C` and `POSIX` count as unset. Chinese when the value starts with `zh`.
3. **Otherwise English.**

The language is resolved once per load. It covers:
- the pane;
- the `/helm` replies;
- the context Helm adds to a master's turn;
- schema error text.

Data from `helm.json`, question text and titles are shown as written. All strings live in `hooks/i18n.ts`, and a test checks that no other code file spells Chinese text.

## 6. Safety boundaries

### 6.1 Reads (allow-list)

| Path | What |
| --- | --- |
| `<Helm data folder>/auto/**` | Everything, since Helm wrote it |
| `<statusRoot>/helm.json`, `current-master.json`, `questions/*.json` | Master mode |
| `<Helm install folder>/schema/*.json` | The schema |
| Desktop records: `~/Library/Application Support/Claude/claude-code-sessions/<account>/<org>/local_*.json` on macOS, on Windows `%APPDATA%\Claude\claude-code-sessions`, then `%LOCALAPPDATA%\Claude-Data\<package family>\claude-code-sessions` (both untested; folder names under `Claude-Data` are listed to find the package family) | Only names matching `^local_[A-Za-z0-9_-]+\.json$`, and only the fields in §6.2. The account and org folders come from `CLAUDE_CODE_ACCOUNT_UUID` and `CLAUDE_CODE_ORGANIZATION_UUID`, which are used to build the path and never stored or shown |
| `<config folder>/sessions/<pid>.json` | Only for pids in Helm's own beacons: whether the file exists, and at most its `status` and `updatedAt` |

If there is no records folder (Linux, CLI only), Helm quietly carries on without it. If the folder exists but a record will not read, one amber line appears.

**Never read:**
- `.key` files;
- credential files, keychains, tokens or `.env` files;
- transcripts (`*.jsonl`);
- `$.session.messages`;
- prompt text and reply text.

Every read goes through an `isReadable` / `isAutoReadable` check, and the tests record every path touched and assert this list.

### 6.2 Desktop record fields kept

`title` (up to 120 characters), `cwd`, `cliSessionId`, `isArchived`, `spawnedFrom.sessionId` and `lastActivityAt`. They are picked right after parsing, and the parsed object is dropped. Report text, summaries, previous titles and every other field are never kept, stored in `$.state` or written.

### 6.3 Writes

- **Beacons:** only the fields in §2.2, built field by field and never by spreading an event. Prompts, replies, titles and tool data are never written, and a sentinel test asserts this.
- **Questions** (master mode only): the question file in `statusRoot/questions/`.
- `projects.json` is read-only to Helm.
- The schema rejects any field outside each allow-list.

### 6.4 Commands and network

- **Commands Helm runs:**
  - `git rev-parse` (read-only);
  - `mv -f` / `move /y` and `rm -f` / `del /q`, on its own files;
  - `open` / `xdg-open` / `start` when you press **Open**.

  Arguments are paths Helm built itself.
- **Network:** Helm makes no network requests. The only message it sends is the optional local `$.session.send` in §4.4.

## 7. Platforms

| | macOS | Windows | Linux |
| --- | --- | --- | --- |
| Desktop records (titles, parent links, dormant state) | Yes, tested | Path assumed, untested | No desktop app |
| Stuck check | Spawned workers are recognised by themselves | Untested | Only with `master` in `projects.json` |
| **Open** button | `open` | `start` | No handler for `claude://` |

## 8. Tests

`claude plugin validate .` and `claude plugin test .` only. The engine's test harness has no real file system: the tests mount `fs.*`, `process.run`, `session.send` and the clock themselves. `hooks/schema-examples.ts` and `hooks/source-text.ts` are generated copies of `schema/`, `fixtures/` and `hooks/` that the tests read. Regenerate them with the scripts in `scripts/`.
