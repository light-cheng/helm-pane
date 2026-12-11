// Drawing the pane from a Snapshot, after the v2 sidebar design.
// No file or format knowledge here, and only what the desktop surface can draw.
import type { ElementTable, RenderChildren } from 'claude-code'

import type { Attention, Feature, Issue, Project, Snapshot, Target, WorkSession } from '../types'
import { busyCount, shownSessions, staleMinutes, workCounts } from './data'
import { t } from './i18n'

export type Actions = {
  toggle: (projectId: string, isOpen: boolean) => void
  go: (target: Target) => void
  askAbout: (project: Project, issue: Issue) => void
  draftChange: (text: string) => void
  ask: (text: string) => void
  toggleQuestions: () => void
}

export type ViewInput = {
  snapshot: Snapshot | null
  collapsed: Readonly<Record<string, boolean>>
  draft: string
  notice: string
  showAllQuestions: boolean
  // how to set the status folder, for this install (hooks/home.ts)
  setupHint: string
  now: number
  staleThresholdMinutes: number
  actions: Actions
}

// The app cannot tell a mod its color scheme, so v2's two palettes meet at
// their middle step (v2's fill-* tones), readable on light and dark alike.
// One accent: v2's blue.
const C = {
  accent: '#378ADD',
  success: '#639922',
  warning: '#BA7517',
  amber: '#EF9F27',
  danger: '#E24B4A',
  pro: '#7F77DD',
  muted: '#888780',
  neutral: '#808080',
} as const

// Links a press of the mod's own answers; nothing is fetched from this host.
export const HREF = 'https://helm.invalid'
const hrefOf = (kind: string, ...parts: string[]) => [HREF, kind, ...parts.map(encodeURIComponent)].join('/')

// The glyph is the status; no words repeat it. A note is extra facts only.
const FEATURE: Record<Feature['status'], { glyph: string; color: string }> = {
  shipped: { glyph: '✓', color: C.success },
  'needs-verification': { glyph: '◐', color: C.accent },
  planned: { glyph: '○', color: C.muted },
  unknown: { glyph: '·', color: C.muted },
}

// Link words, with a plain space before the arrow: with a no-break space
// there, the desktop app drew the whole link as plain text.
// The words are t().linkOpen, linkOpenSession and linkAsk (hooks/i18n.ts).

// Raw colors at low alpha read on light and dark alike; the app's own keys
// for grounds (subtle, surface-2) drew too dark or not at all.
const tint = (hex: string, alpha: number) => {
  const n = parseInt(hex.slice(1), 16)

  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`
}
// v2's grounds (bg-*), one value for both schemes.
const PILL = {
  accent: { bg: tint(C.accent, 0.14), color: C.accent },
  neutral: { bg: tint(C.muted, 0.16), color: C.muted },
  warning: { bg: tint(C.amber, 0.18), color: C.warning },
  danger: { bg: tint(C.danger, 0.14), color: C.danger },
  pro: { bg: tint(C.pro, 0.16), color: C.pro },
} as const
const FRAME = tint(C.muted, 0.3)
const ATTENTION_GROUND = tint(C.amber, 0.16)
// v2's border, rgba(0,0,0,.1) light and rgba(255,255,255,.12) dark, met at one
// value: the frame's grey at 0.35 reads on both. An Svg needs a non-empty
// alt: the desktop app drops one whose alt is blank.
const HAIRLINE = '<svg xmlns="http://www.w3.org/2000/svg" width="2000" height="1"><rect width="2000" height="1" fill="#888780" fill-opacity="0.35"/></svg>'
const SHIPPED_SHOWN = 3
// Fold the rest of the shipped list only when at least this many are left;
// a lone one is shown, never hidden behind 还有 1 项.
const SHIPPED_FOLD_MIN = 2
// Binds a pill to the last character before it, so a wrapped line never
// starts with the pill alone. Plain Text only: in a Markdown link label it
// broke the link.
const GLUE = '\u00a0'
// A pill's words never part across lines: spaces become no-break spaces and
// a word joiner (U+2060, drawn as nothing) sits between characters, since a
// line may otherwise break between any two CJK characters.
const unbreakable = (label: string) => [...label.replace(/ /g, '\u00a0')].join('\u2060')

// The fold of the validation note, kept with the projects' folds.
const INVALID_KEY = '!invalid'
const PROJECTS_INVALID_KEY = '!projects-invalid'
const QUESTIONS_SHOWN = 2

// A path in a session's words may wrap, best after a separator: a zero-width
// space after each \ or /, and hyphens that do not break. Only words that read
// as a path: a drive, ~ or root in front, or two separators inside. For the
// drawing alone; the data keeps its own spelling.
const PATH_WORD = /^(?:[A-Za-z]:[\\/]|~[\\/]|[\\/]+[^\s\\/]|[^\s\\/]+[\\/][^\s\\/]+[\\/])/
export const breakPaths = (text: string) =>
  text.replace(/\S+/g, word => (PATH_WORD.test(word) ? word.replace(/-/g, '\u2011').replace(/[\\/]+(?=[^\\/])/g, sep => `${sep}\u200b`) : word))

// Markdown text of ours around a link: every markdown character escaped.
const md = (text: string) => text.replace(/([\\`*_{}\[\]()#+\-.!|>~<])/g, '\\$1')

const shortDate = (date: string) => (/^\d{4}-\d{2}-\d{2}/.test(date) ? date.slice(5, 10) : date)
const pad = (n: number) => String(n).padStart(2, '0')
const localTime = (ms: number) => {
  const d = new Date(ms)

  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}
const clockTime = (ms: number) => localTime(ms).slice(6)
export const relative = (ms: number, now: number) => {
  const minutes = Math.floor((now - ms) / 60000)
  if (minutes < 1) return t().justNow
  if (minutes < 60) return t().minutesAgo(minutes)
  if (minutes < 60 * 24) return t().hoursAgo(Math.floor(minutes / 60))

  return t().daysAgo(Math.floor(minutes / 1440))
}

// The person's own fold, once made, is kept. Until then a project in play
// starts open (a worker running, waiting or external, a stuck worker, or an
// item under 等你处理) and an idle one folded.
export function isProjectOpen(p: Project, attention: readonly Attention[], collapsed: Readonly<Record<string, boolean>>) {
  const own = collapsed[p.id]
  if (own !== undefined) return !own

  return busyCount(p) > 0 || shownSessions(p).some(s => s.isStuck) || attention.some(a => a.projectId === p.id)
}

// Where a project block sits, from the same marks as its dot: 0 a worker
// running, 1 one waiting or external, or a stuck mark, 2 idle. busyCount
// alone counts waiting and external as busy, so it cannot split 0 from 1.
export function projectTier(p: Project, attention: readonly Attention[]): 0 | 1 | 2 {
  const sessions = shownSessions(p)
  if (sessions.some(s => s.status === 'running')) return 0
  const isStuck = sessions.some(s => s.isStuck) || attention.some(a => a.projectId === p.id && a.type === 'possibly-stuck')

  return isStuck || sessions.some(s => s.status === 'waiting' || s.status === 'external') ? 1 : 2
}

// Active projects first; within a tier, helm.json's own order (a stable sort).
// Only the pane's order: the status file and the reader's list stay as they are.
export function byActivity(projects: readonly Project[], attention: readonly Attention[]): Project[] {
  return projects
    .map((p, i) => ({ p, i, tier: projectTier(p, attention) }))
    .sort((a, b) => a.tier - b.tier || a.i - b.i)
    .map(x => x.p)
}

// What a beacon adds to a session's second line (docs/design.md §3.3): 未上报 or
// N 分钟无心跳 always; 停于 HH:MM or 已跑 N 分钟 only where helm.json says nothing.
export function liveNote(s: WorkSession, now = Date.now()): string | undefined {
  const l = s.live
  if (!l) return undefined
  if (l.isUnreported) return t().unreported
  if (l.staleMinutes !== undefined) return t().noHeartbeat(l.staleMinutes)
  if (s.doing || s.nextDeliverable) return undefined
  if (l.runningSince !== undefined) return t().runningFor(Math.max(0, Math.floor((now - l.runningSince) / 60000)))
  if (l.stoppedAt !== undefined) return t().stoppedAt(clockTime(l.stoppedAt))

  return undefined
}

export function drawPane(ui: ElementTable, v: ViewInput) {
  const { Box, Text, Input, Markdown, Link, Button } = ui
  const Svg = 'Svg' in ui ? (ui as ElementTable<'desktop'>).Svg : undefined
  const { snapshot, actions } = v
  const w = t()

  // Layout rule: no row that cannot wrap holds long text beside something
  // else. Marks are inline runs of one Text, and a link goes under the text or
  // wraps there, so nothing relies on a row shrinking.
  const line = (key: string, text: string, href: string, onPress: () => void) => (
    <Markdown key={key} text={text.replace('$LINK', href)} pressableLinks={[href]} onLinkPress={() => onPress()} />
  )
  const link = (key: string, label: string, href: string, onPress: () => void) => line(key, `[${md(label)}]($LINK)`, href, onPress)
  const item = (...lines: RenderChildren[]) => <Box flexDirection="column">{lines}</Box>
  const indent = (...lines: RenderChildren[]) => (
    <Box flexDirection="column" paddingLeft={2}>
      {lines}
    </Box>
  )

  // v2: one list in one faint frame; projects and
  // sections parted by a 1px line, never a card; status is a colored glyph,
  // a dot or a light pill.
  const hairline = (key: string) =>
    Svg ? <Svg key={key} alt={w.hairlineAlt} height={1} source={HAIRLINE} /> : undefined
  const pill = (label: string, tone: keyof typeof PILL) => (
    <Text size="caption" color={PILL[tone].color} backgroundColor={PILL[tone].bg}>
      {`\u00a0${unbreakable(label)}\u00a0`}
    </Text>
  )
  // Items sit close, as v2's 2px rows; the room between sections and
  // projects is what keeps the levels apart.
  const entry = (...lines: RenderChildren[]) => (
    <Box flexDirection="column">
      {lines}
    </Box>
  )
  const aux = (child: RenderChildren) => (
    <Box flexDirection="column" paddingLeft="lg">
      {child}
    </Box>
  )
  const auxText = (text: string) => (
    <Text size="footnote" dimColor>
      {text}
    </Text>
  )
  // An auxiliary line that ends in a link: the words dim, the link in the app's
  // own link color (a dim Markdown fades its links too: 60% on light). A link
  // that does not fit beside the words wraps under them.
  const auxLink = (key: string, before: string | undefined, label: string, href: string, onPress: () => void) => (
    <Box flexDirection="row" flexWrap="wrap" paddingLeft="lg" columnGap="sm">
      {before && <Text dimColor>{breakPaths(before)}</Text>}
      {line(key, `[${label}]($LINK)`, href, onPress)}
    </Box>
  )
  const sessionLink = (key: string, sessionId: string, before: string | undefined, label: string) =>
    auxLink(key, before, label, hrefOf('session', sessionId), () => actions.go({ type: 'session', sessionId }))

  // v2's amber block: a square ground, no border (a ground's square corners
  // would poke out of a round border).
  const attentionBlock = (items: readonly Attention[]) =>
    items.length > 0 && (
      <Box key="attention" flexDirection="column" paddingX="sm" paddingY="xs" marginBottom="sm" backgroundColor={ATTENTION_GROUND}>
        <Text size="caption" color={C.warning}>
          {w.needsYou(items.length)}
        </Text>
        {items.map(n =>
          entry(
            <Text color={C.warning}>
              <Text color={C.amber}>●</Text> {n.title}
              {n.target?.type === 'url' && ' '}
              {n.target?.type === 'url' && <Link href={n.target.url}>↗</Link>}
            </Text>,
            n.target?.type === 'session'
              ? sessionLink(`att-${n.id}`, n.target.sessionId, n.detail, w.linkOpenSession)
              : n.detail && aux(auxText(n.detail)),
          ),
        )}
      </Box>
    )

  // Every fold, a project's or a section's, is one entry of `collapsed`: true
  // folded, false open, absent its default.
  const isOpenAt = (key: string, isOpenByDefault = false) => {
    const own = v.collapsed[key]

    return own === undefined ? isOpenByDefault : !own
  }
  const toggleHref = (key: string) => hrefOf('toggle', ...key.split('/'))
  // A fold's handle is its whole row: a plain Button, named by what a press
  // does and to what, since a Button has no expanded state to set. It holds
  // Text only: a Box inside one is refused by engines before 2.1.337, and the
  // whole pane with it. The app keeps a Button to one line, cut with an
  // ellipsis at the pane's edge. `meta` is a second one that does the same: it
  // sits beside the first, or wraps under it whole where there is no room. The
  // first already says "collapse/expand <name>", so the second is named by its
  // meta alone (version and counts), not heard a second time; a meta of only
  // connectors or spaces has no name and draws no button.
  const foldRow = (key: string, isOpen: boolean, name: string, label: RenderChildren, meta?: string) => {
    const action = isOpen ? w.foldClose(name) : w.foldOpen(name)
    const onPress = () => actions.toggle(key, isOpen)
    const metaName = meta?.replace(/^[\s·]+|[\s·]+$/g, '')

    return (
      <Box key={`row-${key}`} flexDirection="row" flexWrap="wrap" alignItems="center" columnGap="xs">
        <Button key={`toggle-${key}`} plain label={action} onPress={onPress}>
          <Text color={C.accent}>{isOpen ? '▾' : '▸'}</Text> {label}
        </Button>
        {meta && metaName && (
          <Button key={`meta-${key}`} plain label={metaName} onPress={onPress}>
            <Text size="caption" color={C.muted}>
              {meta}
            </Text>
          </Button>
        )}
      </Box>
    )
  }
  const foldSection = (key: string, title: string, count: number, isFirst: boolean, body: () => RenderChildren, isOpenByDefault = false) => {
    const isOpen = isOpenAt(key, isOpenByDefault)

    return (
      <Box flexDirection="column" marginTop={isFirst ? 'xs' : 'sm'} rowGap="xs">
        {!isFirst && hairline(`rule-${key}`)}
        {foldRow(
          key,
          isOpen,
          title,
          <Text size="caption" color={C.muted}>
            {title} · {count}
          </Text>,
        )}
        {isOpen && <Box flexDirection="column">{body()}</Box>}
      </Box>
    )
  }

  const featureRow = (f: Feature, isDim: boolean) => {
    const m = FEATURE[f.status]
    const tag =
      f.status === 'planned' ? pill(f.note ?? w.pillPlanned, 'neutral') : f.note ? pill(f.note, f.status === 'needs-verification' ? 'accent' : 'neutral') : undefined

    return entry(
      <Text dimColor={isDim || f.status === 'planned'}>
        <Text color={m.color}>{m.glyph}</Text> {f.title}
        {tag && GLUE}
        {tag}
      </Text>,
    )
  }
  // Shipped first, three of them, the rest behind 还有 N 项; then what waits
  // on a check and what is planned, always one by one.
  const ORDER: Feature['status'][] = ['shipped', 'needs-verification', 'planned', 'unknown']
  const featureRows = (p: Project, isDim: boolean) => {
    const shipped = p.features.filter(f => f.status === 'shipped')
    const rest = p.features.filter(f => f.status !== 'shipped').sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status))
    const key = `${p.id}/features/shipped`
    const isOpen = isOpenAt(key)
    const hidden = shipped.length - SHIPPED_SHOWN
    const canFold = hidden >= SHIPPED_FOLD_MIN

    return [
      (isOpen || !canFold ? shipped : shipped.slice(0, SHIPPED_SHOWN)).map(f => featureRow(f, isDim)),
      canFold &&
        aux(
          line(`toggle-${key}`, `[${isOpen ? w.foldLess : w.foldMore(hidden)}]($LINK)`, toggleHref(key), () => actions.toggle(key, isOpen)),
        ),
      rest.map(f => featureRow(f, isDim)),
    ]
  }

  const projectBlock = (p: Project, attention: readonly Attention[], isDim: boolean, isFirst: boolean) => {
    const isOpen = isProjectOpen(p, attention, v.collapsed)
    const busy = busyCount(p)
    const counts = workCounts(p)
    const sessions = shownSessions(p)
    const isStuck = sessions.some(s => s.isStuck) || attention.some(a => a.projectId === p.id && a.type === 'possibly-stuck')
    const isWaiting = sessions.some(s => s.status === 'waiting' || s.status === 'external')
    const dot = isStuck ? C.danger : busy > 0 ? C.success : isWaiting ? C.amber : C.muted
    const meta = [p.version, busy === 0 ? w.idle : counts.waiting > 0 ? w.busySplit(counts.running, counts.external, counts.waiting) : w.busy(busy)].filter(Boolean).join(' · ')
    let sections = 0
    const isFirstSection = () => sections++ === 0
    const at = (name: string) => `${p.id}/${name}`

    return (
      <Box key={`project-${p.id}`} flexDirection="column" marginTop={isFirst ? undefined : 'sm'} rowGap="xs">
        {!isFirst && hairline(`rule-${p.id}`)}
        {foldRow(
          p.id,
          isOpen,
          p.name,
          <Text dimColor={isDim}>
            <Text color={dot}>●</Text> <Text weight="semibold">{p.name}</Text>
          </Text>,
          meta,
        )}
        {isOpen && (
          <Box flexDirection="column" paddingLeft="sm">
            {p.features.length > 0 &&
              foldSection(at('features'), w.secFeatures, p.features.length, isFirstSection(), () => featureRows(p, isDim), true)}

            {sessions.length > 0 &&
              foldSection(
                at('sessions'),
                w.secSessions,
                sessions.length,
                isFirstSection(),
                () =>
                  sessions.map(s => {
                    const m = s.isStuck
                      ? { color: C.danger, tag: pill(w.pillStuck, 'danger') }
                      : s.status === 'running'
                        ? { color: C.success }
                        : s.status === 'external'
                          ? { color: C.amber, tag: pill(w.statusExternal, 'warning') }
                          : s.status === 'waiting'
                            ? { color: C.amber, tag: pill(w.statusWaiting, 'warning') }
                            : s.status === 'stopped'
                              ? { color: C.muted, tag: pill(w.statusStopped, 'neutral') }
                              : s.status === 'dormant'
                                ? { color: C.muted, tag: pill(w.statusDormant, 'neutral') }
                                : { color: C.muted }
                    const detail = [s.doing, s.nextDeliverable ? w.deliverable(s.nextDeliverable) : undefined, liveNote(s, v.now)].filter(Boolean).join(' · ')

                    return entry(
                      // a path keeps to two lines, unless a pill would be cut with it
                      <Text dimColor={isDim} maxLines={!m.tag && breakPaths(s.title) !== s.title ? 2 : undefined}>
                        <Text color={m.color}>●</Text> {breakPaths(s.title)}
                        {m.tag && GLUE}
                        {m.tag}
                      </Text>,
                      sessionLink(`open-${p.id}-${s.sessionId}`, s.sessionId, detail || undefined, w.linkOpen),
                    )
                  }),
                true,
              )}

            {p.recentChanges.length > 0 &&
              foldSection(at('changes'), w.secChanges, Math.min(p.recentChanges.length, 8), isFirstSection(), () =>
                p.recentChanges.slice(0, 8).map(c =>
                  entry(
                    <Text dimColor={isDim}>
                      <Text size="caption" color={C.muted} tabular>
                        {shortDate(c.date)}
                      </Text>
                      {'  '}
                      {c.description}
                    </Text>,
                  ),
                ),
              )}

            {p.issues.length > 0 &&
              foldSection(
                at('issues'),
                w.secIssues,
                p.issues.length,
                isFirstSection(),
                () =>
                  p.issues.map(x =>
                    entry(
                      <Text dimColor={isDim}>
                        {x.kind === 'bug' ? pill(w.pillBug, 'danger') : pill(w.pillDiscussion, 'pro')} {x.title}
                      </Text>,
                      x.kind === 'discussion' &&
                        auxLink(`askabout-${p.id}-${x.id}`, x.detail, w.linkAsk, hrefOf('ask', p.id, x.id), () => actions.askAbout(p, x)),
                    ),
                  ),
                // a discussion waits on the person's word: open while there is one
                p.issues.some(x => x.kind === 'discussion'),
              )}
          </Box>
        )}
      </Box>
    )
  }

  const flags: { text: string; color: string }[] = []
  let body
  let updatedAt: number | undefined
  // auto mode's corner notes (docs/design.md §2.1, §3.3)
  if (snapshot?.auto?.unavailable) flags.push({ text: snapshot.auto.unavailable, color: C.warning })
  if (snapshot?.auto?.recordsError) flags.push({ text: w.recordsError, color: C.warning })
  if (snapshot === null) {
    body = <Text dimColor>{w.loading}</Text>
  } else if (snapshot.isAuto) {
    // the beacons alone: projects with a title row and 谁在干活, nothing else
    const shown = snapshot.shown
    body =
      !shown || shown.projects.length === 0 ? (
        <Text dimColor>{w.noBeacons}</Text>
      ) : (
        <Box flexDirection="column">
          {attentionBlock(shown.attention)}
          {byActivity(shown.projects, shown.attention).map((p, i) => projectBlock(p, shown.attention, false, i === 0))}
        </Box>
      )
  } else if (snapshot.versionTooNew) {
    body = <Text color={C.warning}>{w.versionTooNew(snapshot.versionTooNew)}</Text>
  } else if (snapshot.isMissing) {
    body = <Text dimColor>{w.noStatusFile}</Text>
  } else if (!snapshot.status && snapshot.invalid) {
    body = (
      <Box flexDirection="column">
        <Text size="caption" color={C.warning}>
          {w.statusInvalid}
        </Text>
        <Text size="footnote" dimColor>
          {snapshot.invalid}
        </Text>
        <Text size="footnote" dimColor>
          {w.retryNext}
        </Text>
      </Box>
    )
  } else if (!snapshot.status) {
    body = (
      <Box flexDirection="column">
        <Text color={C.danger}>{w.cannotRead(snapshot.error ?? w.unknownReason)}</Text>
        <Text size="footnote" dimColor>
          {w.retryNext}
        </Text>
      </Box>
    )
  } else {
    const status = snapshot.shown ?? snapshot.status
    const stale = staleMinutes(status, v.now, v.staleThresholdMinutes)
    const isHandingOver =
      snapshot.master !== undefined && (snapshot.master.isHandingOver || status.writerSessionId !== snapshot.master.sessionId)
    if (snapshot.error) flags.push({ text: w.readFailedShowing(relative(snapshot.statusReadAt ?? 0, v.now)), color: C.danger })
    if (stale !== undefined) flags.push({ text: w.staleData(stale), color: C.warning })
    if (isHandingOver) flags.push({ text: w.handingOver, color: C.accent })
    const parsed = Date.parse(status.updatedAt)
    updatedAt = Number.isNaN(parsed) ? undefined : parsed
    const isDim = stale !== undefined

    body = (
      <Box flexDirection="column">
        {attentionBlock(status.attention)}
        {status.projects.length === 0 && <Text dimColor>{w.noProjects}</Text>}
        {byActivity(status.projects, status.attention).map((p, i) => projectBlock(p, status.attention, isDim, i === 0))}
      </Box>
    )
  }

  // A status file that broke the schema while an older good one is shown:
  // one amber line in the corner; a press opens the first error.
  const invalidNote = snapshot?.status && snapshot.invalid && (
    <Box key="invalid" flexDirection="column">
      {foldRow(
        INVALID_KEY,
        isOpenAt(INVALID_KEY),
        w.statusInvalid,
        <Text size="caption" color={C.warning}>
          {w.statusInvalid}
        </Text>,
      )}
      {isOpenAt(INVALID_KEY) && aux(auxText(w.statusInvalidDetail(snapshot.invalid, clockTime(snapshot.statusReadAt ?? 0))))}
    </Box>
  )

  // auto/projects.json broke the schema: the same one line, its rules ignored.
  const projectsInvalid = snapshot?.projectRules?.invalid
  const projectsNote = projectsInvalid && (
    <Box key="projects-invalid" flexDirection="column">
      {foldRow(
        PROJECTS_INVALID_KEY,
        isOpenAt(PROJECTS_INVALID_KEY),
        w.projectsInvalid,
        <Text size="caption" color={C.warning}>
          {w.projectsInvalid}
        </Text>,
      )}
      {isOpenAt(PROJECTS_INVALID_KEY) && aux(auxText(w.projectsInvalidDetail(projectsInvalid)))}
    </Box>
  )

  // docs/design.md §3.3: 实时 · N 个会话, once a beacon is read (always in pure auto)
  const auto = snapshot?.auto
  const liveText = auto?.isEnabled && !auto.unavailable && (snapshot?.isAuto || auto.sessions.length > 0) ? w.liveSessions(auto.liveCount) : undefined
  const hasMaster = snapshot?.master !== undefined
  const questions = snapshot?.questions ?? []
  const shownQuestions = v.showAllQuestions ? questions : questions.slice(0, QUESTIONS_SHOWN)
  const answeredAgo = (iso?: string) => {
    const at = iso ? Date.parse(iso) : NaN

    return Number.isNaN(at) ? undefined : relative(at, v.now)
  }
  // The placeholder stays short (the field cuts it); the why goes under it.
  // With no status folder there is nobody to ask: no field, only how to set one.
  const [placeholder, hint] = snapshot?.isAuto
    ? [undefined, w.askUnset(v.setupHint)]
    : snapshot?.isDemo
    ? [w.askSamplePlaceholder, w.askDemo]
    : snapshot?.isSample
    ? [w.askSamplePlaceholder, w.askSample(v.setupHint)]
    : hasMaster
      ? [w.askPlaceholder, undefined]
      : [w.askNoMasterPlaceholder, w.askNoMaster]

  return (
    <Box flexDirection="column" borderStyle="round" borderColor={FRAME} paddingX="sm" paddingY="sm">
      {(flags.length > 0 || invalidNote || projectsNote) && (
        <Box flexDirection="column" marginBottom={1}>
          {flags.map(f => (
            <Text size="caption" color={f.color}>
              {f.text}
            </Text>
          ))}
          {invalidNote}
          {projectsNote}
        </Box>
      )}
      {body}
      <Box flexDirection="column" marginTop="sm" rowGap="sm">
        {hairline('rule-ask')}
        {placeholder !== undefined && (
          <Input
            key="ask"
            placeholder={placeholder}
            submitLabel="↵"
            value={v.draft}
            onInput={text => actions.draftChange(text)}
            onSubmit={text => actions.ask(text)}
          />
        )}
        {hint && (
          <Text size="caption" dimColor>
            {hint}
          </Text>
        )}
        {placeholder !== undefined && v.notice !== '' && v.notice !== hint && (
          <Text size="footnote" dimColor>
            {v.notice}
          </Text>
        )}
        {questions.length > 0 && (
          <Box flexDirection="column" marginTop={1} rowGap={1}>
            {shownQuestions.map(q =>
              item(
                <Text maxLines={3}>
                  <Text weight="semibold" dimColor>
                    {w.questionMark}
                  </Text>{' '}
                  {q.text}
                </Text>,
                indent(
                  q.answer ? (
                    <Text size="footnote" maxLines={4}>
                      <Text color={C.success}>{w.answerMark}</Text> <Text dimColor>{q.answer}</Text>
                    </Text>
                  ) : (
                    <Text size="footnote" dimColor>
                      {w.savedPending}
                    </Text>
                  ),
                  q.answer && answeredAgo(q.answeredAt) !== undefined && (
                    <Text size="caption" dimColor>
                      {w.answeredAgo(answeredAgo(q.answeredAt)!)}
                    </Text>
                  ),
                ),
              ),
            )}
            {questions.length > QUESTIONS_SHOWN &&
              link(
                'questions-more',
                v.showAllQuestions ? w.questionsLess : w.questionsEarlier(questions.length - QUESTIONS_SHOWN),
                hrefOf('questions'),
                () => actions.toggleQuestions(),
              )}
          </Box>
        )}
        {(updatedAt !== undefined || liveText) && (
          <Box key="updated" flexDirection="column" marginTop={1}>
            <Text size="caption" dimColor>
              {[updatedAt !== undefined && (liveText ? w.masterUpdated(relative(updatedAt, v.now)) : w.updated(relative(updatedAt, v.now))), liveText].filter(Boolean).join(' · ')}
            </Text>
            {updatedAt !== undefined && (
              <Box display="none" hover={{ display: 'flex' }}>
                <Text size="caption" dimColor>
                  {localTime(updatedAt)}
                </Text>
              </Box>
            )}
          </Box>
        )}
      </Box>
    </Box>
  )
}
