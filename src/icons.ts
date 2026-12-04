// Which PNG in assets/ stands for a kind of exchange or for who sent it. The files are drawn by
// tools/make-icons.py (Orca's Image takes plugin PNGs, not SVG); keep the counts in sync with it.
// A bot with an Orca mascot shows that mascot instead (assets/mascots/, tools/extract-mascots.mjs).
import { AVATAR_COLORS, DEFAULT_AVATAR_COLOR, MASCOT_IDS } from './mascots'
import { AUTOMATION, OWNER, WORKER, type BotAvatar, type Kind } from './model'

export const BOT_COLOR_COUNT = 8
const BOT_CHARS = /^[a-z0-9]$/

export function kindIcon(kind: Kind): string {
  return `assets/kinds/${kind}.png`
}

export type ActorRole = 'owner' | 'worker' | 'automation' | 'unknown' | 'bot'

export function actorRole(name: string): ActorRole {
  if (name === OWNER) return 'owner'
  if (name === WORKER) return 'worker'
  if (name === AUTOMATION) return 'automation'
  if (!name.trim() || name === '—') return 'unknown'
  return 'bot'
}

/** The same bot name always gets the same colour. */
export function botColor(name: string): number {
  let h = 0
  for (const ch of name) h = (h * 31 + (ch.codePointAt(0) ?? 0)) >>> 0
  return h % BOT_COLOR_COUNT
}

/** First letter or digit of the name, lower-cased; '' when it has none we drew (e.g. Japanese). */
export function botInitial(name: string): string {
  const m = name.normalize('NFKC').match(/[A-Za-z0-9]/)
  const ch = m ? m[0].toLowerCase() : ''
  return BOT_CHARS.test(ch) ? ch : ''
}

/** The palette colour Orca would show for `color`: itself, else the nearest one, else the default. */
export function avatarColor(color: string | undefined): string {
  const c = color?.toLowerCase()
  if (!c || !/^#[0-9a-f]{6}$/.test(c)) return DEFAULT_AVATAR_COLOR
  if (AVATAR_COLORS.includes(c)) return c
  const rgb = (h: string) => [1, 3, 5].map((i) => Number.parseInt(h.slice(i, i + 2), 16))
  const [r, g, b] = rgb(c)
  let best = DEFAULT_AVATAR_COLOR
  let bestD = Infinity
  for (const p of AVATAR_COLORS) {
    const [pr, pg, pb] = rgb(p)
    const d = (pr - r) ** 2 + (pg - g) ** 2 + (pb - b) ** 2
    if (d < bestD) [best, bestD] = [p, d]
  }
  return best
}

/** The bot's Orca mascot on its background (drawn by tools/extract-mascots.mjs), or null when
 * the bot has no mascot we have a picture for. */
export function mascotIcon(avatar: BotAvatar | undefined): string | null {
  const id = avatar?.mascot
  if (!id || !MASCOT_IDS.includes(id)) return null
  return `assets/mascots/${id}-${avatarColor(avatar.color).slice(1)}.png`
}

const own = (o: object, key: string) => Object.prototype.hasOwnProperty.call(o, key)

/**
 * The bot.json name `name` stands for: the name itself, the same name in other letter case, or a
 * folder name / bot id the bot is known by (`aliases`, lower-cased keys). Null when no bot matches.
 */
export function resolveBotName(name: string, avatars?: Record<string, BotAvatar>, aliases?: Record<string, string>): string | null {
  if (!avatars) return null
  const n = name.trim()
  if (!n) return null
  if (own(avatars, n)) return n
  const lower = n.toLowerCase()
  const sameName = Object.keys(avatars).find((k) => k.toLowerCase() === lower)
  if (sameName) return sameName
  if (aliases) {
    for (const key of [lower, lower.replace(/^bot:/, '')]) {
      if (own(aliases, key) && own(avatars, aliases[key])) return aliases[key]
    }
  }
  return null
}

export function actorIcon(name: string, avatars?: Record<string, BotAvatar>, aliases?: Record<string, string>): string {
  const role = actorRole(name)
  if (role !== 'bot') return `assets/actors/${role}.png`
  const bot = resolveBotName(name, avatars, aliases)
  const mascot = bot && avatars ? mascotIcon(avatars[bot]) : null
  if (mascot) return mascot
  const initial = botInitial(name)
  return `assets/actors/bot-${botColor(name)}${initial ? `-${initial}` : ''}.png`
}

