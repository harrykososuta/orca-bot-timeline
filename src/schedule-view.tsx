// 自動化の予定 tab of the Bots panel: every automation with its schedule, next run and last
// result, grouped by the day of the next run, with a switch that pauses or resumes it.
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
  plugin,
  read,
  RelativeTime,
  Row,
  set,
  Skeleton,
  Stack,
  Switch,
  Text,
  update
} from 'orca'
import { agentLabel } from './bots'
import { actorIcon } from './icons'
import { clockLabel, outcomeLabel, scheduleDayLabel, type ScheduleData, type ScheduleEntry } from './schedule'
import './protocol'

const data = atom<ScheduleData | null>(null)
const loading = atom(false)
const loadError = atom<string | null>(null)
const toggling = atom<Record<string, boolean>>({})
const message = atom<{ tone: 'success' | 'warning' | 'danger'; text: string } | null>(null)

let generation = 0

function formatErr(err: unknown): string {
  const e = err as { code?: string; message?: string }
  return `${e?.code ? `[${e.code}] ` : ''}${e?.message ?? String(err)}`
}

export async function refreshSchedule(): Promise<void> {
  const mine = ++generation
  set(loading, true)
  try {
    const answer = await plugin.request('schedule.load', undefined, { timeoutMs: 45_000 })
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

export function scheduleLoaded(): boolean {
  return read(data) !== null || read(loading)
}

export async function setEnabled(entry: ScheduleEntry, enabled: boolean): Promise<void> {
  update(toggling, (p) => ({ ...p, [entry.id]: true }))
  set(message, null)
  try {
    const res = await plugin.request('schedule.setEnabled', { id: entry.id, enabled }, { timeoutMs: 120_000 })
    if (res.updated) {
      update(data, (d) =>
        d ? { ...d, entries: d.entries.map((e) => (e.id === entry.id ? { ...e, enabled } : e)) } : d
      )
      set(message, { tone: 'success', text: `「${entry.name}」を${enabled ? '再開' : '一時停止'}しました` })
      void refreshSchedule()
    } else {
      set(message, { tone: 'warning', text: `「${entry.name}」は変わっていません：${res.reason ?? '取りやめました'}` })
    }
  } catch (err) {
    set(message, { tone: 'danger', text: `「${entry.name}」を変更できませんでした：${formatErr(err)}` })
  } finally {
    update(toggling, (p) => {
      const next = { ...p }
      delete next[entry.id]
      return next
    })
  }
}

async function openBot(bot: string): Promise<void> {
  try {
    const res = await plugin.request('bots.open', { bot, preferHomeChat: true }, { timeoutMs: 30_000 })
    if (!res.opened) set(message, { tone: 'danger', text: `${bot} を開けませんでした：${res.error ?? '不明なエラー'}` })
  } catch (err) {
    set(message, { tone: 'danger', text: `${bot} を開けませんでした：${formatErr(err)}` })
  }
}

function EntryCard({ e, d }: { e: ScheduleEntry; d: ScheduleData }) {
  const busy = !!read(toggling)[e.id]
  const last = e.lastOutcome ? outcomeLabel(e.lastOutcome) : null
  const agent = agentLabel(e.agent)
  return (
    <Box border radius="md" padding="sm" gap="xs" background="card">
      <Row gap="sm" align="start">
        <Box width={28} height={28} shrink={false}>
          <Image src={actorIcon(e.bot ?? e.name, d.avatars, d.avatarAliases)} alt="" size="full" fit="contain" rounded />
        </Box>
        <Box grow minWidth={0} gap="xs">
          <Row gap="xs" wrap align="center">
            <Text weight="semibold" muted={!e.enabled}>
              {e.name}
            </Text>
            {e.enabled ? null : <Badge tone="neutral">停止中</Badge>}
          </Row>
          <Row gap="xs" wrap align="center">
            <Badge tone="accent">{e.rule}</Badge>
            {e.enabled && e.nextRunAt ? (
              <Text size="xs">
                {`次回 ${clockLabel(e.nextRunAt)}（`}
                <RelativeTime at={e.nextRunAt} />
                {'）'}
              </Text>
            ) : null}
          </Row>
          <Row gap="xs" wrap align="center">
            {last ? <Badge tone={last.tone}>{`前回 ${last.label}`}</Badge> : null}
            {e.lastRunAt ? (
              <Text size="xs" muted>
                <RelativeTime at={e.lastRunAt} />
              </Text>
            ) : (
              <Text size="xs" muted>
                まだ実行していません
              </Text>
            )}
            {e.bot ? (
              <Link onPress={() => void openBot(e.bot as string)}>{e.bot}</Link>
            ) : null}
            {agent ? (
              <Text size="xs" muted>
                {agent}
              </Text>
            ) : null}
          </Row>
          {e.lastOutcome === 'failed' && e.lastError ? (
            <Text size="xs" tone="danger" truncate>
              {e.lastError}
            </Text>
          ) : null}
        </Box>
        <Switch
          label={e.enabled ? '有効' : '停止中'}
          checked={e.enabled}
          disabled={busy}
          onChange={(v) => void setEnabled(e, v)}
        />
      </Row>
    </Box>
  )
}

function groups(entries: readonly ScheduleEntry[]): { label: string; items: ScheduleEntry[] }[] {
  const out: { label: string; items: ScheduleEntry[] }[] = []
  for (const e of entries) {
    const label = scheduleDayLabel(e.nextRunAt, e.enabled)
    const g = out.find((x) => x.label === label)
    if (g) g.items.push(e)
    else out.push({ label, items: [e] })
  }
  return out
}

export function ScheduleView() {
  const d = read(data)
  const busy = read(loading)
  const err = read(loadError)
  const msg = read(message)
  const active = d ? d.entries.filter((e) => e.enabled).length : 0
  const paused = d ? d.entries.length - active : 0
  const failed = d ? d.entries.filter((e) => e.lastOutcome === 'failed').length : 0
  const next = d?.entries.find((e) => e.enabled && e.nextRunAt)

  const header = (
    <Row justify="between" align="center" gap="xs">
      <Row gap="xs" align="center" wrap>
        <Heading level={2}>自動化の予定</Heading>
        {d ? <Badge tone="neutral">{`${active} 件 有効`}</Badge> : null}
        {paused ? <Badge tone="neutral">{`停止中 ${paused}`}</Badge> : null}
        {failed ? <Badge tone="danger">{`前回失敗 ${failed}`}</Badge> : null}
      </Row>
      <IconButton icon="refresh" label="更新" tooltip="今すぐ読み直す" disabled={busy} onPress={() => refreshSchedule()} />
    </Row>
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
                <Button size="xs" variant="outline" onPress={() => refreshSchedule()}>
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

  return (
    <Stack gap="md">
      {header}
      {msg ? (
        <Callout tone={msg.tone} icon={msg.tone === 'success' ? 'check' : msg.tone === 'warning' ? 'warning' : 'error'}>
          <Row justify="between" align="center" gap="xs">
            <Text size="sm">{msg.text}</Text>
            <IconButton icon="close" label="閉じる" size="sm" variant="ghost" onPress={() => set(message, null)} />
          </Row>
        </Callout>
      ) : null}
      {err ? (
        <Callout tone="danger" title="更新に失敗しました（前回の内容を表示中）" icon="error">
          <Text size="sm">{err}</Text>
        </Callout>
      ) : null}
      {next ? (
        <Box border="accent" radius="md" padding="sm" background="card">
          <Row gap="xs" align="center" wrap>
            <Text size="sm" weight="semibold">
              次の実行
            </Text>
            <Text size="sm">{next.name}</Text>
            <Text size="sm" muted>
              {`${clockLabel(next.nextRunAt)}（`}
              <RelativeTime at={next.nextRunAt as number} />
              {'）'}
            </Text>
          </Row>
        </Box>
      ) : null}
      {d.entries.length === 0 ? (
        <EmptyState icon="calendar" title="自動化はまだありません" description="Orca の自動化を作ると、ここに予定が並びます。" />
      ) : (
        groups(d.entries).map((g) => (
          <Stack key={g.label} gap="xs">
            <Row gap="xs" align="center">
              <Text weight="semibold">{g.label}</Text>
              <Text size="xs" muted>
                {`${g.items.length} 件`}
              </Text>
            </Row>
            {g.items.map((e) => (
              <EntryCard key={e.id} e={e} d={d} />
            ))}
          </Stack>
        ))
      )}
      <Text size="xs" muted>
        スイッチで一時停止・再開できます。Orca がこのプラグインで変えてよいか確認してから変更します。
      </Text>
      <Collapsible title="データの取得元" description="自動化の一覧と実行履歴">
        <List label="取得元">
          {d.sources.map((s) => (
            <ListItem
              key={s.id}
              icon={s.ok ? 'check' : 'warning'}
              title={`${s.label}${typeof s.count === 'number' ? `：${s.count} 件` : ''}`}
              description={s.ok ? (typeof s.ms === 'number' ? `${(s.ms / 1000).toFixed(1)} 秒` : undefined) : `読めませんでした：${s.error ?? ''}`}
            />
          ))}
        </List>
      </Collapsible>
    </Stack>
  )
}
