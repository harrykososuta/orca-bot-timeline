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
import { meetingsFolder, meetingsReader } from './meeting-files'
import { loadMeetings, type MeetingsReader } from './meetings'
import { buildTimeline, plain, type TimelineData } from './model'
import { cutoffFor, parseSnapshot, TimelineStore, type Snapshot } from './refresh'
import type { CliRunner } from './sources'
import './protocol'

const MAX_ANSWER_BYTES = 900_000
/** The panel shows this many days unless it asks for more (0 = all). */
export const DEFAULT_DAYS = 7
const SNAPSHOT_FILE = 'timeline-cache.json'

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

let avatarOverride: AvatarReader | null = null
/** Tests replace the bot.json reader so they never read the real bot folders. */
export function setAvatarReaderForTests(reader: AvatarReader | null): void {
  avatarOverride = reader
}

let meetingsOverride: { reader: MeetingsReader; folder: string } | null = null
/** Tests replace the meeting folder reader so they never read the real folder. */
export function setMeetingsReaderForTests(reader: MeetingsReader | null, folder = 'テスト用フォルダ'): void {
  meetingsOverride = reader ? { reader, folder } : null
}

/** Where the last snapshot is kept. */
export interface SnapshotIo {
  load(): string | null
  save(text: string): void
}

let snapshotOverride: SnapshotIo | null = null
/** Tests keep the snapshot in memory (also the default whenever the CLI is replaced). */
export function setSnapshotIoForTests(io: SnapshotIo | null): void {
  snapshotOverride = io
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

export function fileSnapshotIo(folder = snapshotFolder()): SnapshotIo {
  const file = join(folder, SNAPSHOT_FILE)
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
    const m = meetingsOverride ?? { reader: readMeetings, folder: meetingsFolder() }
    return loadMeetings(m.reader, m.folder, input?.selected, avatarOverride ?? readAvatars)
  })
}
