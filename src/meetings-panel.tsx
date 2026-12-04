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
  set,
  settings,
  Skeleton,
  Stack,
  Text,
  type PanelContext
} from 'orca'
import { actorIcon, actorRole } from './icons'
import {
  ALL_TOPICS,
  clockLabel,
  filterByTopic,
  groupByRound,
  meetingDateLabel,
  sourceHref,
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

function oneLine(text: string, max = 60): string {
  const t = text.replace(/\s+/g, ' ').trim()
  return t.length > max ? t.slice(0, max) + '…' : t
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
  const src = actorIcon(name, read(data)?.avatars)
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

function topicTitle(m: Meeting, id: string): string {
  const t = m.agenda.find((a) => a.id === id)
  return t ? `${t.id} ${t.title}` : id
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
          <Text size="sm">開いて「判断のために」から読んでください。</Text>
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
    <Box border radius="md" padding="sm" gap="sm" background="card">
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
      <Stack gap="xs">
        {m.participants.map((p: Participant) => (
          <Speaker key={p.bot} name={p.bot} role={p.role || (p.bot === m.chair ? '議長' : '')} />
        ))}
      </Stack>
    </Box>
  )
}

function SourceLine({ source }: { source: string }) {
  const href = sourceHref(source)
  return href ? (
    <Link href={href}>{source}</Link>
  ) : (
    <Text size="xs" muted>
      {source}
    </Text>
  )
}

function AgendaCard({ topic }: { topic: AgendaTopic }) {
  return (
    <Box border radius="sm" padding="sm" gap="xs" background="card">
      <Row gap="xs" wrap align="center">
        {topic.field ? <Badge tone={FIELD_TONE[topic.field] ?? 'neutral'}>{topic.field}</Badge> : null}
        <Text size="xs" muted>
          {topic.id}
        </Text>
        <Text size="sm" weight="semibold">
          {topic.title}
        </Text>
      </Row>
      {topic.why ? <Text size="sm">{topic.why}</Text> : null}
      {topic.sources.length ? (
        <Stack gap="none">
          {topic.sources.map((s, i) => (
            <SourceLine key={`${i}-${s}`} source={s} />
          ))}
        </Stack>
      ) : null}
    </Box>
  )
}

function Agenda({ m }: { m: Meeting }) {
  return (
    <Stack gap="xs">
      <Heading level={3}>{`議題（候補 ${m.agenda.length} 件）`}</Heading>
      {m.agenda.length ? (
        m.agenda.map((t) => <AgendaCard key={t.id} topic={t} />)
      ) : (
        <Text size="sm" muted>
          まだ議題はありません。
        </Text>
      )}
    </Stack>
  )
}

function ReplyQuote({ m, target }: { m: Meeting; target: number }) {
  const to = m.entries.find((e) => e.index === target)
  if (!to) {
    return (
      <Text size="xs" muted>
        {`↩ #${target + 1} への返答（元の発言が見つかりません）`}
      </Text>
    )
  }
  return (
    <Box border radius="sm" paddingX="sm" paddingY="xs" background="muted" gap="none">
      <Row gap="xs" align="center" wrap>
        <Text size="xs" muted>
          {`↩ #${to.index + 1}`}
        </Text>
        <Mascot name={to.speaker} size={16} />
        <Text size="xs" weight="medium">
          {`${to.speaker} への返答`}
        </Text>
      </Row>
      <Text size="xs" muted>
        {`「${oneLine(to.text)}」`}
      </Text>
    </Box>
  )
}

function EntryCard({ m, e }: { m: Meeting; e: MeetingEntry }) {
  const conclusion = e.stance === '結論'
  return (
    <Box border={conclusion ? 'accent' : true} radius="md" padding="sm" gap="xs" background="card">
      <Row justify="between" align="center" gap="xs">
        <Row gap="xs" align="center" wrap>
          <Speaker name={e.speaker} />
          {e.stance ? <Badge tone={STANCE_TONE[e.stance] ?? 'neutral'}>{e.stance}</Badge> : null}
        </Row>
        <Text size="xs" muted>
          {`#${e.index + 1} ・ ${clockLabel(e.at, m.startedAt)}`}
        </Text>
      </Row>
      {e.topic ? (
        <Text size="xs" muted>
          {`議題：${topicTitle(m, e.topic)}`}
        </Text>
      ) : null}
      {e.replyTo !== undefined ? <ReplyQuote m={m} target={e.replyTo} /> : null}
      <Markdown content={asMarkdown(e.text)} />
    </Box>
  )
}

function Timeline({ m }: { m: Meeting }) {
  const topic = read(topicFilter)
  const valid = topic === ALL_TOPICS || m.agenda.some((a) => a.id === topic)
  const shownTopic = valid ? topic : ALL_TOPICS
  const entries = filterByTopic(m.entries, shownTopic)
  const groups = groupByRound(entries)
  const options = [{ value: ALL_TOPICS, label: 'すべての議題' }, ...m.agenda.map((a) => ({ value: a.id, label: `${a.id} ${a.title}` }))]
  return (
    <Stack gap="sm">
      <Heading level={3}>タイムライン</Heading>
      {m.agenda.length ? (
        <Select label="議題で絞り込み" labelHidden value={shownTopic} options={options} onChange={(v) => set(topicFilter, v)} />
      ) : null}
      {m.skipped ? (
        <Text size="xs" muted>
          {`読めない発言 ${m.skipped} 件は表示していません。`}
        </Text>
      ) : null}
      {groups.length === 0 ? (
        <EmptyState
          icon="search"
          title={m.entries.length ? 'この議題の発言はありません' : 'まだ発言はありません'}
          description={m.entries.length ? '「すべての議題」に戻すと全部の発言が見えます。' : '会議が進むと、ここに発言が並びます。'}
        />
      ) : (
        groups.map((g, i) => (
          <Stack key={g.round} gap="xs">
            <Row gap="xs" align="center">
              <Badge tone="neutral">{String(i + 1)}</Badge>
              <Text weight="semibold">{g.round}</Text>
              <Text size="xs" muted>
                {`${g.entries.length} 件`}
              </Text>
            </Row>
            {g.entries.map((e) =>
              e.replyTo !== undefined ? (
                <Row key={e.index} gap="xs" align="start">
                  <Text muted>↳</Text>
                  <Box grow>
                    <EntryCard m={m} e={e} />
                  </Box>
                </Row>
              ) : (
                <EntryCard key={e.index} m={m} e={e} />
              )
            )}
          </Stack>
        ))
      )}
    </Stack>
  )
}

function DecisionBody({ m, d }: { m: Meeting; d: Decision }) {
  return (
    <Stack gap="sm">
      {d.ownerDecision ? (
        <Stack gap="xs">
          <Text weight="semibold">オーナーの判断</Text>
          <Text size="sm">{d.ownerDecision}</Text>
        </Stack>
      ) : null}
      <Stack gap="xs">
        <Text weight="semibold">採用案</Text>
        {d.chosen.length ? (
          d.chosen.map((id) => (
            <Row key={id} gap="xs" align="center" wrap>
              <Badge tone="success">採用</Badge>
              <Text size="sm" weight="medium">
                {topicTitle(m, id)}
              </Text>
            </Row>
          ))
        ) : (
          <Text size="sm" muted>
            まだありません。
          </Text>
        )}
      </Stack>
      {d.disagreements.length ? (
        <Stack gap="xs">
          <Text weight="semibold">意見が分かれた点</Text>
          {d.disagreements.map((x, i) => (
            <Row key={i} gap="xs" align="start">
              <Badge tone="warning">{`論点 ${i + 1}`}</Badge>
              <Text size="sm">{x}</Text>
            </Row>
          ))}
        </Stack>
      ) : null}
      {d.rejected.length ? (
        <Stack gap="xs">
          <Text weight="semibold">見送り</Text>
          {d.rejected.map((r) => (
            <Stack key={r.id || r.reason} gap="none">
              <Row gap="xs" align="center" wrap>
                <Badge tone="neutral">見送り</Badge>
                <Text size="sm" weight="medium">
                  {r.id ? topicTitle(m, r.id) : '（議題の指定なし）'}
                </Text>
              </Row>
              {r.reason ? (
                <Text size="xs" muted>
                  {`理由：${r.reason}`}
                </Text>
              ) : null}
            </Stack>
          ))}
        </Stack>
      ) : null}
      {d.outline.trim() ? (
        <Stack gap="xs">
          <Text weight="semibold">構成案</Text>
          <Markdown content={asMarkdown(d.outline)} />
        </Stack>
      ) : null}
    </Stack>
  )
}

function DecisionView({ m }: { m: Meeting }) {
  const d = m.decision
  if (m.status === 'waiting-owner') {
    return (
      <Callout tone="warning" title="判断のために：オーナーの判断待ち" icon="bell">
        {d ? <DecisionBody m={m} d={d} /> : <Text size="sm">kawa のまとめがまだ書かれていません。タイムラインの「まとめ」を見てください。</Text>}
      </Callout>
    )
  }
  if (!d) return null
  return (
    <Stack gap="xs">
      <Heading level={3}>決定</Heading>
      <Box border={m.status === 'decided' ? 'success' : true} radius="md" padding="sm" background="card">
        <DecisionBody m={m} d={d} />
      </Box>
    </Stack>
  )
}

function MeetingView({ m }: { m: Meeting }) {
  const waiting = m.status === 'waiting-owner'
  return (
    <Stack gap="md">
      <MeetingHeader m={m} />
      {waiting ? <DecisionView m={m} /> : null}
      {m.status === 'running' ? (
        <Callout tone="accent" title="会議は進行中です" icon="info">
          <Text size="sm">{`この画面は見えている間、最長 ${MAX_MEETING_REFRESH_SECONDS} 秒ごとに読み直します。`}</Text>
        </Callout>
      ) : null}
      <Agenda m={m} />
      <Timeline m={m} />
      {waiting ? null : <DecisionView m={m} />}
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
