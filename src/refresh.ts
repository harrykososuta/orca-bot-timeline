// The worker's memory of what the `orca` CLI last said, one slot per source, and the background
// refresh that brings it up to date. Every `orca` process costs about 2 seconds here, so a
// refresh only re-reads what can have changed:
// - mail, Run list and automation runs: every refresh (they are what changes);
// - Items: every 2 minutes, or on the 更新 button;
// - bot list, chats, automation list: every 30 minutes (5 on the button), and chats again as soon
//   when newer mail names a chat no bot is known to have (at most every 5 minutes);
// - a Run's tasks: when the Run is new, changed (`updated_at`), has unfinished tasks, has new mail,
//   or was read more than 10 minutes ago — and only for Runs in the shown period (7 days unless the
//   panel asks for more).
// Slots keep their last good value when a read fails, so one failing source never blanks the
// panel. The whole memory is plain JSON, so the worker saves it to a file and shows it the moment
// the panel opens, before anything is re-read.
import type {
  RawAutomation,
  RawAutomationRun,
  RawBot,
  RawChat,
  RawInput,
  RawItem,
  RawMessage,
  RawTask,
  SourceStatus
} from './model'
import { parseTime } from './model'
import { assertReadOnly, type CliRunner } from './sources'

export interface Slot<T> {
  /** When the value was last read successfully (ms); 0 = never. */
  at: number
  value: T
  /** How long the last read took. */
  ms?: number
  /** The last read's error, when it failed (the value is then the older one). */
  error?: string
  /** When a read was last attempted (ms), success or not. */
  tried?: number
}

export interface RawRun {
  id?: string
  objective?: string
  legacy?: boolean | number
  created_at?: string
  updated_at?: string
}

export interface TaskSlot extends Slot<RawTask[]> {
  /** The Run's `updated_at` when its tasks were read. */
  updatedAt?: string
}

export interface Snapshot {
  version: 1
  bots?: Slot<RawBot[]>
  inbox?: Slot<RawMessage[]>
  runs?: Slot<RawRun[]>
  automations?: Slot<RawAutomation[]>
  automationRuns?: Slot<RawAutomationRun[]>
  chats: Record<string, Slot<RawChat[]>>
  items: Record<string, Slot<RawItem[]>>
  tasks: Record<string, TaskSlot>
}

export function emptySnapshot(): Snapshot {
  return { version: 1, chats: {}, items: {}, tasks: {} }
}

/** A saved snapshot, or an empty one when the text is not one of ours. */
export function parseSnapshot(text: string | null | undefined): Snapshot {
  if (!text) return emptySnapshot()
  try {
    const v = JSON.parse(text) as Partial<Snapshot>
    if (!v || v.version !== 1) return emptySnapshot()
    return { ...emptySnapshot(), ...v, chats: v.chats ?? {}, items: v.items ?? {}, tasks: v.tasks ?? {} } as Snapshot
  } catch {
    return emptySnapshot()
  }
}

export const MINUTE = 60_000
export const TTL = {
  /** Mail, Run list, automation runs. */
  volatile: 15_000,
  items: 2 * MINUTE,
  /** Bot list, chats, automation list. */
  stable: 30 * MINUTE,
  /** The 更新 button re-reads stable lists older than this. */
  stableOnForce: 5 * MINUTE,
  /** A finished Run's tasks are read again after this, in case it got new work. */
  finishedRun: 10 * MINUTE,
  /** Mail from a chat no bot is known to have re-reads chats at most this often (worker
   *  sessions mail too, and they are never a bot's chat). */
  chatsOnUnknown: 5 * MINUTE,
  /** After a failed read, wait this long before trying again (unless forced). */
  retry: 10_000
}

const DAY = 86_400_000

/** 0 = everything; otherwise threads and Runs from the last `days` days. */
export function cutoffFor(days: number, now: number): number {
  return days > 0 ? now - days * DAY : 0
}

function arr<T>(value: unknown, key: string): T[] {
  if (value && typeof value === 'object') {
    const v = (value as Record<string, unknown>)[key]
    if (Array.isArray(v)) return v as T[]
  }
  return []
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

const TERMINAL_TASK = new Set(['completed', 'failed', 'blocked', 'cancelled', 'canceled'])

export interface RefreshOptions {
  /** The 更新 button: re-read everything that changes, and stable lists older than 5 minutes. */
  force?: boolean
  /** The period the panel shows (0 = all); Runs outside it are not read. */
  days: number
}

export interface StoreOptions {
  cli: () => Promise<CliRunner> | CliRunner
  snapshot?: Snapshot
  now?: () => number
  concurrency?: number
  inboxLimit?: number
  automationRunLimit?: number
  /** Called after every source that lands, and when a refresh starts and ends. */
  onChange?: () => void
  /** Bot names known without the CLI (their bot.json), so a first read need not wait for
   *  `bot list` before reading their chats and Items. */
  botHint?: () => string[]
}

interface Job {
  key: string
  label: string
  run: () => Promise<void>
  /** Lower runs first. */
  rank: number
}

/** Which reads go first when more are waiting than may run: mail, then what threads it. */
const RANK: Record<string, number> = { inbox: 0, runs: 1, automationRuns: 2, bots: 3, automations: 3, tasks: 4, items: 5, chats: 6 }

const LABEL: Record<string, string> = {
  inbox: 'Bot 間のメッセージ',
  runs: 'Run 一覧',
  automationRuns: '自動化の実行履歴',
  bots: 'Bot 一覧',
  automations: '自動化の一覧',
  chats: 'Bot のチャット',
  items: 'Items',
  tasks: 'Run のタスク'
}

export class TimelineStore {
  snapshot: Snapshot
  /** Bumped on every change, so answers built from the memory can be reused until it moves. */
  version = 0
  private readonly now: () => number
  private readonly concurrency: number
  private readonly pending = new Map<string, string>()
  private current: Promise<void> | null = null
  private again: RefreshOptions | null = null
  /** When the last refresh started, and the widest period it covered. */
  lastStart = 0
  lastDays = -1

  constructor(private readonly options: StoreOptions) {
    this.snapshot = options.snapshot ?? emptySnapshot()
    this.now = options.now ?? Date.now
    // Each orca process also keeps Orca itself busy; 6 at once is nearly as fast as more and
    // leaves Orca (and the panels' own requests) room to answer.
    this.concurrency = options.concurrency ?? 6
  }

  get refreshing(): boolean {
    return this.current !== null
  }

  /** What is being read right now, in Japanese, without repeats. */
  pendingLabels(): string[] {
    return [...new Set(this.pending.values())]
  }

  /** True when the panel should not settle for the memory as it is. */
  isStale(days: number): boolean {
    if (this.lastStart === 0) return true
    if (this.now() - this.lastStart >= TTL.volatile) return true
    return covers(this.lastDays, days) === false
  }

  /** Resolves when no refresh is running. */
  async idle(): Promise<void> {
    while (this.current) await this.current
  }

  /** Starts a refresh unless one is running (a forced or wider one is then queued after it). */
  refresh(options: RefreshOptions): Promise<void> {
    if (this.current) {
      if (options.force || !covers(this.lastDays, options.days)) {
        this.again = {
          force: !!(options.force || this.again?.force),
          days: widest(options.days, this.again?.days ?? options.days)
        }
      }
      return this.current
    }
    this.lastStart = this.now()
    this.lastDays = options.days
    const p = this.run(options).finally(() => {
      this.current = null
      this.changed()
      const next = this.again
      this.again = null
      if (next) void this.refresh(next)
    })
    this.current = p
    this.changed()
    return p
  }

  private changed(): void {
    this.version++
    try {
      this.options.onChange?.()
    } catch {
      // a listener's problem is not the refresh's
    }
  }

  private async run(options: RefreshOptions): Promise<void> {
    // Resolved lazily, so the jobs below are queued (and shown as pending) at once.
    const cli = Promise.resolve().then(() => this.options.cli())
    const read: CliRunner = async (args) => {
      assertReadOnly(args)
      return (await cli)(args)
    }
    const s = this.snapshot
    const now = this.now()
    const force = !!options.force
    const due = (slot: Slot<unknown> | undefined, ttl: number, forceTtl = 0): boolean => {
      if (!slot || !slot.at) return !slot?.tried || force || now - slot.tried >= TTL.retry
      const age = now - slot.at
      if (force) return age >= forceTtl
      if (slot.error && slot.tried && now - slot.tried < TTL.retry) return false
      return age >= ttl
    }

    // A small queue: at most `concurrency` orca processes at once, in the order jobs are added
    // (mail first), so the panel gets the most useful source first.
    const queue: Job[] = []
    let active = 0
    let wake: (() => void) | null = null
    const all: Promise<void>[] = []
    const pump = () => {
      while (active < this.concurrency && queue.length) {
        const job = queue.shift()!
        active++
        const p = job.run().finally(() => {
          active--
          this.pending.delete(job.key)
          this.changed()
          pump()
          wake?.()
        })
        all.push(p)
      }
    }
    const add = (key: string, label: string, run: () => Promise<void>) => {
      if (this.pending.has(key)) return
      this.pending.set(key, label)
      const rank = RANK[key.split(':')[0]] ?? 9
      const at = queue.findIndex((j) => j.rank > rank)
      queue.splice(at < 0 ? queue.length : at, 0, { key, label, run, rank })
    }
    const slotJob = <T>(
      key: string,
      get: () => Slot<T> | undefined,
      put: (slot: Slot<T>) => void,
      args: string[],
      parse: (r: unknown) => T,
      empty: T,
      label: string,
      extra?: (slot: Slot<T>) => void
    ) =>
      add(key, label, async () => {
        const start = this.now()
        const before = get()
        try {
          const value = parse(await read(args))
          const slot: Slot<T> = { at: this.now(), value, ms: this.now() - start, tried: this.now() }
          extra?.(slot)
          put(slot)
        } catch (err) {
          put({ ...(before ?? { at: 0, value: empty }), error: message(err), ms: this.now() - start, tried: this.now() })
        }
      })

    const inboxArgs = ['orchestration', 'inbox', '--full', '--limit', String(this.options.inboxLimit ?? 500), '--json']
    const botsArgs = ['bot', 'list', '--json']
    const runsArgs = ['orchestration', 'run-list', '--full', '--json']
    const autoArgs = ['automations', 'list', '--json']
    const autoRunsArgs = ['automations', 'runs', '--limit', String(this.options.automationRunLimit ?? 100), '--json']

    const inboxDue = due(s.inbox, TTL.volatile)
    const runsDue = due(s.runs, TTL.volatile)
    if (inboxDue) slotJob('inbox', () => s.inbox, (v) => (s.inbox = v), inboxArgs, (r) => arr<RawMessage>(r, 'messages'), [], LABEL.inbox)
    if (runsDue) slotJob('runs', () => s.runs, (v) => (s.runs = v), runsArgs, (r) => arr<RawRun>(r, 'runs'), [], LABEL.runs)
    if (due(s.automationRuns, TTL.volatile))
      slotJob('automationRuns', () => s.automationRuns, (v) => (s.automationRuns = v), autoRunsArgs, (r) => arr<RawAutomationRun>(r, 'runs'), [], LABEL.automationRuns)
    const botsDue = due(s.bots, TTL.stable, TTL.stableOnForce)
    if (botsDue) slotJob('bots', () => s.bots, (v) => (s.bots = v), botsArgs, (r) => arr<RawBot>(r, 'bots'), [], LABEL.bots)
    if (due(s.automations, TTL.stable, TTL.stableOnForce))
      slotJob('automations', () => s.automations, (v) => (s.automations = v), autoArgs, (r) => arr<RawAutomation>(r, 'automations'), [], LABEL.automations)

    const perBot = (names: string[]) => {
      for (const bot of names) {
        if (due(s.items[bot], TTL.items, 0))
          slotJob(
            `items:${bot}`,
            () => s.items[bot],
            (v) => (s.items[bot] = v),
            ['bot', 'item', 'list', '--bot', bot, '--all', '--limit', '100', '--json'],
            (r) => arr<RawItem>(r, 'items'),
            [],
            LABEL.items
          )
        if (due(s.chats[bot], TTL.stable, TTL.stableOnForce) || this.unknownChat(bot, now))
          slotJob(
            `chats:${bot}`,
            () => s.chats[bot],
            (v) => (s.chats[bot] = v),
            ['bot', 'chats', '--bot', bot, '--all', '--json'],
            (r) => arr<RawChat>(r, 'chats'),
            [],
            LABEL.chats
          )
      }
    }
    // Bots we already know start right away; a changed bot list adds the rest when it lands.
    let known = botNames(s.bots?.value)
    if (!s.bots?.at && this.options.botHint) {
      try {
        known = [...new Set([...known, ...this.options.botHint()])]
      } catch {
        // no hint: wait for the bot list
      }
    }
    perBot(known)
    pump()

    // Waits for the given keys to settle (or not be queued at all).
    const settled = async (keys: string[]) => {
      while (keys.some((k) => this.pending.has(k))) {
        await new Promise<void>((resolve) => (wake = resolve))
      }
    }

    await settled(['bots'])
    const fresh = botNames(s.bots?.value).filter((b) => !known.includes(b))
    perBot(fresh)
    // Bots no longer in the list stop being shown.
    if (s.bots?.at && !s.bots.error) {
      const names = new Set(botNames(s.bots.value))
      for (const b of Object.keys(s.items)) if (!names.has(b)) delete s.items[b]
      for (const b of Object.keys(s.chats)) if (!names.has(b)) delete s.chats[b]
    }
    pump()

    await settled(['inbox', 'runs'])
    // Mail naming a chat no bot is known to have: someone started a chat; read chats again.
    perBot(botNames(s.bots?.value).filter((b) => this.unknownChat(b, now)))
    for (const r of this.runsToRead(options.days, force, now)) {
      slotJob(
        `tasks:${r.id}`,
        () => s.tasks[r.id!],
        (v) => (s.tasks[r.id!] = v),
        ['orchestration', 'task-list', '--run', r.id!, '--full', '--json'],
        (res) => arr<RawTask>(res, 'tasks').map((t) => ({ ...t, run_id: t.run_id ?? r.id })),
        [],
        LABEL.tasks,
        (slot) => ((slot as TaskSlot).updatedAt = r.updated_at)
      )
    }
    pump()

    while (active > 0 || queue.length) {
      await new Promise<void>((resolve) => (wake = resolve))
    }
    await Promise.all(all)
  }

  /** True when mail newer than `bot`'s chat list comes from a chat no bot is known to have. */
  private unknownChat(bot: string, now: number): boolean {
    const slot = this.snapshot.chats[bot]
    if (!slot?.at || now - slot.at < TTL.chatsOnUnknown) return false
    const known = new Set<string>()
    for (const c of Object.values(this.snapshot.chats)) for (const chat of c.value ?? []) if (chat.id) known.add(chat.id.toLowerCase())
    for (const list of Object.values(this.snapshot.items)) for (const it of list.value ?? []) if (it.chat?.id) known.add(it.chat.id.toLowerCase())
    const since = slot.at
    for (const m of this.snapshot.inbox?.value ?? []) {
      if (parseTime(m.created_at) < since) continue
      for (const h of [m.from_handle, m.to_handle]) {
        const sid = /^orca_session_id:(.+)$/i.exec(h ?? '')
        if (sid && !known.has(sid[1].toLowerCase())) return true
      }
    }
    return false
  }

  /** Runs whose tasks need reading for a panel showing the last `days` days. */
  runsToRead(days: number, force: boolean, now = this.now()): RawRun[] {
    const s = this.snapshot
    const cutoff = cutoffFor(days, now)
    const lastMail = new Map<string, number>()
    for (const m of s.inbox?.value ?? []) {
      if (!m.run_id) continue
      const t = parseTime(m.created_at)
      if (t > (lastMail.get(m.run_id) ?? 0)) lastMail.set(m.run_id, t)
    }
    return (s.runs?.value ?? []).filter((r) => {
      if (!r.id || r.legacy) return false
      const slot = s.tasks[r.id]
      const touched = Math.max(parseTime(r.updated_at), parseTime(r.created_at), lastMail.get(r.id) ?? 0)
      // Runs the CLI prints without dates count as recent.
      const inWindow = !cutoff || touched === 0 || touched >= cutoff
      if (!inWindow) return false
      if (!slot || !slot.at) return !slot?.tried || force || now - slot.tried >= TTL.retry
      if (slot.error && !force && slot.tried && now - slot.tried < TTL.retry) return false
      if (force) return true
      if (r.updated_at && slot.updatedAt !== r.updated_at) return true
      if ((lastMail.get(r.id) ?? 0) >= slot.at - 5_000) return true
      if (slot.value.some((t) => !TERMINAL_TASK.has(String(t.status ?? '')))) return now - slot.at >= TTL.volatile
      return now - slot.at >= TTL.finishedRun
    })
  }

  /** The memory as the model's input. */
  raw(): RawInput {
    const s = this.snapshot
    const chats: Record<string, RawChat[]> = {}
    for (const [b, slot] of Object.entries(s.chats)) chats[b] = slot.value ?? []
    const items: Record<string, RawItem[]> = {}
    for (const [b, slot] of Object.entries(s.items)) items[b] = slot.value ?? []
    const runIds = new Set((s.runs?.value ?? []).filter((r) => r.id && !r.legacy).map((r) => r.id!))
    const tasks: RawTask[] = []
    for (const [run, slot] of Object.entries(s.tasks)) if (!s.runs?.at || runIds.has(run)) tasks.push(...(slot.value ?? []))
    return {
      bots: s.bots?.value ?? [],
      chats,
      items,
      messages: s.inbox?.value ?? [],
      tasks,
      automations: s.automations?.value ?? [],
      automationRuns: s.automationRuns?.value ?? []
    }
  }

  /** One line per source, in the panel's order; per-bot and per-Run reads are summed. */
  sources(): SourceStatus[] {
    const s = this.snapshot
    const one = (id: string, label: string, slot: Slot<unknown[]> | undefined): SourceStatus | null => {
      if (!slot) return this.pending.has(id) ? { id, label, ok: true, loading: true } : null
      return slot.error
        ? { id, label, ok: false, count: slot.at ? slot.value.length : undefined, error: slot.error, ms: slot.ms, at: slot.at || undefined }
        : { id, label, ok: true, count: slot.value.length, ms: slot.ms, at: slot.at, loading: this.pending.has(id) || undefined }
    }
    const many = (id: string, label: string, slots: Record<string, Slot<unknown[]>>): SourceStatus | null => {
      const entries = Object.entries(slots)
      const loading = [...this.pending.keys()].some((k) => k.startsWith(`${id}:`))
      if (!entries.length) return loading ? { id, label, ok: true, loading: true } : { id, label, ok: true, count: 0 }
      const failures = entries.filter(([, v]) => v.error).map(([k, v]) => `${k}: ${v.error}`)
      const count = entries.reduce((n, [, v]) => n + (v.value?.length ?? 0), 0)
      const ms = Math.max(...entries.map(([, v]) => v.ms ?? 0))
      const at = Math.min(...entries.map(([, v]) => v.at || Infinity))
      return {
        id,
        label,
        ok: failures.length === 0,
        count,
        ms,
        at: Number.isFinite(at) ? at : undefined,
        error: failures.length ? failures.join(' / ') : undefined,
        loading: loading || undefined
      }
    }
    const list = [
      one('inbox', 'Bot 間のメッセージ（orchestration inbox）', s.inbox),
      many('tasks', 'worker への依頼（Run のタスク）', s.tasks),
      one('automationRuns', '自動化の実行履歴', s.automationRuns),
      many('items', 'Items', s.items),
      many('chats', 'Bot のチャット（送信者の名前の解決）', s.chats),
      one('bots', 'Bot 一覧', s.bots),
      one('runs', 'Run 一覧', s.runs),
      one('automations', '自動化の一覧', s.automations)
    ]
    return list.filter((x): x is SourceStatus => !!x)
  }

  /** When the newest mail was read (0 before anything was). */
  fetchedAt(): number {
    return this.snapshot.inbox?.at ?? 0
  }
}

/** Does a refresh for `have` days cover a panel showing `want` days? (0 = all.) */
function covers(have: number, want: number): boolean {
  if (have < 0) return false
  if (have === 0) return true
  return want !== 0 && want <= have
}

function widest(a: number, b: number): number {
  return a === 0 || b === 0 ? 0 : Math.max(a, b)
}

function botNames(bots: RawBot[] | undefined): string[] {
  return (bots ?? []).map((b) => b.name).filter((n): n is string => !!n)
}

export interface Collected {
  raw: RawInput
  sources: SourceStatus[]
}

/** Reads every source once, all Runs included (tests, `orca plugin check` data). */
export async function collect(cli: CliRunner, options: Omit<StoreOptions, 'cli'> = {}): Promise<Collected> {
  const store = new TimelineStore({ ...options, cli: () => cli })
  await store.refresh({ force: true, days: 0 })
  return { raw: store.raw(), sources: store.sources() }
}
