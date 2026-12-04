// Reads each bot's avatar from Orca's bot folders (read-only): <bots>/<folder>/bot.json has
// `"avatar": "mascot:<ID>"` and maybe `"avatarColor": "#rrggbb"`. The CLI's `bot list` does not
// print them. A file is parsed again only when its modification time changes, so a picture the
// owner changes in Orca shows on the next load.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { BotAvatar, SourceStatus } from './model'

export interface AvatarFs {
  readdir(path: string): string[]
  mtime(path: string): number | null
  readText(path: string): string
}

export const nodeFs: AvatarFs = {
  readdir: (p) => readdirSync(p),
  mtime: (p) => {
    try {
      return statSync(p).mtimeMs
    } catch {
      return null
    }
  },
  readText: (p) => readFileSync(p, 'utf8')
}

/** Where Orca keeps bot folders: ~/.orca/bots, or `bots` in Orca's user-data folder. */
export function botsRoots(env: Record<string, string | undefined> = process.env, platform = process.platform, home = homedir()): string[] {
  const roots = [join(home, '.orca', 'bots')]
  if (platform === 'win32') roots.push(join(env.APPDATA ?? join(home, 'AppData', 'Roaming'), 'orca', 'bots'))
  else if (platform === 'darwin') roots.push(join(home, 'Library', 'Application Support', 'orca', 'bots'))
  else roots.push(join(env.XDG_CONFIG_HOME ?? join(home, '.config'), 'orca', 'bots'))
  return roots
}

export interface BotFile {
  name: string
  /** The bot's id in bot.json; '' when it has none. */
  id: string
  avatar: BotAvatar
}

/** bot.json → name and avatar; null when it is not a bot file. */
export function parseBotJson(text: string): BotFile | null {
  let v: unknown
  try {
    v = JSON.parse(text.replace(/^﻿/, ''))
  } catch {
    return null
  }
  if (!v || typeof v !== 'object') return null
  const o = v as Record<string, unknown>
  if (typeof o.name !== 'string' || !o.name.trim()) return null
  const avatar: BotAvatar = {}
  const m = typeof o.avatar === 'string' ? o.avatar.match(/^mascot:([A-Z][0-9]+)$/) : null
  if (m) avatar.mascot = m[1]
  if (typeof o.avatarColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(o.avatarColor)) avatar.color = o.avatarColor.toLowerCase()
  return { name: o.name, id: typeof o.id === 'string' ? o.id.trim() : '', avatar }
}

export interface AvatarRead {
  avatars: Record<string, BotAvatar>
  /**
   * Other names a bot goes by → its current bot.json name: its folder name and its id (and
   * `bot:<id>`), lower-cased. A meeting that still says "antigravity" after the owner renamed the
   * bot to "Mendako" finds the right mascot this way.
   */
  aliases?: Record<string, string>
  /** Bot name → its folder path on disk (for matching `workspace.list`'s `path`). */
  folders?: Record<string, string>
  source: SourceStatus
}

export type AvatarReader = () => AvatarRead

/** Reads every bot.json under `roots`, reusing a parse while the file's mtime is unchanged. */
export function avatarReader(fs: AvatarFs = nodeFs, roots: () => string[] = () => botsRoots()): AvatarReader {
  const cache = new Map<string, { mtime: number; bot: BotFile | null }>()
  return () => {
    const avatars: Record<string, BotAvatar> = {}
    const aliases: Record<string, string> = {}
    const folders: Record<string, string> = {}
    const errors: string[] = []
    const seen = new Set<string>()
    for (const root of roots()) {
      let folderNames: string[]
      try {
        folderNames = fs.readdir(root)
      } catch {
        continue // this root does not exist here
      }
      for (const folder of folderNames) {
        const dir = join(root, folder)
        const file = join(dir, 'bot.json')
        const mtime = fs.mtime(file)
        if (mtime === null) continue
        seen.add(file)
        let hit = cache.get(file)
        if (!hit || hit.mtime !== mtime) {
          try {
            hit = { mtime, bot: parseBotJson(fs.readText(file)) }
          } catch (err) {
            errors.push(`${folder}: ${err instanceof Error ? err.message : String(err)}`)
            continue
          }
          cache.set(file, hit)
        }
        if (hit.bot && !(hit.bot.name in avatars)) {
          avatars[hit.bot.name] = hit.bot.avatar
          folders[hit.bot.name] = dir
          for (const alias of [folder, hit.bot.id, hit.bot.id && `bot:${hit.bot.id}`]) {
            const key = alias.trim().toLowerCase()
            if (key && !(key in aliases)) aliases[key] = hit.bot.name
          }
        }
      }
    }
    for (const key of [...cache.keys()]) if (!seen.has(key)) cache.delete(key)
    const count = Object.keys(avatars).length
    const label = 'Bot のアバター（bot.json）'
    const source: SourceStatus = errors.length
      ? { id: 'avatars', label, ok: false, count, error: errors.join(' / ') }
      : { id: 'avatars', label, ok: true, count }
    return { avatars, aliases, folders, source }
  }
}
