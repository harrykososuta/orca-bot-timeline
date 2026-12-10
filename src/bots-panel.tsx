// Bots 一覧: lists every Orca bot in one view (list or wrapped grid) with live status and
// one-click opening, plus on-demand chat list expansion.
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
  on,
  plugin,
  read,
  RelativeTime,
  Row,
  Select,
  Separator,
  set,
  settings,
  Skeleton,
  Spinner,
  Stack,
  Tab,
  Tabs,
  Text,
  update,
  type PanelContext,
  type Tone
} from 'orca'
import {
  agentLabel,
  botsSummaryCounts,
  filterBots,
  sortBots,
  summarizeChatSnippet,
  summarizeSpecialty,
  type BotChat,
  type BotEntry,
  type BotsData,
  type BotsSortMode,
  type BotsViewMode
} from './bots'
import { GuardView, refreshGuard } from './guard-view'
import { actorIcon } from './icons'
import { refreshSchedule, ScheduleView, scheduleLoaded } from './schedule-view'
import './protocol'

const DEFAULT_REFRESH_SECONDS = 60

interface ChatSlot {
  loading: boolean
  chats?: BotChat[]
  error?: string
}

const data = atom<BotsData | null>(null)
const loading = atom(false)
const loadError = atom<string | null>(null)
const openError = atom<string | null>(null)
const openingKey = atom<string | null>(null)

const viewMode = atom<BotsViewMode>('botsView', 'list', { persist: 'plugin' })
const sortMode = atom<BotsSortMode>('botsSort', 'default', { persist: 'plugin' })
const query = atom('botsQuery', '')
type BotsTab = 'bots' | 'schedule' | 'guard'
const tab = atom<BotsTab>('botsTab', 'bots', { persist: 'plugin' })

function selectTab(value: string): void {
  const next: BotsTab = value === 'schedule' || value === 'guard' ? value : 'bots'
  set(tab, next)
  if (next === 'schedule' && !scheduleLoaded()) void refreshSchedule()
  if (next === 'guard') void refreshGuard()
}
const expandedChats = atom<Record<string, boolean>>({})
const chatsByBot = atom<Record<string, ChatSlot>>({})

let generation = 0

function formatErr(err: unknown): string {
  const e = err as { code?: string; message?: string }
  return `${e?.code ? `[${e.code}] ` : ''}${e?.message ?? String(err)}`
}

export async function refresh(force = false): Promise<void> {
  const mine = ++generation
  set(loading, true)
  try {
    const answer = await plugin.request('bots.load', { force }, { timeoutMs: 30_000 })
    if (mine !== generation) return
    set(data, answer)
    set(loadError, null)
  } catch (err) {
    if (mine !== generation) return
    set(loadError, formatErr(err))
  } finally {
    if (mine === generation) set(loading, false)
  }
}

export async function loadChats(botName: string): Promise<void> {
  update(chatsByBot, (prev) => ({
    ...prev,
    [botName]: { ...prev[botName], loading: true, error: undefined }
  }))
  try {
    const res = await plugin.request('bots.chats', { bot: botName }, { timeoutMs: 30_000 })
    update(chatsByBot, (prev) => ({
      ...prev,
      [botName]: { loading: false, chats: res.chats }
    }))
  } catch (err) {
    update(chatsByBot, (prev) => ({
      ...prev,
      [botName]: { loading: false, chats: prev[botName]?.chats, error: formatErr(err) }
    }))
  }
}

export function toggleChats(botName: string): void {
  const willOpen = !read(expandedChats)[botName]
  update(expandedChats, (prev) => ({ ...prev, [botName]: willOpen }))
  if (willOpen) void loadChats(botName)
}

export async function openBot(bot: BotEntry): Promise<void> {
  const key = `bot:${bot.name}`
  set(openingKey, key)
  set(openError, null)
  try {
    const res = await plugin.request(
      'bots.open',
      { bot: bot.name, workspaceId: bot.workspaceId },
      { timeoutMs: 30_000 }
    )
    if (!res.opened) {
      set(openError, `${bot.name} を開けませんでした：${res.error ?? '不明なエラー'}`)
    }
  } catch (err) {
    set(openError, `${bot.name} を開けませんでした：${formatErr(err)}`)
  } finally {
    if (read(openingKey) === key) set(openingKey, null)
  }
}

export async function openChat(bot: BotEntry, chat: BotChat): Promise<void> {
  const key = `chat:${bot.name}:${chat.id}`
  set(openingKey, key)
  set(openError, null)
  try {
    const res = await plugin.request(
      'bots.open',
      { bot: bot.name, workspaceId: bot.workspaceId, chatId: chat.id },
      { timeoutMs: 30_000 }
    )
    if (!res.opened) {
      set(openError, `${bot.name} のチャット「${chat.title}」を開けませんでした：${res.error ?? '不明なエラー'}`)
    }
  } catch (err) {
    set(openError, `${bot.name} のチャット「${chat.title}」を開けませんでした：${formatErr(err)}`)
  } finally {
    if (read(openingKey) === key) set(openingKey, null)
  }
}

export function setup(ctx: PanelContext): void {
  void refresh(false)
  void refreshGuard()
  if (read(tab) === 'schedule') void refreshSchedule()
  try {
    ctx.subscriptions.push(plugin.on('guard.changed', () => void refreshGuard()))
  } catch {
    // no worker events here
  }

  try {
    ctx.subscriptions.push(
      on('workspace.changed', () => {
        if (read(ctx.visible) && !read(loading)) void refresh(false)
      })
    )
  } catch {
    // workspace:read unavailable or not approved yet
  }

  let timer: ReturnType<typeof setInterval> | undefined
  const start = (seconds: number) => {
    if (timer) clearInterval(timer)
    timer = undefined
    if (seconds > 0 && typeof setInterval === 'function') {
      timer = setInterval(() => {
        if (!read(ctx.visible)) return
        if (read(tab) === 'schedule') void refreshSchedule()
        else if (!read(loading)) void refresh(false)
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

// ---------- derived ----------

const visibleBots = derived(() => {
  const d = read(data)
  if (!d) return [] as BotEntry[]
  return sortBots(filterBots(d.bots, read(query)), read(sortMode))
})

// ---------- pieces ----------

interface BadgeInfo {
  label: string
  tone: Tone
}

function botBadges(bot: BotEntry): BadgeInfo[] {
  const out: BadgeInfo[] = []
  if (bot.status === 'permission') out.push({ label: '確認待ち', tone: 'warning' })
  else if (bot.status === 'working') out.push({ label: '稼働中', tone: 'accent' })
  if (bot.paused) out.push({ label: '停止中', tone: 'neutral' })
  return out
}

function cardTone(bot: BotEntry): Tone | undefined {
  if (bot.status === 'permission') return 'warning'
  if (bot.status === 'working') return 'accent'
  return undefined
}

function BotAvatarImage({ bot, d, size }: { bot: BotEntry; d: BotsData; size: number }) {
  const src = actorIcon(bot.name, d.avatars, d.avatarAliases)
  return (
    <Box direction="row" align="start" shrink={false}>
      <Box width={size} height={size} shrink={false}>
        <Image src={src} alt="" size="full" fit="contain" rounded />
      </Box>
      <Box width={16} height={16} shrink={false}>
        {bot.unread ? <Image src="assets/kinds/unread.png" alt={`${bot.name} に未読があります`} size="full" fit="contain" /> : null}
      </Box>
    </Box>
  )
}

function BotChatsSection({ bot }: { bot: BotEntry }) {
  const slot = read(chatsByBot)[bot.name]
  const busyKey = read(openingKey)

  if (!slot || (slot.loading && !slot.chats?.length)) {
    return (
      <Row gap="xs" align="center">
        <Spinner label="チャット読み込み中" labelHidden />
        <Text size="xs" muted>
          チャットを読み込み中…
        </Text>
      </Row>
    )
  }

  if (slot.error && !slot.chats?.length) {
    return (
      <Row justify="between" align="center" gap="xs" wrap>
        <Text size="xs" tone="danger">
          {`チャットを読み込めませんでした：${slot.error}`}
        </Text>
        <Button size="xs" variant="outline" onPress={() => loadChats(bot.name)}>
          再試行
        </Button>
      </Row>
    )
  }

  const chats = slot.chats ?? []
  if (!chats.length) {
    return (
      <Text size="xs" muted>
        開いているチャットはありません
      </Text>
    )
  }

  return (
    <Stack gap="xs">
      {slot.error ? (
        <Text size="xs" tone="danger">
          {`更新失敗：${slot.error}`}
        </Text>
      ) : null}
      <List label={`${bot.name} のチャット`}>
        {chats.map((chat) => (
          <ListItem
            key={chat.id}
            icon={chat.home ? 'bot' : 'file-text'}
            title={chat.home && chat.title.toLowerCase() !== 'home' ? `${chat.title}（Home）` : chat.title}
            description={summarizeChatSnippet(chat) || undefined}
            disabled={busyKey === `chat:${bot.name}:${chat.id}`}
            onPress={() => openChat(bot, chat)}
          />
        ))}
      </List>
    </Stack>
  )
}

function BotListCard({ bot, d }: { bot: BotEntry; d: BotsData }) {
  const tone = cardTone(bot)
  const badges = botBadges(bot)
  const agent = agentLabel(bot.agent)
  const summary = summarizeSpecialty(bot.specialty)
  const isOpen = !!read(expandedChats)[bot.name]
  const isOpening = read(openingKey) === `bot:${bot.name}`

  return (
    <Box
      border={tone ?? true}
      radius="md"
      padding="sm"
      gap="xs"
      background={tone === 'warning' ? 'warning' : 'card'}
    >
      <Row justify="between" align="start" gap="sm">
        <Box grow minWidth={0}>
          <Row gap="sm" align="start">
            <BotAvatarImage bot={bot} d={d} size={36} />
            <Box grow minWidth={0} gap="xs">
              <Row gap="xs" wrap align="center">
                <Link onPress={() => openBot(bot)}>{bot.name}</Link>
                {badges.map((b) => (
                  <Badge key={b.label} tone={b.tone}>
                    {b.label}
                  </Badge>
                ))}
                {agent ? (
                  <Text size="xs" muted>
                    {agent}
                  </Text>
                ) : null}
              </Row>
              {summary ? (
                <Text size="xs" muted truncate>
                  {summary}
                </Text>
              ) : null}
              <Row justify="between" align="center" gap="xs" wrap>
                <Row gap="sm" align="center" wrap>
                  {bot.lastActivityAt ? (
                    <Text size="xs" muted>
                      <RelativeTime at={bot.lastActivityAt} />
                    </Text>
                  ) : null}
                  <Text size="xs" muted>
                    {`チャット ${bot.chatCount}件`}
                  </Text>
                </Row>
                <Button
                  size="xs"
                  variant="ghost"
                  icon={isOpen ? 'collapse' : 'expand'}
                  onPress={() => toggleChats(bot.name)}
                >
                  {isOpen ? 'チャットを閉じる' : 'チャット一覧'}
                </Button>
              </Row>
            </Box>
          </Row>
        </Box>
        <IconButton
          icon="next"
          label={`${bot.name} を開く`}
          tooltip={`${bot.name} を開く`}
          size="sm"
          disabled={isOpening}
          onPress={() => openBot(bot)}
        />
      </Row>
      {isOpen ? (
        <Stack gap="xs">
          <Separator />
          <BotChatsSection bot={bot} />
        </Stack>
      ) : null}
    </Box>
  )
}

function BotGridCard({ bot, d }: { bot: BotEntry; d: BotsData }) {
  const tone = cardTone(bot)
  const badges = botBadges(bot)
  const primary = badges[0]
  const isOpening = read(openingKey) === `bot:${bot.name}`

  return (
    <Box
      border={tone ?? true}
      radius="md"
      padding="sm"
      gap="xs"
      background={tone === 'warning' ? 'warning' : 'card'}
      width={116}
      align="center"
    >
      <BotAvatarImage bot={bot} d={d} size={40} />
      <Button
        variant="ghost"
        size="xs"
        tooltip={`${bot.name} を開く`}
        disabled={isOpening}
        onPress={() => openBot(bot)}
      >
        {bot.name}
      </Button>
      {primary ? <Badge tone={primary.tone}>{primary.label}</Badge> : null}
    </Box>
  )
}

function Sources({ d }: { d: BotsData }) {
  return (
    <Collapsible title="データの取得元" description="Bot 一覧・アバター・ワークスペース状態">
      <List label="取得元">
        {d.sources.map((s) => (
          <ListItem
            key={s.id}
            icon={s.ok ? 'check' : 'warning'}
            title={`${s.label}${typeof s.count === 'number' ? `：${s.count} 件` : ''}`}
            description={
              s.ok
                ? typeof s.ms === 'number'
                  ? `${(s.ms / 1000).toFixed(1)} 秒`
                  : undefined
                : `読めませんでした：${s.error ?? ''}`
            }
          />
        ))}
      </List>
    </Collapsible>
  )
}

function BotsView() {
  const d = read(data)
  const busy = read(loading)
  const err = read(loadError)
  const actionErr = read(openError)
  const view = read(viewMode)
  const sort = read(sortMode)
  const counts = d ? botsSummaryCounts(d.bots) : null

  const header = (
    <Stack gap="xs">
      <Row justify="between" align="center" gap="xs">
        <Row gap="xs" align="center" wrap>
          <Heading level={2}>Bots</Heading>
          {counts ? <Badge tone="neutral">{`${counts.total}`}</Badge> : null}
          {counts && counts.working > 0 ? <Badge tone="accent">{`稼働中 ${counts.working}`}</Badge> : null}
          {counts && counts.permission > 0 ? <Badge tone="warning">{`確認待ち ${counts.permission}`}</Badge> : null}
          {counts && counts.unread > 0 ? <Badge tone="accent">{`未読 ${counts.unread}`}</Badge> : null}
        </Row>
        <IconButton icon="refresh" label="更新" tooltip="今すぐ読み直す" disabled={busy} onPress={() => refresh(true)} />
      </Row>
      <Row justify="between" align="center" gap="xs" wrap>
        <Row gap="xs" align="center">
          <Button size="xs" variant={view === 'list' ? 'solid' : 'outline'} onPress={() => set(viewMode, 'list')}>
            リスト
          </Button>
          <Button size="xs" variant={view === 'grid' ? 'solid' : 'outline'} onPress={() => set(viewMode, 'grid')}>
            グリッド
          </Button>
        </Row>
        <Select
          label="並び順"
          labelHidden
          value={sort}
          options={[
            { value: 'default', label: '標準' },
            { value: 'recent', label: '更新順' }
          ]}
          onChange={(v) => set(sortMode, v === 'recent' ? 'recent' : 'default')}
        />
      </Row>
      <Input
        label="検索"
        labelHidden
        type="search"
        placeholder="Bot 名・担当で絞り込み…"
        value={read(query)}
        onChange={(v) => set(query, v)}
      />
    </Stack>
  )

  if (!d) {
    return (
      <Stack gap="md">
        {header}
        {err ? (
          <Callout tone="danger" title="読み込めませんでした" icon="error">
            <Stack gap="xs">
              <Text size="sm">{err}</Text>
              <Row>
                <Button size="xs" variant="outline" onPress={() => refresh(true)}>
                  再試行
                </Button>
              </Row>
            </Stack>
          </Callout>
        ) : (
          <Skeleton lines={6} label="読み込み中" />
        )}
      </Stack>
    )
  }

  const botsSourceError = d.sources.find((s) => s.id === 'bots' && !s.ok)?.error
  const bots = read(visibleBots)

  return (
    <Stack gap="md">
      {header}
      {err ? (
        <Callout tone="danger" title="更新に失敗しました（前回の内容を表示中）" icon="error">
          <Stack gap="xs">
            <Text size="sm">{err}</Text>
            <Row>
              <Button size="xs" variant="outline" onPress={() => refresh(true)}>
                再試行
              </Button>
            </Row>
          </Stack>
        </Callout>
      ) : null}
      {actionErr ? (
        <Callout tone="danger" title="Bot を開けませんでした" icon="error">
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
      {d.bots.length === 0 && botsSourceError ? (
        <Callout tone="danger" title="Bot 一覧を読み込めませんでした" icon="error">
          <Stack gap="xs">
            <Text size="sm">{botsSourceError}</Text>
            <Row>
              <Button size="xs" variant="outline" onPress={() => refresh(true)}>
                再試行
              </Button>
            </Row>
          </Stack>
        </Callout>
      ) : bots.length === 0 ? (
        <EmptyState
          icon={d.bots.length ? 'search' : 'bot'}
          title={d.bots.length ? '条件に合う Bot はありません' : 'Bot はまだありません'}
          description={
            d.bots.length
              ? '検索語を変えるか、空にしてください。'
              : 'Orca で Bot を作成すると、ここに一覧で表示されます。'
          }
        />
      ) : view === 'grid' ? (
        <Row gap="sm" wrap align="stretch">
          {bots.map((bot) => (
            <BotGridCard key={bot.id || bot.name} bot={bot} d={d} />
          ))}
        </Row>
      ) : (
        <Stack gap="sm">
          {bots.map((bot) => (
            <BotListCard key={bot.id || bot.name} bot={bot} d={d} />
          ))}
        </Stack>
      )}
      <Sources d={d} />
    </Stack>
  )
}

export default function Panel() {
  const d = read(data)
  return (
    <Tabs label="表示" value={read(tab)} onChange={selectTab}>
      <Tab value="bots" label="Bot" icon="bot">
        <BotsView />
      </Tab>
      <Tab value="schedule" label="自動化の予定" icon="calendar">
        <ScheduleView />
      </Tab>
      <Tab value="guard" label="安全ガード" icon="flag">
        <GuardView avatars={d?.avatars ?? {}} aliases={d?.avatarAliases ?? {}} />
      </Tab>
    </Tabs>
  )
}
