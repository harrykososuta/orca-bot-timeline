// The plugin's worker: answers the panel's `timeline.load` by reading Orca through the `orca`
// CLI (read-only, see src/sources.ts) and turning it into threads (src/model.ts).
import type { OrcaWorkerApi } from 'orca/worker'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { avatarReader, type AvatarReader } from './avatars'
import { meetingsFolder, meetingsReader } from './meeting-files'
import { loadMeetings, type MeetingsReader } from './meetings'
import { buildTimeline, plain, type TimelineData } from './model'
import { cachingRunner, collect, type CliRunner } from './sources'
import './protocol'

const CACHE_MS = 15_000
const MAX_ANSWER_BYTES = 900_000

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

export async function loadTimeline(cli: CliRunner, avatars?: AvatarReader): Promise<TimelineData> {
  const { raw, sources } = await collect(cli)
  const built = buildTimeline(raw)
  let pictures: TimelineData['avatars'] = {}
  if (avatars) {
    try {
      const read = avatars()
      pictures = read.avatars
      sources.push(read.source)
    } catch (err) {
      sources.push({ id: 'avatars', label: 'Bot のアバター（bot.json）', ok: false, error: err instanceof Error ? err.message : String(err) })
    }
  }
  return plain(fitAnswer({ ...built, sources, fetchedAt: Date.now(), avatars: pictures }))
}

export default function activate(orca: OrcaWorkerApi): void {
  let cached: { at: number; data: TimelineData } | null = null
  let inflight: Promise<TimelineData> | null = null
  let shared: { path: string; runner: CliRunner } | null = null
  const readAvatars = avatarReader()
  const readMeetings = meetingsReader()

  const runner = async (): Promise<CliRunner> => {
    if (runnerOverride) return runnerOverride
    let setting: unknown
    try {
      setting = await orca.settings.get('orcaPath')
    } catch {
      setting = undefined
    }
    const path = resolveOrcaPath(setting)
    if (!shared || shared.path !== path) shared = { path, runner: cachingRunner(processRunner(path)) }
    return shared.runner
  }

  orca.panels.handle('timeline.load', async (input) => {
    const force = !!input?.force
    if (!force && cached && Date.now() - cached.at < CACHE_MS) return cached.data
    if (!inflight) {
      inflight = (async () => {
        try {
          const data = await loadTimeline(await runner(), avatarOverride ?? readAvatars)
          cached = { at: Date.now(), data }
          return data
        } finally {
          inflight = null
        }
      })()
    }
    return inflight
  })

  orca.panels.handle('meetings.load', async (input) => {
    const m = meetingsOverride ?? { reader: readMeetings, folder: meetingsFolder() }
    return loadMeetings(m.reader, m.folder, input?.selected, avatarOverride ?? readAvatars)
  })
}
