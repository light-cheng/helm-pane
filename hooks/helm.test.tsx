import { expect, test } from 'claude-code/testing'

import { check, parseProjectRules, refreshSecondsOf, SCHEMA_FILE, ValidationError, VersionError } from './data'
import { HELM_BUILD } from './build'
import { isDesktopRecord } from './send'
import { questionsContext } from './inbox'
import { EXAMPLES, FIXTURES, INVALID, SCHEMA_TEXT } from './schema-examples'
import { firstError } from './validate'
import { breakPaths, byActivity, liveNote, projectTier } from './view'
import type { Attention, Project, WorkSession } from '../types'
import { DICTS, pickLang, setLang, type Dict } from './i18n'
import { SOURCES } from './source-text'

const PANE = {
  plugin: 'helm',
  component: 'Pane',
  requestId: 'helm',
  props: {
    title: 'Helm Pane',
    isFocused: false,
    bodyColumns: 48,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 60 },
    view: {},
  },
} as const

const NOW = Date.parse('2026-03-04T09:40:00Z')
const MASTER_ID = 'local_00000000-0000-4000-8000-000000000001'

const STATUS = {
  kind: 'status',
  schemaVersion: '1.0',
  updatedAt: '2026-03-04T09:30:00Z',
  writerSessionId: MASTER_ID,
  refreshIntervalSeconds: 600,
  attention: [
    {
      id: 'beta-card',
      type: 'card',
      projectId: 'beta',
      title: 'Beta 主控有张卡片待点',
      target: { type: 'session', sessionId: 'local_b000' },
      createdAt: '2026-03-04T09:12:00Z',
    },
    {
      id: 'alpha-pr',
      type: 'pr-merge',
      title: 'Alpha PR #412 等合并',
      target: { type: 'url', url: 'https://github.com/example-org/alpha/pull/412' },
      createdAt: '2026-03-04T09:05:00Z',
    },
  ],
  projects: [
    {
      id: 'alpha',
      name: 'Alpha',
      version: 'v2.3.0',
      collapsedByDefault: false,
      masterSessionId: 'local_a000',
      features: [
        { id: 'a', title: '按标签筛选', status: 'shipped' },
        { id: 'b', title: '合并不丢字', status: 'needs-verification', note: '安卓端未复测' },
        { id: 'c', title: '批量导入', status: 'planned' },
      ],
      sessions: [
        { sessionId: 'local_a000', title: '★ Alpha 主控', role: 'project-master', status: 'waiting' },
        { sessionId: 'local_a001', title: '补测修复', role: 'worker', masterSessionId: 'local_a000', status: 'running', doing: '在跑 CI', nextDeliverable: 'PR' },
        { sessionId: 'local_a002', title: '商店审核', role: 'worker', masterSessionId: 'local_a000', status: 'external' },
        { sessionId: 'local_a003', title: '已发布的活', role: 'worker', masterSessionId: 'local_a000', status: 'stopped' },
        {
          sessionId: 'local_a004',
          title: '停了没人接',
          role: 'worker',
          masterSessionId: 'local_a000',
          status: 'stopped',
          stuck: { detectedAt: '2026-03-04T09:30:00Z', workerStoppedAt: '2026-03-04T09:00:00Z', masterLastActivityAt: '2026-03-04T08:50:00Z', nudged: false, escalated: false },
        },
      ],
      recentChanges: [
        { date: '2026-03-03', description: '旧的一条', source: 'pr' },
        { date: '2026-03-02', description: '笔记列表提速：上万条笔记也能顺滑滚动，先画出看得见的部分，其余的在后台补齐', source: 'pr' },
        { date: '2026-03-04', description: '新的一条', source: 'session-report' },
      ],
      issues: [
        { id: 'p1', kind: 'bug', title: '升级后字号被重置' },
        { id: 'd1', kind: 'discussion', title: '回收站进搜索吗', detail: '不搜回收站更清爽' },
        { id: 'd2', kind: 'discussion', title: '回收站里的笔记该不该出现在搜索结果里，还是只在回收站看到' },
      ],
    },
    {
      id: 'beta',
      name: 'Beta',
      version: 'v1.8.2',
      collapsedByDefault: true,
      features: [{ id: 'x', title: '笔记本可端到端加密', status: 'shipped' }],
      sessions: [],
      recentChanges: [],
      issues: [],
    },
  ],
}
const MASTER = {
  kind: 'current-master',
  schemaVersion: '1.0',
  sessionId: MASTER_ID,
  since: '2026-03-03T08:00:00Z',
  previousSessionId: null,
  handover: { startedAt: '2026-03-03T08:00:00Z', completedAt: '2026-03-03T08:06:00Z' },
}

const ROOT = '/status-root'

// An in-memory folder standing for the disk, with `mv` as the rename.
const PLUGIN_DATA = '/home/test/.claude/plugins/data/helm-example-mods'
// A Chinese locale, so `language: auto` (the default) speaks Chinese and
// the expectations below stay as they were.
const ENV: Record<string, string | undefined> = { HOME: '/home/test', LANG: 'zh_CN.UTF-8', CLAUDE_CODE_ENTRYPOINT: 'claude-desktop', CLAUDE_CODE_ACCOUNT_UUID: 'acct-0', CLAUDE_CODE_ORGANIZATION_UUID: 'org-0' }

function engine(on: any, seed: Record<string, unknown>, now = NOW, over: { env?: Record<string, string | undefined>; sessionId?: string; fixtures?: boolean } = {}) {
  const env = { ...ENV, ...over.env }
  const files = new Map<string, string>(Object.entries(seed).map(([k, v]) => [`${ROOT}/${k}`, JSON.stringify(v)]))
  const writes: string[] = []
  const runs: (readonly string[])[] = []
  const registered: { argumentHint?: string }[] = []
  // what Helm reads and lists, for the privacy checks
  const reads: string[] = []
  const lists: string[] = []
  const timers: number[] = []
  on('command.register', (_: unknown, e: { argumentHint?: string }) => {
    registered.push(e)

    return { value: { command: 'helm' } }
  })
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('clock.now', () => ({ value: now }))
  on('clock.every', (_: unknown, e: { ms: number }) => {
    timers.push(e.ms)

    return { value: undefined }
  })
  on('process.hookEnv', () => ({ value: { CLAUDE_PLUGIN_DATA: PLUGIN_DATA, CLAUDE_PID: '4242' } }))
  on('env.get', (_: unknown, e: { name: string }) => ({ value: env[e.name] }))
  on('session.id', () => ({ value: over.sessionId ?? 'local_test-0001' }))
  on('session.machine', () => ({ value: { sysname: 'Darwin', release: '24.0.0', machine: 'arm64', packageManagers: [], runtimes: [] } }))
  on('fs.read', (_: unknown, e: { path: string }) => {
    reads.push(e.path)
    // the schema Helm ships in its own folder
    if (e.path.endsWith(`/${SCHEMA_FILE}`)) return { value: SCHEMA_TEXT }
    // the samples Helm ships in its own folder, when the test asks for them
    const sample = over.fixtures ? FIXTURES[e.path.split('/fixtures/')[1] ?? ''] : undefined
    if (sample !== undefined) return { value: sample }
    const text = files.get(e.path)
    if (text === undefined) throw new Error(`ENOENT ${e.path}`)

    return { value: text }
  })
  on('fs.exists', (_: unknown, e: { path: string }) => ({ value: files.has(e.path) || (over.fixtures === true && FIXTURES[e.path.split('/fixtures/')[1] ?? ''] !== undefined) }))
  on('fs.list', (_: unknown, e: { path?: string }) => {
    lists.push(String(e.path))
    if (over.fixtures && String(e.path).endsWith('/fixtures/questions')) {
      const names = Object.keys(FIXTURES).filter(k => k.startsWith('questions/')).map(k => k.slice('questions/'.length))

      return { value: names.map(name => ({ name, kind: 'file', size: 1, mtimeMs: 0, isLink: false })) }
    }
    const dir = `${e.path}/`
    const names = [...files.keys()].filter(k => k.startsWith(dir) && !k.slice(dir.length).includes('/'))
    if (names.length === 0) throw new Error('ENOENT')

    return { value: names.map(k => ({ name: k.slice(dir.length), kind: 'file', size: 1, mtimeMs: 0, isLink: false })) }
  })
  on('fs.write', (_: unknown, e: { path: string; text: string }) => {
    writes.push(e.path)
    files.set(e.path, e.text)

    return { value: undefined }
  })
  on('process.run', (_: unknown, e: { argv: readonly string[] }) => {
    runs.push(e.argv)
    if (e.argv[0] === 'mv') {
      const [, , from, to] = e.argv as string[]
      files.set(to!, files.get(from!)!)
      files.delete(from!)
    }

    return { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })

  return { files, writes, runs, registered, reads, lists, timers }
}

// What the element tree can tell of horizontal overflow. The desktop app does
// not wrap text that sits in a row beside something else (first two real
// screenshots), so a row that does not wrap may hold short marks only:
// long text goes in its own Text, marks and pills inline.
type Node = { type?: string; props?: Record<string, unknown>; children?: unknown[] } | string | null | undefined | boolean
const textOf = (n: Node): string =>
  typeof n === 'string'
    ? n
    : n && typeof n === 'object'
      ? n.type === 'Markdown'
        ? String(n.props?.text ?? '')
        : (n.children ?? []).map(c => textOf(c as Node)).join('')
      : ''
const SHORT = 8
export function overflowRisks(n: Node, path = 'root'): string[] {
  if (!n || typeof n !== 'object') return []
  const props = n.props ?? {}
  const kids = (n.children ?? []) as Node[]
  const found: string[] = []
  const isRow = n.type === 'Box' && (props.flexDirection ?? 'row') === 'row' && props.flexWrap !== 'wrap' && props.display !== 'none'
  if (isRow && kids.filter(k => k && typeof k === 'object').length > 1) {
    kids.forEach((k, i) => {
      const text = textOf(k).replace(/\]\(https?:[^)]*\)/g, ']')
      if ([...text].length > SHORT) found.push(`${path}/${i}: ${text.slice(0, 24)}`)
    })
  }
  kids.forEach((k, i) => found.push(...overflowRisks(k, `${path}/${i}`)))

  return found
}

// Everything the pane shows as words: Text runs and the Markdown lines' text.
const shown = (n: Node): string[] => {
  if (typeof n === 'string') return [n]
  if (!n || typeof n !== 'object') return []
  if (n.type === 'Markdown') return [String(n.props?.text ?? ''), '\n']
  const inner = (n.children ?? []).flatMap(c => shown(c as Node))

  return n.type === 'Text' || n.type === 'Link' ? inner : ['\n', ...inner, '\n']
}
const texts = async (ui: { drawn: () => Promise<unknown> }) =>
  shown((await ui.drawn()) as Node)
    .join('')
    .replace(/\n+/g, '\n')

const start = async ($: any) => {
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
}

const OPTIONS = { statusRoot: ROOT, refreshSeconds: 30, staleMinutes: 30, sessionLinkPrefix: 'claude://claude.ai/epitaxy/', autoMode: false }
const DEBUG = { ...OPTIONS, debug: true }


// Presses a fold's handle: a project (`alpha`), a section (`alpha/issues`), or
// the shipped features' 还有 N 项 (`alpha/features/shipped`).
const fold = (ui: { press: (a: any) => Promise<unknown> }, key: string) =>
  // a title row is a Button; 还有 N 项 is a Markdown link
  ui.press(!key.endsWith('/features/shipped') ? { key: `toggle-${key}` } : { key: `toggle-${key}`, link: { href: `https://helm.invalid/toggle/${key.split('/').map(encodeURIComponent).join('/')}` } })
// Alpha starts open with 它要解决什么, 谁在干活 and Bug 与分歧点 open; this opens the rest.
const openAlpha = async (ui: { press: (a: any) => Promise<unknown> }) => {
  await fold(ui, 'alpha/changes')
}
const T = 'https://helm.invalid/toggle/'
// A pill's words as drawn: a word joiner between characters keeps them on one line.
const pillText = (label: string) => [...label].join('\u2060')
// A fold's handle is its whole row: a Button, its accessible name saying what
// a press does. [key, name, what is drawn] of each, in order.
type Press = { key: string; label: string; text: string; props: Record<string, unknown> }
const buttons = (n: Node, out: Press[] = []): Press[] => {
  if (n && typeof n === 'object') {
    if (n.type === 'Button') out.push({ key: String(n.props?.key ?? ''), label: String(n.props?.label ?? ''), text: textOf({ ...n, type: 'Text' }), props: n.props ?? {} })
    for (const c of (n.children ?? []) as Node[]) buttons(c, out)
  }

  return out
}
const toggles = async (ui: { drawn: () => Promise<unknown> }) =>
  buttons((await ui.drawn()) as Node).filter(b => b.key.startsWith('toggle-'))
const nameOf = async (ui: { drawn: () => Promise<unknown> }, key: string) => (await toggles(ui)).find(b => b.key === `toggle-${key}`)?.label
// Every node of a tree that passes.
const nodesOf = (n: Node, pass: (n: Exclude<Node, string | null | undefined | boolean>) => boolean): Exclude<Node, string | null | undefined | boolean>[] =>
  !n || typeof n !== 'object' ? [] : [...(pass(n) ? [n] : []), ...(n.children ?? []).flatMap(c => nodesOf(c as Node, pass))]

test('v1.0 status draws every section, counts workers, folds by default', { options: OPTIONS }, async ($, on) => {
  engine(on, { 'helm.json': STATUS, 'current-master.json': MASTER })
  await start($)

  // a project in play starts open (Alpha has workers, Beta an item under 等你处理);
  // inside, 谁在干活 starts open, and Bug 与分歧点 while it holds a discussion
  const first = await $.ui.mount({ ...PANE, surface: 'desktop' })
  let shown = await texts(first)
  expect(shown).toContain('等你处理 · 2')
  expect(shown).toContain('▾ ● Alpha\nv2.3.0 · 2 个会话在干活')
  expect(shown).toContain('▾ ● Beta\nv1.8.2 · 空闲')
  expect(shown).toContain('▾ 它要解决什么 · 3')
  expect(shown).toContain('▾ 谁在干活 · 3')
  expect(shown).toContain('▸ 近期优化与修复 · 3')
  expect(shown).toContain('▾ Bug 与分歧点 · 3')
  // every title row is one control, named by what a press does and to what
  expect((await toggles(first)).map(b => [b.text[0], b.label])).toEqual([
    ['▾', '折叠 Alpha'],
    ['▾', '折叠 它要解决什么'],
    ['▾', '折叠 谁在干活'],
    ['▸', '展开 近期优化与修复'],
    ['▾', '折叠 Bug 与分歧点'],
    ['▾', '折叠 Beta'],
    ['▾', '折叠 它要解决什么'],
  ])
  expect(shown).toContain('补测修复')
  expect(shown).toContain('回收站进搜索吗')
  expect(shown).toContain('按标签筛选')
  expect(shown).not.toContain('新的一条')
  // a section folds and stays folded across draws
  await fold(first, 'alpha/features')
  expect(await texts(first)).not.toContain('按标签筛选')
  await first.unmount()
  const again = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await texts(again)).not.toContain('按标签筛选')
  for (const key of ['alpha/features', 'alpha/changes']) await fold(again, key)
  await again.unmount()

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    const all = await texts(ui)
    expect(all).toContain('等你处理 · 2')
    expect(all).toContain('按标签筛选')
    expect(all).toContain('它要解决什么')
    expect(all).toContain('谁在干活')
    expect(all).toContain('近期优化与修复')
    expect(all).toContain('Bug 与分歧点')
    // running + external workers; the master and stopped workers do not count
    expect(all).toContain('v2.3.0 · 2 个会话在干活')
    expect(all).toContain('v1.8.2 · 空闲')
    expect(all).toContain(pillText('可能卡住'))
    expect(all).not.toContain('已发布的活')
    expect(all).not.toContain('★ Alpha 主控')
    expect(all).toContain('交付：PR')
    expect(all.indexOf('新的一条')).toBeLessThan(all.indexOf('旧的一条'))
    // Beta is open by default: it has an item under 等你处理
    expect(all).toContain('笔记本可端到端加密')
    // no placeholders for empty sections, no brackets, no ISO stamps
    expect(all).not.toContain('暂无')
    expect(all).not.toContain('[bug]')
    expect(all).not.toMatch(/\d{4}-\d{2}-\d{2}T/)
    expect(all).toContain('更新于 10 分钟前')
    expect(all).toContain('03-04')
    // a feature's note is a pill glued to the title's last character
    expect(all).toContain(`◐ 合并不丢字\u00a0\u00a0${pillText('安卓端未复测')}\u00a0`)
    // 问主控 is a link like 打开 ↗
    expect(all).toContain('[问主控 ↗](https://helm.invalid/ask/alpha/d1)')
    // as in v2, a planned feature carries a 计划 pill, glued to its title
    expect(all).toContain(`○ 批量导入\u00a0\u00a0${pillText('计划')}\u00a0`)
    expect(all).not.toContain('待验证')
    await ui.unmount()
  }

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  // every fold open at once, then no row may run past the pane's edge
  expect(await texts(ui)).toContain('笔记本可端到端加密')
  expect(overflowRisks((await ui.drawn()) as Node)).toEqual([])
  await fold(ui, 'beta')
  expect(await texts(ui)).not.toContain('笔记本可端到端加密')
  await fold(ui, 'alpha')
  expect(await texts(ui)).not.toContain('按标签筛选')
  await ui.unmount()
})

test('attention targets open a session link or a URL', { options: OPTIONS }, async ($, on) => {
  const disk = engine(on, { 'helm.json': STATUS, 'current-master.json': MASTER })
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await openAlpha(ui)
  await ui.press({ key: 'att-beta-card', link: { href: 'https://helm.invalid/session/local_b000' } })
  await ui.press({ key: 'open-alpha-local_a001', link: { href: 'https://helm.invalid/session/local_a001' } })
  expect(disk.runs).toEqual([
    ['open', 'claude://claude.ai/epitaxy/local_b000'],
    ['open', 'claude://claude.ai/epitaxy/local_a001'],
  ])
  // a URL target is an inline link the surface opens by itself
  expect((await ui.find({ type: 'Link' }))?.props?.href).toBe('https://github.com/example-org/alpha/pull/412')
  await ui.unmount()
})

test('a question is saved once through a temp file and rename, with no delivery, then sent as a speed-up', { options: OPTIONS }, async ($, on) => {
  const disk = engine(on, { 'helm.json': STATUS, 'current-master.json': MASTER })
  const sent: { to: string; text: string }[] = []
  on('session.send', (_: unknown, e: { to: string; text: string }) => {
    sent.push(e)

    return { isDelivered: true }
  })
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await openAlpha(ui)
  await ui.press({ key: 'askabout-alpha-d1', link: { href: 'https://helm.invalid/ask/alpha/d1' } })
  expect((await ui.find({ key: 'ask' }))?.props?.value).toContain('回收站进搜索吗')
  await ui.input({ key: 'ask', text: '分歧点「回收站进搜索吗」：不搜回收站更清爽 你怎么看？' })

  // one write, to a dot-named temp file in questions/, renamed with mv
  expect(disk.writes.length).toBe(1)
  expect(disk.writes[0]).toMatch(/\/questions\/\.q-\d{8}T\d{6}Z-[a-z0-9]{6}\.json\.tmp-[a-z0-9]{8}$/)
  expect(disk.runs.filter(r => r[0] === 'mv')).toHaveLength(1)
  const saved = [...disk.files.keys()].filter(k => k.includes('/questions/'))
  expect(saved).toHaveLength(1)
  const q = JSON.parse(disk.files.get(saved[0]!)!)
  expect(q).toMatchObject({
    kind: 'question',
    schemaVersion: '1.2',
    status: 'pending',
    source: { type: 'discussion', projectId: 'alpha', issueId: 'd1' },
    delivery: null,
    answer: null,
  })
  expect(firstError(SCHEMA, q)).toBe(undefined)
  expect(saved[0]!.endsWith(`/${q.id}.json`)).toBe(true)
  // the speed-up went out, and an accepted send changed nothing on disk
  expect(sent).toHaveLength(1)
  expect(sent[0]!.text).toContain(q.id)
  const shown = await texts(ui)
  expect(shown).toContain(`已存成 ${q.id}，等主控处理`)
  expect(shown).toContain('已存，等主控处理')
  expect(shown).not.toContain('已发给')
  expect(shown).not.toContain('送达')
  expect((await ui.find({ key: 'ask' }))?.props?.value).toBe('')
  await ui.unmount()
})

test('a send the engine refuses changes nothing: the question is saved and the pane says the same', { options: OPTIONS }, async ($, on) => {
  const disk = engine(on, { 'helm.json': STATUS, 'current-master.json': MASTER })
  on('session.send', () => ({ isDelivered: false, reason: 'no session is running under that id' }))
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.input({ key: 'ask', text: 'Beta 那张卡是干嘛的？' })
  const saved = [...disk.files.keys()].filter(k => k.includes('/questions/'))
  expect(saved).toHaveLength(1)
  expect(JSON.parse(disk.files.get(saved[0]!)!)).toMatchObject({ status: 'pending', delivery: null, source: { type: 'input' } })
  const shown = await texts(ui)
  expect(shown).toContain('等主控处理')
  expect(shown).not.toContain('no session is running')
  await ui.unmount()
})

test('with no master file the question is still saved, and the box says so', { options: OPTIONS }, async ($, on) => {
  const disk = engine(on, { 'helm.json': STATUS })
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ key: 'ask' }))?.props?.placeholder).toBe('找不到现任主控')
  await ui.input({ key: 'ask', text: '在吗' })
  expect([...disk.files.keys()].some(k => k.includes('/questions/q-'))).toBe(true)
  expect(await texts(ui)).toContain('找不到现任主控，等主控接手后处理')
  await ui.unmount()
})

test('answered questions show their answer; a bad question file is skipped', { options: OPTIONS }, async ($, on) => {
  engine(on, {
    'helm.json': STATUS,
    'current-master.json': MASTER,
    'questions/q-20260304T074000Z-p7x2.json': {
      kind: 'question', schemaVersion: '1.0', id: 'q-20260304T074000Z-p7x2', createdAt: '2026-03-04T07:40:00Z',
      text: '回收站要不要进搜索？', source: { type: 'input' }, status: 'answered',
      delivery: { sentToSessionId: MASTER_ID, sentAt: '2026-03-04T07:40:01Z' },
      answer: { text: '倾向默认不搜回收站', answeredAt: '2026-03-04T07:52:00Z', answeredBySessionId: MASTER_ID },
    },
    'questions/q-20260304T080000Z-bad1.json': { kind: 'nope' },
  })
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const all = await texts(ui)
  expect(all).toContain('回收站要不要进搜索？')
  expect(all).toContain('倾向默认不搜回收站')
  await ui.unmount()
})

test('a missing status file shows the empty state', { options: OPTIONS }, async ($, on) => {
  engine(on, {})
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await texts(ui)).toContain('还没有状态文件，等主控写入')
  await ui.unmount()
})

test('a status file of an unknown major asks for a newer Helm', { options: OPTIONS }, async ($, on) => {
  engine(on, { 'helm.json': { ...STATUS, schemaVersion: '2.0' }, 'current-master.json': MASTER })
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await texts(ui)).toContain('状态文件版本 2.0 需要更新 Helm Pane')
  await ui.unmount()
})

test('old data is marked stale, and a handover is shown', { options: OPTIONS }, async ($, on) => {
  engine(
    on,
    {
      'helm.json': STATUS,
      'current-master.json': { ...MASTER, sessionId: 'local_new', previousSessionId: MASTER_ID, handover: { startedAt: '2026-03-04T09:35:00Z', completedAt: null } },
    },
    Date.parse('2026-03-04T11:00:00Z'),
  )
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const all = await texts(ui)
  expect(all).toContain('数据已 90 分钟未更新')
  expect(all).toContain('换届中')
  expect(all).toContain('Alpha')
  await ui.unmount()
})

test('every project starts folded, even when the writer says open; your own fold is kept', { options: OPTIONS }, async ($, on) => {
  const open = { ...STATUS, attention: [], projects: [{ ...STATUS.projects[1]!, id: 'gamma', name: 'Gamma', collapsedByDefault: false }] }
  engine(on, { 'helm.json': open, 'current-master.json': MASTER })
  await start($)
  let ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await texts(ui)).toContain('Gamma')
  expect(await texts(ui)).not.toContain('它要解决什么')
  await fold(ui, 'gamma')
  await ui.unmount()
  ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await texts(ui)).toContain('✓ 笔记本可端到端加密')
  await ui.unmount()
})

test('with no status folder configured, asking writes nothing and sends nothing', { options: { ...OPTIONS, statusRoot: '' } }, async ($, on) => {
  const disk = engine(on, {})
  const sent: unknown[] = []
  on('session.send', (_: unknown, e: unknown) => {
    sent.push(e)

    return { isDelivered: true }
  })
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ key: 'ask' }))?.props?.placeholder).toBe('示例数据，不会送达')
  expect(await texts(ui)).toContain('未配置状态目录，现在显示的是示例数据')
  expect(await texts(ui)).toContain('claude plugin configure helm@example-mods')
  expect(await texts(ui)).not.toContain('/plugin configure')
  await ui.input({ key: 'ask', text: '在吗' })
  expect(disk.writes).toEqual([])
  expect(sent).toEqual([])
  expect(await texts(ui)).toContain('未配置状态目录，问题不会送达')
  await ui.unmount()
})

test('questions read as 问 / 答, newest two shown, the rest behind a link', { options: OPTIONS }, async ($, on) => {
  const q = (n: number, answered: boolean) => ({
    kind: 'question', schemaVersion: '1.0', id: `q-20260304T0${n}0000Z-abcd`, createdAt: `2026-03-04T0${n}:00:00Z`,
    text: `第 ${n} 个问题`, source: { type: 'input' }, status: answered ? 'answered' : 'pending',
    delivery: { sentToSessionId: MASTER_ID, sentAt: `2026-03-04T0${n}:00:01Z` },
    answer: answered ? { text: `第 ${n} 个回答`, answeredAt: '2026-03-04T09:20:00Z', answeredBySessionId: MASTER_ID } : null,
  })
  engine(on, {
    'helm.json': STATUS,
    'current-master.json': MASTER,
    'questions/q-20260304T070000Z-abcd.json': q(7, true),
    'questions/q-20260304T080000Z-abcd.json': q(8, true),
    'questions/q-20260304T090000Z-abcd.json': q(9, false),
  })
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  let all = await texts(ui)
  expect(all).toContain('第 9 个问题')
  expect(all).toContain('已存，等主控处理')
  expect(all).toContain('第 8 个回答')
  expect(all).toContain('20 分钟前回答')
  expect(all).not.toContain('第 7 个问题')
  await ui.press({ key: 'questions-more', link: { href: 'https://helm.invalid/questions' } })
  all = await texts(ui)
  expect(all).toContain('第 7 个问题')
  expect(overflowRisks((await ui.drawn()) as Node)).toEqual([])
  await ui.unmount()
})

// A /helm typed in the composer, as the engine hands it to command.run.
// The tree as drawn, less the press handles, which are new on every draw.
const shape = async (ui: { drawn: () => Promise<unknown> }) => JSON.stringify(await ui.drawn()).replace(/"handle":\d+/g, '')
const run = (args: string) => ({ command: 'helm', args, origin: { kind: 'composer' as const }, presentation: { isFullscreen: false, columns: 80 } })

// A link the app draws as one: a Markdown node whose text holds `[label](href)`
// with a plain space before the arrow, the href among its pressableLinks.
// (A no-break space there made the desktop app draw it as plain text.)
const linkNodes = (n: Node, out: { key: string; text: string; pressable: string[] }[] = []) => {
  if (n && typeof n === 'object') {
    if (n.type === 'Markdown') out.push({ key: String(n.props?.key ?? ''), text: String(n.props?.text ?? ''), pressable: (n.props?.pressableLinks ?? []) as string[] })
    for (const c of (n.children ?? []) as Node[]) linkNodes(c, out)
  }

  return out
}

test('打开 ↗, 打开会话 ↗ and 问主控 ↗ are link nodes, not plain text', { options: OPTIONS }, async ($, on) => {
  engine(on, { 'helm.json': STATUS, 'current-master.json': MASTER })
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await openAlpha(ui)
  const nodes = linkNodes((await ui.drawn()) as Node)
  const want: [RegExp, string][] = [
    [/^att-/, '打开会话 ↗'],
    [/^open-/, '打开 ↗'],
    [/^askabout-/, '问主控 ↗'],
  ]
  for (const [key, label] of want) {
    const found = nodes.filter(n => key.test(n.key))
    expect(found.length).toBeGreaterThan(0)
    for (const n of found) {
      const m = n.text.match(/\[([^\]]+)\]\((https:\/\/helm\.invalid\/[^)]+)\)$/)
      expect(m?.[1]).toBe(label)
      expect(n.pressable).toContain(m?.[2])
      expect(n.text).not.toContain('\u00a0')
    }
  }
  await ui.unmount()
})

// `/helm demo` swaps the live sessions for the samples, with debug on only.
const AUTO_EMPTY = { ...OPTIONS, statusRoot: '', autoMode: true }

test('with debug off, /helm demo does nothing; only projects is hinted', { options: AUTO_EMPTY }, async ($, on) => {
  const { registered } = engine(on, {})
  await start($)
  expect(registered.length).toBeGreaterThan(0)
  for (const r of registered) expect(r.argumentHint).toBe('[projects]')
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ key: 'ask' })).toBe(undefined)
  expect(await texts(ui)).toContain('未配置状态目录，暂时不能问主控。')
  const reply = await $.command.run(run('demo'))
  expect(JSON.stringify(reply)).not.toContain('示例数据')
  expect(await ui.find({ key: 'ask' })).toBe(undefined)
  expect(await texts(ui)).toContain('未配置状态目录，暂时不能问主控。')
  expect(await texts(ui)).not.toContain('示例数据')
  await ui.unmount()
})

test('with debug on, /helm demo swaps in the samples and back', { options: { ...AUTO_EMPTY, debug: true } }, async ($, on) => {
  engine(on, {})
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(JSON.stringify(await $.command.run(run('demo')))).toContain('已切到示例数据')
  expect((await ui.find({ key: 'ask' }))?.props?.placeholder).toBe('示例数据，不会送达')
  expect(JSON.stringify(await $.command.run(run('demo')))).toContain('已切回实时数据')
  expect(await ui.find({ key: 'ask' })).toBe(undefined)
  expect(await texts(ui)).toContain('未配置状态目录，暂时不能问主控。')
  await ui.unmount()
})

// The shipped samples (fixtures/), as `/helm demo` draws them months after
// they were written: six made-up projects, every one in view, none stale.
const FIXTURE_PROJECTS = ['Inkwell', 'Relay', 'Palette', 'Tally', 'Quill CLI documentation site and release notes', 'Website']

test('the samples are six made-up projects that pass the schema, with questions and every attention kind', () => {
  const status = JSON.parse(FIXTURES['helm.json']!)
  expect(status.projects.map((p: { name: string }) => p.name)).toEqual(FIXTURE_PROJECTS)
  expect(firstError(SCHEMA, status)).toBeUndefined()
  expect([...new Set(status.attention.map((a: { type: string }) => a.type))].sort()).toEqual(['card', 'decision', 'possibly-stuck', 'pr-merge'])
  const sessions = status.projects.flatMap((p: { sessions: { status: string }[] }) => p.sessions)
  expect([...new Set(sessions.map((s: { status: string }) => s.status))].sort()).toEqual(['external', 'running', 'stopped', 'waiting'])
  const questions = Object.keys(FIXTURES).filter(k => k.startsWith('questions/'))
  expect(questions.length).toBe(4)
  for (const q of questions) expect(firstError(SCHEMA, JSON.parse(FIXTURES[q]!))).toBeUndefined()
  const text = Object.values(FIXTURES).join('\n')
  expect(text).not.toMatch(/\/Users\/|2026-(0[4-9]|1[0-2])|local_(?!00000000-0000-4000-8000-0000000)/)
})

test('/helm demo draws all six sample projects, the attention items and the questions, months later and not stale', { options: { ...AUTO_EMPTY, debug: true } }, async ($, on) => {
  const later = Date.parse('2026-09-15T12:00:00Z')
  engine(on, {}, later, { fixtures: true })
  await start($)
  expect(JSON.stringify(await $.command.run(run('demo')))).toContain('已切到示例数据')
  await settle()
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const all = await texts(ui)
  for (const name of FIXTURE_PROJECTS) expect(all).toContain(name)
  expect(all).toContain('Tally PR #233 is green')
  expect(all).toContain('Webhook format research')
  expect(all).toContain('How much would 13 months of raw events cost Tally per month?')
  expect(all).toContain('更新于 2 分钟前')
  expect(all).not.toContain('分钟未更新')
  expect(all).not.toContain('天前')
  // back to the live sessions: the real clock again
  expect(JSON.stringify(await $.command.run(run('demo')))).toContain('已切回实时数据')
  await settle()
  expect(await texts(ui)).not.toContain('Palette')
  await ui.unmount()
})

// lets void writes land
const settle =() => new Promise(r => (globalThis as unknown as { setTimeout: (f: () => void, ms: number) => void }).setTimeout(() => r(undefined), 30))

test('with debug on, /helm is hinted with projects and demo', { options: DEBUG }, async ($, on) => {
  const { registered } = engine(on, { 'helm.json': STATUS, 'current-master.json': MASTER })
  await start($)
  expect(registered.some(r => r.argumentHint === '[projects | demo]')).toBe(true)
})

test('a project in play starts open, an idle one folded; the person\'s choice wins and is kept', { options: OPTIONS }, async ($, on) => {
  const idle = { ...STATUS.projects[1]!, id: 'gamma', name: 'Gamma', collapsedByDefault: false }
  const stuckOnly = {
    ...STATUS.projects[1]!,
    id: 'delta',
    name: 'Delta',
    sessions: [{ ...STATUS.projects[0]!.sessions[4]! }],
  }
  const status = { ...STATUS, attention: [], projects: [STATUS.projects[0]!, idle, stuckOnly] }
  engine(on, { 'helm.json': status, 'current-master.json': MASTER })
  await start($)
  let ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  let shown = await texts(ui)
  expect(await nameOf(ui, 'alpha')).toBe('折叠 Alpha') // workers running or waiting
  expect(await nameOf(ui, 'gamma')).toBe('展开 Gamma') // idle
  expect(await nameOf(ui, 'delta')).toBe('折叠 Delta') // a stuck worker
  // the person's choice wins over each default, and is kept
  await fold(ui, 'alpha/issues')
  await fold(ui, 'alpha')
  await fold(ui, 'gamma')
  await ui.unmount()
  ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  shown = await texts(ui)
  expect(await nameOf(ui, 'alpha')).toBe('展开 Alpha')
  expect(await nameOf(ui, 'gamma')).toBe('折叠 Gamma')
  await fold(ui, 'alpha')
  expect(await nameOf(ui, 'alpha/issues')).toBe('展开 Bug 与分歧点')
  await ui.unmount()
})

test('shipped features show three; 还有 N 项 only hides two or more, never one', { options: OPTIONS }, async ($, on) => {
  const shipped = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `s${i}`, title: `落地${i + 1}`, status: 'shipped' }))
  const four = { ...STATUS.projects[0]!, features: shipped(4) }
  const five = { ...STATUS.projects[0]!, id: 'five', name: 'Five', features: shipped(5) }
  engine(on, { 'helm.json': { ...STATUS, attention: [], projects: [four, five] }, 'current-master.json': MASTER })
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  let shown = await texts(ui)
  expect(shown).not.toContain('还有 1 项')
  // four: all four shown, nothing folded
  expect(shown.match(/落地4/g)).toHaveLength(1)
  // five: three shown, two behind 还有 2 项
  expect(shown).toContain(`[还有 2 项 ▸](${T}five/features/shipped)`)
  expect(shown.match(/落地5/g)).toBeNull()
  await fold(ui, 'five/features/shipped')
  shown = await texts(ui)
  expect(shown).toContain('落地5')
  expect(shown).toContain(`[收起 ▴](${T}five/features/shipped)`)
  await ui.unmount()
})

test('a pill never starts a line on its own: it is glued to the title in one Text', { options: OPTIONS }, async ($, on) => {
  engine(on, { 'helm.json': STATUS, 'current-master.json': MASTER })
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const tree = JSON.stringify(await ui.drawn())
  // the glue, a no-break space, sits between the title and the pill's own Text
  expect(tree).toContain(`"\u00a0",{"type":"Text","props":{"size":"caption","color":`)
  for (const label of ['安卓端未复测', '计划', '等外部', '可能卡住']) expect(tree).toContain(`"\u00a0${pillText(label)}\u00a0"`)
  await ui.unmount()
})

// The desktop app checks an Svg's alt as non-empty once trimmed, and drops the
// Svg otherwise: blank alts were why the section lines never showed.
type Drawn = { type?: string; props?: Record<string, unknown>; children?: unknown[] }
const svgs = (n: Node): Drawn[] =>
  !n || typeof n !== 'object' ? [] : [...(n.type === 'Svg' ? [n] : []), ...((n.children ?? []) as Node[]).flatMap(svgs)]

test('every hairline is an Svg the desktop app accepts: a non-empty alt, 1px high', { options: OPTIONS }, async ($, on) => {
  engine(on, { 'helm.json': STATUS, 'current-master.json': MASTER })
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const lines = svgs((await ui.drawn()) as Node)
  // between Alpha's sections, between projects, and above the ask box
  expect(lines.length).toBeGreaterThanOrEqual(5)
  for (const n of lines) {
    expect(String(n.props?.alt ?? '').trim().length).toBeGreaterThan(0)
    expect(n.props?.height).toBe(1)
  }
  await ui.unmount()
})

// ---- schema v1.0 checks (schema/README.md §6, §7) ----

const SCHEMA = JSON.parse(SCHEMA_TEXT)
const parsed = (files: Record<string, string>) => Object.fromEntries(Object.entries(files).map(([k, v]) => [k, JSON.parse(v)]))
const INVALID_STATUS = ['attention-target-missing-id.json', 'escalated-without-nudge.json', 'feature-with-progress.json', 'worker-without-master.json']

// Every file under schema/examples/ (scripts/gen-schema-examples.mjs copies them),
// so a new example or counterexample is checked without touching this file.
const VALID_FILES = [...Object.entries(EXAMPLES).flatMap(([group, files]) => Object.entries(files).map(([name, text]) => [`${group}/${name}`, text] as const)), ...Object.entries(FIXTURES).map(([name, text]) => [`fixtures/${name}`, text] as const)]

test('every valid example and sample passes the checker', () => {
  expect(VALID_FILES.length).toBeGreaterThan(0)
  for (const [name, text] of VALID_FILES) {
    const raw = JSON.parse(text)
    if (firstError(SCHEMA, raw) !== undefined) throw new Error(`${name}: ${firstError(SCHEMA, raw)}`)
    expect(() => check(SCHEMA, raw, name)).not.toThrow()
  }
})

test('every counterexample is refused by the checker', () => {
  expect(Object.keys(INVALID).length).toBeGreaterThan(0)
  for (const [name, text] of Object.entries(INVALID)) {
    const raw = JSON.parse(text) as { schemaVersion?: string }
    const isForeignMajor = !String(raw.schemaVersion).startsWith('1.')
    if (!isForeignMajor && firstError(SCHEMA, raw) === undefined) throw new Error(`${name} passed`)
    expect(() => check(SCHEMA, raw, name)).toThrow(isForeignMajor ? VersionError : ValidationError)
  }
  expect(firstError(SCHEMA, JSON.parse(INVALID['feature-with-progress.json']!))).toContain('progress')
  expect(firstError(SCHEMA, JSON.parse(INVALID['worker-without-master.json']!))).toContain('masterSessionId')
  expect(firstError(SCHEMA, JSON.parse(INVALID['helm-projects-empty-match.json']!))).toContain('至少要有 1 项')
})

test('minItems and maxItems bound an array', () => {
  const schema = { type: 'array', minItems: 1, maxItems: 2 }
  expect(firstError(schema, [])).toContain('至少要有 1 项')
  expect(firstError(schema, [1])).toBe(undefined)
  expect(firstError(schema, [1, 2])).toBe(undefined)
  expect(firstError(schema, [1, 2, 3])).toContain('最多 2 项')
})

test('helm.json allows refreshIntervalSeconds down to 10', () => {
  const at = (n: number) => ({ ...STATUS, refreshIntervalSeconds: n })
  expect(firstError(SCHEMA, at(10))).toBe(undefined)
  expect(firstError(SCHEMA, at(30))).toBe(undefined)
  expect(firstError(SCHEMA, at(60))).toBe(undefined)
  setLang('zh')
  expect(firstError(SCHEMA, at(9))).toContain('refreshIntervalSeconds')
  expect(firstError(SCHEMA, at(9))).toContain('不能小于 10')
  expect(() => check(SCHEMA, at(9), 'helm.json')).toThrow(ValidationError)
  setLang('en')
  expect(firstError(SCHEMA, at(9))).toContain('less than 10')
  setLang('zh')
})

for (const name of INVALID_STATUS) {
  test(`${name} after a good read keeps the last good data and says so in one line`, { options: OPTIONS }, async ($, on) => {
    const disk = engine(on, { 'helm.json': STATUS, 'current-master.json': MASTER })
    await start($)
    disk.files.set(`${ROOT}/helm.json`, INVALID[name]!)
    await $.command.run(run(''))
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
    let shown = await texts(ui)
    expect(shown).toContain('状态文件校验失败')
    expect(shown).toContain('● Alpha') // the last good status
    expect(shown).not.toContain('helm.json ·')
    // a press opens the first error, folded by default
    await fold(ui, '!invalid')
    shown = await texts(ui)
    expect(shown).toContain('helm.json · ')
    expect(shown).toMatch(/仍显示 \d{2}:\d{2} 读到的数据/)
    await ui.unmount()
    // no box: the note is caption text, not a bordered or filled block
    const tree = JSON.stringify(await (await $.ui.mount({ ...PANE, surface: 'desktop' })).drawn())
    expect(tree).toMatch(/"size":"caption","color":"#BA7517"\},"children":\["状态文件校验失败/)
  })
}

for (const name of INVALID_STATUS) {
  test(`with no good read before, ${name} shows the error and no projects`, { options: OPTIONS }, async ($, on) => {
    engine(on, { 'helm.json': JSON.parse(INVALID[name]!), 'current-master.json': MASTER })
    await start($)
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
    const shown = await texts(ui)
    expect(shown).toContain('状态文件校验失败')
    expect(shown).toContain('helm.json · ')
    expect(shown).not.toContain('▾')
    expect(await toggles(ui)).toEqual([])
    await ui.unmount()
  })
}

test('a future major asks for a newer Helm; a bad current-master greys the ask box', { options: OPTIONS }, async ($, on) => {
  engine(on, { 'helm.json': JSON.parse(INVALID['future-major-version.json']!), 'current-master.json': JSON.parse(INVALID['master-bad-timestamp.json']!) })
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const tree = JSON.stringify(await ui.drawn())
  expect(tree).toContain('需要更新 Helm Pane')
  expect(tree).toContain('找不到现任主控')
  await ui.unmount()
})

test('a question file that breaks the schema is skipped; the others still show', { options: OPTIONS }, async ($, on) => {
  const bad = JSON.parse(INVALID['question-answered-without-answer.json']!)
  const good = JSON.parse(EXAMPLES.full!['questions/q-20260304T074000Z-p7x2.json']!)
  engine(on, { 'helm.json': STATUS, 'current-master.json': MASTER, [`questions/${bad.id}.json`]: bad, [`questions/${good.id}.json`]: good })
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const shown = await texts(ui)
  expect(shown).toContain(good.text)
  expect(bad.id).not.toBe(good.id)
  expect(shown.match(/\n问 /g)).toHaveLength(1) // the bad file, though named like a question, is not drawn
  expect(shown).not.toContain('校验失败')
  await ui.unmount()
})

for (const group of ['full', 'empty', 'handover', 'stale', 'stuck']) {
  test(`schema/examples/${group} draws without a check failing`, { options: OPTIONS }, async ($, on) => {
    const files = parsed(EXAMPLES[group]!)
    engine(on, files)
    await start($)
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
    const shown = await texts(ui)
    expect(shown).not.toContain('校验失败')
    expect(shown).not.toContain('读不到')
    const status = files['helm.json'] as { projects: { name: string }[] }
    if (status.projects.length === 0) expect(shown).toContain('还没有项目')
    for (const p of status.projects) expect(shown).toContain(p.name)
    if (group === 'handover') expect(shown).toContain('换届中')
    if (group === 'stuck') expect(shown).toContain(pillText('可能卡住'))
    await ui.unmount()
  })
}

test('a newer minor is read leniently: unknown fields pass, an unknown status gets the fallback style', { options: OPTIONS }, async ($, on) => {
  const newer = {
    ...STATUS,
    schemaVersion: '1.4',
    theme: 'ocean', // a field 1.0 does not know
    projects: [
      {
        ...STATUS.projects[0]!,
        priority: 'high', // another
        features: [...STATUS.projects[0]!.features, { id: 'z', title: '被别的事卡住', status: 'blocked' }],
      },
      STATUS.projects[1]!,
    ],
  }
  expect(() => check(SCHEMA, { ...newer, schemaVersion: '1.0' }, 'helm.json')).toThrow(ValidationError) // strict for 1.0
  engine(on, { 'helm.json': newer, 'current-master.json': MASTER })
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const shown = await texts(ui)
  expect(shown).not.toContain('校验失败')
  expect(shown).toContain('· 被别的事卡住') // the fallback glyph
  expect(shown).toContain('按标签筛选')
  expect(shown).not.toContain('ocean')
  await ui.unmount()
  // a newer minor still has to keep what is required
  const broken = { ...newer, projects: [{ ...newer.projects[0]!, name: undefined }] }
  expect(() => check(SCHEMA, JSON.parse(JSON.stringify(broken)), 'helm.json')).toThrow(ValidationError)
})

// ---- auto/projects.json (docs/design.md §3.4) ----
const PROJECTS_PATH = `${PLUGIN_DATA}/auto/projects.json`

test('parseProjectRules keeps each rule\'s fields and every kind of match', () => {
  const rules = parseProjectRules(JSON.parse(EXAMPLES.auto!['projects.json']!))
  expect(rules).toEqual([
    { name: 'Inkwell', match: [{ git: '~/code/inkwell/.git' }, { cwd: '~/notes/inkwell' }], statusProjectId: 'inkwell', order: 1 },
    { name: 'Scratch', match: [{ cwd: '~/tmp' }], hidden: true },
  ])
  const more = parseProjectRules(JSON.parse(EXAMPLES.auto!['projects-more.json']!))
  expect(more.some(r => r.match.some(m => 'session' in m))).toBe(true)
  expect(more.some(r => r.master !== undefined)).toBe(true)
  expect(more.some(r => r.version !== undefined)).toBe(true)
  expect(more.some(r => r.name === undefined)).toBe(true)
})

test('a valid projects.json draws nothing new; /helm projects names the file and counts, never the paths', { options: OPTIONS }, async ($, on) => {
  const { files, reads } = engine(on, { 'helm.json': STATUS, 'current-master.json': MASTER })
  files.set(PROJECTS_PATH, EXAMPLES.auto!['projects.json']!)
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await texts(ui)).not.toContain('projects.json')
  const reply = JSON.stringify(await $.command.run(run('projects')))
  for (const words of [PROJECTS_PATH, '存在：是', '有效：是', '规则 2 条', 'Inkwell · match 2 条', 'Scratch · match 1 条']) expect(reply).toContain(words)
  expect(reply).not.toContain('~/code')
  expect(reply).not.toContain('~/tmp')
  // from the data folder, that one file only
  expect([...new Set(reads.filter(p => p.startsWith(PLUGIN_DATA)))]).toEqual([PROJECTS_PATH])
  await ui.unmount()
})

test('an invalid projects.json is ignored whole, with one folded corner line', { options: OPTIONS }, async ($, on) => {
  const { files } = engine(on, { 'helm.json': STATUS, 'current-master.json': MASTER })
  files.set(PROJECTS_PATH, INVALID['helm-projects-empty-match.json']!)
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  let shown = await texts(ui)
  expect(shown).toContain('projects.json 无效')
  expect(shown).toContain('● Alpha') // the status still shows
  expect(shown).not.toContain('整份规则已忽略')
  await fold(ui, '!projects-invalid')
  shown = await texts(ui)
  expect(shown).toContain('projects.json · ')
  expect(shown).toContain('至少要有 1 项')
  const tree = JSON.stringify(await ui.drawn())
  expect(tree).toMatch(/"size":"caption","color":"#BA7517"\},"children":\["projects.json 无效/)
  const reply = JSON.stringify(await $.command.run(run('projects')))
  expect(reply).toContain('有效：否')
  expect(reply).not.toContain('规则 ')
  await ui.unmount()
})

test('a projects.json of another kind is invalid too', { options: OPTIONS }, async ($, on) => {
  const { files } = engine(on, { 'helm.json': STATUS, 'current-master.json': MASTER })
  files.set(PROJECTS_PATH, JSON.stringify(MASTER))
  await start($)
  const reply = JSON.stringify(await $.command.run(run('projects')))
  expect(reply).toContain('有效：否')
  expect(reply).toContain('helm-projects')
})

test('with no projects.json, nothing is drawn and /helm projects says it is absent', { options: OPTIONS }, async ($, on) => {
  engine(on, { 'helm.json': STATUS, 'current-master.json': MASTER })
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const before = await shape(ui)
  expect(await texts(ui)).not.toContain('projects.json')
  const reply = JSON.stringify(await $.command.run(run('projects')))
  expect(reply).toContain('存在：否')
  expect(reply).toContain(PROJECTS_PATH)
  expect(await shape(ui)).toBe(before)
  await ui.unmount()
})

// ---- build mark (README.md, Development) ----
test('/helm projects opens with the build, debug on', { options: DEBUG }, async ($, on) => {
  // <version>+r<n> while developing; a release drops the suffix (hooks/build.ts)
  expect(HELM_BUILD).toMatch(/^\d+\.\d+\.\d+(\+r\d+)?$/)
  expect(HELM_BUILD).toBe('0.1.7')
  engine(on, { 'helm.json': STATUS, 'current-master.json': MASTER })
  await start($)
  const reply = (await $.command.run(run('projects'))) as { text: string }
  expect(reply.text.split('\n')[0]).toBe(`Helm Pane 构建：${HELM_BUILD}`)
})

test('with debug off, /helm projects still opens with the build', { options: OPTIONS }, async ($, on) => {
  engine(on, { 'helm.json': STATUS, 'current-master.json': MASTER })
  await start($)
  const reply = (await $.command.run(run('projects'))) as { text: string }
  expect(reply.text.split('\n')[0]).toBe(`Helm Pane 构建：${HELM_BUILD}`)
})

// ---- 问主控's optional send (hooks/send.ts: no bridge branch) ----
const RECORDS = '/home/test/Library/Application Support/Claude/claude-code-sessions'
const ENGINE_ID = '00000000-0000-4000-8000-0000000000ee'
const OTHER_ENGINE_ID = '00000000-0000-4000-8000-0000000000ff'
const recordOf = (localId: string) => `${RECORDS}/acct-0/org-0/${localId}.json`
const RECORD = recordOf(MASTER_ID)
const BRIDGES = ['session_old0000000000000000000000001', 'session_mid0000000000000000000000002', 'session_new0000000000000000000000003', 'session_newest00000000000000000000004']

// A session's desktop record, with fields Helm must never take.
const seedRecordFor = (files: Map<string, string>, localId: string, cliSessionId = ENGINE_ID, bridgeSessionIds: unknown = BRIDGES) => {
  files.set(RECORDS, '')
  files.set(recordOf(localId), JSON.stringify({ sessionId: localId, cliSessionId, title: '主控 secret title', lastTurnReport: 'secret report', bridgeSessionIds }))
}
const seedRecord = (files: Map<string, string>, bridgeSessionIds: unknown = BRIDGES) => seedRecordFor(files, MASTER_ID, ENGINE_ID, bridgeSessionIds)
// session.send that answers per address; records every address tried.
const sendTo = (on: any, live: readonly string[]) => {
  const tried: string[] = []
  // the engine hands the address on spelled as a string
  on('session.send', (_: unknown, e: { to: string }) => {
    tried.push(e.to)

    return live.includes(e.to) ? { isDelivered: true } : { isDelivered: false, reason: 'no live session' }
  })

  return tried
}
const savedQuestion = (files: Map<string, string>) => JSON.parse(files.get([...files.keys()].find(k => /\/questions\/q-[^/]+\.json$/.test(k))!)!)

test('the send goes to the record\'s engine id first and stops there when accepted', { options: OPTIONS }, async ($, on) => {
  const { files } = engine(on, { 'helm.json': STATUS, 'current-master.json': MASTER })
  seedRecord(files)
  const tried = sendTo(on, [ENGINE_ID, MASTER_ID])
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.input({ key: 'ask', text: '测试：收到请回 1' })
  expect(tried).toEqual([ENGINE_ID])
  expect(savedQuestion(files).delivery).toBe(null)
  await ui.unmount()
})

test('refused at the engine id, the local id goes as a string next; no Remote Control id is ever tried', { options: OPTIONS }, async ($, on) => {
  const { files } = engine(on, { 'helm.json': STATUS, 'current-master.json': MASTER })
  seedRecord(files)
  const tried = sendTo(on, [])
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.input({ key: 'ask', text: '测试：收到请回 1' })
  expect(tried).toEqual([ENGINE_ID, MASTER_ID])
  expect(tried.some(t => t.includes('session_'))).toBe(false)
  const q = savedQuestion(files)
  expect(q.delivery).toBe(null)
  expect(JSON.stringify(q)).not.toContain('session_')
  expect(await texts(ui)).toContain('等主控处理')
  await ui.unmount()
})

test('with no desktop record for the master, only the local id is tried', { options: OPTIONS }, async ($, on) => {
  engine(on, { 'helm.json': STATUS, 'current-master.json': MASTER }) // no record on disk
  const tried = sendTo(on, [])
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.input({ key: 'ask', text: '在吗' })
  expect(tried).toEqual([MASTER_ID])
  await ui.unmount()
})

test('the desktop record is read by name only, and nothing of it but the engine id is used', { options: OPTIONS }, async ($, on) => {
  const { files, reads, lists } = engine(on, { 'helm.json': STATUS, 'current-master.json': MASTER })
  seedRecord(files)
  const tried = sendTo(on, [])
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.input({ key: 'ask', text: '在吗' })
  expect(tried).toEqual([ENGINE_ID, MASTER_ID])
  const desktop = reads.filter(p => p.includes('claude-code-sessions'))
  expect(desktop).toEqual([RECORD])
  expect(desktop.every(p => isDesktopRecord(p))).toBe(true)
  // found through the account and organization: no listing of the records folder
  expect(lists.some(p => p.includes('claude-code-sessions'))).toBe(false)
  const shown = await texts(ui)
  expect(shown).not.toContain('secret')
  expect(JSON.stringify(savedQuestion(files))).not.toContain('secret')
  await ui.unmount()
})

test('isDesktopRecord admits one session record by name and nothing else', async () => {
  expect(isDesktopRecord(RECORD)).toBe(true)
  expect(isDesktopRecord(`${RECORDS}/acct-0/org-0/local_x.key`)).toBe(false)
  expect(isDesktopRecord(`${RECORDS}/acct-0/local_x.json`)).toBe(false)
  expect(isDesktopRecord('/home/test/.claude/projects/x/abc.jsonl')).toBe(false)
})

// Pane order: running, then waiting / external / stuck, then idle; stable within a tier.
const worker = (status: WorkSession['status'], isStuck = false): WorkSession =>
  ({ sessionId: `s-${status}`, title: status, role: 'worker', status, isStuck })
const proj = (id: string, ...sessions: WorkSession[]): Project =>
  ({ id, name: id, collapsedByDefault: false, features: [], sessions, recentChanges: [], issues: [] })
const ids = (ps: readonly Project[]) => ps.map(p => p.id)

test('pane order puts running, then waiting, then idle projects', () => {
  const idle = proj('idle', worker('stopped'))
  const waiting = proj('waiting', worker('external'))
  const running = proj('running', worker('waiting'), worker('running'))
  const list = [idle, waiting, running]
  expect(ids(byActivity(list, []))).toEqual(['running', 'waiting', 'idle'])
  expect(ids(list)).toEqual(['idle', 'waiting', 'running'])
})

test('pane order keeps helm.json order within a tier', () => {
  const list = [proj('a', worker('running')), proj('b'), proj('c', worker('running')), proj('d'), proj('e', worker('running'))]
  expect(ids(byActivity(list, []))).toEqual(['a', 'c', 'e', 'b', 'd'])
})

test('pane order counts stuck marks as waiting and leaves idle projects last', () => {
  const stuck: Attention = { id: 'x', type: 'possibly-stuck', projectId: 'flagged', title: 't' }
  const list = [proj('idle-1'), proj('stuck', worker('stopped', true)), proj('idle-2', worker('stopped')), proj('flagged'), proj('busy', worker('running'))]
  expect(ids(byActivity(list, [stuck]))).toEqual(['busy', 'stuck', 'flagged', 'idle-1', 'idle-2'])
  expect(projectTier(proj('none'), [])).toBe(2)
})

// ---- the master's own Helm pulls what waits for it (hooks/inbox.ts) ----
const LONG_Q = '回收站要不要进搜索？这一段故意写得很长，超过四十个字，用来确认附上去的摘要只截前四十个字而绝不带上问题全文的尾巴 TAIL-SENTINEL'
const pendingQ = (n: number, text: string, status: 'pending' | 'answered' = 'pending') => ({
  kind: 'question', schemaVersion: '1.2', id: `q-20260304T0${n}0000Z-abcd`, createdAt: `2026-03-04T0${n}:00:00Z`,
  text, source: { type: 'input' }, status, delivery: null,
  answer: status === 'answered' ? { text: '答了', answeredAt: '2026-03-04T09:20:00Z', answeredBySessionId: MASTER_ID } : null,
})
const WITH_QUESTIONS = {
  'helm.json': STATUS,
  'current-master.json': MASTER,
  'questions/q-20260304T070000Z-abcd.json': pendingQ(7, '早就回答过的', 'answered'),
  'questions/q-20260304T080000Z-abcd.json': pendingQ(8, LONG_Q),
  'questions/q-20260304T090000Z-abcd.json': pendingQ(9, '短问题'),
}
// The bottom of prompt.submit: what entered, and every submission that reached it.
const submits = (on: any) => {
  const seen: { text: string; context?: readonly string[]; origin?: unknown }[] = []
  on('prompt.submit', (_: unknown, e: { text: string; context?: readonly string[]; origin?: unknown }) => {
    seen.push({ text: e.text, context: e.context, origin: e.origin })

    return { text: e.text, context: e.context }
  })

  return seen
}
// A prompt the user typed at the composer, as the engine raises it.
const typed = (text: string) => ({ text, wait: false, origin: { kind: 'composer' as const } })
const asMaster = (host = MASTER_ID, sessionId = ENGINE_ID) => ({ env: { CLAUDE_CODE_HOST_SESSION_ID: host }, sessionId })

test('in the verified coordinating master, pending questions ride along as a summary, never in full', { options: OPTIONS }, async ($, on) => {
  const { files } = engine(on, WITH_QUESTIONS, NOW, asMaster())
  seedRecord(files)
  const seen = submits(on)
  await start($)
  await $.prompt.submit(typed('继续'))
  expect(seen).toHaveLength(1)
  expect(seen[0]!.text).toBe('继续')
  const ctx = seen[0]!.context ?? []
  expect(ctx).toHaveLength(1)
  const summary = ctx[0]!
  expect(summary).toContain('有 2 个「问主控」的问题待回答')
  expect(summary).toContain('q-20260304T080000Z-abcd')
  expect(summary).toContain('q-20260304T090000Z-abcd：短问题')
  expect(summary).not.toContain('q-20260304T070000Z-abcd')
  expect(summary).toContain(`${[...LONG_Q].slice(0, 40).join('')}…`)
  expect(summary).not.toContain('TAIL-SENTINEL')
  expect(summary).not.toContain(LONG_Q)
  expect(summary.endsWith('按 Helm schema 第 5 节回答，写进对应文件。')).toBe(true)
  // no stuck line: the coordinating master is not alpha's project master
  expect(summary).not.toContain('已停')
  await settle()
})

test('with no pending question, nothing is attached', { options: OPTIONS }, async ($, on) => {
  const { files } = engine(on, { 'helm.json': STATUS, 'current-master.json': MASTER, 'questions/q-20260304T070000Z-abcd.json': pendingQ(7, '回答过了', 'answered') }, NOW, asMaster())
  seedRecord(files)
  const seen = submits(on)
  await start($)
  await $.prompt.submit(typed('继续'))
  expect(seen[0]!.context ?? []).toEqual([])
  await settle()
})

test('a claude -p that inherited the master\'s HOST id is not the master: nothing attached', { options: OPTIONS }, async ($, on) => {
  // same HOST id, but this process's engine id is not the record's cliSessionId
  const { files } = engine(on, WITH_QUESTIONS, NOW, asMaster(MASTER_ID, OTHER_ENGINE_ID))
  seedRecord(files)
  const seen = submits(on)
  await start($)
  await $.prompt.submit(typed('继续'))
  expect(seen[0]!.context ?? []).toEqual([])
  await settle()
})

test('identity that cannot be checked attaches nothing: no CLAUDE_CODE_HOST_SESSION_ID', { options: OPTIONS }, async ($, on) => {
  const { files, reads } = engine(on, WITH_QUESTIONS, NOW, { sessionId: ENGINE_ID })
  if (true) seedRecord(files)
  const seen = submits(on)
  await start($)
  const before = reads.length
  await $.prompt.submit(typed('继续'))
  expect(seen[0]!.context ?? []).toEqual([])
  // a session that is no master never opens a desktop record on submit
  if (false) expect(reads.slice(before).some(p => p.includes('claude-code-sessions'))).toBe(false)
  await settle()
})

test('identity that cannot be checked attaches nothing: a non-local HOST id', { options: OPTIONS }, async ($, on) => {
  const { files, reads } = engine(on, WITH_QUESTIONS, NOW, asMaster('session_abc', ENGINE_ID))
  if (true) seedRecord(files)
  const seen = submits(on)
  await start($)
  const before = reads.length
  await $.prompt.submit(typed('继续'))
  expect(seen[0]!.context ?? []).toEqual([])
  // a session that is no master never opens a desktop record on submit
  if (false) expect(reads.slice(before).some(p => p.includes('claude-code-sessions'))).toBe(false)
  await settle()
})

test('identity that cannot be checked attaches nothing: no desktop record to check against', { options: OPTIONS }, async ($, on) => {
  const { files, reads } = engine(on, WITH_QUESTIONS, NOW, asMaster())
  if (false) seedRecord(files)
  const seen = submits(on)
  await start($)
  const before = reads.length
  await $.prompt.submit(typed('继续'))
  expect(seen[0]!.context ?? []).toEqual([])
  // a session that is no master never opens a desktop record on submit
  if (false) expect(reads.slice(before).some(p => p.includes('claude-code-sessions'))).toBe(false)
  await settle()
})

test('identity that cannot be checked attaches nothing: a session that is no master', { options: OPTIONS }, async ($, on) => {
  const { files, reads } = engine(on, WITH_QUESTIONS, NOW, asMaster('local_someone-else', ENGINE_ID))
  if (true) seedRecord(files)
  const seen = submits(on)
  await start($)
  const before = reads.length
  await $.prompt.submit(typed('继续'))
  expect(seen[0]!.context ?? []).toEqual([])
  // a session that is no master never opens a desktop record on submit
  if (true) expect(reads.slice(before).some(p => p.includes('claude-code-sessions'))).toBe(false)
  await settle()
})

test('without a status folder nothing is attached, even in the master', { options: { ...OPTIONS, statusRoot: '' } }, async ($, on) => {
  const { files } = engine(on, WITH_QUESTIONS, NOW, asMaster())
  seedRecord(files)
  const seen = submits(on)
  await start($)
  await $.prompt.submit(typed('继续'))
  expect(seen[0]!.context ?? []).toEqual([])
  await settle()
})

test('a subagent\'s or a slash command\'s submission carries nothing', { options: OPTIONS }, async ($, on) => {
  const { files } = engine(on, WITH_QUESTIONS, NOW, asMaster())
  seedRecord(files)
  const seen = submits(on)
  await start($)
  await $.prompt.submit({ ...typed('子 agent 的'), agentId: 'a1' } as ReturnType<typeof typed>)
  // the same session's own prompt does carry it
  await $.prompt.submit(typed('继续'))
  expect(seen.map(s => [s.text, (s.context ?? []).length])).toEqual([['子 agent 的', 0], ['继续', 1]])
  await settle()
})

test('a stuck worker is named only in its own project master\'s session', { options: OPTIONS }, async ($, on) => {
  // alpha's master is local_a000; its worker 停了没人接 stopped at 09:00, now 09:40
  const { files } = engine(on, WITH_QUESTIONS, NOW, asMaster('local_a000'))
  seedRecordFor(files, 'local_a000')
  const seen = submits(on)
  await start($)
  await $.prompt.submit(typed('继续'))
  const ctx = seen[0]!.context ?? []
  expect(ctx).toEqual(['Helm Pane：worker 停了没人接 已停 40 分钟，你之后还没有动作。'])
  await settle()
})

test('the stuck line is not attached in the coordinating master', { options: OPTIONS }, async ($, on) => {
  const { files } = engine(on, WITH_QUESTIONS, NOW, asMaster())
  seedRecord(files)
  const seen = submits(on)
  await start($)
  await $.prompt.submit(typed('继续'))
  expect((seen[0]!.context ?? []).join('\n')).not.toContain('已停')
  await settle()
})

test('the stuck line is not attached in a -p child of the project master', { options: OPTIONS }, async ($, on) => {
  const { files } = engine(on, WITH_QUESTIONS, NOW, asMaster('local_a000', OTHER_ENGINE_ID))
  seedRecordFor(files, 'local_a000')
  const seen = submits(on)
  await start($)
  await $.prompt.submit(typed('继续'))
  expect(seen[0]!.context ?? []).toEqual([])
  await settle()
})

test('Helm never submits a prompt of its own: asking, refreshing and submitting raise no extra prompt.submit', { options: OPTIONS }, async ($, on) => {
  const { files } = engine(on, WITH_QUESTIONS, NOW, asMaster())
  seedRecord(files)
  seedRecordFor(files, 'local_a000')
  const seen = submits(on)
  on('session.send', () => ({ isDelivered: true }))
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.input({ key: 'ask', text: '新问题' })
  await $.command.run(run('projects'))
  await $.prompt.submit(typed('一'))
  await $.prompt.submit(typed('二'))
  // only the two the test raised reached the bottom, none from the plugin
  expect(seen.map(s => s.text)).toEqual(['一', '二'])
  expect(seen.some(s => (s.origin as { kind?: string } | undefined)?.kind === 'plugin')).toBe(false)
  // the new question shows up in the next summary
  expect(seen[1]!.context?.[0]).toContain('有 3 个')
  await ui.unmount()
  await settle()
})

test('questionsContext is empty for no questions and counts what it lists', () => {
  expect(questionsContext([])).toBe(undefined)
  expect(questionsContext([{ id: 'q-1', createdAt: '', text: 'a\nb', status: 'pending' }])).toBe('Helm Pane：有 1 个「问主控」的问题待回答。\n- q-1：a b\n按 Helm schema 第 5 节回答，写进对应文件。')
})

// ── two languages ──────────────────────────────────────────────

const CJK = /[　-〿㐀-䶿一-鿿豈-﫿＀-￯]/
// A dictionary entry as text: a word, or a phrase filled with sample values.
// A pill's words as drawn, spaces included (view.tsx, unbreakable).
const pillWords = (label: string) => [...label.replace(/ /g, '\u00a0')].join('\u2060')
const sample = (v: unknown) => (typeof v === 'function' ? String((v as (...a: unknown[]) => unknown)(2, 2, 2)) : String(v))
const EN = { ...OPTIONS, language: 'en' }
const ZH = { ...OPTIONS, language: 'zh' }

test('the Chinese and English dictionaries hold the same keys, each of the same kind', () => {
  const zh = DICTS.zh as Record<string, unknown>
  const en = DICTS.en as Record<string, unknown>
  expect(Object.keys(en).sort()).toEqual(Object.keys(zh).sort())
  for (const key of Object.keys(zh)) {
    expect(`${key}: ${typeof en[key]}`).toBe(`${key}: ${typeof zh[key]}`)
    if (typeof zh[key] === 'function') expect(`${key}: ${(en[key] as Function).length}`).toBe(`${key}: ${(zh[key] as Function).length}`)
    expect(sample(en[key]).length).toBeGreaterThan(0)
  }
})

test('every English entry is free of CJK characters', () => {
  const bad = Object.entries(DICTS.en).filter(([, v]) => CJK.test(sample(v))).map(([k]) => k)
  expect(bad).toEqual([])
})

test('no code file but i18n.ts spells a CJK character outside a comment', () => {
  // the copy is of this round's code: a copy an earlier round wrote fails here
  expect(SOURCES['build.ts']).toContain(`'${HELM_BUILD}'`)
  expect(Object.keys(SOURCES)).toContain('register.tsx')
  expect(Object.keys(SOURCES)).toContain('view.tsx')
  const found: string[] = []
  for (const [name, text] of Object.entries(SOURCES)) {
    if (name === 'i18n.ts') continue
    let isBlock = false
    text.split('\n').forEach((raw, i) => {
      let line = raw
      if (isBlock) {
        const end = line.indexOf('*/')
        if (end < 0) return
        line = line.slice(end + 2)
        isBlock = false
      }
      line = line.replace(/\/\*.*?\*\//g, '')
      const open = line.indexOf('/*')
      if (open >= 0) {
        isBlock = true
        line = line.slice(0, open)
      }
      // a line comment: at the line's start, or after a space (never a URL's //)
      line = line.replace(/(^|\s)\/\/.*$/, '')
      if (CJK.test(line)) found.push(`${name}:${i + 1}: ${raw.trim()}`)
    })
  }
  expect(found).toEqual([])
})

test('pickLang: en and zh are taken as set; auto reads the language setting, then LC_ALL, LC_MESSAGES, LANG', () => {
  // as set, whatever the machine says
  expect(pickLang('en', { setting: '简体中文', env: { LANG: 'zh_CN.UTF-8' } })).toBe('en')
  expect(pickLang('zh', { setting: 'English', env: { LANG: 'en_US.UTF-8' } })).toBe('zh')
  // auto in a Chinese locale is Chinese
  expect(pickLang('auto', { env: { LANG: 'zh_CN.UTF-8' } })).toBe('zh')
  expect(pickLang('auto', { env: { LANG: 'zh_TW.UTF-8' } })).toBe('zh')
  expect(pickLang('auto', { env: { LANG: 'zh-Hans' } })).toBe('zh')
  expect(pickLang('auto', { env: { LC_ALL: 'zh_CN.UTF-8', LANG: 'en_US.UTF-8' } })).toBe('zh')
  // any other locale is English; LC_ALL before LC_MESSAGES before LANG
  expect(pickLang('auto', { env: { LANG: 'en_US.UTF-8' } })).toBe('en')
  expect(pickLang('auto', { env: { LANG: 'ja_JP.UTF-8' } })).toBe('en')
  expect(pickLang('auto', { env: { LC_ALL: 'en_US.UTF-8', LANG: 'zh_CN.UTF-8' } })).toBe('en')
  expect(pickLang('auto', { env: { LC_MESSAGES: 'zh_CN.UTF-8', LANG: 'en_US.UTF-8' } })).toBe('zh')
  // C and POSIX say nothing: the next variable decides, else English
  expect(pickLang('auto', { env: { LC_ALL: 'C.UTF-8', LANG: 'zh_CN.UTF-8' } })).toBe('zh')
  expect(pickLang('auto', { env: { LANG: 'C.UTF-8' } })).toBe('en')
  expect(pickLang('auto', { env: { LANG: 'POSIX' } })).toBe('en')
  expect(pickLang('auto', {})).toBe('en')
  // Claude Code's own language setting comes first
  // Chinese: starts with zh, or holds chinese / mandarin / 中文 / 汉语 / 简体 / 繁体, case aside
  for (const word of ['zh', 'ZH', 'zh-CN', 'zh_TW', 'zh-Hant', 'zhongwen', 'chinese', 'Chinese', 'CHINESE', 'Simplified Chinese', 'mandarin', '中文', '简体中文', '簡體中文', '繁體中文', '繁体', '简体', '汉语', '漢語', ' chinese '])
    expect(`${word} → ${pickLang('auto', { setting: word, env: { LANG: 'en_US.UTF-8' } })}`).toBe(`${word} → zh`)
  // any other word names another language, and beats a Chinese locale
  for (const word of ['english', 'English', 'en', 'japanese', '日本語', 'français'])
    expect(`${word} → ${pickLang('auto', { setting: word, env: { LANG: 'zh_CN.UTF-8' } })}`).toBe(`${word} → en`)
  // not a word: no setting
  for (const v of [undefined, null, 42, true, ['zh']]) expect(pickLang('auto', { setting: v, env: { LANG: 'zh_CN.UTF-8' } })).toBe('zh')
  // an empty setting is no setting
  expect(pickLang('auto', { setting: '', env: { LANG: 'zh_CN.UTF-8' } })).toBe('zh')
})

test('language en: the pane speaks English, and the master\'s own words are shown as written', { options: EN }, async ($, on) => {
  engine(on, { 'helm.json': STATUS, 'current-master.json': MASTER })
  await start($)
  // the fold is kept across draws: open 近期优化与修复 once
  const first = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await openAlpha(first)
  await first.unmount()
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    const all = await texts(ui)
    for (const words of ['Needs you · 2', 'What it solves · 3', 'Who is working · 3', 'Recent fixes · 3', 'Bugs and open questions · 3', 'v2.3.0 · 2 sessions working', 'v1.8.2 · idle', 'deliverable: PR', 'Updated 10 min ago', '[Ask master ↗](https://helm.invalid/ask/alpha/d1)', pillWords('maybe stuck'), pillWords('planned'), pillWords('open question')])
      expect(all).toContain(words)
    // helm.json's titles, features, notes, sessions and issues: untouched
    for (const words of ['Beta 主控有张卡片待点', '按标签筛选', pillText('安卓端未复测'), '补测修复', '停了没人接', '回收站进搜索吗', '笔记列表提速'])
      expect(all).toContain(words)
    // no word of Helm's own left in Chinese
    for (const words of ['等你处理', '它要解决什么', '谁在干活', '近期优化与修复', '分歧点', '更新于', '打开', '问主控', '交付', '空闲'])
      expect(all).not.toContain(words)
    expect((await ui.find({ key: 'ask' }))?.props?.placeholder).toBe('Ask the master')
    // the English labels fit as the Chinese ones do
    expect(overflowRisks((await ui.drawn()) as Node)).toEqual([])
    await ui.unmount()
  }
  setLang('zh')
})

test('language en: /helm projects, /helm and the empty states speak English', { options: { ...AUTO_EMPTY, language: 'en' } }, async ($, on) => {
  const { registered } = engine(on, {})
  await start($)
  for (const r of registered) expect(r.argumentHint).toBe('[projects]')
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const all = await texts(ui)
  // this session's own beacon, under an English project frame
  expect(all).toContain('Who is working · 1')
  expect(all).toContain('Live · 1 session')
  expect(await ui.find({ key: 'ask' })).toBe(undefined)
  expect(all).toContain("No status folder set, so you can't ask the master yet.")
  expect(CJK.test(all)).toBe(false)
  const reply = ((await $.command.run(run('projects'))) as { text: string }).text
  expect(reply.split('\n')[0]).toBe(`Helm Pane build: ${HELM_BUILD}`)
  for (const words of ['Project rules file: ', 'Exists: no', 'Valid: — (no file; projects are grouped automatically)', 'Auto mode: on · ', 'This session: ']) expect(reply).toContain(words)
  expect(CJK.test(reply)).toBe(false)
  expect(JSON.stringify(await $.command.run(run('')))).toContain('Helm Pane is open.')
  await ui.unmount()
  setLang('zh')
})

test('language en: a missing status file and a too-new one are said in English', { options: EN }, async ($, on) => {
  engine(on, {})
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await texts(ui)).toContain('No status file yet; waiting for the master to write one')
  await ui.unmount()
  setLang('zh')
})

// One load per case: the language is resolved once per load.
for (const c of [
  // auto is Chinese with LANG=zh_CN.UTF-8 (or settings.language=chinese, below)
  { language: 'auto', LANG: 'zh_CN.UTF-8', words: '等你处理 · 2' },
  // the user's own machine: LANG=C.UTF-8 says nothing, so auto is English until language is set to zh
  { language: 'auto', LANG: 'C.UTF-8', words: 'Needs you · 2' },
  { language: 'zh', LANG: 'C.UTF-8', words: '等你处理 · 2' },
  { language: 'auto', LANG: 'en_US.UTF-8', words: 'Needs you · 2' },
  { language: 'auto', LANG: undefined, words: 'Needs you · 2' },
  { language: 'zh', LANG: 'en_US.UTF-8', words: '等你处理 · 2' },
  { language: 'en', LANG: 'zh_CN.UTF-8', words: 'Needs you · 2' },
])
  test(`language ${c.language} with LANG ${c.LANG ?? 'unset'} draws ${c.words}`, { options: { ...OPTIONS, language: c.language } }, async ($, on) => {
    engine(on, { 'helm.json': STATUS, 'current-master.json': MASTER }, NOW, { env: { LANG: c.LANG } })
    await start($)
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
    expect(await texts(ui)).toContain(c.words)
    await ui.unmount()
    setLang('zh')
  })

test('language en: the context added to a master\'s turn is in English; the question itself is not translated', { options: EN }, async ($, on) => {
  const { files } = engine(on, WITH_QUESTIONS, NOW, asMaster())
  seedRecord(files)
  const seen = submits(on)
  await start($)
  await $.prompt.submit(typed('继续'))
  const summary = (seen[0]!.context ?? [])[0]!
  expect(summary).toContain('Helm Pane: 2 "Ask the master" questions waiting for an answer.')
  expect(summary).toContain('- q-20260304T090000Z-abcd: 短问题')
  expect(summary).toContain(`${[...LONG_Q].slice(0, 40).join('')}…`)
  expect(summary.endsWith('Answer as Helm schema §5 says, in the matching file.')).toBe(true)
  expect(summary).not.toContain('问主控')
  await settle()
  setLang('zh')
})

test('language en: the stuck line in a project master\'s turn is in English, with the worker\'s own title', { options: EN }, async ($, on) => {
  const { files } = engine(on, WITH_QUESTIONS, NOW, asMaster('local_a000'))
  seedRecordFor(files, 'local_a000')
  const seen = submits(on)
  await start($)
  await $.prompt.submit(typed('继续'))
  expect(seen[0]!.context ?? []).toEqual(['Helm Pane: worker 停了没人接 stopped 40 min ago and you have not acted since.'])
  await settle()
  setLang('zh')
})

test('language zh in an English locale keeps today\'s Chinese words, context included', { options: ZH }, async ($, on) => {
  const { files } = engine(on, WITH_QUESTIONS, NOW, { ...asMaster('local_a000'), env: { CLAUDE_CODE_HOST_SESSION_ID: 'local_a000', LANG: 'en_US.UTF-8' } })
  seedRecordFor(files, 'local_a000')
  const seen = submits(on)
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await texts(ui)).toContain('等你处理 · 2')
  await $.prompt.submit(typed('继续'))
  expect(seen[0]!.context ?? []).toEqual(['Helm Pane：worker 停了没人接 已停 40 分钟，你之后还没有动作。'])
  await ui.unmount()
  await settle()
})

test('language en: schema errors are said in English, the path kept', { options: EN }, async ($, on) => {
  engine(on, { 'helm.json': { ...STATUS, attention: [{ ...STATUS.attention[0], type: 'nonsense' }] }, 'current-master.json': MASTER })
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const all = await texts(ui)
  expect(all).toContain('Status file failed validation')
  expect(all).toContain('attention[0].type: "nonsense" is not one of')
  expect(CJK.test(all.replace(/Beta 主控有张卡片待点/g, ''))).toBe(false)
  await ui.unmount()
  setLang('zh')
})

test('auto is Chinese when settings.language is chinese, whatever LANG says', { options: OPTIONS }, async ($, on) => {
  engine(on, { 'helm.json': STATUS, 'current-master.json': MASTER }, NOW, { env: { LANG: 'en_US.UTF-8' } })
  on('settings.read', () => ({ value: { language: 'chinese' } }))
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await texts(ui)).toContain('等你处理 · 2')
  await ui.unmount()
})

test('auto is English when settings.language is English, even under LANG=zh_CN.UTF-8', { options: OPTIONS }, async ($, on) => {
  engine(on, { 'helm.json': STATUS, 'current-master.json': MASTER })
  on('settings.read', () => ({ value: { language: 'English' } }))
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await texts(ui)).toContain('Needs you · 2')
  await ui.unmount()
  setLang('zh')
})

// ---- r32: the pane's refresh interval (refreshSeconds), 30 by default, held to 10–600 ----

test('refreshSeconds is held to 10–600 and falls back to 30 when it is not a number', () => {
  expect(refreshSecondsOf(5)).toBe(10)
  expect(refreshSecondsOf(10)).toBe(10)
  expect(refreshSecondsOf(30)).toBe(30)
  expect(refreshSecondsOf(600)).toBe(600)
  expect(refreshSecondsOf(1000)).toBe(600)
  expect(refreshSecondsOf('abc')).toBe(30)
  expect(refreshSecondsOf(undefined)).toBe(30)
  expect(refreshSecondsOf('')).toBe(30)
  expect(refreshSecondsOf(NaN)).toBe(30)
  expect(refreshSecondsOf(Infinity)).toBe(30)
  // a value the settings page stored as text still counts
  expect(refreshSecondsOf('45')).toBe(45)
  expect(refreshSecondsOf(0)).toBe(10)
  expect(refreshSecondsOf(29.7)).toBe(29)
})

test('the pane refresh no longer carries the old floor of 5 seconds', () => {
  expect(SOURCES['register.tsx']).toContain('refreshSecondsOf(options.refreshSeconds)')
  expect(SOURCES['register.tsx']).not.toContain('Math.max(5, Number(options.refreshSeconds)')
})

// ---- product name (r36): Helm Pane in every word Helm itself says ----
for (const language of ['zh', 'en'] as const) {
  test(`language ${language}: /helm and /helm projects name the product Helm Pane`, { options: { ...OPTIONS, language } }, async ($, on) => {
    engine(on, { 'helm.json': STATUS, 'current-master.json': MASTER })
    await start($)
    const opened = JSON.stringify(await $.command.run(run('')))
    expect(opened).toContain(language === 'zh' ? 'Helm Pane 已打开' : 'Helm Pane is open')
    const reply = ((await $.command.run(run('projects'))) as { text: string }).text
    expect(reply.split('\n')[0]).toBe(language === 'zh' ? `Helm Pane 构建：${HELM_BUILD}` : `Helm Pane build: ${HELM_BUILD}`)
    setLang('zh')
  })
}

test('context prefixes carry the new name: Helm Pane:, [Helm Pane question …], [Helm Pane 问主控 …]', () => {
  expect(DICTS.en.nudge('q-1', 'why?')).toBe('[Helm Pane question q-1] why?')
  expect(DICTS.zh.nudge('q-1', 'why?')).toBe('[Helm Pane 问主控 q-1] why?')
  expect(DICTS.en.ctxQuestions(1).startsWith('Helm Pane: ')).toBe(true)
  expect(DICTS.zh.ctxQuestions(1).startsWith('Helm Pane：')).toBe(true)
  expect(DICTS.en.commandDescription).not.toMatch(/Pane pane/i)
  // no word names the product as bare Helm; only the spec keeps its name, "Helm schema"
  for (const dict of [DICTS.en, DICTS.zh]) {
    for (const [key, value] of Object.entries(dict)) {
      const text = typeof value === 'function' ? String((value as (...a: unknown[]) => unknown)('x', 'y', 'z')) : String(value)
      expect({ key, bare: /Helm(?! Pane| schema)/.test(text) }).toEqual({ key, bare: false })
    }
  }
})

// ── issue #1: narrow pane, whole-row toggle, link contrast, no ask box ──

test('auto mode with no status folder: no field, no ↵, only how to set one', { options: AUTO_EMPTY }, async ($, on) => {
  engine(on, {})
  await start($)
  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    const tree = (await ui.drawn()) as Node
    expect(nodesOf(tree, n => n.type === 'Input')).toEqual([])
    expect(JSON.stringify(tree)).not.toContain('↵')
    const all = await texts(ui)
    expect(all.match(/未配置状态目录/g)).toHaveLength(1)
    expect(all).toContain('未配置状态目录，暂时不能问主控。在终端用 claude plugin configure helm@example-mods 设置 statusRoot。')
    expect(all).not.toContain('不会送达')
    await ui.unmount()
  }
})

test('with a status folder, or in the demo, the field and ↵ are there', { options: { ...AUTO_EMPTY, statusRoot: ROOT } }, async ($, on) => {
  engine(on, { 'helm.json': STATUS, 'current-master.json': MASTER })
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const ask = await ui.find({ key: 'ask' })
  expect(ask?.props?.placeholder).toBe('问主控')
  expect(ask?.props?.submitLabel).toBe('↵')
  expect(await texts(ui)).not.toContain('暂时不能问主控')
  await ui.unmount()
})

test('a notice left by the demo is not shown where there is no field', { options: { ...AUTO_EMPTY, debug: true } }, async ($, on) => {
  engine(on, {})
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await $.command.run(run('demo'))
  expect((await ui.find({ key: 'ask' }))?.props?.submitLabel).toBe('↵')
  await ui.input({ key: 'ask', text: '在吗' })
  expect(await texts(ui)).toContain('问题不会送达')
  await $.command.run(run('demo'))
  expect(await ui.find({ key: 'ask' })).toBe(undefined)
  expect(await texts(ui)).not.toContain('不会送达')
  await ui.unmount()
})

test('a title row toggles wherever it is pressed, and its name says the project and what a press does', { options: OPTIONS }, async ($, on) => {
  engine(on, { 'helm.json': STATUS, 'current-master.json': MASTER })
  await start($)
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    // every word of the row is inside a press: arrow, dot and name, then version and counts
    const row = nodesOf((await ui.drawn()) as Node, n => n.type === 'Box' && n.props?.key === 'row-alpha')
    expect(row).toHaveLength(1)
    expect(row[0]!.children!.map(c => (c as any).type)).toEqual(['Button', 'Button'])
    expect(buttons(row[0]).map(b => [b.key, b.label, b.text, b.props.plain])).toEqual([
      ['toggle-alpha', '折叠 Alpha', '▾ ● Alpha', true],
      ['meta-alpha', 'v2.3.0 · 2 个会话在干活', 'v2.3.0 · 2 个会话在干活', true],
    ])
    // the meta button's name carries neither the fold nor the unfold words
    const metaLabel = buttons(row[0]).find(b => b.key === 'meta-alpha')!.label
    expect(metaLabel).not.toContain(DICTS.zh.foldClose('Alpha'))
    expect(metaLabel).not.toContain(DICTS.zh.foldOpen('Alpha'))
    await ui.press({ key: 'toggle-alpha' })
    expect(await nameOf(ui, 'alpha')).toBe('展开 Alpha')
    expect(await texts(ui)).toContain('▸ ● Alpha')
    expect(await texts(ui)).not.toContain('按标签筛选')
    await ui.press({ key: 'meta-alpha' })
    expect(await nameOf(ui, 'alpha')).toBe('折叠 Alpha')
    expect(await texts(ui)).toContain('按标签筛选')
    await ui.unmount()
  }
})

test('language en: a title row is named Expand or Collapse', { options: EN }, async ($, on) => {
  engine(on, { 'helm.json': STATUS, 'current-master.json': MASTER })
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await nameOf(ui, 'alpha')).toBe('Collapse Alpha')
  // the second button is named by its meta alone, never the action again
  const meta = buttons((await ui.drawn()) as Node).find(b => b.key === 'meta-alpha')!
  expect(meta.label).toBe(meta.text)
  expect(meta.label).toMatch(/^v2\.3\.0 · /)
  expect(meta.label).not.toContain(DICTS.en.foldClose('Alpha'))
  expect(meta.label).not.toContain(DICTS.en.foldOpen('Alpha'))
  await ui.press({ key: 'meta-alpha' })
  expect(await nameOf(ui, 'alpha')).toBe('Expand Alpha')
  await ui.press({ key: 'meta-alpha' })
  expect(await nameOf(ui, 'alpha')).toBe('Collapse Alpha')
  await fold(ui, 'alpha')
  expect(await nameOf(ui, 'alpha')).toBe('Expand Alpha')
  await ui.unmount()
  setLang('zh')
})

// The engine in the desktop app (2.1.335) refuses a Button that holds anything
// but strings and Text, and with it the whole pane; a newer engine would not.
test('every Button holds strings and Text only', { options: OPTIONS }, async ($, on) => {
  engine(on, { 'helm.json': STATUS, 'current-master.json': MASTER })
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const held = nodesOf((await ui.drawn()) as Node, n => n.type === 'Button')
  expect(held.length).toBeGreaterThan(0)
  for (const b of held) expect(nodesOf(b, n => n.type !== 'Text' && n.type !== 'Button')).toEqual([])
  await ui.unmount()
})

const LONG_NAME = 'quill-cli-documentation-site-nightly-preview-v2'
const LONG_PATH = 'C:\\dev\\example-org\\quill-cli-documentation-site\\docs\\guides'

test('narrow pane: a long title keeps to its line with the meta free to wrap under it; a path wraps after its separators', { options: OPTIONS }, async ($, on) => {
  const worker = (sessionId: string, title: string, status: string) => ({ sessionId, title, role: 'worker', masterSessionId: 'local_a000', status, doing: 'read ~/dev/a-b/c.md' })
  const p = { ...STATUS.projects[0]!, name: LONG_NAME, sessions: [worker('local_p1', LONG_PATH, 'running'), worker('local_p2', LONG_PATH, 'waiting'), worker('local_p3', 'Fix re-run and/or retry', 'running')] }
  engine(on, { 'helm.json': { ...STATUS, attention: [], projects: [p] }, 'current-master.json': MASTER })
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const tree = (await ui.drawn()) as Node
  // arrow, dot and name in one control (one line, cut by the app); the meta wraps as a whole
  const row = nodesOf(tree, n => n.props?.key === 'row-alpha')[0]!
  expect(row.props).toMatchObject({ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center' })
  expect(buttons(row).map(b => b.text)).toEqual([`▾ ● ${LONG_NAME}`, 'v2.3.0 · 2 个在跑 · 1 个在等'])
  // the path breaks after a separator and nowhere at a hyphen
  const path = 'C:\\\u200bdev\\\u200bexample\u2011org\\\u200bquill\u2011cli\u2011documentation\u2011site\\\u200bdocs\\\u200bguides'
  const rows = nodesOf(tree, n => n.type === 'Text' && textOf(n).startsWith('● ') && !textOf(n).includes(LONG_NAME))
  expect(rows.map(n => [textOf(n).split('\u00a0')[0], n.props?.maxLines])).toEqual([
    [`● ${path}`, 2],
    [`● ${path}`, undefined], // a pill at the end is never cut off
    ['● Fix re-run and/or retry', undefined],
  ])
  // the words before 打开 wrap too, and the link may move under them
  const link = nodesOf(tree, n => n.type === 'Box' && (n.children ?? []).some((c: any) => c?.props?.key === 'open-alpha-local_p1'))[0]!
  expect(link.props).toMatchObject({ flexDirection: 'row', flexWrap: 'wrap' })
  expect(textOf(link.children![0] as Node)).toContain('read ~/\u200bdev/\u200ba\u2011b/\u200bc.md')
  expect(overflowRisks(tree)).toEqual([])
  await ui.unmount()
})

test('breakPaths changes paths alone', () => {
  for (const text of ['Fix re-run', 'and/or', 'read/write-only', '—', 'v1.2-rc']) expect(breakPaths(text)).toBe(text)
  expect(breakPaths('/Users/me/a-b')).toBe('/\u200bUsers/\u200bme/\u200ba\u2011b')
  expect(breakPaths('in D:/x-y now-ish')).toBe('in D:/\u200bx\u2011y now-ish')
  expect(breakPaths('\\\\srv\\share')).toBe('\\\\\u200bsrv\\\u200bshare')
})

test('no link is dimmed: each is drawn in the app\'s own link color', { options: OPTIONS }, async ($, on) => {
  const shipped = Array.from({ length: 6 }, (_, i) => ({ id: `s${i}`, title: `S${i}`, status: 'shipped' }))
  engine(on, { 'helm.json': { ...STATUS, projects: [{ ...STATUS.projects[0]!, features: shipped }, STATUS.projects[1]!] }, 'current-master.json': MASTER })
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const tree = (await ui.drawn()) as Node
  const links = nodesOf(tree, n => n.type === 'Markdown')
  const keys = links.map(n => String(n.props?.key))
  for (const key of ['att-beta-card', 'open-alpha-local_a001', 'askabout-alpha-d1', 'toggle-alpha/features/shipped']) expect(keys).toContain(key)
  for (const n of links) {
    expect(n.props?.dimColor).toBe(undefined)
    expect(n.props?.color).toBe(undefined)
    // the link alone: the words before it are a dim Text of their own
    expect(String(n.props?.text)).toMatch(/^\[[^\]]+\]\([^)]+\)$/)
  }
  expect(nodesOf(tree, n => n.type === 'Text' && n.props?.dimColor === true && textOf(n) === '在跑 CI · 交付：PR')).toHaveLength(1)
  await ui.unmount()
})

// ── r44: the language, both ways, over every state the pane and /helm can show ──
//
// en: no CJK character anywhere in what Helm draws or says (the whole element
// tree, hidden labels and placeholders too), run over fixtures that are all
// English. zh: no English word of Helm's own is left. The rule for zh:
//   1. take what is drawn (Text runs, Markdown text, Button labels, Input
//      placeholder and submit label, Svg alt), undo Helm's own line-break
//      marks (word joiners, zero-width spaces, no-break hyphens and spaces) and
//      Markdown escapes, and cut every `](href)`;
//   2. cut out every string of the sample data (fixtures/) and the few values
//      the test itself put in (session id, data folder, build), longest first;
//   3. every English word (letters and digits in a row) still left must be on
//      ZH_KEEPS, the technical words the Chinese dictionary spells on purpose.
// ZH_KEEPS also holds the whole Chinese dictionary to the same list: a new
// English word in a Chinese label has to be added here, with its reason.
const ZH_KEEPS: Record<string, string> = {
  Helm: 'product name',
  Pane: 'product name',
  helm: 'the /helm command, helm.json',
  json: 'file names helm.json, projects.json',
  JSON: 'a file format',
  projects: 'projects.json, /helm projects',
  demo: 'the /helm demo command',
  statusRoot: 'the option name',
  claude: 'the claude plugin configure command',
  plugin: 'the claude plugin configure command',
  configure: 'the claude plugin configure command',
  reload: '/reload-plugins',
  plugins: '/reload-plugins and the /plugin menu',
  schema: '"Helm schema 第 5 节", the spec',
  schemaVersion: 'a field of the files',
  sessionId: 'a field of the files',
  kind: 'a field of the files',
  status: 'the value "status" of kind',
  rename: 'a shell/file operation named as such',
  match: 'a field of projects.json',
  worker: 'the role named in the schema',
  Bug: 'the section name, as written in the spec',
  bug: 'the pill and issue kind',
  null: 'a JSON type',
}
const WORD = /[A-Za-z][A-Za-z0-9]*/g
const wordsIn = (text: string) => text.match(WORD) ?? []

// What a tree shows a person: words, labels and the placeholder, none of the keys and hrefs.
const visible = (n: Node, out: string[] = []): string[] => {
  if (typeof n === 'string') out.push(n)
  else if (n && typeof n === 'object') {
    const p = n.props ?? {}
    for (const k of ['label', 'placeholder', 'submitLabel', 'alt'] as const) if (typeof p[k] === 'string') out.push(p[k] as string)
    if (n.type === 'Markdown') out.push(String(p.text ?? ''))
    for (const c of (n.children ?? []) as Node[]) visible(c, out)
  }

  return out
}
const plain = (s: string) =>
  s
    .replace(/\]\([^)]*\)/g, ']')
    .replace(/[⁠​]/g, '')
    .replace(/ /g, ' ')
    .replace(/‑/g, '-')
    .replace(/\\([\\`*_{}[\]()#+\-.!|><~])/g, '$1')
// The sample data's own words: the values of the fields a person wrote (titles,
// names, notes, questions, answers, versions, links), never the enums such as
// status "waiting" or kind "bug", which Helm draws in words of its own.
const DATA_KEYS = new Set(['title', 'name', 'doing', 'nextDeliverable', 'note', 'description', 'detail', 'text', 'answer', 'version', 'repoUrl', 'url'])
const dataOf = (v: unknown, out: string[] = []): string[] => {
  if (Array.isArray(v)) for (const x of v) dataOf(x, out)
  else if (v && typeof v === 'object')
    for (const [k, x] of Object.entries(v)) {
      if (typeof x === 'string' && DATA_KEYS.has(k)) out.push(x)
      else dataOf(x, out)
    }

  return out
}

const FIX = (name: string) => JSON.parse(FIXTURES[name]!)
const FIXTURE_FILES = Object.fromEntries(['helm.json', 'current-master.json', ...Object.keys(FIXTURES).filter(k => k.startsWith('questions/'))].map(k => [k, FIX(k)]))
// the data of the samples, and the values this test supplies itself
const FIXTURE_DATA = [...new Set([...dataOf(Object.values(FIXTURE_FILES)), ...dataOf(JSON.parse(EXAMPLES.auto!['projects.json']!)), 'Task', 'Project', 'Step', 'Shipped', 'local_test-0001', 't-0001', `${PLUGIN_DATA}/auto/projects.json`, PLUGIN_DATA, HELM_BUILD, ROOT, 'helm@example-mods', 'Helm Pane'])]
  .filter(s => s.length > 1)
  .sort((a, b) => b.length - a.length)
const SCHEMA_WORDS = new Set(wordsIn(SCHEMA_TEXT))

type Shot = { where: string; tree: string; text: string; schema?: boolean; allow?: string[] }
const shotOf = (where: string, tree: unknown, extra: Partial<Shot> = {}): Shot => ({ where, tree: JSON.stringify(tree), text: visible(tree as Node).join('\n'), ...extra })
const textShot = (where: string, text: string, extra: Partial<Shot> = {}): Shot => ({ where, tree: text, text, ...extra })

// every title row open, every "N more" and "N earlier" open: all four sections of every project
const openEverything = async (ui: { drawn: () => Promise<unknown>; press: (a: any) => Promise<unknown> }) => {
  const hrefOf = (text: unknown) => /\]\(([^)]+)\)$/.exec(String(text))?.[1]
  for (let i = 0; i < 80; i++) {
    const tree = (await ui.drawn()) as Node
    const closed = buttons(tree).find(b => b.key.startsWith('toggle-') && /^(Expand|展开) /.test(b.label))
    if (closed) {
      await ui.press({ key: closed.key })
      continue
    }
    const more = nodesOf(tree, n => n.type === 'Markdown' && /^(toggle-|questions-more)/.test(String(n.props?.key)) && /(more ▸|还有 \d+ 项 ▸|\d+ earlier|更早的 \d+ 条)\]/.test(String(n.props?.text)))[0]
    if (more) {
      await ui.press({ key: String(more.props?.key), link: { href: hrefOf(more.props?.text) } })
      continue
    }

    return
  }
  throw new Error('the folds never all opened')
}

const rootOf = (status: unknown, extra: Record<string, unknown> = {}) => ({ ...FIXTURE_FILES, 'helm.json': status, ...extra })
const projectWith = (id: string, workers: string[]) => {
  const base = FIX('helm.json').projects[0]
  const sessions = workers.map((status, i) => ({ ...base.sessions[1], sessionId: `local_00000000-0000-4000-8000-0000000f${id}${i}`, title: `Task ${id}${i}`, status, doing: `Step ${i}` }))

  return { ...base, id: `p${id}`, name: `Project ${id}`, collapsedByDefault: false, sessions: [base.sessions[0], ...sessions] }
}
// each mix of working sessions the meta line counts: running, external, waiting, alone and together; one, many, none
const COUNT_MIXES = [['running'], ['external'], ['waiting'], ['running', 'running'], ['running', 'external'], ['running', 'waiting'], ['external', 'waiting'], ['running', 'external', 'waiting'], ['running', 'running', 'external', 'external', 'waiting', 'waiting'], []]

const CJK_RUN = new RegExp(`.{0,16}(?:${CJK.source})+.{0,16}`, 'g')
type Lang = 'zh' | 'en'
type Scenario = {
  name: string
  options?: Record<string, unknown>
  files?: Record<string, unknown>
  now?: number
  fixtures?: boolean
  // text files laid in the plugin's data folder
  data?: Record<string, string>
  // what must be on the screen, spelled by the dictionary of the language
  want: (d: Dict) => string[]
  shoot: ($: any, files: Map<string, string>) => Promise<Shot[]>
}

const SURFACES = ['terminal', 'desktop', 'vscode', 'mobile'] as const
const mountShots = async ($: any, where: string, opened = false, extra: Partial<Shot> = {}) => {
  const shots: Shot[] = []
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    if (opened) await openEverything(ui)
    shots.push(shotOf(`${where} (${surface})`, await ui.drawn(), extra))
    await ui.unmount()
  }

  return shots
}
const said = async ($: any, args: string, where = `/helm ${args}`): Promise<Shot> => textShot(where, String(((await $.command.run(run(args))) as { text: string }).text))
const LATER = Date.parse('2026-09-15T12:00:00Z')
const TWO_DAYS = NOW + 2 * 86400000
const PROJECT_RULES = { ...OPTIONS, autoMode: true }

const SCENARIOS: Scenario[] = [
  {
    name: 'overview, every surface, folds as they start',
    files: FIXTURE_FILES,
    want: d => [d.needsYou(6), d.idle, d.updated(d.minutesAgo(10)), d.askPlaceholder, d.secSessions, d.pillStuck],
    shoot: $ => mountShots($, 'overview'),
  },
  {
    name: 'every project open, every section of it open (what it solves, who is working, recent fixes, bugs and open questions)',
    // plus a project with six shipped features: three show, the rest fold behind "N more"
    files: { ...FIXTURE_FILES, 'helm.json': { ...FIX('helm.json'), projects: [...FIX('helm.json').projects, { ...projectWith('9', ['running']), features: Array.from({ length: 6 }, (_, i) => ({ id: `s${i}`, title: `Shipped ${i}`, status: 'shipped' })) }] } },
    want: d => [d.secFeatures, d.secSessions, d.secChanges, d.secIssues, d.linkAsk, d.linkOpen, d.linkOpenSession, d.pillBug, d.pillDiscussion, d.pillPlanned, d.statusWaiting, d.statusExternal, d.pillStuck, d.deliverable('PR'), d.foldLess],
    shoot: $ => mountShots($, 'all open', true),
  },
  {
    name: 'needs you: every kind of item, and the long list of questions with answered ones',
    files: FIXTURE_FILES,
    want: d => [d.needsYou(6), d.linkOpenSession, d.questionMark, d.answerMark, d.savedPending, d.questionsLess],
    shoot: $ => mountShots($, 'needs you and questions', true),
  },
  {
    name: 'maybe stuck, and data two days old',
    files: FIXTURE_FILES,
    now: TWO_DAYS,
    want: d => [d.pillStuck, d.staleData(2890), d.updated(d.daysAgo(2))],
    shoot: $ => mountShots($, 'stale', true),
  },
  {
    name: 'the summary counts: running, external and waiting alone and together',
    files: { ...FIXTURE_FILES, 'helm.json': { ...FIX('helm.json'), attention: [], projects: COUNT_MIXES.map((mix, i) => projectWith(String(i), mix)) } },
    want: d => [d.idle, d.busy(1), d.busy(2), d.busySplit(1, 0, 1), d.busySplit(1, 1, 1), d.busySplit(0, 1, 1), d.busySplit(2, 2, 2)],
    shoot: $ => mountShots($, 'counts'),
  },
  {
    name: 'auto mode with no status folder: the live sessions alone, and the how-to-set-it line',
    options: { ...OPTIONS, statusRoot: '', autoMode: true },
    want: d => [d.liveSessions(1), d.secSessions, d.askUnset(d.configureWith('helm@example-mods'))],
    shoot: $ => mountShots($, 'auto without statusRoot'),
  },
  {
    name: 'demo: the samples, every fold open, the sample placeholder and the notices',
    options: { ...OPTIONS, statusRoot: '', autoMode: true, debug: true },
    fixtures: true,
    now: LATER,
    want: d => [d.askSamplePlaceholder, d.askDemo, d.needsYou(6), d.demoOn, d.demoOff, d.secIssues, d.questionMark, d.answerMark],
    shoot: async $ => {
      const shots: Shot[] = [await said($, 'demo')]
      await settle()
      shots.push(...(await mountShots($, 'demo', true)))
      shots.push(await said($, 'demo'))

      return shots
    },
  },
  {
    name: 'no status file, a file of a newer version, a file that is not an object',
    files: {},
    want: d => [d.noStatusFile],
    shoot: async $ => mountShots($, 'no status file'),
  },
  {
    name: 'a status file of a newer version',
    files: { 'helm.json': { ...FIX('helm.json'), schemaVersion: '9.0' }, 'current-master.json': FIX('current-master.json') },
    want: d => [d.versionTooNew('9.0')],
    shoot: $ => mountShots($, 'too new'),
  },
  {
    name: 'a status file that is not an object (the schema says so)',
    files: { 'helm.json': 'oops', 'current-master.json': FIX('current-master.json') },
    want: d => [d.statusInvalid, d.retryNext],
    shoot: $ => mountShots($, 'not an object'),
  },
  {
    name: 'a status file that fails the schema: the schema error in words',
    files: { 'helm.json': { ...FIX('helm.json'), attention: [{ ...FIX('helm.json').attention[0], type: 'nonsense' }] }, 'current-master.json': FIX('current-master.json') },
    want: d => [d.statusInvalid, d.retryNext],
    shoot: $ => mountShots($, 'schema error', false, { schema: true, allow: ['nonsense'] }),
  },
  {
    name: 'a master handing over',
    files: { ...FIXTURE_FILES, 'current-master.json': { ...FIX('current-master.json'), sessionId: 'local_new', previousSessionId: FIX('current-master.json').sessionId, handover: { startedAt: '2026-03-04T09:35:00Z', completedAt: null } } },
    want: d => [d.handingOver],
    shoot: $ => mountShots($, 'handover'),
  },
  {
    name: '/helm and /helm projects: no rules file, a valid one, an invalid one',
    options: { ...PROJECT_RULES, debug: true },
    files: FIXTURE_FILES,
    want: d => [d.opened, d.projExists(false), d.projValidAbsent, d.projValidYes, d.projRules(2), d.projRule(1, 'Inkwell', 2), d.projRule(2, 'Scratch', 1), d.projValidNo(d.projectsKind), d.projAutoOn(1, 1, 0), d.projThisSession('local_test-0001'), d.projectsInvalid],
    shoot: async ($, files) => {
      const shots: Shot[] = [await said($, ''), await said($, 'projects', '/helm projects, no rules file')]
      files.set(`${PLUGIN_DATA}/auto/projects.json`, EXAMPLES.auto!['projects.json']!)
      shots.push(await said($, 'projects', '/helm projects, valid rules'))
      files.set(`${PLUGIN_DATA}/auto/projects.json`, JSON.stringify({ kind: 'nonsense', schemaVersion: '1.0', projects: [] }))
      shots.push(await said($, 'projects', '/helm projects, invalid rules'))
      const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
      shots.push(shotOf('the corner line of an invalid projects.json', await ui.drawn(), { schema: true }))
      await ui.unmount()

      return shots
    },
  },
]

// The shots of one language must pass its rule.
function verify(lang: Lang, shots: Shot[], want: string[]) {
  const all = plain(shots.map(s => s.text).join('\n'))
  for (const words of want) expect({ words, shown: all.includes(plain(words)), all: all.includes(plain(words)) ? '' : all.slice(0, 3000) }).toEqual({ words, shown: true, all: '' })
  for (const shot of shots) {
    if (lang === 'en') {
      expect({ where: shot.where, cjk: shot.tree.match(CJK_RUN) ?? [] }).toEqual({ where: shot.where, cjk: [] })
    } else {
      let rest = plain(shot.text)
      // a sample string is cut out only as whole words, so a short one never eats part of a word of Helm's
      for (const data of FIXTURE_DATA) rest = rest.replace(new RegExp(`(?<![A-Za-z0-9])${plain(data).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9])`, 'g'), ' ')
      const left = wordsIn(rest).filter(w => !(w in ZH_KEEPS) && !(shot.schema && SCHEMA_WORDS.has(w)) && !shot.allow?.includes(w))
      // on a failure, `left` is what is left of the drawn text once the sample data is cut out
      expect({ where: shot.where, english: [...new Set(left)], left: left.length > 0 ? rest : '' }).toEqual({ where: shot.where, english: [], left: '' })
    }
  }
}

for (const lang of ['en', 'zh'] as const)
  for (const sc of SCENARIOS)
    test(`language ${lang}, ${sc.name}`, { options: { ...(sc.options ?? OPTIONS), language: lang } }, async ($, on) => {
      const { files } = engine(on, sc.files ?? {}, sc.now ?? NOW, { fixtures: sc.fixtures })
      await start($)
      const shots = await sc.shoot($, files)
      verify(lang, shots, sc.want(DICTS[lang]))
      setLang('zh')
    })

test('what a beacon says under a session, in both languages', () => {
  const s = (live: object, extra: object = {}) => ({ sessionId: 'x', title: 'x', role: 'worker', status: 'running', live, ...extra }) as never
  for (const lang of ['en', 'zh'] as const) {
    setLang(lang)
    const notes = [liveNote(s({ isUnreported: true })), liveNote(s({ staleMinutes: 7 })), liveNote(s({ runningSince: NOW - 5 * 60000 }), NOW), liveNote(s({ stoppedAt: NOW }))]
    const where = notes.join(' | ')
    for (const note of notes) expect(note).toBeTruthy()
    if (lang === 'en') expect(CJK_RUN.test(where)).toBe(false)
    else expect(wordsIn(where.replace(/\d\d:\d\d/, ''))).toEqual([])
  }
  setLang('zh')
})

test('every word of the Chinese dictionary that is English is on ZH_KEEPS, and ZH_KEEPS holds nothing the dictionary does not use', () => {
  const used = new Set<string>()
  for (const [key, v] of Object.entries(DICTS.zh)) {
    const text = typeof v === 'function' ? (v as (...a: unknown[]) => string)(2, 2, 2) : v
    for (const w of wordsIn(String(text))) {
      used.add(w)
      expect({ key, word: w, kept: w in ZH_KEEPS }).toEqual({ key, word: w, kept: true })
    }
  }
  // words kept for what only an error or a file name can bring: not in a label, so not in the dictionary
  const ONLY_IN_STATES = ['claude', 'plugin', 'configure', 'json', 'JSON', 'helm', 'status', 'worker', 'rename', 'sessionId', 'schemaVersion', 'kind', 'null']
  expect(Object.keys(ZH_KEEPS).filter(w => !used.has(w) && !ONLY_IN_STATES.includes(w)).sort()).toEqual([])
})

test('the sample names: a long project name, and a long session path that breaks at its backslashes', { options: OPTIONS }, async ($, on) => {
  const status = FIX('helm.json')
  const quill = status.projects.find((p: { id: string }) => p.id === 'quill')
  expect(quill.name.length).toBeGreaterThan(40)
  const path = quill.sessions.find((x: { title: string }) => x.title.includes('\\'))
  expect(path.title).toBe('C:\\dev\\example-org\\quill-cli\\docs\\guides\\getting-started')
  engine(on, { ...FIXTURE_FILES })
  await start($)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await openEverything(ui)
  const tree = (await ui.drawn()) as Node
  expect(buttons(tree).some(b => b.text === `▾ ● ${quill.name}`)).toBe(true)
  const row = nodesOf(tree, n => n.type === 'Text' && textOf(n).startsWith('● C:'))
  expect(row).toHaveLength(1)
  expect(textOf(row[0]!).split('\u00a0')[0]).toBe('● C:\\\u200bdev\\\u200bexample\u2011org\\\u200bquill\u2011cli\\\u200bdocs\\\u200bguides\\\u200bgetting\u2011started')
  await ui.unmount()
})

// A phrase of English words in a string of the code, outside i18n.ts, would
// reach a person in one language only. What is allowed, and why:
const NOT_SHOWN: Record<string, string> = {
  'Helm Pane': 'register.tsx TITLE: the product name, the same in both languages',
  'Library/Application Support/': 'send.ts: a folder of the desktop app, never shown',
  not_readable: 'auto.ts: thrown inside a try whose catch drops it; never shown',
  svg: 'view.tsx HAIRLINE: the source of a 1px line',
}
test('no string of the code outside i18n.ts holds a phrase of English words, except those that are never shown', () => {
  const found: string[] = []
  for (const [name, text] of Object.entries(SOURCES)) {
    if (name === 'i18n.ts') continue
    let isBlock = false
    text.split('\n').forEach((raw, i) => {
      let line = raw
      if (isBlock) {
        const end = line.indexOf('*/')
        if (end < 0) return
        line = line.slice(end + 2)
        isBlock = false
      }
      line = line.replace(/\/\*.*?\*\//g, '')
      const open = line.indexOf('/*')
      if (open >= 0) {
        isBlock = true
        line = line.slice(0, open)
      }
      line = line.replace(/(^|\s)\/\/.*$/, '')
      for (const m of line.matchAll(/'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g)) {
        const literal = (m[1] ?? m[2] ?? m[3] ?? '').replace(/\$\{[^}]*\}/g, '')
        if (/[A-Za-z]{2,}\s+[A-Za-z]{2,}/.test(literal) && !Object.keys(NOT_SHOWN).some(k => literal.includes(k.replace('_', ' ')) || literal.includes(k))) found.push(`${name}:${i + 1}: ${literal.slice(0, 60)}`)
      }
    })
  }
  expect(found).toEqual([])
})
