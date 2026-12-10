// Bot ノート: the notes the bots wrote into the owner's Obsidian vault lately, read-only.
// The vault and which bot writes which folder are worked out from the bots' own instruction files
// (CLAUDE.md, AGENTS.md, ...): the folder a bot names most often is that bot's. A setting can
// name the vault and override folders.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import type { BotAvatar } from './model'

export interface NotesFs {
  readdir(path: string): string[]
  /** null when the path is gone. */
  stat(path: string): { mtime: number; dir: boolean; size: number } | null
  readText(path: string): string
}

export const nodeNotesFs: NotesFs = {
  readdir: (p) => readdirSync(p),
  stat: (p) => {
    try {
      const s = statSync(p)
      return { mtime: s.mtimeMs, dir: s.isDirectory(), size: s.size }
    } catch {
      return null
    }
  },
  readText: (p) => readFileSync(p, 'utf8')
}

export interface BotNote {
  /** Path inside the vault, with forward slashes: `Claude公式HP/#61 ….md`. */
  path: string
  title: string
  /** The vault's top folder the note sits in; '' for a note at the vault root. */
  folder: string
  bot: string | null
  kind: 'new' | 'updated'
  /** Index and list pages the bots keep up to date (「…Index」「…一覧」). */
  index: boolean
  mtime: number
}

export interface NotesData {
  vault: string | null
  vaultName: string
  /** Why the vault could not be read, for the panel. */
  problem?: string
  notes: BotNote[]
  days: number
  /** Top folder → bot, as used (guessed or from the setting). */
  folderBots: Record<string, string>
  avatars?: Record<string, BotAvatar>
  avatarAliases?: Record<string, string>
  scanned: number
  truncated: boolean
  fetchedAt: number
}

export interface NoteDoc {
  path: string
  title: string
  bot: string | null
  folder: string
  mtime: number
  created: string | null
  url: string | null
  tags: string[]
  markdown: string
  truncated: boolean
}

export const NOTE_DAYS = [7, 30] as const
const MAX_FILES = 5000
const MAX_DEPTH = 8
const MAX_NOTE_BYTES = 300_000
/** Folders that hold tooling or scratch files, not notes. */
const SKIP_DIRS = new Set(['node_modules', 'scripts', 'tests', 'harness', 'output', 'テンプレート', 'templates', 'Templates'])
const skipDir = (name: string) => name.startsWith('.') || name.startsWith('tmp') || name.startsWith('_') || SKIP_DIRS.has(name)
export const isIndexName = (name: string) => /(index|一覧|索引|目次)/i.test(name)

// ---------- vault and folder owners ----------

/** Absolute Windows or POSIX paths written in backquotes or full-width brackets in a text. */
export function pathsIn(text: string): string[] {
  const out = new Set<string>()
  for (const m of text.matchAll(/[`（(]((?:[A-Za-z]:[\\/]|\/|~[\\/])[^`）)\r\n]+?)[`）)]/g)) {
    out.add(m[1].trim().replace(/[\\/]+$/, ''))
  }
  return [...out]
}

/** The first path named in the bots' files that is an Obsidian vault (has a `.obsidian` folder). */
export function findVault(texts: string[], fs: NotesFs, home = homedir()): string | null {
  const counts = new Map<string, number>()
  for (const t of texts) for (const p of pathsIn(t)) counts.set(p, (counts.get(p) ?? 0) + 1)
  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([p]) => p)
  for (const raw of ranked) {
    const p = /^~[\\/]/.test(raw) ? join(home, raw.slice(2)) : raw
    if (fs.stat(join(p, '.obsidian'))?.dir) return resolve(p)
  }
  return null
}

/**
 * Each top folder of the vault → the bot whose files name it most often. A tie names nobody: two
 * bots that both talk about a folder (a writer and its checker) are told apart by who says it more.
 */
export function guessFolderBots(folders: string[], botTexts: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {}
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const pick = (count: (text: string) => number): string | null => {
    let best = ''
    let bestCount = 0
    let tie = false
    for (const [bot, text] of Object.entries(botTexts)) {
      const n = count(text)
      if (n > bestCount) {
        best = bot
        bestCount = n
        tie = false
      } else if (n === bestCount && n > 0) tie = true
    }
    return best && !tie ? best : null
  }
  for (const folder of folders) {
    // Written as a path (`画像/…`, `Claude公式HP`, 「呼吸療法」) counts first: a short folder name such as
    // 画像 is also an everyday word.
    const asPath = new RegExp(`[\`「]${esc(folder)}[\`」/\\\\]|${esc(folder)}[/\\\\]`, 'g')
    const bot =
      pick((t) => t.match(asPath)?.length ?? 0) ??
      ([...folder].length >= 4 ? pick((t) => t.split(folder).length - 1) : null)
    if (bot) out[folder] = bot
  }
  return out
}

/** The setting: one `フォルダ = Bot 名` per line; an empty Bot name means "nobody". */
export function parseFolderBots(setting: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const line of setting.split(/\r?\n/)) {
    const m = line.match(/^\s*(.+?)\s*[=＝]\s*(.*?)\s*$/)
    if (m && m[1]) out[m[1].replace(/[\\/]+$/, '')] = m[2]
  }
  return out
}

// ---------- note text ----------

export interface Frontmatter {
  created: string | null
  url: string | null
  tags: string[]
  title: string | null
}

/** The few frontmatter fields the panel shows; the rest of the YAML is ignored. */
export function splitFrontmatter(text: string): { fm: Frontmatter; body: string } {
  const fm: Frontmatter = { created: null, url: null, tags: [], title: null }
  const src = text.replace(/^﻿/, '').replace(/\r\n/g, '\n')
  const m = src.match(/^---\n([\s\S]*?)\n---\n?/)
  if (!m) return { fm, body: src }
  const unquote = (v: string) => v.trim().replace(/^["']|["']$/g, '')
  let list: string | null = null
  for (const line of m[1].split('\n')) {
    const item = line.match(/^\s+-\s+(.*)$/)
    if (item && list === 'tags') {
      fm.tags.push(unquote(item[1]))
      continue
    }
    const kv = line.match(/^([A-Za-z_]+):\s*(.*)$/)
    if (!kv) continue
    list = kv[2].trim() ? null : kv[1]
    const v = unquote(kv[2])
    if (kv[1] === 'created' && /^\d{4}-\d{2}-\d{2}/.test(v)) fm.created = v.slice(0, 10)
    else if (kv[1] === 'url' && /^https?:\/\//.test(v)) fm.url = v
    else if (kv[1] === 'title' && v) fm.title = v
    else if (kv[1] === 'tags' && v.startsWith('[')) fm.tags.push(...v.slice(1, -1).split(',').map(unquote).filter(Boolean))
  }
  return { fm, body: src.slice(m[0].length) }
}

/** Obsidian-only syntax → plain Markdown the panel can show (images in a vault cannot be shown). */
export function toPanelMarkdown(body: string): string {
  return body
    .replace(/!\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g, (_, f: string) => `🖼 ${f.split('/').pop()}`)
    .replace(/!\[([^\]]*)\]\((?!https?:)[^)]*\)/g, (_, alt: string) => `🖼 ${alt || '画像'}`)
    .replace(/\[\[([^\]|#]+)(?:#[^\]|]*)?\|([^\]]+)\]\]/g, '$2')
    .replace(/\[\[([^\]|#]+)(?:#[^\]]*)?\]\]/g, (_, f: string) => f.split('/').pop()!)
    .replace(/^>\s*\[!(\w+)\][-+]?\s*/gm, (_, kind: string) => `> **${kind}** `)
}

const localDate = (t: number) => {
  const d = new Date(t)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** New when the note says it was created on (or after) the day it last changed, else updated. */
export function noteKind(created: string | null, mtime: number, since: number): 'new' | 'updated' {
  if (created) return created >= localDate(mtime) || created >= localDate(since) ? 'new' : 'updated'
  return 'updated'
}

// ---------- reader ----------

export interface NotesReaderInput {
  days: number
  /** Setting: the vault folder; '' finds it from the bots' files. */
  vault: string
  /** Setting: `フォルダ = Bot` lines. */
  folderBots: string
  /** Bot name → the folder holding its bot.json and instruction files. */
  botFolders: Record<string, string>
  now?: number
}

const BOT_TEXT_FILES = ['bot.json', 'CLAUDE.md', 'AGENTS.md', 'SOUL.md', 'MEMORY.md']

export function notesReader(fs: NotesFs = nodeNotesFs) {
  const head = new Map<string, { mtime: number; created: string | null; title: string | null }>()

  const botTexts = (botFolders: Record<string, string>) => {
    const out: Record<string, string> = {}
    for (const [bot, dir] of Object.entries(botFolders)) {
      out[bot] = BOT_TEXT_FILES.map((f) => {
        try {
          return fs.readText(join(dir, f))
        } catch {
          return ''
        }
      }).join('\n')
    }
    return out
  }

  const resolveVault = (input: NotesReaderInput, texts: Record<string, string>): { vault: string | null; problem?: string } => {
    const setting = input.vault.trim()
    if (setting) {
      const p = /^~(?:$|[\\/])/.test(setting) ? join(homedir(), setting.slice(2)) : setting
      if (!isAbsolute(p)) return { vault: null, problem: 'Obsidian の保管庫には絶対パスを指定してください。' }
      if (!fs.stat(p)?.dir) return { vault: null, problem: `保管庫のフォルダが見つかりません（${p}）。` }
      return { vault: resolve(p) }
    }
    const found = findVault(Object.values(texts), fs)
    return found
      ? { vault: found }
      : { vault: null, problem: 'Bot の指示ファイルから Obsidian の保管庫が見つかりませんでした。設定「Bot ノートの保管庫」に場所を指定してください。' }
  }

  return {
    list(input: NotesReaderInput): Omit<NotesData, 'avatars' | 'avatarAliases'> {
      const now = input.now ?? Date.now()
      const days = input.days > 0 ? input.days : 7
      const since = now - days * 86_400_000
      const texts = botTexts(input.botFolders)
      const { vault, problem } = resolveVault(input, texts)
      const base = { days, fetchedAt: now, scanned: 0, truncated: false, folderBots: {} as Record<string, string> }
      if (!vault) return { ...base, vault: null, vaultName: '', problem, notes: [] }
      const vaultName = vault.split(/[\\/]/).filter(Boolean).pop() ?? vault
      let tops: string[]
      try {
        tops = fs.readdir(vault).filter((n) => !skipDir(n) && fs.stat(join(vault, n))?.dir)
      } catch (err) {
        return { ...base, vault, vaultName, problem: `保管庫を読めません：${err instanceof Error ? err.message : String(err)}`, notes: [] }
      }
      const folderBots = { ...guessFolderBots(tops, texts) }
      for (const [folder, bot] of Object.entries(parseFolderBots(input.folderBots))) {
        if (bot) folderBots[folder] = bot
        else delete folderBots[folder]
      }

      const notes: BotNote[] = []
      let scanned = 0
      let truncated = false
      const seen = new Set<string>()
      const walk = (dir: string, rel: string, depth: number) => {
        if (depth > MAX_DEPTH || truncated) return
        let names: string[]
        try {
          names = fs.readdir(dir)
        } catch {
          return
        }
        for (const name of names) {
          if (scanned >= MAX_FILES) {
            truncated = true
            return
          }
          const path = join(dir, name)
          const relPath = rel ? `${rel}/${name}` : name
          if (/\.md$/i.test(name)) {
            scanned++
            const st = fs.stat(path)
            if (!st || st.dir || st.mtime < since) continue
            seen.add(path)
            let h = head.get(path)
            if (!h || h.mtime !== st.mtime) {
              let text = ''
              try {
                text = fs.readText(path).slice(0, 4000)
              } catch {
                continue
              }
              const { fm } = splitFrontmatter(text)
              h = { mtime: st.mtime, created: fm.created, title: fm.title }
              head.set(path, h)
            }
            const folder = rel.split('/')[0] ?? ''
            notes.push({
              path: relPath,
              title: h.title || name.replace(/\.md$/i, ''),
              folder,
              bot: folderBots[folder] ?? null,
              kind: noteKind(h.created, st.mtime, since),
              index: isIndexName(name),
              mtime: st.mtime
            })
          } else if (!skipDir(name) && !name.includes('.')) {
            if (fs.stat(path)?.dir) walk(path, relPath, depth + 1)
          }
        }
      }
      walk(vault, '', 0)
      for (const k of [...head.keys()]) if (!seen.has(k)) head.delete(k)
      notes.sort((a, b) => b.mtime - a.mtime)
      return { ...base, vault, vaultName, notes, folderBots, scanned, truncated }
    },

    /** One note in full. `path` must stay inside the vault. */
    read(vault: string, path: string, folderBots: Record<string, string>): NoteDoc {
      const full = safeJoin(vault, path)
      if (!full || !/\.md$/i.test(full)) throw new Error('保管庫の外のファイルは開けません')
      const st = fs.stat(full)
      if (!st || st.dir) throw new Error('ノートが見つかりません（移動か削除された可能性があります）')
      const text = fs.readText(full)
      const { fm, body } = splitFrontmatter(text.length > MAX_NOTE_BYTES ? text.slice(0, MAX_NOTE_BYTES) : text)
      const rel = path.replace(/\\/g, '/')
      const folder = rel.includes('/') ? rel.split('/')[0] : ''
      return {
        path: rel,
        title: fm.title || rel.split('/').pop()!.replace(/\.md$/i, ''),
        bot: folderBots[folder] ?? null,
        folder,
        mtime: st.mtime,
        created: fm.created,
        url: fm.url,
        tags: fm.tags.slice(0, 20),
        markdown: toPanelMarkdown(body),
        truncated: text.length > MAX_NOTE_BYTES
      }
    }
  }
}

/** `vault` + a relative path, or null when the path would leave the vault. */
export function safeJoin(vault: string, rel: string): string | null {
  if (typeof rel !== 'string' || !rel || isAbsolute(rel) || /(^|[\\/])\.\.([\\/]|$)/.test(rel) || rel.includes('\0')) return null
  const root = resolve(vault)
  const full = resolve(root, rel)
  const norm = (p: string) => (process.platform === 'win32' ? p.toLowerCase() : p)
  return norm(full).startsWith(norm(root) + (root.endsWith('\\') || root.endsWith('/') ? '' : process.platform === 'win32' ? '\\' : '/')) ? full : null
}

/** `obsidian://open?vault=…&file=…` for a note path inside the vault. */
export function obsidianUrl(vaultName: string, path: string): string {
  return `obsidian://open?vault=${encodeURIComponent(vaultName)}&file=${encodeURIComponent(path.replace(/\.md$/i, ''))}`
}
