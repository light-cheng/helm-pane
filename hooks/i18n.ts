// Every word Helm shows a person or adds to a model's context, in Chinese and
// English. The two dictionaries hold the same keys; a test checks
// it, and another that no other file under hooks/ spells a CJK string.
// What the master's helm.json says (titles, features, bugs) is the user's own
// text: it is shown as written and never passes through here.
import type { EngineInterface } from 'claude-code'

export type Lang = 'zh' | 'en'
export type LangChoice = 'auto' | Lang

const zh = {
  // ── pane: session and feature marks
  statusWaiting: '在等',
  statusExternal: '等外部',
  statusStopped: '已停',
  statusDormant: '休眠',
  pillStuck: '可能卡住',
  pillPlanned: '计划',
  pillBug: 'bug',
  pillDiscussion: '待讨论',
  linkOpen: '打开 ↗',
  linkOpenSession: '打开会话 ↗',
  linkAsk: '问主控 ↗',
  hairlineAlt: '分隔线',
  // ── pane: times
  justNow: '刚刚',
  minutesAgo: (n: number) => `${n} 分钟前`,
  hoursAgo: (n: number) => `${n} 小时前`,
  daysAgo: (n: number) => `${n} 天前`,
  // ── pane: a beacon's note under a session
  unreported: '未上报',
  noHeartbeat: (n: number) => `${n} 分钟无心跳`,
  runningFor: (n: number) => `已跑 ${n} 分钟`,
  stoppedAt: (time: string) => `停于 ${time}`,
  deliverable: (what: string) => `交付：${what}`,
  // ── pane: blocks and sections
  needsYou: (n: number) => `等你处理 · ${n}`,
  idle: '空闲',
  busy: (n: number) => `${n} 个会话在干活`,
  // any worker waiting: each kind on its own, a kind with none left out
  busySplit: (running: number, external: number, waiting: number) =>
    [running && `${running} 个在跑`, external && `${external} 个等外部`, waiting && `${waiting} 个在等`].filter(Boolean).join(' · '),
  secFeatures: '它要解决什么',
  secSessions: '谁在干活',
  secChanges: '近期优化与修复',
  secIssues: 'Bug 与分歧点',
  // a fold's accessible name: what a press does, and to what
  foldOpen: (name: string) => `展开 ${name}`,
  foldClose: (name: string) => `折叠 ${name}`,
  foldLess: '收起 ▴',
  foldMore: (n: number) => `还有 ${n} 项 ▸`,
  // ── pane: empty and error states
  loading: '正在读取状态文件…',
  noBeacons: '还没有会话上报。已经开着的会话执行 /reload-plugins 后会出现在这里',
  noStatusFile: '还没有状态文件，等主控写入',
  noProjects: '还没有项目',
  versionTooNew: (v: string) => `状态文件版本 ${v} 需要更新 Helm Pane`,
  statusInvalid: '状态文件校验失败',
  statusInvalidDetail: (error: string, time: string) => `${error}。仍显示 ${time} 读到的数据。`,
  retryNext: '下次定时读取时重试',
  cannotRead: (why: string) => `读不到项目状态：${why}`,
  unknownReason: '未知原因',
  readFailedShowing: (ago: string) => `读取失败 · 显示的是 ${ago}的数据`,
  staleData: (n: number) => `数据已 ${n} 分钟未更新`,
  handingOver: '换届中',
  recordsError: '读不到桌面会话记录',
  projectsInvalid: 'projects.json 无效',
  projectsInvalidDetail: (error: string) => `${error}。整份规则已忽略。`,
  // ── pane: footer
  liveSessions: (n: number) => `实时 · ${n} 个会话`,
  masterUpdated: (ago: string) => `主控数据 · 更新于 ${ago}`,
  updated: (ago: string) => `更新于 ${ago}`,
  // ── pane: ask the master
  askPlaceholder: '问主控',
  askUnset: (how: string) => `未配置状态目录，暂时不能问主控。${how}`,
  askNoRoot: (how: string) => `未配置状态目录，问题不会送达。${how}`,
  askSamplePlaceholder: '示例数据，不会送达',
  askDemo: '现在显示的是示例数据（/helm demo），问题不会送达。再执行一次 /helm demo 切回。',
  askSample: (how: string) => `未配置状态目录，现在显示的是示例数据，问题不会送达。${how}`,
  askNoMasterPlaceholder: '找不到现任主控',
  askNoMaster: '问题会先存成文件，等主控接手后处理。',
  questionMark: '问',
  answerMark: '答',
  savedPending: '已存，等主控处理',
  answeredAgo: (ago: string) => `${ago}回答`,
  questionsLess: '收起',
  questionsEarlier: (n: number) => `更早的 ${n} 条`,
  saving: '正在保存…',
  notSaved: (why: string) => `没存上：${why}（问题还在输入框里）`,
  savedForMaster: (id: string) => `已存成 ${id}，等主控处理：主控下一次开始新一轮时会看到。`,
  savedNoMaster: (id: string) => `已存成 ${id}。找不到现任主控，等主控接手后处理。`,
  askAboutDraft: (title: string, detail?: string) => `分歧点「${title}」${detail ? `：${detail}` : ''} 你怎么看？`,
  // ── how to set the status folder (hooks/home.ts)
  configureWith: (id: string) => `在终端用 claude plugin configure ${id} 设置 statusRoot。`,
  configureMenu: '在 /plugin 菜单里给 Helm Pane 设置 statusRoot。',
  // ── Open
  exitCode: (n: number) => `退出码 ${n}`,
  cannotOpen: (why: string) => `打不开：${why}`,
  notDelivered: '没送达',
  // ── /helm
  commandDescription: '打开 Helm Pane：项目、会话和等你处理的事',
  argumentHint: '[projects]',
  argumentHintDebug: '[projects | demo]',
  opened: 'Helm Pane 已打开。',
  openedNoPlace: 'Helm Pane 已打开，但当前界面没有地方显示它。',
  demoOn: '已切到示例数据（再输入 /helm demo 切回）。',
  demoOff: '已切回实时数据。',
  // ── /helm projects
  projBuild: (build: string) => `Helm Pane 构建：${build}`,
  projRulesFile: (path: string | undefined) => `项目规则文件：${path ?? '（拿不到 Helm Pane 数据目录）'}`,
  projExists: (yes: boolean) => `存在：${yes ? '是' : '否'}`,
  projValidAbsent: '有效：—（文件不存在，按自动归组）',
  projValidNo: (why: string) => `有效：否，${why}（整份忽略）`,
  projValidYes: '有效：是',
  projAutoOff: '自动模式：关',
  projAutoUnavailable: (why: string) => `自动模式：${why}`,
  projAutoOn: (n: number, live: number, stuck: number) => `自动模式：开 · 会话 ${n} 个（实时 ${live}）· 可能卡住 ${stuck}`,
  projRecordsMissing: (n: number) => `桌面记录不可用，父会话关系缺失：${n} 个会话`,
  projRulesNone: '规则：0 条',
  projRules: (n: number) => `规则 ${n} 条：`,
  projRule: (i: number, name: string | undefined, matches: number) => `${i}. ${name ?? '（未命名）'} · match ${matches} 条`,
  projThisSession: (id: string) => `本会话：${id}`,
  // ── context added to a master's turn (hooks/inbox.ts) and the speed-up send
  ctxQuestions: (n: number) => `Helm Pane：有 ${n} 个「问主控」的问题待回答。`,
  ctxQuestion: (id: string, head: string) => `- ${id}：${head}`,
  ctxQuestionsHow: '按 Helm schema 第 5 节回答，写进对应文件。',
  ctxStuck: (title: string, minutes: number | undefined) =>
    `Helm Pane：worker ${title} 已停${minutes === undefined ? '' : ` ${minutes} 分钟`}，你之后还没有动作。`,
  nudge: (id: string, question: string) => `[Helm Pane 问主控 ${id}] ${question}`,
  // ── auto mode (hooks/auto.ts)
  autoNoDataDir: '自动模式不可用：没有数据目录',
  noDataDir: '没有数据目录',
  notReadingPath: (path: string) => `不读这个路径：${path}`,
  sessionWord: '会话',
  sessionTitle: (group: string, tail: string) => `${group} · ${tail}`,
  nameWithParent: (name: string, parent: string) => `${name}（${parent}）`,
  stuckTitle: (title: string) => `${title} 可能卡住`,
  stuckDetail: 'Helm Pane 检测',
  // ── reading the status folder (hooks/data.ts)
  notObject: '不是一个 JSON 对象',
  kindNotStatus: 'kind 不是 "status"',
  badSchemaVersion: 'schemaVersion 格式不对',
  projectN: (n: number) => `项目 ${n}`,
  untitled: '（无标题）',
  masterInvalid: (file: string) => `${file} 无效`,
  masterNoSession: (file: string) => `${file} 里没有 sessionId`,
  cannotReadPath: (path: string) => `读不到 ${path}`,
  notJson: (path: string) => `${path} 不是合法的 JSON`,
  masterTooNew: (file: string, v: string) => `${file} 的版本 ${v} 需要更新 Helm Pane`,
  projectsKind: 'projects.json · kind 应为 "helm-projects"',
  projectsTooNew: (v: string) => `projects.json · 需要更新 Helm Pane（schemaVersion ${v}）`,
  renameFailed: (why: string) => `rename 失败：${why}`,
  // ── schema errors (hooks/validate.ts); `sep` parts the path from the message
  sep: '：',
  root: '根',
  or: '或',
  listSep: '、',
  typeString: '字符串',
  typeInteger: '整数',
  typeNumber: '数字',
  typeBoolean: '布尔值',
  typeObject: '对象',
  typeArray: '数组',
  vNotAllowed: '不允许出现',
  vNoRef: (ref: string) => `schema 里找不到 ${ref}`,
  vType: (types: string) => `应为${types}`,
  vConst: (v: string) => `应为 ${v}`,
  vEnum: (v: string, list: string) => `${v} 不是可用的值（${list}）`,
  vTooShort: '不能为空或太短',
  vTooLong: (n: number) => `超过 ${n} 字`,
  vPattern: '格式不对',
  vUri: '不是合法的链接',
  vDate: '不是带时区的时间或合法日期',
  vMin: (n: number) => `不能小于 ${n}`,
  vMax: (n: number) => `不能大于 ${n}`,
  vRequired: (key: string) => `缺少必填字段 ${key}`,
  vExtra: (key: string) => `多了 schema 里没有的字段 ${key}`,
  vMinItems: (n: number) => `至少要有 ${n} 项`,
  vMaxItems: (n: number) => `最多 ${n} 项`,
  vNoneMatch: '不符合任何一种写法',
  vManyMatch: '同时符合多种写法',
  vBanned: (keys: string) => `不能带字段 ${keys}`,
  vNotForm: '不允许这种写法',
}

export type Dict = typeof zh

const en: Dict = {
  statusWaiting: 'waiting',
  statusExternal: 'external',
  statusStopped: 'stopped',
  statusDormant: 'dormant',
  pillStuck: 'maybe stuck',
  pillPlanned: 'planned',
  pillBug: 'bug',
  pillDiscussion: 'open question',
  linkOpen: 'Open ↗',
  linkOpenSession: 'Open session ↗',
  linkAsk: 'Ask master ↗',
  hairlineAlt: 'divider',
  justNow: 'just now',
  minutesAgo: n => `${n} min ago`,
  hoursAgo: n => `${n} h ago`,
  daysAgo: n => `${n} d ago`,
  unreported: 'not reporting',
  noHeartbeat: n => `no heartbeat for ${n} min`,
  runningFor: n => `running ${n} min`,
  stoppedAt: time => `stopped at ${time}`,
  deliverable: what => `deliverable: ${what}`,
  needsYou: n => `Needs you · ${n}`,
  idle: 'idle',
  busySplit: (running, external, waiting) => [running && `${running} running`, external && `${external} external`, waiting && `${waiting} waiting`].filter(Boolean).join(' · '),
  busy: n => (n === 1 ? '1 session working' : `${n} sessions working`),
  secFeatures: 'What it solves',
  secSessions: 'Who is working',
  secChanges: 'Recent fixes',
  secIssues: 'Bugs and open questions',
  foldOpen: name => `Expand ${name}`,
  foldClose: name => `Collapse ${name}`,
  foldLess: 'Less ▴',
  foldMore: n => `${n} more ▸`,
  loading: 'Reading the status files…',
  noBeacons: 'No sessions reporting yet. Sessions already open show up after /reload-plugins',
  noStatusFile: 'No status file yet; waiting for the master to write one',
  noProjects: 'No projects yet',
  versionTooNew: v => `Status file version ${v} needs a newer Helm Pane`,
  statusInvalid: 'Status file failed validation',
  statusInvalidDetail: (error, time) => `${error}. Still showing the data read at ${time}.`,
  retryNext: 'Retrying at the next refresh',
  cannotRead: why => `Can't read the project status: ${why}`,
  unknownReason: 'unknown reason',
  readFailedShowing: ago => `Read failed · showing data from ${ago}`,
  staleData: n => `No update for ${n} min`,
  handingOver: 'Master handover',
  recordsError: "Can't read the desktop session records",
  projectsInvalid: 'projects.json is invalid',
  projectsInvalidDetail: error => `${error}. All its rules are ignored.`,
  liveSessions: n => (n === 1 ? 'Live · 1 session' : `Live · ${n} sessions`),
  masterUpdated: ago => `Master data · updated ${ago}`,
  updated: ago => `Updated ${ago}`,
  askPlaceholder: 'Ask the master',
  askUnset: how => `No status folder set, so you can't ask the master yet. ${how}`,
  askNoRoot: how => `No status folder set, so questions go nowhere. ${how}`,
  askSamplePlaceholder: 'Sample data, not sent',
  askDemo: 'This is sample data (/helm demo) and questions go nowhere. Run /helm demo again to switch back.',
  askSample: how => `No status folder set: this is sample data and questions go nowhere. ${how}`,
  askNoMasterPlaceholder: 'No current master',
  askNoMaster: 'Questions are saved as files until a master takes over.',
  questionMark: 'Q',
  answerMark: 'A',
  savedPending: 'Saved, waiting for the master',
  answeredAgo: ago => `answered ${ago}`,
  questionsLess: 'Less',
  questionsEarlier: n => `${n} earlier`,
  saving: 'Saving…',
  notSaved: why => `Not saved: ${why} (the question is still in the box)`,
  savedForMaster: id => `Saved as ${id}. The master sees it when its next turn starts.`,
  savedNoMaster: id => `Saved as ${id}. No current master; it waits for one to take over.`,
  askAboutDraft: (title, detail) => `On the open question "${title}"${detail ? `: ${detail}` : ''}, what do you think?`,
  configureWith: id => `Set statusRoot in a terminal with claude plugin configure ${id}.`,
  configureMenu: 'Set statusRoot for Helm Pane in the /plugin menu.',
  exitCode: n => `exit code ${n}`,
  cannotOpen: why => `Couldn't open: ${why}`,
  notDelivered: 'not delivered',
  commandDescription: 'Open Helm Pane: projects, sessions and what needs you',
  argumentHint: '[projects]',
  argumentHintDebug: '[projects | demo]',
  opened: 'Helm Pane is open.',
  openedNoPlace: 'Helm Pane is open, but this view has no place to show it.',
  demoOn: 'Showing sample data (/helm demo again to switch back).',
  demoOff: 'Back to live data.',
  projBuild: build => `Helm Pane build: ${build}`,
  projRulesFile: path => `Project rules file: ${path ?? "(Helm Pane's data folder is unavailable)"}`,
  projExists: yes => `Exists: ${yes ? 'yes' : 'no'}`,
  projValidAbsent: 'Valid: — (no file; projects are grouped automatically)',
  projValidNo: why => `Valid: no, ${why} (the whole file is ignored)`,
  projValidYes: 'Valid: yes',
  projAutoOff: 'Auto mode: off',
  projAutoUnavailable: why => `Auto mode: ${why}`,
  projAutoOn: (n, live, stuck) => `Auto mode: on · ${n} session${n === 1 ? '' : 's'} (${live} live) · ${stuck} maybe stuck`,
  projRecordsMissing: n => `Desktop records unavailable, parent links missing: ${n} session${n === 1 ? '' : 's'}`,
  projRulesNone: 'Rules: 0',
  projRules: n => `Rules (${n}):`,
  projRule: (i, name, matches) => `${i}. ${name ?? '(unnamed)'} · ${matches} match${matches === 1 ? '' : 'es'}`,
  projThisSession: id => `This session: ${id}`,
  ctxQuestions: n => `Helm Pane: ${n} "Ask the master" question${n === 1 ? '' : 's'} waiting for an answer.`,
  ctxQuestion: (id, head) => `- ${id}: ${head}`,
  ctxQuestionsHow: 'Answer as Helm schema §5 says, in the matching file.',
  ctxStuck: (title, minutes) =>
    `Helm Pane: worker ${title} stopped${minutes === undefined ? '' : ` ${minutes} min ago`} and you have not acted since.`,
  nudge: (id, question) => `[Helm Pane question ${id}] ${question}`,
  autoNoDataDir: 'Auto mode unavailable: no data folder',
  noDataDir: 'no data folder',
  notReadingPath: path => `Not reading this path: ${path}`,
  sessionWord: 'Session',
  sessionTitle: (group, tail) => `${group} · ${tail}`,
  nameWithParent: (name, parent) => `${name} (${parent})`,
  stuckTitle: title => `${title} may be stuck`,
  stuckDetail: 'Detected by Helm Pane',
  notObject: 'not a JSON object',
  kindNotStatus: 'kind is not "status"',
  badSchemaVersion: 'schemaVersion is malformed',
  projectN: n => `Project ${n}`,
  untitled: '(untitled)',
  masterInvalid: file => `${file} is invalid`,
  masterNoSession: file => `${file} has no sessionId`,
  cannotReadPath: path => `Can't read ${path}`,
  notJson: path => `${path} is not valid JSON`,
  masterTooNew: (file, v) => `${file} version ${v} needs a newer Helm Pane`,
  projectsKind: 'projects.json · kind should be "helm-projects"',
  projectsTooNew: v => `projects.json · needs a newer Helm Pane (schemaVersion ${v})`,
  renameFailed: why => `rename failed: ${why}`,
  sep: ': ',
  root: 'root',
  or: ' or ',
  listSep: ', ',
  typeString: 'a string',
  typeInteger: 'an integer',
  typeNumber: 'a number',
  typeBoolean: 'a boolean',
  typeObject: 'an object',
  typeArray: 'an array',
  vNotAllowed: 'not allowed',
  vNoRef: ref => `${ref} is not in the schema`,
  vType: types => `should be ${types}`,
  vConst: v => `should be ${v}`,
  vEnum: (v, list) => `${v} is not one of ${list}`,
  vTooShort: 'empty or too short',
  vTooLong: n => `longer than ${n} characters`,
  vPattern: 'malformed',
  vUri: 'not a valid link',
  vDate: 'not a date, or a time with a time zone',
  vMin: n => `less than ${n}`,
  vMax: n => `greater than ${n}`,
  vRequired: key => `missing required field ${key}`,
  vExtra: key => `field ${key} is not in the schema`,
  vMinItems: n => `needs at least ${n} items`,
  vMaxItems: n => `at most ${n} items`,
  vNoneMatch: 'matches none of the allowed forms',
  vManyMatch: 'matches more than one form',
  vBanned: keys => `must not have ${keys}`,
  vNotForm: 'this form is not allowed',
}

export const DICTS: Readonly<Record<Lang, Dict>> = { zh, en }

// The language every hook of this load speaks. Set by register.tsx once the
// choice is resolved; the pure helpers read it through `t()`.
let current: Lang = 'zh'
export const t = (): Dict => DICTS[current]
export const currentLang = () => current
export const setLang = (lang: Lang) => {
  current = lang
}

export const parseChoice = (v: unknown): LangChoice => (v === 'en' || v === 'zh' ? v : 'auto')

// A locale-like word: zh_CN.UTF-8, zh-Hans, zh. C and POSIX say nothing.
const localeLang = (v: string | undefined): Lang | undefined => {
  const s = (v ?? '').trim()
  if (s === '' || /^(C|POSIX)([._@].*)?$/i.test(s)) return undefined

  return /^zh([_.@-]|$)/i.test(s) ? 'zh' : 'en'
}
// Claude Code's own `language` setting is a free word ("chinese", "简体中文",
// "zh-CN", "English"); any of them names a language, Chinese or not. Chinese:
// starts with zh, or holds chinese, mandarin, 中文, 汉语/漢語, 简体/簡體 or
// 繁体/繁體, case aside.
const settingLang = (v: unknown): Lang | undefined => {
  if (typeof v !== 'string' || v.trim() === '') return undefined
  const s = v.trim()

  return /^zh|chinese|mandarin|中文|汉语|漢語|简体|簡體|繁体|繁體/i.test(s) ? 'zh' : 'en'
}

export type LangSignals = {
  // Claude Code settings' `language` ($.settings.read({ key: 'language' }))
  setting?: unknown
  // LC_ALL, LC_MESSAGES, LANG, in POSIX precedence
  env?: { LC_ALL?: string; LC_MESSAGES?: string; LANG?: string }
}

// `auto`: Claude Code's `language` setting first, then the POSIX locale
// variables (the first one set, C and POSIX counting as unset); with none of
// them, English.
export function pickLang(choice: LangChoice, s: LangSignals = {}): Lang {
  if (choice !== 'auto') return choice
  const fromSetting = settingLang(s.setting)
  if (fromSetting) return fromSetting
  for (const name of ['LC_ALL', 'LC_MESSAGES', 'LANG'] as const) {
    const lang = localeLang(s.env?.[name])
    if (lang) return lang
  }

  return 'en'
}

export async function resolveLang($: EngineInterface, choice: LangChoice): Promise<Lang> {
  if (choice !== 'auto') return choice
  const setting = await $.settings.read({ key: 'language' }).catch(() => undefined)
  const get = (p: Promise<string | undefined>) => p.catch(() => undefined)

  return pickLang(choice, {
    setting,
    env: {
      LC_ALL: await get($.env.get('LC_ALL')),
      LC_MESSAGES: await get($.env.get('LC_MESSAGES')),
      LANG: await get($.env.get('LANG')),
    },
  })
}
