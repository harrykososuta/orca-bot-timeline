// Bot ノート: the notes the bots wrote into the Obsidian vault lately, by day, read-only.
// Pressing a note shows it in the panel; a button opens it in the Obsidian app.
import {
  atom,
  Badge,
  Box,
  Button,
  Callout,
  Checkbox,
  EmptyState,
  Heading,
  IconButton,
  Image,
  Link,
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
  type PanelContext
} from 'orca'
import { actorIcon } from './icons'
import type { BotNote, NoteDoc, NotesData } from './notes'
import './protocol'

const DEFAULT_REFRESH_SECONDS = 60
const ALL = '__all__'

const data = atom<NotesData | null>(null)
const loading = atom(false)
const loadError = atom<string | null>(null)
const days = atom<number>('notesDays', 7, { persist: 'plugin' })
const botFilter = atom<string>('notesBot', ALL, { persist: 'plugin' })
const showOthers = atom<boolean>('notesShowOthers', false, { persist: 'plugin' })
const opened = atom<string>('notesOpened', '', { persist: 'plugin' })
const doc = atom<NoteDoc | null>(null)
const docError = atom<string | null>(null)
const docLoading = atom(false)
const actionError = atom<string | null>(null)

let generation = 0

function formatErr(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

async function refresh(): Promise<void> {
  const my = ++generation
  set(loading, true)
  try {
    const d = await plugin.request('notes.load', { days: read(days) })
    if (my !== generation) return
    set(data, d)
    set(loadError, null)
  } catch (err) {
    if (my === generation) set(loadError, formatErr(err))
  } finally {
    if (my === generation) set(loading, false)
  }
}

async function openNote(path: string): Promise<void> {
  set(opened, path)
  set(doc, null)
  set(docError, null)
  if (!path) return
  set(docLoading, true)
  try {
    const d = await plugin.request('notes.read', { path })
    if (read(opened) === path) set(doc, d)
  } catch (err) {
    if (read(opened) === path) set(docError, formatErr(err))
  } finally {
    set(docLoading, false)
  }
}

async function openInObsidian(path: string): Promise<void> {
  set(actionError, null)
  try {
    await plugin.request('notes.openObsidian', { path })
  } catch (err) {
    set(actionError, `Obsidian で開けませんでした：${formatErr(err)}`)
  }
}

export function setup(ctx: PanelContext): void {
  void refresh()
  if (read(opened)) void openNote(read(opened))
  let timer: ReturnType<typeof setInterval> | undefined
  const start = (seconds: number) => {
    if (timer) clearInterval(timer)
    timer = undefined
    if (seconds > 0 && typeof setInterval === 'function') {
      timer = setInterval(() => {
        if (read(ctx.visible) && !read(loading)) void refresh()
      }, Math.max(seconds, 30) * 1000)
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
    ctx.subscriptions.push(
      settings.onDidChange(({ key }) => {
        if (key === 'refreshSeconds') void readSetting()
        if (key === 'notesVault' || key === 'notesFolderBots') void refresh()
      })
    )
  } catch {
    // settings unavailable: keep the default interval
  }
  ctx.subscriptions.push({ dispose: () => timer && clearInterval(timer) })
}

// ---------- pieces ----------

const WEEKDAY = ['日', '月', '火', '水', '木', '金', '土']

function dayKey(t: number): string {
  const d = new Date(t)
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`
}

function dayLabel(t: number, now = Date.now()): string {
  const d = new Date(t)
  const md = `${d.getMonth() + 1}/${d.getDate()}（${WEEKDAY[d.getDay()]}）`
  if (dayKey(t) === dayKey(now)) return `今日 ${md}`
  if (dayKey(t) === dayKey(now - 86_400_000)) return `昨日 ${md}`
  return md
}

function clock(t: number): string {
  const d = new Date(t)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

function Mascot({ name, size = 22 }: { name: string; size?: number }) {
  const d = read(data)
  const src = actorIcon(name, d?.avatars, d?.avatarAliases)
  return (
    <Box width={size} height={size} shrink={false}>
      <Image src={src} alt="" size="full" fit="contain" />
    </Box>
  )
}

/** "#61 社内で…" → number badge + the rest, so long series titles scan well. */
function splitNumber(title: string): { no: string | null; rest: string } {
  const m = title.match(/^#(\d+)\s+(.*)$/)
  return m ? { no: `#${m[1]}`, rest: m[2] } : { no: null, rest: title }
}

function folderTrail(path: string): string {
  const parts = path.split('/')
  parts.pop()
  return parts.filter((p) => !/^#\d+-#\d+$/.test(p)).join(' / ')
}

function NoteRow({ n }: { n: BotNote }) {
  const { no, rest } = splitNumber(n.title)
  return (
    <Box border radius="md" padding="sm" gap="xs" background="card">
      <Row gap="sm" align="start">
        {n.bot ? <Mascot name={n.bot} /> : <Box width={22} height={22} shrink={false} />}
        <Box grow minWidth={0} gap="xs">
          <Link onPress={() => void openNote(n.path)}>{rest}</Link>
          <Row gap="xs" wrap align="center">
            <Badge tone={n.kind === 'new' ? 'success' : 'neutral'}>{n.kind === 'new' ? '新規' : '更新'}</Badge>
            {no ? <Badge>{no}</Badge> : null}
            <Text size="xs" muted>
              {clock(n.mtime)}
            </Text>
            <Text size="xs" muted truncate>
              {n.bot ? `${n.bot}・` : ''}
              {folderTrail(n.path) || '保管庫の直下'}
            </Text>
          </Row>
        </Box>
        <IconButton icon="open-external" label="Obsidian で開く" size="sm" variant="ghost" onPress={() => void openInObsidian(n.path)} />
      </Row>
    </Box>
  )
}

function DayGroup({ label, notes }: { label: string; notes: BotNote[] }) {
  const fresh = notes.filter((n) => n.kind === 'new').length
  return (
    <Stack gap="xs">
      <Row gap="xs" align="center">
        <Text weight="semibold">{label}</Text>
        <Text size="xs" muted>
          {notes.length} 件{fresh ? `（新規 ${fresh}）` : ''}
        </Text>
      </Row>
      <Stack gap="xs">
        {notes.map((n) => (
          <NoteRow key={n.path} n={n} />
        ))}
      </Stack>
    </Stack>
  )
}

function NoteList({ d }: { d: NotesData }) {
  const bot = read(botFilter)
  const others = read(showOthers)
  const bots = [...new Set(Object.values(d.folderBots))].sort((a, b) => a.localeCompare(b, 'ja'))
  const visible = d.notes.filter((n) => (others ? true : !!n.bot && !n.index)).filter((n) => bot === ALL || n.bot === bot)
  const hidden = d.notes.length - d.notes.filter((n) => !!n.bot && !n.index).length
  const today = visible.filter((n) => dayKey(n.mtime) === dayKey(Date.now()))
  const groups: { key: string; label: string; notes: BotNote[] }[] = []
  for (const n of visible) {
    const key = dayKey(n.mtime)
    const g = groups[groups.length - 1]
    if (g && g.key === key) g.notes.push(n)
    else groups.push({ key, label: dayLabel(n.mtime), notes: [n] })
  }
  return (
    <Stack gap="md">
      <Box border radius="md" padding="sm" background="muted" gap="xs">
        <Row gap="md" wrap align="center">
          <Stack gap="xs">
            <Text size="xs" muted>
              今日
            </Text>
            <Text weight="semibold">{today.length} 件</Text>
          </Stack>
          <Stack gap="xs">
            <Text size="xs" muted>
              {d.days} 日間
            </Text>
            <Text weight="semibold">{visible.length} 件</Text>
          </Stack>
          <Box grow />
          <Row gap="xs" align="center">
            {bots.map((b) => (
              <Mascot key={b} name={b} size={20} />
            ))}
          </Row>
        </Row>
      </Box>
      <Row gap="sm" wrap align="end">
        <Box grow minWidth={140}>
          <Select
            label="Bot"
            labelHidden
            value={bot}
            options={[{ value: ALL, label: 'すべての Bot' }, ...bots.map((b) => ({ value: b, label: b }))]}
            onChange={(v) => set(botFilter, v)}
          />
        </Box>
        <Checkbox
          label={`索引・その他も表示${hidden ? `（${hidden}）` : ''}`}
          checked={others}
          onChange={(v) => set(showOthers, v)}
        />
      </Row>
      {groups.length === 0 ? (
        <EmptyState
          icon="file-text"
          title={`この ${d.days} 日間に Bot が書いたノートはありません`}
          description={d.days === 7 ? '「30 日分を見る」で期間を広げられます。' : 'Bot が保管庫に書くと、ここに出ます。'}
        />
      ) : (
        groups.map((g) => <DayGroup key={g.key} label={g.label} notes={g.notes} />)
      )}
      {d.days === 7 ? (
        <Row justify="center">
          <Button
            variant="outline"
            size="sm"
            onPress={() => {
              set(days, 30)
              void refresh()
            }}
          >
            30 日分を見る
          </Button>
        </Row>
      ) : (
        <Row justify="center">
          <Button
            variant="ghost"
            size="sm"
            onPress={() => {
              set(days, 7)
              void refresh()
            }}
          >
            7 日分に戻す
          </Button>
        </Row>
      )}
      {d.truncated ? (
        <Text size="xs" muted>
          ファイルが多いため、最初の {d.scanned} 件だけ調べました。
        </Text>
      ) : null}
    </Stack>
  )
}

function NoteView({ path }: { path: string }) {
  const n = read(doc)
  const err = read(docError)
  const busy = read(docLoading)
  return (
    <Stack gap="md">
      <Row justify="between" align="center">
        <Button variant="ghost" size="sm" onPress={() => void openNote('')}>
          ← ノートの一覧
        </Button>
        <Button size="sm" icon="open-external" onPress={() => void openInObsidian(path)}>
          Obsidian で開く
        </Button>
      </Row>
      {err ? (
        <Callout tone="danger" title="ノートを開けませんでした" icon="error">
          <Text size="sm">{err}</Text>
        </Callout>
      ) : !n || busy ? (
        <Skeleton lines={8} label="ノートを読み込み中" />
      ) : (
        <Stack gap="sm">
          <Heading level={3}>{n.title}</Heading>
          <Row gap="xs" wrap align="center">
            {n.bot ? (
              <Row gap="xs" align="center">
                <Mascot name={n.bot} size={18} />
                <Text size="sm" weight="medium">
                  {n.bot}
                </Text>
              </Row>
            ) : null}
            <Text size="xs" muted>
              {folderTrail(n.path) || '保管庫の直下'}・更新 <RelativeTime at={n.mtime} />
            </Text>
          </Row>
          {n.url || n.tags.length ? (
            <Row gap="xs" wrap align="center">
              {n.url ? <Link href={n.url}>元の記事</Link> : null}
              {n.tags.slice(0, 8).map((t) => (
                <Badge key={t}>{t}</Badge>
              ))}
            </Row>
          ) : null}
          <Separator />
          <Markdown content={n.markdown} />
          {n.truncated ? (
            <Text size="xs" muted>
              長いノートのため途中までを表示しています。続きは Obsidian で開いてください。
            </Text>
          ) : null}
        </Stack>
      )}
    </Stack>
  )
}

export default function Panel() {
  const d = read(data)
  const busy = read(loading)
  const err = read(loadError)
  const path = read(opened)
  const actionErr = read(actionError)

  const header = (
    <Row justify="between" align="center">
      <Heading level={2}>Bot ノート</Heading>
      <Row gap="xs" align="center">
        {d ? (
          <Text size="xs" muted>
            更新 <RelativeTime at={d.fetchedAt} />
          </Text>
        ) : null}
        <IconButton icon="refresh" label="更新" tooltip="今すぐ読み直す" disabled={busy} onPress={() => void refresh()} />
      </Row>
    </Row>
  )

  return (
    <Stack gap="md">
      {header}
      {d?.vaultName ? (
        <Text size="xs" muted>
          保管庫「{d.vaultName}」に Bot が書いたノート
        </Text>
      ) : null}
      {err ? (
        <Callout tone="danger" title={d ? '更新に失敗しました（前回の内容を表示中）' : '読み込めませんでした'} icon="error">
          <Text size="sm">{err}</Text>
        </Callout>
      ) : null}
      {actionErr ? (
        <Callout tone="warning" title="開けませんでした" icon="warning">
          <Stack gap="xs">
            <Text size="sm">{actionErr}</Text>
            <Row>
              <Button size="xs" variant="outline" onPress={() => set(actionError, null)}>
                閉じる
              </Button>
            </Row>
          </Stack>
        </Callout>
      ) : null}
      {path ? (
        <NoteView path={path} />
      ) : !d ? (
        err ? null : <Skeleton lines={6} label="読み込み中" />
      ) : d.problem ? (
        <Callout tone="warning" title="Obsidian の保管庫" icon="warning">
          <Text size="sm">{d.problem}</Text>
        </Callout>
      ) : (
        <NoteList d={d} />
      )}
    </Stack>
  )
}
