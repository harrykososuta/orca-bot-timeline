// Bot タイムライン: what the bots ask each other and how they answer, newest first, by day.
// Read only: the panel only asks its own worker for data (`timeline.load`). The worker answers
// at once with what it last read and re-reads in the background; each `timeline.changed` it
// posts makes the panel ask again (`peek`), so sources appear as they land.
import {
  atom,
  Badge,
  Box,
  Button,
  Callout,
  Collapsible,
  derived,
  EmptyState,
  Heading,
  IconButton,
  Image,
  Input,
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
  Spinner,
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
  isBotActor,
  KIND_LABEL,
  KIND_ORDER,
  needsAttention,
  threadChatTarget,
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
/** Periods the もっと見る button steps through (0 = all). */
const PERIODS = [7, 30, 0]
/** While the worker re-reads, ask again this often even if a post is missed. */
const POLL_MS = 2_000

const data = atom<TimelineData | null>(null)
const loading = atom(false)
const loadError = atom<string | null>(null)
const openingTarget = atom<string | null>(null)
const openError = atom<string | null>(null)
const shown = atom(PAGE)
const days = atom(PERIODS[0])
const query = atom('query', '')
const botFilter = atom('botFilter', ALL, { persist: 'plugin' })
const kindFilter = atom('kindFilter', ALL, { persist: 'plugin' })
const attentionOnly = atom('attentionOnly', false, { persist: 'plugin' })
const hideSkipped = atom('hideSkipped', true, { persist: 'plugin' })

let generation = 0
let inFlight = false
let askAgain = false

function formatErr(err: unknown): string {
  const e = err as { code?: string; message?: string }
  return `${e?.code ? `[${e.code}] ` : ''}${e?.message ?? String(err)}`
}

function openKey(bot: string, chatId?: string): string {
  return `${bot.trim()}:${chatId?.trim() ?? ''}`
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

/** Asks the worker for its answer. `force` re-reads now; `peek` only collects what landed. */
export async function refresh(force = false, peek = false): Promise<void> {
  if (peek && inFlight) {
    // One request at a time for peeks; the last post wins.
    askAgain = true
    return
  }
  const mine = ++generation
  inFlight = true
  set(loading, true)
  try {
    const answer = await plugin.request('timeline.load', { force, peek, days: read(days) }, { timeoutMs: 30_000 })
    if (mine !== generation) return
    set(data, answer)
    set(loadError, null)
  } catch (err) {
    if (mine !== generation) return
    const e = err as { code?: string; message?: string }
    set(loadError, `${e.code ? `[${e.code}] ` : ''}${e.message ?? String(err)}`)
  } finally {
    if (mine === generation) {
      inFlight = false
      set(loading, false)
      if (askAgain) {
        askAgain = false
        void refresh(false, true)
      }
    }
  }
}

/** Shows a longer period: 7 days → 30 days → everything. */
export function showMore(): void {
  const i = PERIODS.indexOf(read(days))
  set(days, PERIODS[Math.min(i + 1, PERIODS.length - 1)])
  void refresh(false)
}

export function setup(ctx: PanelContext): void {
  void refresh(false)
  try {
    ctx.subscriptions.push(plugin.on('timeline.changed', () => void refresh(false, true)))
  } catch {
    // no worker events here: the poll below still picks the answer up
  }
  // A missed post must not leave 更新中… forever.
  if (typeof setInterval === 'function') {
    const poll = setInterval(() => {
      if (read(data)?.refreshing && !inFlight) void refresh(false, true)
    }, POLL_MS)
    ctx.subscriptions.push({ dispose: () => clearInterval(poll) })
  }
  let timer: ReturnType<typeof setInterval> | undefined
  const start = (seconds: number) => {
    if (timer) clearInterval(timer)
    timer = undefined
    if (seconds > 0 && typeof setInterval === 'function') {
      timer = setInterval(() => {
        if (read(ctx.visible) && !read(loading) && !read(data)?.refreshing) void refresh(false)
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

function Actor({ name, chatId }: { name: string; chatId?: string }) {
  const role = actorRole(name)
  const clickable = isBotActor(name)
  // A bot's Orca mascot (from its bot.json) when we have one, else the coloured initial.
  const d = read(data)
  const src = actorIcon(name, d?.avatars, d?.avatarAliases)
  return (
    <Row gap="xs" align="center">
      <Icon src={src} size={src.startsWith('assets/mascots/') ? 20 : 18} />
      {clickable ? (
        <Link onPress={() => openChat(name, chatId)}>{name}</Link>
      ) : (
        <Text size="xs" weight={role === 'bot' ? 'semibold' : 'medium'} muted={role === 'unknown'}>
          {name}
        </Text>
      )}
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
        <Actor name={entry.from} chatId={entry.fromChatId} />
        <Text size="xs" muted>
          →
        </Text>
        <Actor name={entry.to} chatId={entry.toChatId} />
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
  const target = threadChatTarget(thread)
  const opening = target ? read(openingTarget) === openKey(target.bot, target.chatId) : false
  return (
    <Box key={thread.id} border={tone ?? true} radius="md" padding="sm" gap="sm" background={alert ? tone : 'card'}>
      {thread.item || target ? (
        <Row justify={thread.item ? 'between' : 'end'} align="center" gap="xs" wrap>
          {thread.item ? <ItemLine item={thread.item} /> : null}
          {target ? (
            <Button
              variant="outline"
              size="xs"
              icon="open-external"
              disabled={opening}
              onPress={() => openChat(target.bot, target.chatId)}
            >
              {`${target.bot} のチャットを開く`}
            </Button>
          ) : null}
        </Row>
      ) : null}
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
            {d.needsYou.map((i) => {
              const opening = read(openingTarget) === openKey(i.bot, i.chatId)
              return (
                <Row key={i.uid} justify="between" align="center" gap="xs" wrap>
                  <Box grow minWidth={0}>
                    <Text size="sm">
                      {`#${i.number}（${i.bot}）${i.title}${i.question ? ` ― ${i.question}` : ''}`}
                    </Text>
                  </Box>
                  <Button
                    variant="outline"
                    tone="warning"
                    size="xs"
                    icon="open-external"
                    disabled={opening}
                    onPress={() => openChat(i.bot, i.chatId)}
                  >
                    {`${i.bot} を開く`}
                  </Button>
                </Row>
              )
            })}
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
    <Collapsible title="データの取得元" description="記録は読み取り専用（チャットボタンのみ Orca 画面を切替）">
      <Stack gap="xs">
        <List label="取得元">
          {d.sources.map((s) => (
            <ListItem
              key={s.id}
              icon={s.ok ? 'check' : 'warning'}
              title={`${s.label}${typeof s.count === 'number' ? `：${s.count} 件` : ''}${s.loading ? '（読み込み中）' : ''}`}
              description={s.ok ? (typeof s.ms === 'number' ? `${(s.ms / 1000).toFixed(1)} 秒` : undefined) : `読めませんでした${s.count !== undefined ? '（前回の内容を表示中）' : ''}：${s.error ?? ''}`}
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

// Filtering every thread is the panel's only heavy work: done again only when the answer or a
// filter changes, not on every render.
const filteredThreads = derived(() => {
  const d = read(data)
  if (!d) return [] as Thread[]
  return filterThreads(d.threads, {
    bot: read(botFilter),
    kind: read(kindFilter),
    query: read(query),
    attentionOnly: read(attentionOnly),
    hideSkipped: read(hideSkipped)
  })
})

function periodLabel(n: number): string {
  return n ? `${n} 日分` : 'すべて'
}

export default function Panel() {
  const d = read(data)
  const err = read(loadError)
  const actionErr = read(openError)
  const updating = !!d?.refreshing
  const busy = read(loading) || updating

  const header = (
    <Row justify="between" align="center">
      <Heading level={2}>Bot タイムライン</Heading>
      <Row gap="xs" align="center">
        {updating ? (
          <Row gap="xs" align="center">
            <Spinner label="更新中" labelHidden />
            <Text size="xs" muted>
              更新中…
            </Text>
          </Row>
        ) : null}
        {d && d.fetchedAt ? (
          <Text size="xs" muted>
            更新 <RelativeTime at={d.fetchedAt} />
          </Text>
        ) : null}
        <IconButton icon="refresh" label="更新" tooltip="今すぐ読み直す" disabled={busy} onPress={() => refresh(true)} />
      </Row>
    </Row>
  )

  if (!d || (!d.fetchedAt && d.refreshing && !d.threads.length)) {
    return (
      <Stack gap="md">
        {header}
        {err ? (
          <Callout tone="danger" title="読み込めませんでした" icon="error">
            <Text size="sm">{err}</Text>
          </Callout>
        ) : (
          <Stack gap="xs">
            <Skeleton lines={6} label="読み込み中" />
            {d?.pending?.length ? (
              <Text size="xs" muted>
                {`読み込み中：${d.pending.join('、')}`}
              </Text>
            ) : null}
          </Stack>
        )}
      </Stack>
    )
  }

  const filtered = read(filteredThreads)
  const period = d.days ?? read(days)
  const older = d.olderCount ?? 0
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
      <Summary d={d} />
      <Filters d={d} />
      {groups.length === 0 ? (
        <EmptyState
          icon="search"
          title={d.threads.length ? '条件に合うやり取りはありません' : period ? `この ${period} 日のやり取りはありません` : 'まだやり取りがありません'}
          description={
            d.threads.length
              ? 'フィルターや検索語を変えてください。'
              : period
                ? '下の「もっと見る」で前のやり取りを読みます。'
                : 'Bot どうしのメッセージや自動化の実行があると、ここに並びます。'
          }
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
      {period ? (
        <Button variant="outline" disabled={busy} onPress={() => showMore()}>
          {`もっと見る（${periodLabel(PERIODS[Math.min(PERIODS.indexOf(period) + 1, PERIODS.length - 1)] ?? 0)}${older ? `・前のやり取り ${older} 件` : ''}）`}
        </Button>
      ) : null}
      <Text size="xs" muted>
        {`${filtered.length} 件のやり取り（${period ? `最近 ${period} 日の` : ''}全 ${d.threads.length} 件、要確認 ${d.threads.filter(needsAttention).length} 件）`}
      </Text>
      <Sources d={d} />
    </Stack>
  )
}
