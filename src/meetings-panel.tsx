// 会議タイムライン: kawa's video Topic meetings, one at a time, as a timeline the owner reads to
// decide. Read only: the panel only asks its own worker for the meeting files (`meetings.load`).
import {
  atom,
  Badge,
  Box,
  Button,
  Callout,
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
  Switch,
  Text,
  update,
  type PanelContext
} from 'orca'
import { actorIcon, actorRole } from './icons'
import {
  ALL_TOPICS,
  chatBlocks,
  chosenIds,
  chosenSentence,
  clockLabel,
  conclusion,
  filterByTopic,
  meetingDateLabel,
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
const selected = atom('selectedMeeting', '', { persist: 'plugin' })
const topicFilter = atom('meetingTopic', ALL_TOPICS)
/** Messages opened with 続きを読む, by `<file>#<index>`. */
const expanded = atom<Record<string, boolean>>({})
/** Reply lines whose quoted message is shown, by `<file>#<index>`. */
const quotes = atom<Record<string, boolean>>({})
/** Off: every message in full, so the conversation reads as it happened. */
const foldLong = atom('meetingFoldLong', false, { persist: 'plugin' })

let generation = 0

export async function refresh(): Promise<void> {
  const mine = ++generation
  set(loading, true)
  try {
    const answer = await plugin.request('meetings.load', { selected: read(selected) || null }, { timeoutMs: 30_000 })
    if (mine !== generation) return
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
    ctx.subscriptions.push(settings.onDidChange(({ key }) => key === 'refreshSeconds' && void readSetting()))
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
  return (
    <Row gap="xs" align="center">
      <Mascot name={name} />
      <Text size="sm" weight="semibold" muted={actorRole(name) === 'unknown'}>
        {name}
      </Text>
      {role ? (
        <Text size="xs" muted>
          {role}
        </Text>
      ) : null}
    </Row>
  )
}

/** A topic by its title, never by its bare id. */
function topicTitle(m: Meeting, id: string): string {
  const t = m.agenda.find((a) => a.id === id)
  return t ? `「${shortTitle(t.title)}」` : resolveTopicIds(id, m.agenda)
}

// ---------- list ----------

function MeetingCard({ m }: { m: MeetingSummary }) {
  const waiting = m.status === 'waiting-owner'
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
          </Row>
        </Stack>
        <IconButton icon="next" label={`「${m.title}」を開く`} onPress={() => open(m.file)} />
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

function MeetingList({ d }: { d: MeetingsData }) {
  const waiting = d.meetings.filter((m) => m.status === 'waiting-owner').length
  return (
    <Stack gap="sm">
      {waiting ? (
        <Callout tone="warning" title={`オーナーの判断待ちの会議 ${waiting} 件`} icon="bell">
          <Text size="sm">開くと、一番上に「決まったこと・構成・理由・オーナーへの質問」が出ます。</Text>
        </Callout>
      ) : null}
      {d.meetings.length === 0 && d.broken.length === 0 ? (
        <EmptyState icon="calendar" title="まだ会議はありません" description="kawa が動画 Topic 会議を始めると、ここに並びます。" />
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
  return (
    <Box border radius="md" padding="sm" gap="xs" background="card">
      <Heading level={3}>{m.title}</Heading>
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
 * outline, why (kawa's まとめ), what the owner is asked, then the smaller print.
 */
function Summary({ m }: { m: Meeting }) {
  const d = m.decision
  const why = conclusion(m)
  if (!d && !why && m.status !== 'waiting-owner') return null
  const sentence = d ? chosenSentence(m) : ''
  const steps = d?.steps.length ? d.steps : []
  const outline = d && !steps.length ? d.outline.trim() : ''
  const waiting = m.status === 'waiting-owner'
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

function toggle(a: typeof expanded, key: string): void {
  update(a, (prev) => ({ ...prev, [key]: !prev[key] }))
}

/** "↳ Kani の 1回目の意見への返事"; pressing it shows the start of that message here. */
function ReplyLine({ m, e }: { m: Meeting; e: MeetingEntry }) {
  const to = m.entries.find((x) => x.index === e.replyTo)
  const key = entryKey(m, e)
  const open = !!read(quotes)[key]
  if (!to) {
    return (
      <Text size="xs" muted>
        ↳ 前の発言への返事（元の発言が見つかりません）
      </Text>
    )
  }
  const quote = open ? previewMarkdown(to.text, 6, 600) : previewMarkdown(to.text, 1, 90)
  return (
    <Box border radius="sm" paddingX="sm" paddingY="xs" background="muted" gap="xs">
      <Row gap="xs" align="center" wrap>
        <Mascot name={to.speaker} size={16} />
        <Text size="xs" weight="medium">{`↳ ${to.speaker} の ${roundLabel(to.round)}への返事`}</Text>
        <Text size="xs" muted>
          {clockLabel(to.at, m.startedAt)}
        </Text>
      </Row>
      <Prose m={m} text={quote.preview} />
      {quote.cut || open ? (
        <Row>
          <Link onPress={() => toggle(quotes, key)}>{open ? '引用を短くする' : '引用をもっと見る'}</Link>
        </Row>
      ) : null}
    </Box>
  )
}

/** One message body: the whole text, or with 先頭だけ表示 on, the first lines and 続きを読む. */
function MessageBody({ m, e }: { m: Meeting; e: MeetingEntry }) {
  const key = entryKey(m, e)
  const open = !!read(expanded)[key]
  const folded = previewMarkdown(e.text)
  const cut = read(foldLong) && folded.cut
  const preview = folded.preview
  return (
    <Stack gap="xs">
      {e.topic ? (
        <Text size="xs" muted>
          {`議題：${topicTitle(m, e.topic)}`}
        </Text>
      ) : null}
      {e.replyTo !== undefined ? <ReplyLine m={m} e={e} /> : null}
      <Prose m={m} text={open || !cut ? e.text : preview} />
      {cut ? (
        <Row>
          <Link onPress={() => toggle(expanded, key)}>{open ? '折りたたむ' : '続きを読む'}</Link>
        </Row>
      ) : null}
    </Stack>
  )
}

const AVATAR = 32

/** Slack-style: the mascot on the left, a header line, then each message of the run. */
function MessageGroup({ m, speaker, entries }: { m: Meeting; speaker: string; entries: MeetingEntry[] }) {
  const role = m.participants.find((p) => p.bot === speaker)?.role || (speaker === m.chair ? '議長' : '')
  return (
    <Row gap="sm" align="start">
      <Box width={AVATAR} height={AVATAR} shrink={false}>
        <Image src={actorIcon(speaker, read(data)?.avatars, read(data)?.avatarAliases)} alt="" size="full" fit="contain" rounded />
      </Box>
      <Box grow gap="sm" minWidth={0}>
        {entries.map((e, i) => (
          <Stack key={e.index} gap="xs">
            <Row gap="xs" align="center" wrap>
              {i === 0 ? (
                <>
                  <Text weight="semibold">{speaker}</Text>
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
            <MessageBody m={m} e={e} />
          </Stack>
        ))}
      </Box>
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
        <Row gap="sm" align="center" wrap>
          <Switch label="長い発言は先頭だけ表示" checked={read(foldLong)} onChange={(v) => set(foldLong, v)} />
          {m.agenda.length && m.entries.some((e) => e.topic) ? (
            <Box minWidth={160}>
              <Select label="議題で絞り込み" labelHidden value={shownTopic} options={options} onChange={(v) => set(topicFilter, v)} />
            </Box>
          ) : null}
        </Row>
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
    <Collapsible title="データの取得元" description="読むだけ。会議の記録は変更しません">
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
        <Text size="xs" muted>
          {`フォルダ：${d.folder}`}
        </Text>
      </Stack>
    </Collapsible>
  )
}

export default function Panel() {
  const d = read(data)
  const busy = read(loading)
  const err = read(loadError)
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
