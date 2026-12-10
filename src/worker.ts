// The plugin's worker: answers the panel's `timeline.load` by reading Orca through the `orca`
// CLI (read-only, see src/sources.ts) and turning it into threads (src/model.ts).
// It answers at once from what it last read (kept in memory and in a file in the plugin's data
// folder, so even a fresh worker has it) and re-reads in the background (src/refresh.ts),
// posting `timeline.changed` as each source lands so the panel can ask again.
import type { OrcaWorkerApi } from 'orca/worker'
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { avatarReader, type AvatarReader } from './avatars'
import {
  buildBotsList,
  matchWorkspace,
  normalizePath,
  parseBotChats,
  parseBotsCache,
  parseRawBots,
  pickFallbackChat,
  type BotChat,
  type BotsCache,
  type BotsData,
  type RawWorkspace
} from './bots'
import { resolveBotName } from './icons'
import { meetingsReader } from './meeting-files'
import { loadMeetings, type MeetingsReader } from './meetings'
import { notesReader, obsidianUrl, safeJoin, type NotesFs } from './notes'
import {
  canBlock,
  checkToolCall,
  DEFAULT_GUARD,
  GUARD_RULES,
  MAX_GUARD_EVENTS,
  parseGuardLog,
  serializeGuardLog,
  type GuardData,
  type GuardEvent,
  type GuardSettings
} from './guard'
import { buildSchedule, type RawAutomationDetail, type RawScheduleRun, type ScheduleData } from './schedule'
import { buildTimeline, plain, type SourceStatus, type TimelineData } from './model'
import { cutoffFor, parseSnapshot, TimelineStore, type Snapshot } from './refresh'
import { assertReadOnly, type CliRunner } from './sources'
import './protocol'

const MAX_ANSWER_BYTES = 900_000
/** The panel shows this many days unless it asks for more (0 = all). */
export const DEFAULT_DAYS = 7
const SNAPSHOT_FILE = 'timeline-cache.json'
const BOTS_CACHE_FILE = 'bots-cache.json'
const GUARD_LOG_FILE = 'guard-log.json'
const SCHEDULE_RUN_LIMIT = 200
const BOTS_LIST_TTL = 5 * 60_000
const BOT_CHATS_TTL = 60_000

const CHAT_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const INVALID_CHAT_ID_ERROR = 'チャット ID の形式が正しくありません'
const INVALID_BOT_ERROR = 'Bot 名の形式が正しくありません'

/** Orca chat ids are UUIDs (`orca bot chats --json`); anything else is never passed to the CLI. */
export function isValidChatId(value: unknown): value is string {
  return typeof value === 'string' && CHAT_ID_PATTERN.test(value)
}

/** A bot name passed as `--bot <name>`: non-empty, not option-like, no control characters. */
export function isValidBotName(value: unknown): value is string {
  if (typeof value !== 'string' || value.trim() === '' || value.startsWith('-')) return false
  // eslint-disable-next-line no-control-regex
  return !/[\u0000-\u001f\u007f]/.test(value)
}

/** Where the `orca` executable is: the setting, next to this Orca, or on PATH. */
export function resolveOrcaPath(setting: unknown): string {
  if (typeof setting === 'string' && setting.trim()) return setting.trim()
  const candidates: string[] = []
  const exe = process.platform === 'win32' ? 'orca.exe' : 'orca'
  const base = dirname(process.execPath)
  candidates.push(join(base, 'resources', 'bin', exe), join(base, '..', 'Resources', 'bin', exe), join(base, 'bin', exe))
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    candidates.push(join(process.env.LOCALAPPDATA, 'Programs', 'orca', 'resources', 'bin', exe))
  }
  if (process.platform === 'darwin') candidates.push('/Applications/Orca.app/Contents/Resources/bin/orca')
  for (const c of candidates) {
    try {
      if (existsSync(c)) return c
    } catch {
      // keep looking
    }
  }
  return 'orca'
}

/** Runs the real CLI. Identity variables are dropped so the answers do not depend on which
 * terminal started Orca: the plugin reads as the owner does from a plain shell. */
export function processRunner(orcaPath: string): CliRunner {
  return (args) =>
    new Promise((resolve, reject) => {
      const env = { ...process.env }
      delete env.ORCA_TERMINAL_HANDLE
      delete env.ORCA_AGENT_SESSION_ID
      delete env.ORCA_AGENT_SESSION_SPAWN_TOKEN
      execFile(
        orcaPath,
        args,
        { env, windowsHide: true, timeout: 30_000, maxBuffer: 64 * 1024 * 1024, encoding: 'utf8' },
        (error, stdout) => {
          const text = String(stdout ?? '').trim()
          const start = text.indexOf('{')
          if (start >= 0) {
            try {
              const parsed = JSON.parse(text.slice(start, text.lastIndexOf('}') + 1))
              if (parsed && parsed.ok === false) {
                reject(new Error(parsed.error?.message ?? parsed.error?.code ?? 'orca failed'))
                return
              }
              if (parsed && 'result' in parsed) {
                resolve(parsed.result)
                return
              }
            } catch {
              // fall through
            }
          }
          reject(error ?? new Error(`orca ${args.slice(0, 3).join(' ')}: unreadable output`))
        }
      )
    })
}

/** Keeps the answer under the panel bridge's 1 MiB: shortens bodies, then drops old threads. */
export function fitAnswer(data: TimelineData, maxBytes = MAX_ANSWER_BYTES): TimelineData {
  let out = data
  for (const limit of [3000, 1500, 600]) {
    if (JSON.stringify(out).length <= maxBytes) return out
    out = {
      ...out,
      threads: out.threads.map((t) => ({
        ...t,
        entries: t.entries.map((e) => (e.body.length > limit ? { ...e, body: e.body.slice(0, limit) + '\n…（長いので以下省略）' } : e))
      }))
    }
  }
  while (JSON.stringify(out).length > maxBytes && out.threads.length > 20) {
    out = { ...out, threads: out.threads.slice(0, Math.floor(out.threads.length * 0.8)) }
  }
  return out
}

let runnerOverride: CliRunner | null = null
/** Tests replace the CLI with canned answers. */
export function setCliRunnerForTests(runner: CliRunner | null): void {
  runnerOverride = runner
}

let actionRunnerOverride: CliRunner | null = null
/** Tests replace explicit action CLI commands (e.g. `bot chats open`). */
export function setActionRunnerForTests(runner: CliRunner | null): void {
  actionRunnerOverride = runner
}

let avatarOverride: AvatarReader | null = null
/** Tests replace the bot.json reader so they never read the real bot folders. */
export function setAvatarReaderForTests(reader: AvatarReader | null): void {
  avatarOverride = reader
}

let meetingsOverride: MeetingsReader | null = null
/** Tests replace the meeting folder reader so they never read the real folder. */
export function setMeetingsReaderForTests(reader: MeetingsReader | null): void {
  meetingsOverride = reader
}

/** Where the last snapshot is kept. */
export interface SnapshotIo {
  load(): string | null
  save(text: string): void
}

let notesFsOverride: NotesFs | null = null
/** Tests read a vault from memory. */
export function setNotesFsForTests(fs: NotesFs | null): void {
  notesFsOverride = fs
}

let urlOpenerOverride: ((url: string) => Promise<void>) | null = null
/** Tests record the obsidian:// links instead of opening them. */
export function setUrlOpenerForTests(open: ((url: string) => Promise<void>) | null): void {
  urlOpenerOverride = open
}

/** Hands a URL to the OS (no shell: the URL is one argument, never parsed as a command line). */
function openUrlWithOs(url: string): Promise<void> {
  const [cmd, args] =
    process.platform === 'win32' ? ['explorer.exe', [url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]]
  return new Promise((resolve) => {
    // explorer.exe exits with 1 even when it opened the link, so its exit code says nothing.
    execFile(cmd as string, args as string[], { windowsHide: true, timeout: 10_000 }, () => resolve())
  })
}

let guardLogOverride: SnapshotIo | null = null
/** Tests keep the safety guard's log in memory (also the default whenever the CLI is replaced). */
export function setGuardLogIoForTests(io: SnapshotIo | null): void {
  guardLogOverride = io
}

let snapshotOverride: SnapshotIo | null = null
/** Tests keep the snapshot in memory (also the default whenever the CLI is replaced). */
export function setSnapshotIoForTests(io: SnapshotIo | null): void {
  snapshotOverride = io
}

let botsCacheOverride: SnapshotIo | null = null
/** Tests keep the bots cache in memory (also the default whenever the CLI is replaced). */
export function setBotsCacheIoForTests(io: SnapshotIo | null): void {
  botsCacheOverride = io
}

/** Orca's per-plugin data folder (`plugins-data/<plugin key>` in Orca's user data), or a folder
 * of our own under ~/.orca when Orca's cannot be found. */
export function snapshotFolder(env: Record<string, string | undefined> = process.env, platform = process.platform, home = homedir()): string {
  const userData =
    platform === 'win32'
      ? join(env.APPDATA ?? join(home, 'AppData', 'Roaming'), 'orca')
      : platform === 'darwin'
        ? join(home, 'Library', 'Application Support', 'orca')
        : join(env.XDG_CONFIG_HOME ?? join(home, '.config'), 'orca')
  const root = join(userData, 'plugins-data')
  try {
    if (existsSync(root)) {
      const mine = readdirSync(root).filter((n) => n === 'bot-timeline' || n.endsWith('.bot-timeline'))
      const pick = mine.includes('local.bot-timeline') ? 'local.bot-timeline' : mine[0]
      if (pick) return join(root, pick)
    }
  } catch {
    // fall back below
  }
  return join(home, '.orca', 'plugin-cache', 'bot-timeline')
}

export function fileSnapshotIo(folder = snapshotFolder(), filename = SNAPSHOT_FILE): SnapshotIo {
  const file = join(folder, filename)
  return {
    load: () => {
      try {
        return existsSync(file) ? readFileSync(file, 'utf8') : null
      } catch {
        return null
      }
    },
    save: (text) => {
      // Written beside, then renamed: a half-written file is never read back.
      mkdirSync(folder, { recursive: true })
      writeFileSync(file + '.tmp', text, 'utf8')
      renameSync(file + '.tmp', file)
    }
  }
}

function memorySnapshotIo(): SnapshotIo {
  let text: string | null = null
  return { load: () => text, save: (t) => (text = t) }
}

/** 7 unless the panel asks for another whole number of days; 0 = all. */
export function normDays(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : DEFAULT_DAYS
}

/** The panel's answer from what the store holds now: threads of the period, newest first. */
export function answerFrom(store: TimelineStore, days: number, avatars?: AvatarReader, now = Date.now()): TimelineData {
  const built = buildTimeline(store.raw())
  const sources = store.sources()
  let pictures: TimelineData['avatars'] = {}
  let aliases: TimelineData['avatarAliases'] = {}
  if (avatars) {
    try {
      const read = avatars()
      pictures = read.avatars
      aliases = read.aliases ?? {}
      sources.push(read.source)
    } catch (err) {
      sources.push({ id: 'avatars', label: 'Bot のアバター（bot.json）', ok: false, error: err instanceof Error ? err.message : String(err) })
    }
  }
  const cutoff = cutoffFor(days, now)
  // An Item waiting for the owner stays in view however old its thread is.
  const threads = cutoff ? built.threads.filter((t) => t.lastAt >= cutoff || t.item?.status === 'needs_you') : built.threads
  return plain(
    fitAnswer({
      ...built,
      threads,
      sources,
      fetchedAt: store.fetchedAt(),
      avatars: pictures,
      avatarAliases: aliases,
      refreshing: store.refreshing,
      pending: store.pendingLabels(),
      days,
      olderCount: built.threads.length - threads.length
    })
  )
}

/** Reads everything once and answers it (tests). */
export async function loadTimeline(cli: CliRunner, avatars?: AvatarReader, days = 0): Promise<TimelineData> {
  const store = new TimelineStore({ cli: () => cli })
  await store.refresh({ force: true, days })
  return answerFrom(store, days, avatars)
}

export default function activate(orca: OrcaWorkerApi): void {
  const activatedAt = Date.now()
  let shared: { path: string; runner: CliRunner } | null = null
  const readAvatars = avatarReader()
  const readMeetings = meetingsReader()
  const io = snapshotOverride ?? (runnerOverride ? memorySnapshotIo() : fileSnapshotIo())
  const botsIo = botsCacheOverride ?? (runnerOverride ? memorySnapshotIo() : fileSnapshotIo(snapshotFolder(), BOTS_CACHE_FILE))

  const runner = async (): Promise<CliRunner> => {
    if (runnerOverride) return runnerOverride
    let setting: unknown
    try {
      setting = await orca.settings.get('orcaPath')
    } catch {
      setting = undefined
    }
    const path = resolveOrcaPath(setting)
    if (!shared || shared.path !== path) shared = { path, runner: processRunner(path) }
    return shared.runner
  }

  let snapshot: Snapshot
  try {
    snapshot = parseSnapshot(io.load())
  } catch {
    snapshot = parseSnapshot(null)
  }

  // Tell open panels something landed: at once, then at most one more post per 150 ms.
  let postTimer: ReturnType<typeof setTimeout> | null = null
  let lastPost = 0
  const post = () => {
    lastPost = Date.now()
    try {
      orca.panels.post('timeline.changed', { refreshing: store.refreshing, pending: store.pendingLabels() })
    } catch {
      // no panel open
    }
  }
  const notify = () => {
    if (postTimer) return
    const wait = 150 - (Date.now() - lastPost)
    if (wait <= 0) return post()
    postTimer = setTimeout(() => {
      postTimer = null
      post()
    }, wait)
  }
  let wasRefreshing = false
  const store: TimelineStore = new TimelineStore({
    cli: runner,
    snapshot,
    botHint: () => Object.keys((avatarOverride ?? readAvatars)().avatars),
    onChange: () => {
      notify()
      // Save once a refresh has finished, so the next open starts from it.
      if (wasRefreshing && !store.refreshing) {
        try {
          io.save(JSON.stringify(store.snapshot))
        } catch (err) {
          orca.log(`スナップショットを保存できませんでした: ${err instanceof Error ? err.message : String(err)}`)
        }
      }
      wasRefreshing = store.refreshing
    }
  })

  // One answer per state of the store and period, reused until either changes.
  let built: { version: number; days: number; at: number; data: TimelineData } | null = null
  const answer = (days: number): TimelineData => {
    if (built && built.version === store.version && built.days === days && Date.now() - built.at < 5_000) return built.data
    const data = answerFrom(store, days, avatarOverride ?? readAvatars)
    built = { version: store.version, days, at: Date.now(), data }
    return data
  }

  let answered = false
  orca.panels.handle('timeline.load', async (input) => {
    const days = normDays(input?.days)
    if (!input?.peek && (input?.force || store.isStale(days))) {
      const started = Date.now()
      void store.refresh({ force: !!input?.force, days }).then(() => {
        const s = store.sources().map((x) => `${x.id}=${x.ms ?? '-'}ms${x.ok ? '' : '!'}`)
        orca.log(`timeline refresh ${Date.now() - started}ms (${days || 'all'} days): ${s.join(' ')}`)
      })
    }
    if (input?.wait) await store.idle()
    const t = Date.now()
    const out = answer(days)
    if (!answered) {
      answered = true
      orca.log(`timeline first answer ${Date.now() - t}ms, ${Date.now() - activatedAt}ms after the worker started (${out.threads.length} threads${out.fetchedAt ? '' : ', nothing saved yet'})`)
    }
    return out
  })

  orca.panels.handle('meetings.load', async (input) => {
    const config = await orca.settings.get().catch(() => null)
    const additionalFolder = typeof config?.meetingsFolder === 'string' ? config.meetingsFolder : undefined
    let botFilter: string[] | null = null
    if (Array.isArray(input?.bots)) {
      botFilter = input.bots.filter((name) => typeof name === 'string')
    } else if (input?.bots === undefined && typeof config?.meetingBots === 'string') {
      const previous = config.meetingBots.split(/\r?\n/).map((name) => name.trim()).filter(Boolean)
      if (previous.length) botFilter = previous
    }
    return loadMeetings(() => (meetingsOverride ?? readMeetings)(additionalFolder), input?.selected, avatarOverride ?? readAvatars, botFilter)
  })

  // ---------- Bot ノート ----------

  const notes = notesReader(notesFsOverride ?? undefined)
  let notesContext: { vault: string | null; vaultName: string; folderBots: Record<string, string> } | null = null
  const listNotes = async (days: number) => {
    const config = await orca.settings.get().catch(() => null)
    const avatars = (avatarOverride ?? readAvatars)()
    const r = notes.list({
      days,
      vault: typeof config?.notesVault === 'string' ? config.notesVault : '',
      folderBots: typeof config?.notesFolderBots === 'string' ? config.notesFolderBots : '',
      botFolders: avatars.folders ?? {}
    })
    notesContext = { vault: r.vault, vaultName: r.vaultName, folderBots: r.folderBots }
    return plain({ ...r, avatars: avatars.avatars, avatarAliases: avatars.aliases })
  }
  const notesVault = async () => {
    if (!notesContext) await listNotes(7)
    if (!notesContext?.vault) throw Object.assign(new Error('Obsidian の保管庫が見つかりません'), { code: 'invalid_params' })
    return notesContext as { vault: string; vaultName: string; folderBots: Record<string, string> }
  }

  orca.panels.handle('notes.load', async (input) => listNotes(input?.days === 30 ? 30 : 7))
  orca.panels.handle('notes.read', async (input) => {
    const ctx = await notesVault()
    try {
      return plain(notes.read(ctx.vault, String(input?.path ?? ''), ctx.folderBots))
    } catch (err) {
      throw Object.assign(new Error(err instanceof Error ? err.message : String(err)), { code: 'invalid_params' })
    }
  })
  orca.panels.handle('notes.openObsidian', async (input) => {
    const ctx = await notesVault()
    const path = String(input?.path ?? '')
    if (!safeJoin(ctx.vault, path) || !/\.md$/i.test(path)) {
      throw Object.assign(new Error('保管庫の外のファイルは開けません'), { code: 'invalid_params' })
    }
    await (urlOpenerOverride ?? openUrlWithOs)(obsidianUrl(ctx.vaultName, path))
    return { opened: true }
  })

  // ---------- Bots 一覧 ----------

  const readOnlyCli = async (args: string[]): Promise<unknown> => {
    assertReadOnly(args)
    return (await runner())(args)
  }

  /** Explicit action runner: only opens a specific bot chat (never mixes into READ_ONLY_COMMANDS). */
  const openChatCli = async (bot: string, chatId: string): Promise<unknown> => {
    // Values come from the panel or the chat list: refuse anything that could be read as an option.
    if (!isValidChatId(chatId)) throw new Error(INVALID_CHAT_ID_ERROR)
    if (!isValidBotName(bot)) throw new Error(INVALID_BOT_ERROR)
    const args = ['bot', 'chats', 'open', chatId, '--bot', bot, '--focus', '--json']
    const run = actionRunnerOverride ?? (await runner())
    return run(args)
  }

  let botsCache: BotsCache | null = null
  try {
    botsCache = parseBotsCache(botsIo.load())
  } catch {
    botsCache = null
  }

  orca.panels.handle('bots.load', async (input): Promise<BotsData> => {
    const force = !!input?.force
    const sources: SourceStatus[] = []

    // 1. Avatars, aliases & folder paths (mtime-cached).
    let avatars: BotsData['avatars'] = {}
    let aliases: BotsData['avatarAliases'] = {}
    let folders: Record<string, string> = {}
    try {
      const a = (avatarOverride ?? readAvatars)()
      avatars = a.avatars
      aliases = a.aliases ?? {}
      folders = a.folders ?? {}
      sources.push(a.source)
    } catch (err) {
      sources.push({
        id: 'avatars',
        label: 'Bot のアバター（bot.json）',
        ok: false,
        error: err instanceof Error ? err.message : String(err)
      })
    }

    // 2. Live workspaces & statuses (never fails the whole request if denied or unavailable).
    let workspaces: RawWorkspace[] = []
    try {
      const wsStart = Date.now()
      const res = await orca.host.call('workspace.list', { includeStatus: true })
      workspaces = (res.workspaces ?? []) as RawWorkspace[]
      sources.push({
        id: 'workspaces',
        label: 'ワークスペース状態（workspace.list）',
        ok: true,
        count: workspaces.length,
        ms: Date.now() - wsStart
      })
    } catch (err) {
      sources.push({
        id: 'workspaces',
        label: 'ワークスペース状態（workspace.list）',
        ok: false,
        error: err instanceof Error ? err.message : String(err)
      })
    }

    // 3. `orca bot list --json` (read-only CLI, cached in memory + bots-cache.json).
    const now = Date.now()
    const cacheFresh = !force && !!botsCache && botsCache.botsAt > 0 && now - botsCache.botsAt < BOTS_LIST_TTL
    let botsSource: SourceStatus
    if (cacheFresh && botsCache) {
      botsSource = {
        id: 'bots',
        label: 'Bot 一覧（orca bot list）',
        ok: true,
        count: botsCache.bots.length,
        at: botsCache.botsAt,
        ms: botsCache.botsMs
      }
    } else {
      const start = Date.now()
      try {
        const res = await readOnlyCli(['bot', 'list', '--json'])
        const list = parseRawBots(res)
        const ms = Date.now() - start
        botsCache = { version: 1, bots: list, botsAt: Date.now(), botsMs: ms }
        try {
          botsIo.save(JSON.stringify(botsCache))
        } catch (err) {
          orca.log(`bots-cache.json を保存できませんでした: ${err instanceof Error ? err.message : String(err)}`)
        }
        botsSource = {
          id: 'bots',
          label: 'Bot 一覧（orca bot list）',
          ok: true,
          count: list.length,
          at: botsCache.botsAt,
          ms
        }
      } catch (err) {
        botsSource = {
          id: 'bots',
          label: 'Bot 一覧（orca bot list）',
          ok: false,
          count: botsCache ? botsCache.bots.length : undefined,
          at: botsCache?.botsAt || undefined,
          ms: Date.now() - start,
          error: err instanceof Error ? err.message : String(err)
        }
      }
    }
    sources.unshift(botsSource)

    const bots = buildBotsList(botsCache?.bots ?? [], workspaces, folders)
    return plain({
      bots,
      avatars,
      avatarAliases: aliases,
      sources,
      fetchedAt: Date.now()
    })
  })

  const botChatsCache = new Map<string, { chats: BotChat[]; at: number }>()
  const readBotChatsCached = async (botName: string): Promise<BotChat[]> => {
    const key = botName.trim().toLowerCase()
    const hit = botChatsCache.get(key)
    if (hit && Date.now() - hit.at < BOT_CHATS_TTL) return hit.chats
    const res = await readOnlyCli(['bot', 'chats', '--bot', botName, '--json'])
    const chats = parseBotChats(res)
    botChatsCache.set(key, { chats, at: Date.now() })
    return chats
  }

  orca.panels.handle('bots.chats', async (input) => {
    const bot = typeof input?.bot === 'string' ? input.bot.trim() : ''
    if (!bot) throw new Error('Bot 名が指定されていません')
    const res = await readOnlyCli(['bot', 'chats', '--bot', bot, '--json'])
    const chats = parseBotChats(res)
    botChatsCache.set(bot.toLowerCase(), { chats, at: Date.now() })
    return plain({
      bot,
      chats,
      fetchedAt: Date.now()
    })
  })

  orca.panels.handle('bots.open', async (input) => {
    const bot = typeof input?.bot === 'string' ? input.bot.trim() : ''
    if (!bot) return { opened: false, via: 'workspace' as const, error: 'Bot 名が指定されていません' }

    // Resolve renamed bot aliases (e.g. "antigravity" -> "Mendako", "codex-2" -> "Kani").
    let avatars: BotsData['avatars']
    let aliases: BotsData['avatarAliases']
    let folders: Record<string, string> | undefined
    try {
      const a = (avatarOverride ?? readAvatars)()
      avatars = a.avatars
      aliases = a.aliases
      folders = a.folders
    } catch {
      // proceed with the given name
    }
    const resolvedBot = resolveBotName(bot, avatars, aliases) ?? bot
    if (!isValidBotName(resolvedBot)) return { opened: false, via: 'workspace' as const, error: INVALID_BOT_ERROR }

    const resolveWorkspaceId = async (): Promise<string> => {
      const given = typeof input?.workspaceId === 'string' ? input.workspaceId.trim() : ''
      if (given) return given
      try {
        const list = await orca.host.call('workspace.list', { includeStatus: false })
        const matched = matchWorkspace(resolvedBot, folders, (list.workspaces ?? []) as RawWorkspace[])
        return matched?.id ?? ''
      } catch {
        return ''
      }
    }

    const tryOpenWorkspace = async (): Promise<{ ok: boolean; error: string | null }> => {
      const workspaceId = await resolveWorkspaceId()
      if (!workspaceId) return { ok: false, error: null }
      try {
        await orca.host.call('workspace.open', { workspaceId })
        return { ok: true, error: null }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    }

    const chatId = typeof input?.chatId === 'string' ? input.chatId.trim() : ''
    if (chatId) {
      if (!isValidChatId(chatId)) return { opened: false, via: 'chat' as const, error: INVALID_CHAT_ID_ERROR }
      const ws = await tryOpenWorkspace()
      try {
        await openChatCli(resolvedBot, chatId)
        return { opened: true, via: 'chat' as const }
      } catch (err) {
        if (ws.ok) return { opened: true, via: 'workspace' as const }
        const chatErr = err instanceof Error ? err.message : String(err)
        return { opened: false, via: 'chat' as const, error: ws.error ? `${ws.error} / ${chatErr}` : chatErr }
      }
    }

    if (input?.preferHomeChat) {
      const ws = await tryOpenWorkspace()
      try {
        const chats = await readBotChatsCached(resolvedBot)
        const home = pickFallbackChat(chats)
        if (!home) {
          if (ws.ok) return { opened: true, via: 'workspace' as const }
          return {
            opened: false,
            via: 'chat' as const,
            error: ws.error
              ? `${ws.error}（開けるチャットも見つかりませんでした）`
              : '開けるチャットが見つかりませんでした'
          }
        }
        await openChatCli(resolvedBot, home.id)
        return { opened: true, via: 'chat' as const }
      } catch (err) {
        if (ws.ok) return { opened: true, via: 'workspace' as const }
        const chatErr = err instanceof Error ? err.message : String(err)
        return {
          opened: false,
          via: 'chat' as const,
          error: ws.error ? `${ws.error} / ${chatErr}` : chatErr
        }
      }
    }

    // Default (Bots panel): prefer workspace.open, fall back to Home chat when it fails.
    const ws = await tryOpenWorkspace()
    if (ws.ok) return { opened: true, via: 'workspace' as const }

    try {
      const chats = await readBotChatsCached(resolvedBot)
      const fallback = pickFallbackChat(chats)
      if (!fallback) {
        return {
          opened: false,
          via: 'chat' as const,
          error: ws.error
            ? `${ws.error}（開けるチャットも見つかりませんでした）`
            : '開けるチャットが見つかりませんでした'
        }
      }
      await openChatCli(resolvedBot, fallback.id)
      return { opened: true, via: 'chat' as const }
    } catch (err) {
      const chatErr = err instanceof Error ? err.message : String(err)
      return {
        opened: false,
        via: 'chat' as const,
        error: ws.error ? `${ws.error} / ${chatErr}` : chatErr
      }
    }
  })
  // ---------- 自動化スケジュール ----------

  /** Bot id → name, from the cached `orca bot list` (read now when nothing is cached yet). */
  const botNamesById = async (): Promise<Map<string, string>> => {
    if (!botsCache) {
      try {
        const list = parseRawBots(await readOnlyCli(['bot', 'list', '--json']))
        botsCache = { version: 1, bots: list, botsAt: Date.now(), botsMs: 0 }
      } catch {
        // names stay unknown
      }
    }
    const out = new Map<string, string>()
    for (const b of botsCache?.bots ?? []) if (b.id && b.name) out.set(b.id, b.name)
    return out
  }

  const listOf = <T>(res: unknown, key: string): T[] => {
    if (Array.isArray(res)) return res as T[]
    const v = res && typeof res === 'object' ? (res as Record<string, unknown>)[key] : undefined
    return Array.isArray(v) ? (v as T[]) : []
  }

  orca.panels.handle('schedule.load', async (): Promise<ScheduleData> => {
    const sources: SourceStatus[] = []
    const timed = async <T>(id: string, label: string, run: () => Promise<T[]>): Promise<T[]> => {
      const start = Date.now()
      try {
        const v = await run()
        sources.push({ id, label, ok: true, count: v.length, ms: Date.now() - start })
        return v
      } catch (err) {
        sources.push({ id, label, ok: false, ms: Date.now() - start, error: err instanceof Error ? err.message : String(err) })
        return []
      }
    }
    const [autos, runs, names] = await Promise.all([
      timed('automations', '自動化の一覧（orca automations list）', async () =>
        listOf<RawAutomationDetail>(await readOnlyCli(['automations', 'list', '--json']), 'automations')
      ),
      timed('automationRuns', '自動化の実行履歴（orca automations runs）', async () =>
        listOf<RawScheduleRun>(
          await readOnlyCli(['automations', 'runs', '--limit', String(SCHEDULE_RUN_LIMIT), '--json']),
          'runs'
        )
      ),
      botNamesById()
    ])
    let avatars: ScheduleData['avatars'] = {}
    let aliases: ScheduleData['avatarAliases'] = {}
    try {
      const a = (avatarOverride ?? readAvatars)()
      avatars = a.avatars
      aliases = a.aliases ?? {}
    } catch {
      // mascots fall back to initials
    }
    if (sources.every((s) => !s.ok)) throw new Error(sources.map((s) => s.error).join(' / '))
    return plain({ entries: buildSchedule(autos, runs, names), avatars, avatarAliases: aliases, sources, fetchedAt: Date.now() })
  })

  orca.panels.handle('schedule.setEnabled', async (input) => {
    const id = typeof input?.id === 'string' ? input.id.trim() : ''
    if (!/^[A-Za-z0-9_-]{1,100}$/.test(id) || typeof input?.enabled !== 'boolean') {
      throw Object.assign(new Error('自動化の指定が正しくありません'), { code: 'invalid_params' })
    }
    // Orca asks the person first for automations this plugin did not create.
    const res = await orca.host.call('automation.update', { automationId: id, enabled: input.enabled })
    const reason =
      res.reason === 'cancelled'
        ? '変更を取りやめました'
        : res.reason === 'consent-unavailable'
          ? 'Orca が確認を出せなかったため、変更しませんでした'
          : res.reason === 'changed'
            ? '確認中に自動化が変わったため、変更しませんでした'
            : undefined
    return { updated: !!res.updated, ...(reason ? { reason } : {}) }
  })

  // ---------- 安全ガード ----------

  const guardIo = guardLogOverride ?? (runnerOverride ? memorySnapshotIo() : fileSnapshotIo(snapshotFolder(), GUARD_LOG_FILE))
  let guardEvents: GuardEvent[]
  try {
    guardEvents = parseGuardLog(guardIo.load())
  } catch {
    guardEvents = []
  }
  let guardOn = true
  let guardRules: GuardSettings = { ...DEFAULT_GUARD }
  const loadGuardSettings = async (): Promise<void> => {
    const bool = async (key: string, fallback: boolean) => {
      try {
        const v = await orca.settings.get(key)
        return typeof v === 'boolean' ? v : fallback
      } catch {
        return fallback
      }
    }
    guardOn = await bool('guardEnabled', true)
    const next = { ...DEFAULT_GUARD }
    for (const r of GUARD_RULES) next[r.id] = await bool(r.settingKey, DEFAULT_GUARD[r.id])
    guardRules = next
  }
  const guardReady = loadGuardSettings()
  try {
    orca.settings.onDidChange(({ key }) => {
      if (key.startsWith('guard')) void loadGuardSettings()
    })
  } catch {
    // settings unavailable: keep the defaults
  }

  /** Which bot a workspace belongs to: the bot whose folder is that workspace's path. */
  const botForWorkspace = async (workspaceId: string | null): Promise<string | null> => {
    if (!workspaceId) return null
    try {
      const a = (avatarOverride ?? readAvatars)()
      const list = await orca.host.call('workspace.list', { includeStatus: false })
      const ws = ((list.workspaces ?? []) as RawWorkspace[]).find((w) => w.id === workspaceId)
      if (!ws) return null
      const path = normalizePath(ws.path)
      for (const [name, folder] of Object.entries(a.folders ?? {})) if (normalizePath(folder) === path) return name
      return null
    } catch {
      return null
    }
  }

  const recordGuardEvent = async (e: GuardEvent): Promise<void> => {
    e.bot = await botForWorkspace(e.workspaceId)
    guardEvents = [e, ...guardEvents].slice(0, MAX_GUARD_EVENTS)
    try {
      guardIo.save(serializeGuardLog(guardEvents))
    } catch (err) {
      orca.log(`guard-log.json を保存できませんでした: ${err instanceof Error ? err.message : String(err)}`)
    }
    try {
      orca.panels.post('guard.changed', { count: guardEvents.length })
    } catch {
      // no panel open
    }
    const who = e.bot ?? e.agent
    try {
      await orca.host.call('notifications.show', {
        title: e.blocked ? `安全ガード：${who} の操作を止めました` : `安全ガード：${who} が危険な操作をしています`,
        body: e.snippet
      })
    } catch {
      // notifications not approved
    }
  }

  orca.hooks.on('agent.tool.before', async (event) => {
    // Decide first; only the settings are awaited, and never for long.
    await Promise.race([guardReady, new Promise((r) => setTimeout(r, 300))])
    if (!guardOn) return
    const hit = checkToolCall(event.tool, event.input, guardRules)
    if (!hit) return
    const blocked = canBlock(event.agent)
    void recordGuardEvent({
      at: Date.now(),
      rule: hit.rule,
      reason: hit.reason,
      snippet: hit.snippet,
      tool: event.tool,
      agent: event.agent,
      blocked,
      workspaceId: event.workspaceId ?? null,
      bot: null
    })
    return { deny: `[安全ガード] ${hit.reason}` }
  })

  orca.panels.handle('guard.load', async (): Promise<GuardData> => {
    await guardReady
    return plain({
      enabled: guardOn,
      rules: GUARD_RULES.map((r) => ({ id: r.id, title: r.title, on: guardRules[r.id], settingKey: r.settingKey })),
      events: guardEvents
    })
  })

  orca.panels.handle('guard.clear', async () => {
    guardEvents = []
    try {
      guardIo.save(serializeGuardLog(guardEvents))
    } catch {
      // keep going: the memory copy is cleared
    }
    return { cleared: true }
  })
}
