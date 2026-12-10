// 安全ガード tab of the Bots panel: which rules are on (switches write the plugin's settings) and
// the tool calls the guard stopped, or only warned about for agents Orca cannot stop.
import {
  atom,
  Badge,
  Box,
  Button,
  Callout,
  EmptyState,
  Heading,
  IconButton,
  Image,
  plugin,
  read,
  RelativeTime,
  Row,
  set,
  settings,
  Skeleton,
  Stack,
  Switch,
  Text
} from 'orca'
import type { BotAvatar } from './model'
import type { GuardData, GuardEvent } from './guard'
import { actorIcon } from './icons'
import './protocol'

const data = atom<GuardData | null>(null)
const loadError = atom<string | null>(null)
const saving = atom<string | null>(null)

function formatErr(err: unknown): string {
  const e = err as { code?: string; message?: string }
  return `${e?.code ? `[${e.code}] ` : ''}${e?.message ?? String(err)}`
}

export async function refreshGuard(): Promise<void> {
  try {
    set(data, await plugin.request('guard.load', undefined, { timeoutMs: 15_000 }))
    set(loadError, null)
  } catch (err) {
    set(loadError, formatErr(err))
  }
}

async function setSetting(key: string, value: boolean): Promise<void> {
  set(saving, key)
  try {
    await settings.set(key, value)
    // The worker re-reads its settings when they change; ask again once it has.
    setTimeout(() => void refreshGuard(), 300)
  } catch (err) {
    set(loadError, `設定を変更できませんでした：${formatErr(err)}`)
  } finally {
    set(saving, null)
  }
}

async function clearLog(): Promise<void> {
  try {
    await plugin.request('guard.clear', undefined, { timeoutMs: 15_000 })
  } finally {
    void refreshGuard()
  }
}

function EventRow({ e, avatars, aliases }: { e: GuardEvent; avatars: Record<string, BotAvatar>; aliases: Record<string, string> }) {
  const who = e.bot ?? e.agent
  return (
    <Box border={e.blocked ? 'danger' : 'warning'} radius="md" padding="sm" gap="xs" background="card">
      <Row gap="sm" align="start">
        <Box width={24} height={24} shrink={false}>
          <Image src={actorIcon(who, avatars, aliases)} alt="" size="full" fit="contain" rounded />
        </Box>
        <Box grow minWidth={0} gap="xs">
          <Row gap="xs" wrap align="center">
            <Badge tone={e.blocked ? 'danger' : 'warning'}>{e.blocked ? '止めました' : '警告のみ'}</Badge>
            <Text size="sm" weight="semibold">
              {who}
            </Text>
            <Text size="xs" muted>
              <RelativeTime at={e.at} />
            </Text>
          </Row>
          <Text size="xs" truncate>
            {e.snippet}
          </Text>
          <Text size="xs" muted>
            {e.reason}
          </Text>
        </Box>
      </Row>
    </Box>
  )
}

export function GuardView({ avatars, aliases }: { avatars: Record<string, BotAvatar>; aliases: Record<string, string> }) {
  const d = read(data)
  const err = read(loadError)
  const busyKey = read(saving)

  const header = (
    <Row justify="between" align="center" gap="xs">
      <Row gap="xs" align="center" wrap>
        <Heading level={2}>安全ガード</Heading>
        {d ? <Badge tone={d.enabled ? 'success' : 'neutral'}>{d.enabled ? '有効' : '無効'}</Badge> : null}
      </Row>
      <IconButton icon="refresh" label="更新" tooltip="今すぐ読み直す" onPress={() => refreshGuard()} />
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
          <Skeleton lines={4} label="読み込み中" />
        )}
      </Stack>
    )
  }

  const blocked = d.events.filter((e) => e.blocked).length
  return (
    <Stack gap="md">
      {header}
      {err ? (
        <Callout tone="danger" icon="error">
          <Text size="sm">{err}</Text>
        </Callout>
      ) : null}
      <Text size="xs" muted>
        Bot が危ないコマンドを実行しようとしたら止めます。止められるのは Claude Code の Bot で、Codex などほかのエージェントは「警告のみ」として記録します。
      </Text>
      <Box border radius="md" padding="sm" gap="sm" background="card">
        <Switch
          label="安全ガードを使う"
          checked={d.enabled}
          disabled={busyKey === 'guardEnabled'}
          onChange={(v) => void setSetting('guardEnabled', v)}
        />
        {d.rules.map((r) => (
          <Switch
            key={r.id}
            label={r.title}
            checked={r.on}
            disabled={!d.enabled || busyKey === r.settingKey}
            onChange={(v) => void setSetting(r.settingKey, v)}
          />
        ))}
      </Box>
      <Row justify="between" align="center" gap="xs">
        <Row gap="xs" align="center">
          <Text weight="semibold">最近の記録</Text>
          <Text size="xs" muted>
            {`${d.events.length} 件（止めた ${blocked}）`}
          </Text>
        </Row>
        {d.events.length ? (
          <Button size="xs" variant="ghost" icon="delete" onPress={() => void clearLog()}>
            記録を消す
          </Button>
        ) : null}
      </Row>
      {d.events.length === 0 ? (
        <EmptyState icon="check" title="まだ何も止めていません" description="危ない操作を止めると、ここに並びます。" />
      ) : (
        <Stack gap="xs">
          {d.events.map((e, i) => (
            <EventRow key={`${e.at}-${i}`} e={e} avatars={avatars} aliases={aliases} />
          ))}
        </Stack>
      )}
    </Stack>
  )
}
