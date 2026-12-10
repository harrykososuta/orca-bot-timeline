// 会議タイムライン: one JSON file per meeting. Pure functions only:
// parse a file leniently, group the entries by round, filter by agenda topic.
import { resolveBotName } from './icons'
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
  /**
   * The research notes behind the message (sources, numbers), shown folded. From the entry's
   * `detail` field, or from a reply written as "## 発言 … ## メモ …" (then `text` is the 発言 part).
   */
  detail?: string
}

export interface Decision {
  /** The video's working title (optional in the file). */
  title?: string
  /** Agenda ids, or a sentence that may name agenda ids ("t1 と t4 を 1 本にまとめる"). */
  chosen: string[]
  rejected: { id: string; reason: string }[]
  /** The outline when the file gives it as one Markdown text. */
  outline: string
  /** The outline when the file gives it as a list, one slide or part per item. */
  steps: string[]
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
  chatId?: string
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
  chair: string
  chatId?: string
  participants: Participant[]
  entryCount: number
}

export interface MeetingsData {
  meetings: MeetingSummary[]
  broken: BrokenMeeting[]
  /** The meeting the panel asked for, in full, if it is still visible. */
  selected: Meeting | null
  selectedHidden: boolean
  botOptions: string[]
  visibleBots: string[] | null
  avatars?: Record<string, BotAvatar>
  /** Folder names and ids (lower-cased) → bot.json name, so a renamed bot keeps its mascot. */
  avatarAliases?: Record<string, string>
  folders: string[]
  folderError?: string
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
 * One meeting file → a meeting, or the reason it cannot be shown. Bots can write the file
 * while the meeting runs, so missing optional parts are fine and an unreadable
 * entry is skipped (and counted) instead of losing the whole meeting.
 */
export function parseMeeting(file: string, text: string, mtime = 0, defaultChair = ''): Meeting | BrokenMeeting {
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
  const namedChair = speakerName(str(o.chair))
  if (namedChair !== '—' && !participants.some((p) => p.bot.toLowerCase() === namedChair.toLowerCase())) {
    participants.unshift({ bot: namedChair, role: '議長' })
  }
  const chair = namedChair !== '—' ? namedChair : speakerName(participants.find((p) => p.role === '議長')?.bot || defaultChair)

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
    const said = splitSpeech(text)
    const detail = (str(eo.detail) || str(eo.memo)).trim()
    if (detail) entry.detail = detail
    else if (said.memo) entry.detail = said.memo
    if (said.say !== text) entry.text = said.say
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
    const outlineList = Array.isArray(d.outline)
    decision = {
      chosen: list(d.chosen),
      rejected: (Array.isArray(d.rejected) ? d.rejected : [])
        .map((r) => {
          const ro = obj(r)
          return ro ? { id: str(ro.id).trim(), reason: str(ro.reason).trim() } : { id: str(r).trim(), reason: '' }
        })
        .filter((r) => r.id || r.reason),
      outline: outlineList ? '' : str(d.outline),
      steps: outlineList ? list(d.outline) : [],
      disagreements: list(d.disagreements)
    }
    const owner = str(d.ownerDecision).trim()
    if (owner) decision.ownerDecision = owner
    const title = str(d.title).trim()
    if (title) decision.title = title
    if (!title && !decision.chosen.length && !decision.rejected.length && !decision.outline.trim() && !decision.steps.length && !decision.disagreements.length && !owner) decision = null
  }

  const startedAt = time(o.startedAt) || keyed[0]?.e.at || fileDate(file) || mtime
  const chatId = (str(o.chatId) || str(o.chairChatId)).trim() || undefined
  return {
    file,
    id: id || file.replace(/\.json$/i, ''),
    title: title || id,
    status: status(o.status),
    startedAt,
    updatedAt: time(o.updatedAt) || keyed.at(-1)?.e.at || mtime || startedAt,
    chair,
    ...(chatId ? { chatId } : {}),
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
    chair: m.chair,
    ...(m.chatId ? { chatId: m.chatId } : {}),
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

/**
 * Tolerates spacing and wording differences: "1回目意見", "2 回目 相互レビュー" and "2回目 反論" are
 * the same rounds as in the README.
 */
export function normalizeRound(round: string): string {
  const squash = (s: string) => s.replace(/\s+/g, '')
  const r = squash(round)
  const exact = ROUNDS.find((x) => squash(x) === r)
  if (exact) return exact
  if (/^(1|１|一)回目/.test(r)) return ROUNDS[1]
  if (/^(2|２|二)回目/.test(r)) return ROUNDS[2]
  if (/^(まとめ|結論)/.test(r)) return ROUNDS[3]
  if (/^(オーナー|owner)/i.test(r)) return ROUNDS[4]
  if (/^議題/.test(r)) return ROUNDS[0]
  return round.trim() || OTHER_ROUND
}

const ROUND_WORDS: Record<string, string> = {
  議題提示: '議題提示',
  '1回目 意見': '1回目の意見',
  '2回目 相互レビュー': '2回目の反論',
  まとめ: 'まとめ',
  オーナー判断: 'オーナーの判断'
}

/** A round in plain words: 議題提示, 1回目の意見, 2回目の反論, まとめ, オーナーの判断. */
export function roundLabel(round: string): string {
  const r = normalizeRound(round)
  return ROUND_WORDS[r] ?? r
}

/** kawa's conclusion: the last entry of the まとめ round; null before there is one. */
export function conclusion(m: Pick<Meeting, 'entries'>): MeetingEntry | null {
  for (let i = m.entries.length - 1; i >= 0; i--) if (normalizeRound(m.entries[i].round) === 'まとめ') return m.entries[i]
  return null
}

/** A topic's title short enough to sit in a sentence: up to the first bracket or colon. */
export function shortTitle(title: string, max = 40): string {
  const t = title.trim()
  let cut = t.length
  for (const sep of ['（', '(', '：', ':', ' ── ', '——']) {
    const i = t.indexOf(sep)
    if (i >= 8 && i < cut) cut = i
  }
  const s = t.slice(0, cut).trim()
  return s.length > max ? s.slice(0, max - 1) + '…' : s
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Replaces agenda ids written in a text ("t1 と t4", "t1→t4", "t1【心電図】") so the owner never
 * has to look an id up. Ids inside URLs and words stay.
 * - `title`: the topic's short title in 「」 (for the decision headline and lists).
 * - `field`: a short name 「心電図案」 from the topic's field when no other topic shares it, so the
 *   bots' messages stay readable; a field written right after the id ("t1【心電図】") is dropped.
 */
export function resolveTopicIds(text: string, agenda: readonly Pick<AgendaTopic, 'id' | 'title' | 'field'>[], style: 'title' | 'field' = 'title'): string {
  const ids = agenda.map((a) => a.id).filter(Boolean)
  if (!ids.length || !text) return text
  const fieldCount = new Map<string, number>()
  for (const a of agenda) if (a.field) fieldCount.set(a.field, (fieldCount.get(a.field) ?? 0) + 1)
  const byId = new Map(agenda.map((a) => [a.id.toLowerCase(), a]))
  const pattern = [...ids].sort((a, b) => b.length - a.length).map(escapeRe).join('|')
  const re = new RegExp(`(?<![A-Za-z0-9_/.#=?&%~-])(${pattern})(?![A-Za-z0-9_])`, 'gi')
  const MARK = '\u0001'
  return (
    text
      .replace(re, (whole, id: string) => {
        const a = byId.get(id.toLowerCase())
        if (!a) return whole
        const byField = style === 'field' && a.field && fieldCount.get(a.field) === 1
        if (!byField) return `${MARK}「${shortTitle(a.title)}」${MARK}`
        return `${MARK}「${a.field}案」${MARK}`
      })
      // "「心電図案」【心電図】", "「VA案」 VA**" say the field twice: keep one.
      .replace(/「([^「」\u0001]+)案」\u0001\s*(?:【\1】|（\1）|\(\1\)|\1(?=\*\*|[：:\s）)]|$))/g, '「$1案」\u0001')
      // "t1 と t4" reads "「A」と「B」": the 「」 already set the name apart from Japanese
      // around it. A space next to ASCII (a Markdown "- t1") stays.
      .replace(new RegExp(`([^\x00-\x7F]) ${MARK}`, 'g'), '$1')
      .replace(new RegExp(`${MARK} (?=[^\x00-\x7F])`, 'g'), '')
      .replace(new RegExp(MARK, 'g'), '')
  )
}

/** A source's link label: the site's domain ("imperial.ac.uk"), a PMID or a DOI. */
export function sourceLabel(source: string): string {
  const s = source.trim()
  const url = s.match(/^https?:\/\/([^/?#\s]+)/i)
  if (url) return url[1].replace(/^www\./i, '').toLowerCase()
  const pmid = s.match(/^(?:PMID[:：]?\s*)?(\d{5,9})$/i)
  if (pmid) return `PMID ${pmid[1]}`
  const doi = s.match(/^(?:doi[:：]?\s*)?(10\.\d{4,9}\/\S+)$/i)
  if (doi) return `DOI ${doi[1].length > 30 ? doi[1].slice(0, 29) + '…' : doi[1]}`
  return s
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
  folders?: string[]
  folderError?: string
}

export type MeetingsReader = (additionalFolder?: string) => MeetingsRead

export const MEETINGS_SOURCE_LABEL = '会議の記録（JSON）'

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
      entries: out.entries.map((e) => {
        let x = e.text.length > limit ? { ...e, text: e.text.slice(0, limit) + CUT } : e
        if (x.detail && x.detail.length > limit) x = { ...x, detail: x.detail.slice(0, limit) + CUT }
        return x
      }),
      decision:
        out.decision && out.decision.outline.length > limit * 4
          ? { ...out.decision, outline: out.decision.outline.slice(0, limit * 4) + CUT }
          : out.decision
    }
  }
  return out
}

export function loadMeetings(
  read: MeetingsReader,
  selected: string | null | undefined,
  avatars?: () => { avatars: Record<string, BotAvatar>; aliases?: Record<string, string>; source: SourceStatus },
  botFilter: string[] | null = null
): MeetingsData {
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
  let aliases: MeetingsData['avatarAliases'] = {}
  if (avatars) {
    try {
      const a = avatars()
      pictures = a.avatars
      aliases = a.aliases ?? {}
      sources.push(a.source)
    } catch (err) {
      sources.push({ id: 'avatars', label: 'Bot のアバター（bot.json）', ok: false, error: err instanceof Error ? err.message : String(err) })
    }
  }
  const currentName = (name: string) => resolveBotName(name, pictures, aliases) ?? name
  const botKey = (name: string) => currentName(name).toLowerCase()
  const options = new Map(Object.keys(pictures).map((name) => [name.toLowerCase(), name]))
  for (const m of list.meetings) {
    if (m.chair === '—' || options.has(botKey(m.chair))) continue
    options.set(botKey(m.chair), currentName(m.chair))
  }
  const allowed = botFilter === null ? null : new Set(botFilter.map(botKey))
  const visible = allowed ? list.meetings.filter((m) => m.chair !== '—' && allowed.has(botKey(m.chair))) : list.meetings
  const requested = selected ? list.meetings.find((m) => m.file === selected) : undefined
  const chosen = requested && visible.includes(requested) ? requested : undefined
  return plain({
    meetings: visible.map(summarize),
    broken: list.broken,
    selected: chosen ? fitMeeting(chosen) : null,
    selectedHidden: !!requested && !chosen,
    botOptions: [...options.values()].sort((a, b) => a.localeCompare(b, 'ja', { sensitivity: 'base' })),
    visibleBots: allowed ? [...allowed] : null,
    avatars: pictures,
    avatarAliases: aliases,
    folders: list.folders ?? [],
    folderError: list.folderError,
    sources,
    fetchedAt: Date.now()
  })
}


// ---------- chat view ----------

export type ChatBlock =
  | { kind: 'divider'; key: string; label: string }
  | { kind: 'group'; key: string; speaker: string; entries: MeetingEntry[] }

/** Messages from the same speaker this close together share one header, as in Slack. */
export const GROUP_GAP_MS = 10 * 60_000

function dayLabel(ms: number): string {
  const d = new Date(ms)
  return `${d.getMonth() + 1}/${d.getDate()}（${'日月火水木金土'[d.getDay()]}）`
}

/**
 * Entries (in time order) → a chat stream: a thin divider where the round (or the day) changes,
 * and runs of messages by the same speaker in the same round grouped under one header.
 */
export function chatBlocks(entries: readonly MeetingEntry[], meetingStart = 0, gapMs = GROUP_GAP_MS): ChatBlock[] {
  const out: ChatBlock[] = []
  let round = ''
  let day = meetingStart ? new Date(meetingStart).toDateString() : ''
  let group: Extract<ChatBlock, { kind: 'group' }> | null = null
  for (const e of entries) {
    const r = roundLabel(e.round)
    const d = e.at ? new Date(e.at).toDateString() : day
    if (r !== round || d !== day) {
      const label = d !== day && e.at ? `${dayLabel(e.at)}・${r}` : r
      out.push({ kind: 'divider', key: `d${e.index}`, label })
      round = r
      day = d
      group = null
    }
    const last = group?.entries.at(-1)
    if (group && last && group.speaker === e.speaker && (!e.at || !last.at || e.at - last.at <= gapMs)) {
      group.entries.push(e)
    } else {
      group = { kind: 'group', key: `g${e.index}`, speaker: e.speaker, entries: [e] }
      out.push(group)
    }
  }
  return out
}

/**
 * The first lines of a Markdown message for the collapsed view: up to `lines` non-empty lines and
 * `chars` characters, never ending inside a link, bold or code span. `cut` says whether
 * anything was left out.
 */
export function previewMarkdown(text: string, lines = 3, chars = 200): { preview: string; cut: boolean } {
  const all = text.replace(/\r\n/g, '\n').trim()
  const kept: string[] = []
  let nonEmpty = 0
  for (const line of all.split('\n')) {
    if (nonEmpty >= lines) break
    kept.push(line)
    if (line.trim()) nonEmpty++
  }
  let p = kept.join('\n').trimEnd()
  if (p.length > chars) {
    p = p.slice(0, chars)
    // A link cut in half shows as raw brackets: drop the unfinished one.
    p = p.replace(/\[[^\]\n]*(\]\([^)\n]*)?$/, '').replace(/\]\([^)\n]*$/, '').trimEnd()
  }
  const cut = p.length < all.length
  if (cut) {
    if ((p.match(/\*\*/g) ?? []).length % 2) p += '**'
    if ((p.replace(/```/g, '').match(/`/g) ?? []).length % 2) p += '`'
    p += ' …'
  }
  return { preview: p, cut }
}

/** Agenda ids the decision chose: listed as ids, or named in the chosen sentence. */
export function chosenIds(m: Pick<Meeting, 'agenda' | 'decision'>): string[] {
  const d = m.decision
  if (!d) return []
  const ids = new Set<string>()
  for (const c of d.chosen) {
    for (const a of m.agenda) {
      if (c === a.id || new RegExp(`(?<![A-Za-z0-9_/.#=?&%~-])${escapeRe(a.id)}(?![A-Za-z0-9_])`, 'i').test(c)) ids.add(a.id)
    }
  }
  return m.agenda.filter((a) => ids.has(a.id)).map((a) => a.id)
}

/** The decision as one plain sentence, ids resolved to titles. */
export function chosenSentence(m: Pick<Meeting, 'agenda' | 'decision'>): string {
  const d = m.decision
  if (!d || !d.chosen.length) return ''
  const byId = new Map(m.agenda.map((a) => [a.id, a]))
  if (d.chosen.every((c) => byId.has(c))) return `${d.chosen.map((c) => `「${shortTitle(byId.get(c)!.title)}」`).join('と')}で作る`
  return d.chosen.map((c) => resolveTopicIds(c, m.agenda)).join('。')
}

/**
 * A reply written as the SOULs ask — "## 発言" (what the bot says in the meeting) then "## メモ"
 * (its notes and sources) — split in two. Anything else comes back whole as `say`.
 */
export function splitSpeech(text: string): { say: string; memo: string } {
  const t = text.replace(/\r\n/g, '\n')
  const say = t.match(/^#{1,4}\s*発言\s*[:：]?\s*$/m)
  if (!say || say.index === undefined) return { say: text, memo: '' }
  const after = t.slice(say.index + say[0].length)
  const memo = after.match(/^#{1,4}\s*(メモ|調べたこと|根拠|詳細)[^\n]*$/m)
  if (!memo || memo.index === undefined) return { say: after.trim() || text, memo: '' }
  const spoken = after.slice(0, memo.index).trim()
  return spoken ? { say: spoken, memo: after.slice(memo.index + memo[0].length).trim() } : { say: text, memo: '' }
}

/** A message as chat bubbles: one per paragraph (blank line), like separate chat posts. */
export function bubbles(text: string): string[] {
  const out: string[] = []
  let fence = false
  let cur: string[] = []
  for (const line of text.replace(/\r\n/g, '\n').split('\n')) {
    if (/^\s*```/.test(line)) fence = !fence
    if (!fence && !line.trim()) {
      if (cur.length) out.push(cur.join('\n'))
      cur = []
    } else cur.push(line)
  }
  if (cur.length) out.push(cur.join('\n'))
  return out.filter((b) => b.trim())
}

/** Markdown → one plain line for a reply quote: no links, marks or headings. */
export function plainLine(text: string, max = 60): string {
  const t = text
    .replace(/\r\n/g, '\n')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/^\s*(#{1,6}|[-*+]|\d+\.)\s+/gm, '')
    .replace(/[*_`>|]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return t.length > max ? t.slice(0, max - 1) + '…' : t
}

/** A message too long to be a chat post (an old-style report): shown folded. */
export const LONG_MESSAGE = 400
