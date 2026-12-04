// 会議タイムライン: kawa's "video Topic meetings", one JSON file per meeting in
// ~/.orca/bots/kawa/meetings/ (the format is that folder's README.md). Pure functions only:
// parse a file leniently, group the entries by round, filter by agenda topic.
import { OWNER, plain, type BotAvatar, type SourceStatus } from './model'

export type MeetingStatus = 'running' | 'waiting-owner' | 'decided' | 'dropped' | 'unknown'

export const STATUS_LABEL: Record<MeetingStatus, string> = {
  running: '進行中',
  'waiting-owner': 'オーナーの判断待ち',
  decided: '決定',
  dropped: '見送り',
  unknown: '状態不明'
}

export const ROUNDS = ['議題提示', '1回目 意見', '2回目 相互レビュー', 'まとめ', 'オーナー判断'] as const
export const OTHER_ROUND = 'その他'
export const STANCES = ['賛成', '反対', '補足', '質問', '結論'] as const
export const FIELDS = ['AI', 'VA', '呼吸器', '心電図'] as const

export interface Participant {
  bot: string
  role: string
}

export interface AgendaTopic {
  id: string
  field: string
  title: string
  why: string
  sources: string[]
}

export interface MeetingEntry {
  /** The entry's index in the file's `entries` (what `replyTo` points at). */
  index: number
  at: number
  round: string
  speaker: string
  replyTo?: number
  topic?: string
  stance?: string
  text: string
  messageId?: string
}

export interface Decision {
  chosen: string[]
  rejected: { id: string; reason: string }[]
  outline: string
  disagreements: string[]
  ownerDecision?: string
}

export interface Meeting {
  file: string
  id: string
  title: string
  status: MeetingStatus
  startedAt: number
  updatedAt: number
  chair: string
  participants: Participant[]
  agenda: AgendaTopic[]
  entries: MeetingEntry[]
  decision: Decision | null
  /** Entries left out because they were not readable (not an object, no text). */
  skipped: number
}

export interface BrokenMeeting {
  file: string
  reason: string
  mtime: number
}

/** One row of the meeting list. */
export interface MeetingSummary {
  file: string
  id: string
  title: string
  status: MeetingStatus
  startedAt: number
  updatedAt: number
  participants: Participant[]
  entryCount: number
}

export interface MeetingsData {
  meetings: MeetingSummary[]
  broken: BrokenMeeting[]
  /** The meeting the panel asked for, in full; null when none was asked for or it is gone. */
  selected: Meeting | null
  avatars?: Record<string, BotAvatar>
  folder: string
  sources: SourceStatus[]
  fetchedAt: number
}

const str = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '')
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null)

function time(v: unknown): number {
  if (typeof v !== 'string' || !v.trim()) return 0
  const t = Date.parse(v)
  return Number.isFinite(t) ? t : 0
}

/** `owner` in the file is the owner; everyone else keeps their bot name. */
export function speakerName(name: string): string {
  const n = name.trim()
  if (!n) return '—'
  return /^(owner|オーナー)$/i.test(n) ? OWNER : n
}

function status(v: unknown): MeetingStatus {
  const s = str(v).trim()
  return s === 'running' || s === 'waiting-owner' || s === 'decided' || s === 'dropped' ? s : 'unknown'
}

/** The date in a `YYYY-MM-DD-<slug>.json` name, as local midnight; 0 when it has none. */
export function fileDate(file: string): number {
  const m = file.match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (!m) return 0
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  return Number.isFinite(d.getTime()) ? d.getTime() : 0
}

function replyIndex(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isInteger(v) && v >= 0) return v
  if (typeof v === 'string' && /^\s*\d+\s*$/.test(v)) return Number(v.trim())
  return undefined
}

/**
 * One meeting file → a meeting, or the reason it cannot be shown. Lenient on purpose: kawa
 * writes the file while the meeting runs, so missing optional parts are fine and an unreadable
 * entry is skipped (and counted) instead of losing the whole meeting.
 */
export function parseMeeting(file: string, text: string, mtime = 0): Meeting | BrokenMeeting {
  let v: unknown
  const body = text.replace(/^﻿/, '')
  if (!body.trim()) return { file, reason: '空のファイルです（書き込み途中かもしれません）', mtime }
  try {
    v = JSON.parse(body)
  } catch (err) {
    return { file, reason: `JSON として読めません（書き込み途中かもしれません）：${err instanceof Error ? err.message : String(err)}`, mtime }
  }
  const o = obj(v)
  if (!o) return { file, reason: '会議の記録（JSON のオブジェクト）ではありません', mtime }
  const id = str(o.id).trim()
  const title = str(o.title).trim()
  if (!id && !title) return { file, reason: 'id も title もありません', mtime }
  if (o.entries !== undefined && !Array.isArray(o.entries)) return { file, reason: 'entries が配列ではありません', mtime }

  const participants: Participant[] = []
  for (const p of Array.isArray(o.participants) ? o.participants : []) {
    const po = obj(p)
    const bot = po ? str(po.bot).trim() : str(p).trim()
    if (bot) participants.push({ bot: speakerName(bot), role: po ? str(po.role).trim() : '' })
  }
  const chair = speakerName(str(o.chair) || participants.find((p) => p.role === '議長')?.bot || '')
  if (chair !== '—' && !participants.some((p) => p.bot === chair)) participants.unshift({ bot: chair, role: '議長' })

  const agenda: AgendaTopic[] = []
  for (const [i, a] of (Array.isArray(o.agenda) ? o.agenda : []).entries()) {
    const ao = obj(a)
    if (!ao) continue
    agenda.push({
      id: str(ao.id).trim() || `t${i + 1}`,
      field: str(ao.field).trim(),
      title: str(ao.title).trim() || '（題名なし）',
      why: str(ao.why).trim(),
      sources: (Array.isArray(ao.sources) ? ao.sources : [ao.sources]).map((s) => str(s).trim()).filter(Boolean)
    })
  }

  const entries: MeetingEntry[] = []
  let skipped = 0
  for (const [index, e] of ((o.entries as unknown[] | undefined) ?? []).entries()) {
    const eo = obj(e)
    const text = eo ? str(eo.text) : ''
    if (!eo || !text.trim()) {
      skipped++
      continue
    }
    const entry: MeetingEntry = {
      index,
      at: time(eo.at),
      round: str(eo.round).trim() || OTHER_ROUND,
      speaker: speakerName(str(eo.speaker)),
      text
    }
    const reply = replyIndex(eo.replyTo)
    if (reply !== undefined && reply !== index) entry.replyTo = reply
    const topic = str(eo.topic).trim()
    if (topic) entry.topic = topic
    const stance = str(eo.stance).trim()
    if (stance) entry.stance = stance
    const messageId = str(eo.messageId).trim()
    if (messageId) entry.messageId = messageId
    entries.push(entry)
  }
  // Time order; entries without a time keep their place after the one before them.
  let last = 0
  const keyed = entries.map((e) => ({ e, k: (last = e.at || last) }))
  keyed.sort((a, b) => a.k - b.k || a.e.index - b.e.index)

  let decision: Decision | null = null
  const d = obj(o.decision)
  if (d) {
    const list = (v: unknown) => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]).map((x) => str(x).trim()).filter(Boolean)
    decision = {
      chosen: list(d.chosen),
      rejected: (Array.isArray(d.rejected) ? d.rejected : [])
        .map((r) => {
          const ro = obj(r)
          return ro ? { id: str(ro.id).trim(), reason: str(ro.reason).trim() } : { id: str(r).trim(), reason: '' }
        })
        .filter((r) => r.id || r.reason),
      outline: str(d.outline),
      disagreements: list(d.disagreements)
    }
    const owner = str(d.ownerDecision).trim()
    if (owner) decision.ownerDecision = owner
    if (!decision.chosen.length && !decision.rejected.length && !decision.outline.trim() && !decision.disagreements.length && !owner) decision = null
  }

  const startedAt = time(o.startedAt) || keyed[0]?.e.at || fileDate(file) || mtime
  return {
    file,
    id: id || file.replace(/\.json$/i, ''),
    title: title || id,
    status: status(o.status),
    startedAt,
    updatedAt: time(o.updatedAt) || keyed.at(-1)?.e.at || mtime || startedAt,
    chair,
    participants,
    agenda,
    entries: keyed.map((x) => x.e),
    decision,
    skipped
  }
}

export function isBroken(m: Meeting | BrokenMeeting): m is BrokenMeeting {
  return 'reason' in m
}

export function summarize(m: Meeting): MeetingSummary {
  return {
    file: m.file,
    id: m.id,
    title: m.title,
    status: m.status,
    startedAt: m.startedAt,
    updatedAt: m.updatedAt,
    participants: m.participants,
    entryCount: m.entries.length
  }
}

/** Newest first: by start, then last update, then file name. */
export function sortMeetings<T extends { startedAt: number; updatedAt: number; file: string }>(list: readonly T[]): T[] {
  return [...list].sort((a, b) => b.startedAt - a.startedAt || b.updatedAt - a.updatedAt || b.file.localeCompare(a.file))
}

export interface RoundGroup {
  round: string
  entries: MeetingEntry[]
}

/** The rounds in meeting order (議題提示 → … → オーナー判断), unknown rounds last; empty ones dropped. */
export function groupByRound(entries: readonly MeetingEntry[]): RoundGroup[] {
  const order: string[] = [...ROUNDS]
  const groups = new Map<string, MeetingEntry[]>()
  for (const e of entries) {
    const r = normalizeRound(e.round)
    if (!order.includes(r)) order.push(r)
    groups.set(r, [...(groups.get(r) ?? []), e])
  }
  return order.filter((r) => groups.has(r)).map((round) => ({ round, entries: groups.get(round)! }))
}

/** Tolerates spacing differences ("1回目意見", "2 回目 相互レビュー"). */
export function normalizeRound(round: string): string {
  const squash = (s: string) => s.replace(/\s+/g, '')
  return ROUNDS.find((r) => squash(r) === squash(round)) ?? (round.trim() || OTHER_ROUND)
}

export const ALL_TOPICS = 'all'

export function filterByTopic(entries: readonly MeetingEntry[], topic: string): MeetingEntry[] {
  return topic === ALL_TOPICS ? [...entries] : entries.filter((e) => e.topic === topic)
}

/** Where a source points: a URL as is, a PMID to PubMed, a DOI to doi.org; else null (plain text). */
export function sourceHref(source: string): string | null {
  const s = source.trim()
  if (/^https?:\/\/\S+$/i.test(s)) return s
  const pmid = s.match(/^(?:PMID[:：]?\s*)?(\d{5,9})$/i)
  if (pmid) return `https://pubmed.ncbi.nlm.nih.gov/${pmid[1]}/`
  const doi = s.match(/^(?:doi[:：]?\s*)?(10\.\d{4,9}\/\S+)$/i)
  if (doi) return `https://doi.org/${doi[1]}`
  return null
}

/** Bot names in a meeting: participants first, then anyone else who spoke. */
export function speakers(m: Meeting): string[] {
  const out = m.participants.map((p) => p.bot)
  for (const e of m.entries) if (!out.includes(e.speaker)) out.push(e.speaker)
  return out
}

export function meetingDateLabel(ms: number): string {
  if (!ms) return '日付なし'
  const d = new Date(ms)
  const w = '日月火水木金土'[d.getDay()]
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}（${w}） ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

export function clockLabel(ms: number, meetingStart: number): string {
  if (!ms) return '--:--'
  const d = new Date(ms)
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  const s = new Date(meetingStart)
  return meetingStart && d.toDateString() === s.toDateString() ? hm : `${d.getMonth() + 1}/${d.getDate()} ${hm}`
}

export interface MeetingsRead {
  /** Newest first. */
  meetings: Meeting[]
  broken: BrokenMeeting[]
  source: SourceStatus
}

export type MeetingsReader = () => MeetingsRead

export const MEETINGS_SOURCE_LABEL = '会議の記録（kawa/meetings）'

/** File name → text, already in memory: what the folder reader does, minus the disk. */
export function readMeetingTexts(files: Record<string, string>, mtime = 0): MeetingsRead {
  const meetings: Meeting[] = []
  const broken: BrokenMeeting[] = []
  for (const name of Object.keys(files).filter((n) => /\.json$/i.test(n)).sort()) {
    const r = parseMeeting(name, files[name], mtime)
    if (isBroken(r)) broken.push(r)
    else meetings.push(r)
  }
  return { meetings: sortMeetings(meetings), broken, source: meetingsSource(meetings.length, broken.length) }
}

export function meetingsSource(count: number, broken: number): SourceStatus {
  return broken
    ? { id: 'meetings', label: MEETINGS_SOURCE_LABEL, ok: false, count, error: `読み込めない記録 ${broken} 件` }
    : { id: 'meetings', label: MEETINGS_SOURCE_LABEL, ok: true, count }
}

const CUT = '\n…（長いので以下省略）'

/** Keeps one meeting under the bridge limit by shortening the longest texts. */
export function fitMeeting(m: Meeting, maxBytes = 900_000): Meeting {
  let out = m
  for (const limit of [4000, 1500, 500, 200]) {
    if (JSON.stringify(out).length <= maxBytes) return out
    out = {
      ...out,
      entries: out.entries.map((e) => (e.text.length > limit ? { ...e, text: e.text.slice(0, limit) + CUT } : e)),
      decision:
        out.decision && out.decision.outline.length > limit * 4
          ? { ...out.decision, outline: out.decision.outline.slice(0, limit * 4) + CUT }
          : out.decision
    }
  }
  return out
}

export function loadMeetings(read: MeetingsReader, folder: string, selected: string | null | undefined, avatars?: () => { avatars: Record<string, BotAvatar>; source: SourceStatus }): MeetingsData {
  const sources: MeetingsData['sources'] = []
  let list: ReturnType<MeetingsReader>
  try {
    list = read()
  } catch (err) {
    list = {
      meetings: [],
      broken: [],
      source: { id: 'meetings', label: MEETINGS_SOURCE_LABEL, ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }
  sources.push(list.source)
  let pictures: MeetingsData['avatars'] = {}
  if (avatars) {
    try {
      const a = avatars()
      pictures = a.avatars
      sources.push(a.source)
    } catch (err) {
      sources.push({ id: 'avatars', label: 'Bot のアバター（bot.json）', ok: false, error: err instanceof Error ? err.message : String(err) })
    }
  }
  const chosen = selected ? list.meetings.find((m) => m.file === selected) ?? null : null
  return plain({
    meetings: list.meetings.map(summarize),
    broken: list.broken,
    selected: chosen ? fitMeeting(chosen) : null,
    avatars: pictures,
    folder,
    sources,
    fetchedAt: Date.now()
  })
}

