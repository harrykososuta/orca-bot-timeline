// 自動化スケジュール: pure helpers that turn `orca automations list --json` and
// `orca automations runs --json` into a list of upcoming runs with a readable schedule.
import type { BotAvatar, SourceStatus } from './model'
import type { Tone } from 'orca'

export interface RawAutomationDetail {
  id?: string
  name?: string
  agentId?: string
  enabled?: boolean
  rrule?: string | null
  timezone?: string
  nextRunAt?: number | null
  lastRunAt?: number | null
  bot?: { botId?: string } | null
}

export interface RawScheduleRun {
  automationId?: string
  status?: string
  startedAt?: number | null
  createdAt?: number | null
  scheduledFor?: number | null
  error?: string | null
}

export type RunOutcome = 'completed' | 'skipped' | 'failed' | 'cancelled' | 'running'

export interface ScheduleEntry {
  id: string
  name: string
  bot: string | null
  agent: string
  rrule: string
  /** Readable schedule, e.g. 「平日 7:00」「毎週 日 7:00」「毎時 0分」. */
  rule: string
  timezone: string
  enabled: boolean
  nextRunAt: number | null
  lastRunAt: number | null
  lastOutcome: RunOutcome | null
  lastError: string | null
}

export interface ScheduleData {
  entries: ScheduleEntry[]
  avatars: Record<string, BotAvatar>
  avatarAliases: Record<string, string>
  sources: SourceStatus[]
  fetchedAt: number
}

export interface ScheduleToggleResult {
  updated: boolean
  /** Why nothing changed: the person declined, could not be asked, or it changed meanwhile. */
  reason?: string
}

const DAY_ORDER = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU']
const DAY_LABEL: Record<string, string> = { MO: '月', TU: '火', WE: '水', TH: '木', FR: '金', SA: '土', SU: '日' }

function parseRrule(rrule: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const part of rrule.replace(/^RRULE:/i, '').split(';')) {
    const [k, v] = part.split('=')
    if (k && v !== undefined) out[k.trim().toUpperCase()] = v.trim().toUpperCase()
  }
  return out
}

function nums(v: string | undefined): number[] {
  if (!v) return []
  return v
    .split(',')
    .map((s) => Number(s))
    .filter((n) => Number.isInteger(n))
}

function times(hours: number[], minutes: number[]): string {
  if (!hours.length) return ''
  const mins = minutes.length ? minutes : [0]
  const out: string[] = []
  for (const h of hours) for (const m of mins) out.push(`${h}:${String(m).padStart(2, '0')}`)
  return out.join('・')
}

/** 「FREQ=WEEKLY;BYDAY=SU;BYHOUR=7;BYMINUTE=0」→「毎週 日 7:00」. Unknown rules come back as is. */
export function describeRrule(rrule: string | null | undefined): string {
  if (!rrule || !rrule.trim()) return '予定なし（手動のみ）'
  const p = parseRrule(rrule)
  const interval = Math.max(1, Number(p.INTERVAL) || 1)
  const hours = nums(p.BYHOUR)
  const minutes = nums(p.BYMINUTE)
  const at = times(hours, minutes)
  const join = (a: string, b: string) => (b ? `${a} ${b}` : a)

  switch (p.FREQ) {
    case 'MINUTELY':
      return interval > 1 ? `${interval}分ごと` : '毎分'
    case 'HOURLY': {
      const base = interval > 1 ? `${interval}時間ごと` : '毎時'
      return minutes.length ? `${base} ${minutes.join('・')}分` : base
    }
    case 'DAILY':
      return join(interval > 1 ? `${interval}日ごと` : '毎日', at)
    case 'WEEKLY': {
      const days = (p.BYDAY ?? '')
        .split(',')
        .map((d) => d.replace(/^[+-]?\d+/, ''))
        .filter((d) => d in DAY_LABEL)
      const set = new Set(days)
      const sorted = DAY_ORDER.filter((d) => set.has(d))
      let label: string
      if (sorted.length === 7) label = '毎日'
      else if (sorted.length === 5 && ['MO', 'TU', 'WE', 'TH', 'FR'].every((d) => set.has(d))) label = '平日'
      else if (sorted.length === 2 && set.has('SA') && set.has('SU')) label = '土日'
      else label = `毎週 ${sorted.map((d) => DAY_LABEL[d]).join('・')}`.trim()
      if (interval > 1) label = `${interval}週ごと ${label.replace(/^毎週 /, '')}`
      return join(label, at)
    }
    case 'MONTHLY': {
      const days = nums(p.BYMONTHDAY)
      const base = interval > 1 ? `${interval}か月ごと` : '毎月'
      return join(days.length ? `${base} ${days.join('・')}日` : base, at)
    }
    case 'YEARLY':
      return join('毎年', at)
    default:
      return rrule
  }
}

export function runOutcome(status: string | undefined): RunOutcome | null {
  const s = (status ?? '').toLowerCase()
  if (!s) return null
  if (s === 'completed' || s === 'succeeded' || s === 'success') return 'completed'
  if (s.startsWith('skipped')) return 'skipped'
  if (s === 'failed' || s === 'error' || s === 'timed_out' || s === 'timeout') return 'failed'
  if (s === 'cancelled' || s === 'canceled') return 'cancelled'
  return 'running'
}

export function outcomeLabel(outcome: RunOutcome): { label: string; tone: Tone } {
  switch (outcome) {
    case 'completed':
      return { label: '完了', tone: 'success' }
    case 'skipped':
      return { label: 'スキップ', tone: 'neutral' }
    case 'failed':
      return { label: '失敗', tone: 'danger' }
    case 'cancelled':
      return { label: '中止', tone: 'neutral' }
    default:
      return { label: '実行中', tone: 'accent' }
  }
}

const runTime = (r: RawScheduleRun) => (r.startedAt ?? 0) || (r.createdAt ?? 0) || (r.scheduledFor ?? 0)

export function buildSchedule(
  automations: readonly RawAutomationDetail[],
  runs: readonly RawScheduleRun[],
  botNameById: ReadonlyMap<string, string>
): ScheduleEntry[] {
  const latest = new Map<string, RawScheduleRun>()
  for (const r of runs) {
    if (!r.automationId) continue
    const prev = latest.get(r.automationId)
    if (!prev || runTime(r) > runTime(prev)) latest.set(r.automationId, r)
  }
  const out: ScheduleEntry[] = []
  for (const a of automations) {
    if (!a.id) continue
    const run = latest.get(a.id)
    const botId = a.bot?.botId
    out.push({
      id: a.id,
      name: (a.name ?? '').trim() || '(名前なし)',
      bot: (botId && botNameById.get(botId)) || null,
      agent: a.agentId ?? '',
      rrule: a.rrule ?? '',
      rule: describeRrule(a.rrule),
      timezone: a.timezone ?? '',
      enabled: a.enabled !== false,
      nextRunAt: typeof a.nextRunAt === 'number' ? a.nextRunAt : null,
      lastRunAt: (run ? runTime(run) : 0) || (typeof a.lastRunAt === 'number' ? a.lastRunAt : null),
      lastOutcome: run ? runOutcome(run.status) : null,
      lastError: run?.error ? String(run.error) : null
    })
  }
  return sortSchedule(out)
}

/** Enabled ones by next run (soonest first), then paused ones by name. */
export function sortSchedule(entries: readonly ScheduleEntry[]): ScheduleEntry[] {
  return [...entries].sort((a, b) => {
    if (a.enabled !== b.enabled) return a.enabled ? -1 : 1
    if (a.enabled) {
      const an = a.nextRunAt ?? Number.MAX_SAFE_INTEGER
      const bn = b.nextRunAt ?? Number.MAX_SAFE_INTEGER
      if (an !== bn) return an - bn
    }
    return a.name.localeCompare(b.name, 'ja')
  })
}

/** Groups by the local day of the next run: 今日 / 明日 / M/D（曜）; paused ones go under 停止中. */
export function scheduleDayLabel(at: number | null, enabled: boolean, now = Date.now()): string {
  if (!enabled) return '停止中'
  if (at === null) return '予定なし'
  const d = new Date(at)
  const start = (t: Date) => new Date(t.getFullYear(), t.getMonth(), t.getDate()).getTime()
  const diff = Math.round((start(d) - start(new Date(now))) / 86_400_000)
  if (diff <= 0) return '今日'
  if (diff === 1) return '明日'
  const wd = ['日', '月', '火', '水', '木', '金', '土'][d.getDay()]
  return `${d.getMonth() + 1}/${d.getDate()}（${wd}）`
}

export function clockLabel(at: number | null): string {
  if (at === null) return ''
  const d = new Date(at)
  return `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`
}
