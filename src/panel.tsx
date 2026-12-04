// Bot タイムライン: what the bots ask each other and how they answer, newest first, by day.
// Read only: the panel only asks its own worker for data (`timeline.load`).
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
  Input,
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
  Switch,
  Text,
  update,
  type PanelContext
} from 'orca'
import {
  ALL,
  filterThreads,
  groupByDay,
  KIND_LABEL,
  KIND_ORDER,
  needsAttention,
  timeLabel,
  type Entry,
  type ItemRef,
  type Thread,
  type TimelineData
} from './model'
import { actorIcon, actorRole, kindIcon } from './icons'
import './protocol'

type Tone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger'

const PAGE = 40
const DEFAULT_REFRESH_SECONDS = 60

const data = atom<TimelineData | null>(null)
const loading = atom(false)
const loadError = atom<string | null>(null)
const shown = atom(PAGE)
const query = atom('query', '')
const botFilter = atom('botFilter', ALL, { persist: 'plugin' })
const kindFilter = atom('kindFilter', ALL, { persist: 'plugin' })
const attentionOnly = atom('attentionOnly', false, { persist: 'plugin' })
const hideSkipped = atom('hideSkipped', true, { persist: 'plugin' })

let generation = 0

export async function refresh(force = false): Promise<void> {
  const mine = ++generation
  set(loading, true)
  try {
    const answer = await plugin.request('timeline.load', { force }, { timeoutMs: 110_000 })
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

export function setup(ctx: PanelContext): void {
  void refresh(false)
  let timer: ReturnType<typeof setInterval> | undefined
  const start = (seconds: number) => {
    if (timer) clearInterval(timer)
    timer = undefined
    if (seconds > 0 && typeof setInterval === 'function') {
      timer = setInterval(() => {
        if (read(ctx.visible) && !read(loading)) void refresh(false)
      }, seconds * 1000)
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

function noteTone(e: Entry): Tone {
  if (e.flags.failed || e.flags.blocker) return 'danger'
  if (e.flags.waiting || e.flags.working) return 'warning'
  if (e.note === '成功' || e.note === '完了') return 'success'
  return 'neutral'
}

function threadTone(t: Thread): Tone | undefined {
  if (t.failed || t.blocker) return 'danger'
  if (t.waiting || t.item?.status === 'needs_you') return 'warning'
  if (t.working) return 'accent'
  return undefined
}

function itemTone(status: string): Tone {
  if (status === 'needs_you') return 'warning'
  if (status === 'done') return 'success'
  if (status === 'in_progress') return 'accent'
  if (status === 'cancelled') return 'neutral'
  return 'neutral'
}

/** Markdown drops single newlines; the bots write line by line. */
function asMarkdown(body: string): string {
  return body.replace(/\r\n/g, '\n').replace(/([^\n])\n(?!\n)/g, '$1  \n')
}

function ItemLine({ item }: { item: ItemRef }) {
  return (
    <Row gap="xs" wrap align="center">
      <Text size="xs" muted>
        {`Item #${item.number}（${item.bot}）`}
      </Text>
      <Text size="xs" weight="medium">
        {item.title}
      </Text>
      <Badge tone={itemTone(item.status)}>{item.statusLabel}</Badge>
    </Row>
  )
}

/** A plugin PNG at text size; the label sits next to it, so the image itself is decoration. */
function Icon({ src, size = 18 }: { src: string; size?: number }) {
  return (
    <Box width={size} height={size} shrink={false}>
      <Image src={src} alt="" size="full" fit="contain" />
    </Box>
  )
}

function Actor({ name }: { name: string }) {
  const role = actorRole(name)
  // A bot's Orca mascot (from its bot.json) when we have one, else the coloured initial.
  const src = actorIcon(name, read(data)?.avatars)
  return (
    <Row gap="xs" align="center">
      <Icon src={src} size={src.startsWith('assets/mascots/') ? 20 : 18} />
      <Text size="xs" weight={role === 'bot' ? 'semibold' : 'medium'} muted={role === 'unknown'}>
        {name}
      </Text>
    </Row>
  )
}

function EntryView({ entry, day }: { entry: Entry; day: string }) {
  const hasMore = entry.body.replace(/\s+/g, ' ').trim().length > entry.preview.replace(/…$/, '').length
  return (
    <Stack gap="xs">
      <Row justify="between" align="center" gap="xs">
        <Row gap="xs" wrap align="center">
          <Icon src={kindIcon(entry.kind)} />
          <Text size="sm" weight="semibold">
            {KIND_LABEL[entry.kind]}
          </Text>
          {entry.note ? <Badge tone={noteTone(entry)}>{entry.note}</Badge> : null}
        </Row>
        <Text size="xs" muted>
          {timeLabel(entry.at, day)}
        </Text>
      </Row>
      <Row gap="xs" wrap align="center">
        <Actor name={entry.from} />
        <Text size="xs" muted>
          →
        </Text>
        <Actor name={entry.to} />
      </Row>
      <Text weight="semibold">{entry.subject}</Text>
      {entry.preview ? (
        <Text size="sm" muted>
          {entry.preview}
        </Text>
      ) : null}
      {hasMore ? (
        <Collapsible key={`full-${entry.id}`} title="全文を表示">
          <Markdown content={asMarkdown(entry.body)} />
        </Collapsible>
      ) : null}
    </Stack>
  )
}

function ThreadView({ thread, day }: { thread: Thread; day: string }) {
  const [root, ...rest] = thread.entries
  const tone = threadTone(thread)
  // Waiting and failed/blocked threads keep their colour as the card's border and a tint.
  const alert = tone === 'danger' || tone === 'warning'
  return (
    <Box key={thread.id} border={tone ?? true} radius="md" padding="sm" gap="sm" background={alert ? tone : 'card'}>
      {thread.item ? <ItemLine item={thread.item} /> : null}
      <EntryView entry={root} day={day} />
      {rest.length ? (
        <Stack gap="xs">
          {rest.map((e) => (
            <Row key={e.id} gap="xs" align="start">
              <Text muted>↳</Text>
              <Box grow border radius="sm" padding="sm" background="card">
                <EntryView entry={e} day={day} />
              </Box>
            </Row>
          ))}
        </Stack>
      ) : null}
    </Box>
  )
}

function Summary({ d }: { d: TimelineData }) {
  const waiting = d.threads.filter((t) => t.waiting).length
  const working = d.threads.filter((t) => t.working).length
  const failed = d.threads.filter((t) => t.failed || t.blocker).length
  return (
    <Stack gap="sm">
      {d.needsYou.length ? (
        <Callout tone="warning" title="あなたの判断が必要な Item" icon="bell">
          <Stack gap="xs">
            {d.needsYou.map((i) => (
              <Text key={i.uid} size="sm">
                {`#${i.number}（${i.bot}）${i.title}${i.question ? ` ― ${i.question}` : ''}`}
              </Text>
            ))}
          </Stack>
        </Callout>
      ) : null}
      <Row gap="xs" wrap>
        <Badge tone={waiting ? 'warning' : 'neutral'}>{`返事待ち ${waiting}`}</Badge>
        <Badge tone={working ? 'accent' : 'neutral'}>{`作業中 ${working}`}</Badge>
        <Badge tone={failed ? 'danger' : 'neutral'}>{`失敗・ブロッカー ${failed}`}</Badge>
      </Row>
    </Stack>
  )
}

function Filters({ d }: { d: TimelineData }) {
  const botOptions = [{ value: ALL, label: 'すべての Bot' }, ...d.bots.map((b) => ({ value: b, label: b }))]
  const kindOptions = [{ value: ALL, label: 'すべての種類' }, ...KIND_ORDER.map((k) => ({ value: k, label: KIND_LABEL[k] }))]
  const bot = read(botFilter)
  return (
    <Stack gap="xs">
      <Input
        label="検索"
        labelHidden
        type="search"
        placeholder="件名・本文・Bot 名で検索"
        value={read(query)}
        onChange={(v) => {
          set(query, v)
          set(shown, PAGE)
        }}
      />
      <Row gap="xs" wrap>
        <Select
          label="Bot"
          labelHidden
          value={botOptions.some((o) => o.value === bot) ? bot : ALL}
          options={botOptions}
          onChange={(v) => {
            set(botFilter, v)
            set(shown, PAGE)
          }}
        />
        <Select
          label="種類"
          labelHidden
          value={read(kindFilter)}
          options={kindOptions}
          onChange={(v) => {
            set(kindFilter, v)
            set(shown, PAGE)
          }}
        />
      </Row>
      <Row gap="md" wrap>
        <Switch label="要確認だけ" checked={read(attentionOnly)} onChange={(v) => set(attentionOnly, v)} />
        <Switch label="スキップされた自動化を隠す" checked={read(hideSkipped)} onChange={(v) => set(hideSkipped, v)} />
      </Row>
    </Stack>
  )
}

function Sources({ d }: { d: TimelineData }) {
  return (
    <Collapsible title="データの取得元" description="読むだけ。送信・変更・実行はしません">
      <Stack gap="xs">
        <List label="取得元">
          {d.sources.map((s) => (
            <ListItem
              key={s.id}
              icon={s.ok ? 'check' : 'warning'}
              title={`${s.label}${typeof s.count === 'number' ? `：${s.count} 件` : ''}`}
              description={s.ok ? undefined : `読めませんでした：${s.error ?? ''}`}
            />
          ))}
        </List>
        <Text size="xs" muted>
          見えないもの：オーナーと Bot のチャットの会話そのもの（各チャットの最後の質問と返事だけは Bot のチャット一覧に出ます）、worker
          への依頼文のうち Run のタスクに残っていないもの、Orca が inbox から消した古いメッセージ。
        </Text>
      </Stack>
    </Collapsible>
  )
}

export default function Panel() {
  const d = read(data)
  const busy = read(loading)
  const err = read(loadError)

  const header = (
    <Row justify="between" align="center">
      <Heading level={2}>Bot タイムライン</Heading>
      <Row gap="xs" align="center">
        {d ? (
          <Text size="xs" muted>
            更新 <RelativeTime at={d.fetchedAt} />
          </Text>
        ) : null}
        <IconButton icon="refresh" label="更新" tooltip="今すぐ読み直す" disabled={busy} onPress={() => refresh(true)} />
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

  const filtered = filterThreads(d.threads, {
    bot: read(botFilter),
    kind: read(kindFilter),
    query: read(query),
    attentionOnly: read(attentionOnly),
    hideSkipped: read(hideSkipped)
  })
  const limit = read(shown)
  const visible = filtered.slice(0, limit)
  const groups = groupByDay(visible, Date.now())

  return (
    <Stack gap="md">
      {header}
      {err ? (
        <Callout tone="danger" title="更新に失敗しました（前回の内容を表示中）" icon="error">
          <Text size="sm">{err}</Text>
        </Callout>
      ) : null}
      <Summary d={d} />
      <Filters d={d} />
      {groups.length === 0 ? (
        <EmptyState
          icon="search"
          title={d.threads.length ? '条件に合うやり取りはありません' : 'まだやり取りがありません'}
          description={d.threads.length ? 'フィルターや検索語を変えてください。' : 'Bot どうしのメッセージや自動化の実行があると、ここに並びます。'}
        />
      ) : (
        groups.map((g) => (
          <Stack key={g.key} gap="sm">
            <Heading level={3}>{g.label}</Heading>
            {g.threads.map((t) => (
              <ThreadView key={t.id} thread={t} day={g.key} />
            ))}
          </Stack>
        ))
      )}
      {filtered.length > limit ? (
        <Button variant="outline" onPress={() => update(shown, (n) => n + PAGE)}>
          さらに表示（残り {filtered.length - limit} 件）
        </Button>
      ) : null}
      <Text size="xs" muted>
        {filtered.length} 件のやり取り（全 {d.threads.length} 件、要確認 {d.threads.filter(needsAttention).length} 件）
      </Text>
      <Sources d={d} />
    </Stack>
  )
}
