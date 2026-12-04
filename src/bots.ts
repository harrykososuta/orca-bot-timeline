// Bots 一覧: pure data types and transformations for joining `orca bot list`, bot.json folders,
// and `workspace.list` statuses, plus sorting, searching, chat parsing and cache validation.
import type { BotAvatar, SourceStatus } from './model'

export type BotStatus = 'working' | 'permission' | 'done' | 'active' | 'inactive'
export type BotsViewMode = 'list' | 'grid'
export type BotsSortMode = 'default' | 'recent'

export interface RawBotListItem {
  id?: string
  name?: string
  agent?: string
  paused?: boolean
  specialty?: string
  linked?: string[]
  chats?: { count?: number; home?: boolean }
}

export interface RawWorkspaceStatus {
  state: BotStatus
  unread: boolean
  terminalCount: number
  lastActivityAt: number | null
}

export interface RawWorkspace {
  id: string
  kind: 'worktree' | 'folder'
  name: string
  path: string
  branch?: string | null
  hostId?: string | null
  status?: RawWorkspaceStatus
}

export interface RawBotChat {
  id?: string
  title?: string
  home?: boolean
  closed?: boolean
  lastActivityAt?: number | null
  lastAsked?: string | null
  lastSaid?: string | null
}

export interface BotEntry {
  id: string
  name: string
  agent: string
  paused: boolean
  specialty: string
  linked: string[]
  chatCount: number
  hasHomeChat: boolean
  workspaceId: string | null
  status: BotStatus | null
  unread: boolean
  lastActivityAt: number | null
  terminalCount: number
}

export interface BotsData {
  bots: BotEntry[]
  avatars?: Record<string, BotAvatar>
  avatarAliases?: Record<string, string>
  sources: SourceStatus[]
  fetchedAt: number
}

export interface BotChat {
  id: string
  title: string
  home: boolean
  lastActivityAt: number | null
  lastAsked: string
  lastSaid: string
}

export interface BotChatsData {
  bot: string
  chats: BotChat[]
  fetchedAt: number
}

export interface BotOpenResult {
  opened: boolean
  via: 'workspace' | 'chat'
  error?: string
}

export interface BotsCache {
  version: 1
  bots: RawBotListItem[]
  botsAt: number
  botsMs?: number
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '')

/** Normalizes a filesystem path across Windows/POSIX separators, trailing slashes and letter case. */
export function normalizePath(p: string | null | undefined): string {
  if (!p) return ''
  return p.trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

function folderForBot(name: string, folders?: Record<string, string>): string | null {
  if (!folders) return null
  if (Object.prototype.hasOwnProperty.call(folders, name)) return folders[name]
  const lower = name.trim().toLowerCase()
  for (const [k, v] of Object.entries(folders)) {
    if (k.trim().toLowerCase() === lower) return v
  }
  return null
}

/**
 * Matches a bot to its workspace row from `workspace.list`:
 * 1. Exact normalized folder path match (preferring `kind === 'folder'`).
 * 2. Fallback: case-insensitive `workspace.name` match (preferring `kind === 'folder'`).
 */
export function matchWorkspace(
  botName: string,
  folders: Record<string, string> | undefined,
  workspaces: readonly RawWorkspace[]
): RawWorkspace | null {
  if (!workspaces.length) return null
  const folderWorkspaces = workspaces.filter((w) => w.kind === 'folder')
  const ordered = [...folderWorkspaces, ...workspaces.filter((w) => w.kind !== 'folder')]

  const botFolder = normalizePath(folderForBot(botName, folders))
  if (botFolder) {
    const byPath = ordered.find((w) => normalizePath(w.path) === botFolder)
    if (byPath) return byPath
  }

  const lower = botName.trim().toLowerCase()
  if (!lower) return null
  return ordered.find((w) => w.name.trim().toLowerCase() === lower) ?? null
}

/** Extracts `RawBotListItem[]` from `orca bot list --json`'s `result`. */
export function parseRawBots(result: unknown): RawBotListItem[] {
  if (!result || typeof result !== 'object') return []
  const list = (result as Record<string, unknown>).bots
  return Array.isArray(list) ? (list as RawBotListItem[]) : []
}

/** Merges `orca bot list` rows with `workspace.list` statuses and bot folder paths. */
export function buildBotsList(
  rawBots: readonly RawBotListItem[],
  workspaces: readonly RawWorkspace[],
  folders?: Record<string, string>
): BotEntry[] {
  const out: BotEntry[] = []
  for (const b of rawBots) {
    const name = str(b.name).trim()
    if (!name) continue
    const ws = matchWorkspace(name, folders, workspaces)
    const st = ws?.status
    out.push({
      id: str(b.id).trim(),
      name,
      agent: str(b.agent).trim(),
      paused: !!b.paused,
      specialty: str(b.specialty).trim(),
      linked: Array.isArray(b.linked) ? b.linked.filter((x): x is string => typeof x === 'string' && !!x.trim()) : [],
      chatCount: typeof b.chats?.count === 'number' && Number.isFinite(b.chats.count) ? Math.max(0, Math.floor(b.chats.count)) : 0,
      hasHomeChat: !!b.chats?.home,
      workspaceId: ws?.id ?? null,
      status: st?.state ?? null,
      unread: !!st?.unread,
      lastActivityAt: typeof st?.lastActivityAt === 'number' && Number.isFinite(st.lastActivityAt) ? st.lastActivityAt : null,
      terminalCount: typeof st?.terminalCount === 'number' && Number.isFinite(st.terminalCount) ? st.terminalCount : 0
    })
  }
  return out
}

/** Parses `orca bot chats --bot <name> --json`'s `result` into open chats (home first, then newest). */
export function parseBotChats(result: unknown): BotChat[] {
  if (!result || typeof result !== 'object') return []
  const raw = (result as Record<string, unknown>).chats
  if (!Array.isArray(raw)) return []
  const chats: BotChat[] = []
  for (const item of raw as RawBotChat[]) {
    if (!item || typeof item !== 'object') continue
    if (item.closed) continue
    const id = str(item.id).trim()
    if (!id) continue
    const home = !!item.home
    const title = str(item.title).trim() || (home ? 'Home' : '(無題)')
    const lastActivityAt =
      typeof item.lastActivityAt === 'number' && Number.isFinite(item.lastActivityAt) ? item.lastActivityAt : null
    chats.push({
      id,
      title,
      home,
      lastActivityAt,
      lastAsked: str(item.lastAsked).trim(),
      lastSaid: str(item.lastSaid).trim()
    })
  }
  chats.sort((a, b) => {
    if (a.home !== b.home) return a.home ? -1 : 1
    return (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0)
  })
  return chats
}

/** Picks the best chat to open as a fallback: Home chat first, otherwise the newest open chat. */
export function pickFallbackChat(chats: readonly BotChat[]): BotChat | null {
  if (!chats.length) return null
  const home = chats.find((c) => c.home)
  if (home) return home
  let best = chats[0]
  for (const c of chats) {
    if ((c.lastActivityAt ?? 0) > (best.lastActivityAt ?? 0)) best = c
  }
  return best
}

const AGENT_LABELS: Record<string, string> = {
  claude: 'Claude',
  codex: 'Codex',
  antigravity: 'Antigravity'
}

export function agentLabel(agent: string): string {
  const key = agent.trim().toLowerCase()
  if (!key) return ''
  return AGENT_LABELS[key] ?? agent.trim()
}

/** Strips basic Markdown formatting and flattens to a single short summary line. */
export function summarizeSpecialty(text: string, max = 90): string {
  const flat = text
    .replace(/\r\n/g, '\n')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[`*_~]/g, '')
    .replace(/^#+\s*/gm, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!flat) return ''
  return flat.length > max ? flat.slice(0, max - 1) + '…' : flat
}

/** Short preview line for a chat row (prefers lastSaid, then lastAsked). */
export function summarizeChatSnippet(chat: Pick<BotChat, 'lastSaid' | 'lastAsked'>, max = 70): string {
  const raw = chat.lastSaid || chat.lastAsked
  return raw ? summarizeSpecialty(raw, max) : ''
}

/** Sorts bots: `'default'` keeps Orca's order, `'recent'` sorts by lastActivityAt descending. */
export function sortBots(bots: readonly BotEntry[], mode: BotsSortMode): BotEntry[] {
  if (mode === 'default') return [...bots]
  return bots
    .map((bot, index) => ({ bot, index }))
    .sort((a, b) => (b.bot.lastActivityAt ?? 0) - (a.bot.lastActivityAt ?? 0) || a.index - b.index)
    .map((x) => x.bot)
}

/** Filters bots by space-separated case-insensitive terms across name, specialty, agent and linked tags. */
export function filterBots(bots: readonly BotEntry[], query: string): BotEntry[] {
  const q = query.trim().toLowerCase()
  if (!q) return [...bots]
  const terms = q.split(/\s+/)
  return bots.filter((b) => {
    const hay = `${b.name} ${b.specialty} ${b.agent} ${agentLabel(b.agent)} ${b.linked.join(' ')}`.toLowerCase()
    return terms.every((term) => hay.includes(term))
  })
}

export function botsSummaryCounts(bots: readonly BotEntry[]): {
  total: number
  working: number
  permission: number
  unread: number
} {
  let working = 0
  let permission = 0
  let unread = 0
  for (const b of bots) {
    if (b.status === 'working') working++
    if (b.status === 'permission') permission++
    if (b.unread) unread++
  }
  return { total: bots.length, working, permission, unread }
}

export function parseBotsCache(text: string | null | undefined): BotsCache | null {
  if (!text) return null
  try {
    const v = JSON.parse(text) as Partial<BotsCache>
    if (!v || v.version !== 1 || !Array.isArray(v.bots)) return null
    return {
      version: 1,
      bots: v.bots,
      botsAt: typeof v.botsAt === 'number' && Number.isFinite(v.botsAt) ? v.botsAt : 0,
      botsMs: typeof v.botsMs === 'number' && Number.isFinite(v.botsMs) ? v.botsMs : undefined
    }
  } catch {
    return null
  }
}
