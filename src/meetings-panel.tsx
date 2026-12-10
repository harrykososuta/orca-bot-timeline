// 会議タイムライン: reads Bot meeting records through the plugin's worker.
import {
  atom,
  Badge,
  Box,
  Button,
  Callout,
  Checkbox,
  Collapsible,
  EmptyState,
  Heading,
  IconButton,
  Image,
  Link,
  List,
  ListItem,
  Markdown,
  plugin,
  read,
  RelativeTime,
  Row,
  Select,
  Separator,
  set,
  settings,
  Skeleton,
  Stack,
  Text,
  update,
  type PanelContext
} from 'orca'
import { actorIcon, actorRole, resolveBotName } from './icons'
import {
  ALL_TOPICS,
  chatBlocks,
  chosenIds,
  chosenSentence,
  clockLabel,
  conclusion,
  filterByTopic,
  meetingDateLabel,
  bubbles,
  LONG_MESSAGE,
  plainLine,
  previewMarkdown,
  resolveTopicIds,
  roundLabel,
  shortTitle,
  sourceHref,
  sourceLabel,
  STATUS_LABEL,
  type AgendaTopic,
  type Decision,
  type Meeting,
  type MeetingEntry,
  type MeetingsData,
  type MeetingStatus,
  type MeetingSummary,
  type Participant
} from './meetings'
import './protocol'

type Tone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger'

const DEFAULT_REFRESH_SECONDS = 60
/** Meeting files are local and cheap to read, so a running meeting is followed at least this often. */
const MAX_MEETING_REFRESH_SECONDS = 15

const data = atom<MeetingsData | null>(null)
const loading = atom(false)
const loadError = atom<string | null>(null)
const openingTarget = atom<string | null>(null)
const openError = atom<string | null>(null)
const selected = atom('selectedMeeting', '', { persist: 'plugin' })
const botSelection = atom<string[] | null | 'legacy'>('visibleMeetingBots', 'legacy', { persist: 'plugin' })
const topicFilter = atom('meetingTopic', ALL_TOPICS)
/** Messages whose notes (or whole old-style report) are open, by `<file>#<index>`. */
const expanded = atom<Record<string, boolean>>({})

let generation = 0

function formatErr(err: unknown): string {
  const e = err as { code?: string; message?: string }
  return `${e?.code ? `[${e.code}] ` : ''}${e?.message ?? String(err)}`
}

function openKey(bot: string, chatId?: string): string {
  return `${bot.trim()}:${chatId?.trim() ?? ''}`
}

function currentBotName(name: string): string {
  const d = read(data)
  return resolveBotName(name, d?.avatars, d?.avatarAliases) ?? name
}

function chairName(chair: string): string {
  return actorRole(chair) === 'bot' ? currentBotName(chair) : ''
}

export async function openChat(bot: string, chatId?: string): Promise<void> {
  const name = bot.trim()
  if (!name) return
  const cid = chatId?.trim() || undefined
  const key = openKey(name, cid)
  if (read(openingTarget) === key) return
  set(openingTarget, key)
  set(openError, null)
  try {
    const res = await plugin.request(
      'bots.open',
      { bot: name, chatId: cid ?? null, preferHomeChat: !cid },
      { timeoutMs: 30_000 }
    )
    if (!res.opened) {
      set(openError, `${name} のチャットを開けませんでした：${res.error ?? '不明なエラー'}`)
    }
  } catch (err) {
    set(openError, `${name} のチャットを開けませんでした：${formatErr(err)}`)
  } finally {
    if (read(openingTarget) === key) set(openingTarget, null)
  }
}

export async function refresh(): Promise<void> {
  const mine = ++generation
  set(loading, true)
  try {
    const bots = read(botSelection)
    const query = { selected: read(selected) || null, ...(bots === 'legacy' ? {} : { bots }) }
    const answer = await plugin.request('meetings.load', query, { timeoutMs: 30_000 })
    if (mine !== generation) return
    if (answer.selectedHidden) {
      set(selected, '')
      set(topicFilter, ALL_TOPICS)
      set(openError, null)
    }
    set(data, answer)
    set(loadError, null)
  } catch (err) {
    if (mine !== generation) return
    const e = err as { code?: string; message?: string }
    set(loadError, `${e.code ? `[${e.code}] ` : ''}${e.message ?? String(err)}`)
  } finally {
    if (mine === generation) set(loading, false)
  }
}

function open(file: string): void {
  set(selected, file)
  set(topicFilter, ALL_TOPICS)
  set(openError, null)
  void refresh()
}

export function setup(ctx: PanelContext): void {
  void refresh()
  let timer: ReturnType<typeof setInterval> | undefined
  const start = (seconds: number) => {
    if (timer) clearInterval(timer)
    timer = undefined
    const every = seconds > 0 ? Math.min(seconds, MAX_MEETING_REFRESH_SECONDS) : 0
    if (every > 0 && typeof setInterval === 'function') {
      timer = setInterval(() => {
        if (read(ctx.visible) && !read(loading)) void refresh()
      }, every * 1000)
    }
  }
  const readSetting = async () => {
    try {
      const v = await settings.get('refreshSeconds')
      start(typeof v === 'number' ? v : DEFAULT_REFRESH_SECONDS)
    } catch {
      start(DEFAULT_REFRESH_SECONDS)
    }
  }
  void readSetting()
  try {
    ctx.subscriptions.push(settings.onDidChange(({ key }) => {
      if (key === 'refreshSeconds') void readSetting()
      if (key === 'meetingsFolder') void refresh()
    }))
  } catch {
    // settings unavailable: keep the default interval
  }
  ctx.subscriptions.push({ dispose: () => timer && clearInterval(timer) })
}

// ---------- pieces ----------

const STATUS_TONE: Record<MeetingStatus, Tone> = {
  running: 'accent',
  'waiting-owner': 'warning',
  decided: 'success',
  dropped: 'neutral',
  unknown: 'neutral'
}

const STANCE_TONE: Record<string, Tone> = { 賛成: 'success', 反対: 'danger', 補足: 'neutral', 質問: 'warning', 結論: 'accent' }
const FIELD_TONE: Record<string, Tone> = { AI: 'accent', VA: 'success', 呼吸器: 'warning', 心電図: 'danger' }

/** Markdown drops single newlines; the bots write line by line. */
function asMarkdown(body: string): string {
  return body.replace(/\r\n/g, '\n').replace(/([^\n])\n(?!\n)/g, '$1  \n')
}

function StatusBadge({ status }: { status: MeetingStatus }) {
  return <Badge tone={STATUS_TONE[status]}>{STATUS_LABEL[status]}</Badge>
}

/** A plugin PNG at text size; the name sits next to it, so the image itself is decoration. */
function Icon({ src, size = 18 }: { src: string; size?: number }) {
  return (
    <Box width={size} height={size} shrink={false}>
      <Image src={src} alt="" size="full" fit="contain" />
    </Box>
  )
}

function Mascot({ name, size }: { name: string; size?: number }) {
  const d = read(data)
  const src = actorIcon(name, d?.avatars, d?.avatarAliases)
  return <Icon src={src} size={size ?? (src.startsWith('assets/mascots/') ? 22 : 18)} />
}

function Speaker({ name, role }: { name: string; role?: string }) {
  const isBot = actorRole(name) === 'bot'
  return (
    <Row gap="xs" align="center">
      <Mascot name={name} />
      {isBot ? (
        <Link onPress={() => openChat(name)}>{name}</Link>
      ) : (
        <Text size="sm" weight="semibold" muted={actorRole(name) === 'unknown'}>
          {name}
        </Text>
      )}
      {role ? (
        <Text size="xs" muted>
          {role}
        </Text>
      ) : null}
    </Row>
  )
}

// ---------- list ----------

function MeetingCard({ m }: { m: MeetingSummary }) {
  const waiting = m.status === 'waiting-owner'
  const chair = chairName(m.chair)
  const opening = read(openingTarget) === openKey(chair, m.chatId)
  return (
    <Box border={waiting ? 'warning' : true} radius="md" padding="sm" gap="xs" background={waiting ? 'warning' : 'card'}>
      <Row justify="between" align="start" gap="xs">
        <Stack gap="xs">
          <Text weight="semibold">{m.title}</Text>
          <Row gap="xs" wrap align="center">
            <StatusBadge status={m.status} />
            <Text size="xs" muted>
              {meetingDateLabel(m.startedAt)}
            </Text>
            <Text size="xs" muted>
              {`発言 ${m.entryCount} 件`}
            </Text>
            {chair ? <Text size="xs" muted>{`議長 ${chair}`}</Text> : null}
          </Row>
        </Stack>
        <Row gap="xs" align="center">
          {chair ? (
            <IconButton
              icon="open-external"
              label={`${chair} のチャットを開く`}
              tooltip={`${chair} のチャットを開く`}
              variant="ghost"
              size="xs"
              disabled={opening}
              onPress={() => openChat(chair, m.chatId)}
            />
          ) : null}
          <IconButton icon="next" label={`「${m.title}」を開く`} onPress={() => open(m.file)} />
        </Row>
      </Row>
      <Row gap="sm" wrap align="center">
        {m.participants.map((p) => (
          <Row key={p.bot} gap="xs" align="center">
            <Mascot name={p.bot} size={20} />
            <Text size="xs">{p.bot}</Text>
          </Row>
        ))}
      </Row>
    </Box>
  )
}

function BrokenList({ d }: { d: MeetingsData }) {
  if (!d.broken.length) return null
  return (
    <Callout tone="warning" title={`読み込めない記録 ${d.broken.length} 件`} icon="warning">
      <Stack gap="xs">
        {d.broken.map((b) => (
          <Stack key={b.file} gap="none">
            <Text size="sm" weight="medium">
              {b.file}
            </Text>
            <Text size="xs" muted>
              {b.reason}
            </Text>
          </Stack>
        ))}
        <Text size="xs" muted>
          書き込み途中なら、次の読み直しで表示されます。
        </Text>
      </Stack>
    </Callout>
  )
}

function VisibleBotPicker({ d }: { d: MeetingsData }) {
  const keyFor = (name: string) => currentBotName(name).toLowerCase()
  const visibleKeys = (value: string[] | null | 'legacy') => {
    const filter = value === 'legacy' ? d.visibleBots : value
    return filter === null ? null : new Set(filter.map(keyFor))
  }
  const visible = visibleKeys(read(botSelection))
  const selectedCount = d.botOptions.filter((name) => !visible || visible.has(keyFor(name))).length
  const applyFilter = (value: string[] | null) => {
    set(botSelection, value)
    void refresh()
  }
  const checkBot = (key: string, checked: boolean) => {
    update(botSelection, (value) => {
      const next = visibleKeys(value) ?? new Set(d.botOptions.map(keyFor))
      if (checked) next.add(key)
      else next.delete(key)
      return [...next]
    })
    void refresh()
  }
  return (
    <Collapsible title="表示する Bot" description={visible === null ? 'すべて表示' : `${selectedCount} 件選択中`}>
      <Stack gap="sm">
        <Row gap="xs" wrap>
          <Button size="xs" variant="outline" disabled={visible === null} onPress={() => applyFilter(null)}>すべて表示</Button>
          <Button size="xs" variant="ghost" disabled={selectedCount === 0} onPress={() => applyFilter([])}>すべて外す</Button>
        </Row>
        {d.botOptions.length ? d.botOptions.map((name) => (
          <Row key={name} gap="xs" align="center">
            <Mascot name={name} size={20} />
            <Checkbox label={name} checked={visible === null || visible.has(keyFor(name))} onChange={(checked) => checkBot(keyFor(name), checked)} />
          </Row>
        )) : <Text size="xs" muted>選べる Bot がまだありません。</Text>}
      </Stack>
    </Collapsible>
  )
}

function MeetingList({ d }: { d: MeetingsData }) {
  const waiting = d.meetings.filter((m) => m.status === 'waiting-owner').length
  return (
    <Stack gap="sm">
      <VisibleBotPicker d={d} />
      {waiting ? (
        <Callout tone="warning" title={`オーナーの判断待ちの会議 ${waiting} 件`} icon="bell">
          <Text size="sm">開くと、一番上に「決まったこと・構成・理由・オーナーへの質問」が出ます。</Text>
        </Callout>
      ) : null}
      {d.meetings.length === 0 && d.visibleBots !== null ? (
        <EmptyState icon="search" title="指定した Bot の会議はありません" description="「表示する Bot」で選択を変えるか、「すべて表示」を押してください。" />
      ) : d.meetings.length === 0 && d.broken.length === 0 ? (
        <EmptyState icon="calendar" title="まだ会議はありません" description="Bot の meetings フォルダに会議の JSON を保存すると表示されます。別の保存先は Orca のプラグイン設定で追加できます。" />
      ) : null}
      {d.meetings.map((m) => (
        <MeetingCard key={m.file} m={m} />
      ))}
      <BrokenList d={d} />
    </Stack>
  )
}

// ---------- one meeting ----------

function MeetingHeader({ m }: { m: Meeting }) {
  const chair = chairName(m.chair)
  const opening = read(openingTarget) === openKey(chair, m.chatId)
  return (
    <Box border radius="md" padding="sm" gap="xs" background="card">
      <Row justify="between" align="start" gap="xs" wrap>
        <Heading level={3}>{m.title}</Heading>
        {chair ? (
          <Button
            variant="outline"
            size="xs"
            icon="open-external"
            disabled={opening}
            onPress={() => openChat(chair, m.chatId)}
          >
            {`${chair} のチャット`}
          </Button>
        ) : null}
      </Row>
      <Row gap="xs" wrap align="center">
        <StatusBadge status={m.status} />
        <Text size="xs" muted>
          {`開始 ${meetingDateLabel(m.startedAt)}`}
        </Text>
        {m.updatedAt && m.updatedAt !== m.startedAt ? (
          <Text size="xs" muted>
            {`更新 ${meetingDateLabel(m.updatedAt)}`}
          </Text>
        ) : null}
      </Row>
      <Row gap="sm" wrap align="center">
        {m.participants.map((p: Participant) => (
          <Speaker key={p.bot} name={p.bot} role={p.role || (p.bot === m.chair ? '議長' : '')} />
        ))}
      </Row>
    </Box>
  )
}

/** Markdown with agenda ids replaced by titles. */
function Prose({ m, text }: { m: Meeting; text: string }) {
  return <Markdown content={asMarkdown(resolveTopicIds(text, m.agenda, 'field'))} />
}

function SectionLabel({ children }: { children: string }) {
  return (
    <Text size="xs" weight="semibold" muted>
      {children}
    </Text>
  )
}

/** Disagreements and rejected topics: kept small, below the decision. */
function DecisionDetails({ m, d }: { m: Meeting; d: Decision }) {
  if (!d.disagreements.length && !d.rejected.length) return null
  return (
    <Stack gap="sm">
        {d.disagreements.length ? (
          <Stack gap="xs">
            <SectionLabel>意見が分かれた点</SectionLabel>
            {d.disagreements.map((x, i) => (
              <Text key={i} size="sm">
                {`・${resolveTopicIds(x, m.agenda, 'field')}`}
              </Text>
            ))}
          </Stack>
        ) : null}
        {d.rejected.length ? (
          <Stack gap="xs">
            <SectionLabel>見送った候補</SectionLabel>
            {d.rejected.map((r) => {
              const t = m.agenda.find((a) => a.id === r.id)
              return (
                <Stack key={r.id || r.reason} gap="none">
                  <Row gap="xs" align="center" wrap>
                    {t?.field ? <Badge tone={FIELD_TONE[t.field] ?? 'neutral'}>{t.field}</Badge> : null}
                    <Text size="sm" weight="medium">
                      {t ? shortTitle(t.title) : r.id ? resolveTopicIds(r.id, m.agenda) : '（議題の指定なし）'}
                    </Text>
                  </Row>
                  {r.reason ? (
                    <Text size="xs" muted>
                      {`理由：${resolveTopicIds(r.reason, m.agenda, 'field')}`}
                    </Text>
                  ) : null}
                </Stack>
              )
            })}
          </Stack>
        ) : null}
    </Stack>
  )
}

/**
 * The meeting in plain Japanese, pinned at the top like a channel header: what was decided, the
 * outline, the reason, what the owner is asked, then the smaller print.
 */
function Summary({ m }: { m: Meeting }) {
  const d = m.decision
  const why = conclusion(m)
  if (!d && !why && m.status !== 'waiting-owner' && m.status !== 'decided' && m.status !== 'dropped') return null
  const sentence = d ? chosenSentence(m) : ''
  const steps = d?.steps.length ? d.steps : []
  const outline = d && !steps.length ? d.outline.trim() : ''
  const waiting = m.status === 'waiting-owner'
  const chair = chairName(m.chair)
  const opening = read(openingTarget) === openKey(chair, m.chatId)
  return (
    <Box border={waiting ? 'warning' : m.status === 'decided' ? 'success' : 'accent'} radius="md" padding="sm" gap="sm" background="card">
      <Row gap="xs" align="center" wrap>
        <Badge tone={waiting ? 'warning' : 'accent'}>この会議の結論</Badge>
        <StatusBadge status={m.status} />
      </Row>
      {d?.title || sentence ? (
        <Stack gap="xs">
          <SectionLabel>決まったこと</SectionLabel>
          {d?.title ? <Heading level={3}>{resolveTopicIds(d.title, m.agenda)}</Heading> : null}
          {sentence ? <Text size="sm">{sentence}</Text> : null}
        </Stack>
      ) : (
        <Text size="sm" muted>
          まだ結論は書かれていません。
        </Text>
      )}
      {d?.ownerDecision ? (
        <Callout tone="success" title="オーナーの判断" icon="check">
          <Text size="sm">{resolveTopicIds(d.ownerDecision, m.agenda)}</Text>
        </Callout>
      ) : waiting ? (
        <Callout tone="warning" title="オーナーへの質問：これで作る／別の候補にする／見送る" icon="bell">
          <Text size="sm">この会議はオーナーの判断待ちです。</Text>
        </Callout>
      ) : null}
      {chair ? (
        <Row gap="xs" align="center" wrap>
          <Button
            variant="solid"
            tone={waiting ? 'warning' : 'accent'}
            size="sm"
            icon="open-external"
            disabled={opening}
            onPress={() => openChat(chair, m.chatId)}
          >
            {waiting ? `${chair} のチャットで返事する` : `${chair} のチャットを開く`}
          </Button>
        </Row>
      ) : null}
      {steps.length || outline || why || d?.disagreements.length || d?.rejected.length ? (
        <Collapsible title="結論の詳細（構成案・理由・意見が分かれた点）" description="クリックで開く">
          <Stack gap="sm">
            {steps.length || outline ? (
              <Stack gap="xs">
                <SectionLabel>{steps.length ? `構成案（${steps.length} 枚）` : '構成案'}</SectionLabel>
                <Prose m={m} text={steps.length ? steps.map((x, i) => `${i + 1}. ${x}`).join('\n') : outline} />
              </Stack>
            ) : null}
            {why ? (
              <Stack gap="xs">
                <SectionLabel>{`なぜこの案か（${why.speaker} のまとめ）`}</SectionLabel>
                <Prose m={m} text={why.text} />
              </Stack>
            ) : null}
            {d ? <DecisionDetails m={m} d={d} /> : null}
          </Stack>
        </Collapsible>
      ) : null}
    </Box>
  )
}

function SourceLink({ source }: { source: string }) {
  const href = sourceHref(source)
  return href ? (
    <Link href={href}>{sourceLabel(source)}</Link>
  ) : (
    <Text size="xs" muted>
      {source}
    </Text>
  )
}

function AgendaRow({ topic, state }: { topic: AgendaTopic; state: 'chosen' | 'rejected' | '' }) {
  const details = topic.why || topic.sources.length
  return (
    <Stack gap="none">
      <Row gap="xs" align="center" wrap>
        {topic.field ? <Badge tone={FIELD_TONE[topic.field] ?? 'neutral'}>{topic.field}</Badge> : null}
        {state === 'chosen' ? <Badge tone="success">採用</Badge> : state === 'rejected' ? <Badge tone="neutral">見送り</Badge> : null}
        <Text size="sm" weight="medium">
          {topic.title}
        </Text>
      </Row>
      {details ? (
        <Collapsible title="候補にした理由と出典">
          <Stack gap="xs">
            {topic.why ? <Text size="sm">{topic.why}</Text> : null}
            {topic.sources.length ? (
              <Row gap="sm" wrap align="center">
                <Text size="xs" muted>
                  出典
                </Text>
                {topic.sources.map((s, i) => (
                  <SourceLink key={`${i}-${s}`} source={s} />
                ))}
              </Row>
            ) : null}
          </Stack>
        </Collapsible>
      ) : null}
    </Stack>
  )
}

function Agenda({ m }: { m: Meeting }) {
  const chosen = chosenIds(m)
  const rejected = new Set(m.decision?.rejected.map((r) => r.id) ?? [])
  return (
    <Collapsible title={`候補だった議題（${m.agenda.length} 件）`} description="候補にした理由と出典">
      <Stack gap="xs">
        {m.agenda.length ? (
          m.agenda.map((t) => <AgendaRow key={t.id} topic={t} state={chosen.includes(t.id) ? 'chosen' : rejected.has(t.id) ? 'rejected' : ''} />)
        ) : (
          <Text size="sm" muted>
            まだ議題はありません。
          </Text>
        )}
      </Stack>
    </Collapsible>
  )
}

const entryKey = (m: Meeting, e: MeetingEntry) => `${m.file}#${e.index}`
type ChatSide = 'start' | 'end'

function toggle(a: typeof expanded, key: string): void {
  update(a, (prev) => ({ ...prev, [key]: !prev[key] }))
}

/** A LINE-style reply quote: "↳ Kani（1回目の意見）" and the first words of that message. */
function ReplyLine({ m, e, side }: { m: Meeting; e: MeetingEntry; side: ChatSide }) {
  const to = m.entries.find((x) => x.index === e.replyTo)
  if (!to) {
    return (
      <Row justify={side}>
        <Text size="xs" muted>
          ↳ 前の発言への返事
        </Text>
      </Row>
    )
  }
  return (
    <Row gap="xs" align="center" justify={side}>
      <Mascot name={to.speaker} size={14} />
      <Text size="xs" muted truncate>
        {`↳ ${to.speaker}（${roundLabel(to.round)}）への返事：${plainLine(resolveTopicIds(to.text, m.agenda, 'field'), 50)}`}
      </Text>
    </Row>
  )
}

/** One chat post: a rounded bubble. */
function Bubble({ m, text, side }: { m: Meeting; text: string; side: ChatSide }) {
  return (
    <Box align={side}>
      <Box background="muted" radius="lg" paddingX="sm" paddingY="xs" maxWidth="100%">
        <Prose m={m} text={text} />
      </Box>
    </Box>
  )
}

/**
 * One message as chat posts: each paragraph of what the bot said is its own bubble; the notes
 * and sources behind it are folded under メモと出典. An old-style long report shows its start
 * in a bubble and the rest behind 全文を見る.
 */
function MessageBody({ m, e, side }: { m: Meeting; e: MeetingEntry; side: ChatSide }) {
  const key = entryKey(m, e)
  const open = !!read(expanded)[key]
  const report = !e.detail && e.text.length > LONG_MESSAGE
  const posts = report ? [previewMarkdown(e.text, 3, 160).preview] : bubbles(e.text)
  return (
    <Stack gap="xs">
      {e.replyTo !== undefined ? <ReplyLine m={m} e={e} side={side} /> : null}
      {posts.map((b, i) => (
        <Bubble key={i} m={m} text={b} side={side} />
      ))}
      {report ? (
        <Collapsible title="全文を見る" description={`長い報告（${e.text.length.toLocaleString()} 字）`} open={open} onChange={() => toggle(expanded, key)}>
          <Prose m={m} text={e.text} />
        </Collapsible>
      ) : null}
      {e.detail ? (
        <Collapsible title="メモと出典" description="この発言の根拠" open={open} onChange={() => toggle(expanded, key)}>
          <Prose m={m} text={e.detail} />
        </Collapsible>
      ) : null}
    </Stack>
  )
}

const AVATAR = 32

/** The chair speaks from the left, with the other speakers on the right. */
function MessageGroup({ m, speaker, entries }: { m: Meeting; speaker: string; entries: MeetingEntry[] }) {
  const isChair = currentBotName(speaker).toLowerCase() === chairName(m.chair).toLowerCase()
  const side = isChair ? 'start' : 'end'
  const role = m.participants.find((p) => p.bot === speaker)?.role || (isChair ? '議長' : '')
  const d = read(data)
  const mascot = (
    <Box width={AVATAR} height={AVATAR} shrink={false}>
      <Image src={actorIcon(speaker, d?.avatars, d?.avatarAliases)} alt="" size="full" fit="contain" rounded />
    </Box>
  )
  return (
    <Row gap="sm" align="start" justify={side}>
      {isChair ? mascot : null}
      <Box gap="xs" minWidth={0} maxWidth="80%">
        {entries.map((e, i) => (
          <Stack key={e.index} gap="xs">
            {i === 0 || e.stance === '反論' || e.stance === '反対' || e.stance === '質問' ? (
              <Row gap="xs" align="center" justify={side} wrap>
                {i === 0 ? (
                  <>
                    {actorRole(speaker) === 'bot' ? (
                      <Link onPress={() => openChat(speaker)}>{speaker}</Link>
                    ) : (
                      <Text weight="semibold">{speaker}</Text>
                    )}
                    {role ? (
                      <Text size="xs" muted>
                        {role}
                      </Text>
                    ) : null}
                  </>
                ) : null}
                <Text size="xs" muted>
                  {clockLabel(e.at, m.startedAt)}
                </Text>
                {e.stance && e.stance !== '結論' ? <Badge tone={STANCE_TONE[e.stance] ?? 'neutral'}>{e.stance}</Badge> : null}
              </Row>
            ) : null}
            <MessageBody m={m} e={e} side={side} />
          </Stack>
        ))}
      </Box>
      {isChair ? null : mascot}
    </Row>
  )
}

function Divider({ label }: { label: string }) {
  return (
    <Row gap="sm" align="center">
      <Box grow>
        <Separator />
      </Box>
      <Text size="xs" weight="medium" muted>
        {label}
      </Text>
      <Box grow>
        <Separator />
      </Box>
    </Row>
  )
}

function Chat({ m }: { m: Meeting }) {
  const topic = read(topicFilter)
  const valid = topic === ALL_TOPICS || m.agenda.some((a) => a.id === topic)
  const shownTopic = valid ? topic : ALL_TOPICS
  const entries = filterByTopic(m.entries, shownTopic)
  const blocks = chatBlocks(entries, m.startedAt)
  const options = [{ value: ALL_TOPICS, label: 'すべての議題' }, ...m.agenda.map((a) => ({ value: a.id, label: `${a.field ? `${a.field}：` : ''}${shortTitle(a.title)}` }))]
  return (
    <Stack gap="sm">
      <Row justify="between" align="center" gap="sm" wrap>
        <Heading level={3}>{`会議の会話（${m.entries.length} 件）`}</Heading>
        {m.agenda.length && m.entries.some((e) => e.topic) ? (
          <Box minWidth={160}>
            <Select label="議題で絞り込み" labelHidden value={shownTopic} options={options} onChange={(v) => set(topicFilter, v)} />
          </Box>
        ) : null}
      </Row>
      {m.skipped ? (
        <Text size="xs" muted>
          {`読めない発言 ${m.skipped} 件は表示していません。`}
        </Text>
      ) : null}
      {blocks.length === 0 ? (
        <EmptyState
          icon="search"
          title={m.entries.length ? 'この議題の発言はありません' : 'まだ発言はありません'}
          description={m.entries.length ? '「すべての議題」に戻すと全部の発言が見えます。' : '会議が進むと、ここに発言が並びます。'}
        />
      ) : (
        blocks.map((b) => (b.kind === 'divider' ? <Divider key={b.key} label={b.label} /> : <MessageGroup key={b.key} m={m} speaker={b.speaker} entries={b.entries} />))
      )}
    </Stack>
  )
}

function MeetingView({ m }: { m: Meeting }) {
  return (
    <Stack gap="md">
      <MeetingHeader m={m} />
      <Summary m={m} />
      {m.status === 'running' ? (
        <Callout tone="accent" title="会議は進行中です" icon="info">
          <Text size="sm">{`この画面は見えている間、最長 ${MAX_MEETING_REFRESH_SECONDS} 秒ごとに読み直します。新しい発言は一番下に増えます。`}</Text>
        </Callout>
      ) : null}
      <Chat m={m} />
      <Agenda m={m} />
    </Stack>
  )
}

function Sources({ d }: { d: MeetingsData }) {
  return (
    <Collapsible title="データの取得元" description="記録ファイルは読み取り専用（チャット遷移ボタンのみ Orca 画面を切替）">
      <Stack gap="xs">
        <List label="取得元">
          {d.sources.map((s) => (
            <ListItem
              key={s.id}
              icon={s.ok ? 'check' : 'warning'}
              title={`${s.label}${typeof s.count === 'number' ? `：${s.count} 件` : ''}`}
              description={s.ok ? undefined : s.error}
            />
          ))}
        </List>
        {d.folders.map((folder) => (
          <Text key={folder} size="xs" muted>{folder}</Text>
        ))}
      </Stack>
    </Collapsible>
  )
}

export default function Panel() {
  const d = read(data)
  const busy = read(loading)
  const err = read(loadError)
  const actionErr = read(openError)
  const file = read(selected)

  const header = (
    <Row justify="between" align="center">
      <Heading level={2}>会議タイムライン</Heading>
      <Row gap="xs" align="center">
        {d ? (
          <Text size="xs" muted>
            更新 <RelativeTime at={d.fetchedAt} />
          </Text>
        ) : null}
        <IconButton icon="refresh" label="更新" tooltip="今すぐ読み直す" disabled={busy} onPress={() => refresh()} />
      </Row>
    </Row>
  )

  if (!d) {
    return (
      <Stack gap="md">
        {header}
        {err ? (
          <Callout tone="danger" title="読み込めませんでした" icon="error">
            <Text size="sm">{err}</Text>
          </Callout>
        ) : (
          <Skeleton lines={6} label="読み込み中" />
        )}
      </Stack>
    )
  }

  const meeting = file && d.selected?.file === file ? d.selected : null
  const gone = file && !meeting && !busy && !d.meetings.some((m) => m.file === file)
  const brokenNow = gone ? d.broken.find((b) => b.file === file) : undefined

  return (
    <Stack gap="md">
      {header}
      {err ? (
        <Callout tone="danger" title="更新に失敗しました（前回の内容を表示中）" icon="error">
          <Text size="sm">{err}</Text>
        </Callout>
      ) : null}
      {actionErr ? (
        <Callout tone="warning" title="チャットを開けませんでした" icon="warning">
          <Stack gap="xs">
            <Text size="sm">{actionErr}</Text>
            <Row>
              <Button size="xs" variant="outline" onPress={() => set(openError, null)}>
                閉じる
              </Button>
            </Row>
          </Stack>
        </Callout>
      ) : null}
      {d.folderError ? (
        <Callout tone="warning" title="会議記録の追加フォルダ" icon="warning">
          <Text size="sm">{d.folderError}</Text>
        </Callout>
      ) : null}
      {file ? (
        <Row>
          <Button variant="ghost" size="sm" onPress={() => open('')}>
            ← 会議の一覧
          </Button>
        </Row>
      ) : null}
      {meeting ? (
        <MeetingView m={meeting} />
      ) : file && !gone ? (
        <Skeleton lines={6} label="読み込み中" />
      ) : (
        <Stack gap="sm">
          {gone ? (
            <Callout tone="warning" title={brokenNow ? 'この会議はいま読み込めない記録です' : 'この会議の記録は見つかりません'} icon="warning">
              <Text size="sm">{brokenNow ? `${file}：${brokenNow.reason}` : `${file} は消えたか、名前が変わりました。`}</Text>
            </Callout>
          ) : null}
          <MeetingList d={d} />
        </Stack>
      )}
      <Sources d={d} />
    </Stack>
  )
}
