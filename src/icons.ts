// Which PNG in assets/ stands for a kind of exchange or for who sent it. The files are drawn by
// tools/make-icons.py (Orca's Image takes plugin PNGs, not SVG); keep the counts in sync with it.
import { AUTOMATION, OWNER, WORKER, type Kind } from './model'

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

export function actorIcon(name: string): string {
  const role = actorRole(name)
  if (role !== 'bot') return `assets/actors/${role}.png`
  const initial = botInitial(name)
  return `assets/actors/bot-${botColor(name)}${initial ? `-${initial}` : ''}.png`
}

