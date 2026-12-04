// Reads Orca's data through the `orca` CLI, read-only. The plugin host API has no method for
// orchestration mail, bot chats, bot items or automation run history, so the worker runs the
// same list/show commands a person would. Every command goes through `READ_ONLY_COMMANDS`; a
// command that sends, replies, changes an item or runs an automation is refused before it runs.
import type { RawInput, SourceStatus, RawTask } from './model'

/** Runs `orca <args>` and answers the parsed JSON's `result`. */
export type CliRunner = (args: string[]) => Promise<unknown>

export const READ_ONLY_COMMANDS: readonly string[] = [
  'bot list',
  'bot chats',
  'bot item list',
  'orchestration inbox',
  'orchestration run-list',
  'orchestration task-list',
  'automations list',
  'automations runs'
]

export function assertReadOnly(args: readonly string[]): void {
  const words = args.filter((a) => !a.startsWith('-'))
  const ok = READ_ONLY_COMMANDS.some((cmd) => {
    const parts = cmd.split(' ')
    return parts.every((p, i) => words[i] === p)
  })
  if (!ok) throw new Error(`read-only plugin refused: orca ${args.join(' ')}`)
}

/** Run `tasks` with at most `limit` at once. */
async function pool<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let next = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++
      out[i] = await fn(items[i])
    }
  })
  await Promise.all(workers)
  return out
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

export interface Collected {
  raw: RawInput
  sources: SourceStatus[]
}

export interface CollectOptions {
  inboxLimit?: number
  automationRunLimit?: number
  maxRuns?: number
  concurrency?: number
}

export async function collect(cli: CliRunner, options: CollectOptions = {}): Promise<Collected> {
  const run: CliRunner = (args) => {
    assertReadOnly(args)
    return cli(args)
  }
  const inboxLimit = options.inboxLimit ?? 500
  const concurrency = options.concurrency ?? 8
  const sources: SourceStatus[] = []
  const raw: RawInput = { chats: {}, items: {}, tasks: [] }

  const settle = async <T>(id: string, label: string, p: Promise<T>, count: (v: T) => number): Promise<T | undefined> => {
    try {
      const v = await p
      sources.push({ id, label, ok: true, count: count(v) })
      return v
    } catch (err) {
      sources.push({ id, label, ok: false, error: message(err) })
      return undefined
    }
  }

  const [bots, inbox, runList, automations, autoRuns] = await Promise.all([
    settle('bots', 'Bot 一覧', run(['bot', 'list', '--json']).then((r) => arr<{ id?: string; name?: string }>(r, 'bots')), (v) => v.length),
    settle(
      'inbox',
      'Bot 間のメッセージ（orchestration inbox）',
      run(['orchestration', 'inbox', '--full', '--limit', String(inboxLimit), '--json']).then((r) => arr(r, 'messages')),
      (v) => v.length
    ),
    settle(
      'runs',
      'Run 一覧',
      run(['orchestration', 'run-list', '--json']).then((r) => arr<{ id?: string; legacy?: boolean }>(r, 'runs')),
      (v) => v.length
    ),
    settle('automations', '自動化の一覧', run(['automations', 'list', '--json']).then((r) => arr(r, 'automations')), (v) => v.length),
    settle(
      'automationRuns',
      '自動化の実行履歴',
      run(['automations', 'runs', '--limit', String(options.automationRunLimit ?? 100), '--json']).then((r) => arr(r, 'runs')),
      (v) => v.length
    )
  ])
  raw.bots = bots ?? []
  raw.messages = (inbox ?? []) as RawInput['messages']
  raw.automations = (automations ?? []) as RawInput['automations']
  raw.automationRuns = (autoRuns ?? []) as RawInput['automationRuns']

  const names = (bots ?? []).map((b) => b.name).filter((n): n is string => !!n)
  const runIds = (runList ?? [])
    .filter((r) => r.id && !r.legacy)
    .map((r) => r.id!)
    .slice(0, options.maxRuns ?? 40)

  type Job = { kind: 'chats' | 'items'; bot: string } | { kind: 'tasks'; run: string }
  const jobs: Job[] = [
    ...names.map((bot) => ({ kind: 'chats' as const, bot })),
    ...names.map((bot) => ({ kind: 'items' as const, bot })),
    ...runIds.map((r) => ({ kind: 'tasks' as const, run: r }))
  ]
  const failures: Record<string, string[]> = { chats: [], items: [], tasks: [] }
  const counts: Record<string, number> = { chats: 0, items: 0, tasks: 0 }
  await pool(jobs, concurrency, async (job) => {
    try {
      if (job.kind === 'chats') {
        const r = await run(['bot', 'chats', '--bot', job.bot, '--all', '--json'])
        raw.chats![job.bot] = arr(r, 'chats')
        counts.chats += raw.chats![job.bot].length
      } else if (job.kind === 'items') {
        const r = await run(['bot', 'item', 'list', '--bot', job.bot, '--all', '--limit', '100', '--json'])
        raw.items![job.bot] = arr(r, 'items')
        counts.items += raw.items![job.bot].length
      } else if ('run' in job) {
        const r = await run(['orchestration', 'task-list', '--run', job.run, '--full', '--json'])
        const tasks = arr<RawTask>(r, 'tasks').map((t) => ({ ...t, run_id: t.run_id ?? job.run }))
        raw.tasks!.push(...tasks)
        counts.tasks += tasks.length
      }
    } catch (err) {
      failures[job.kind].push(`${'run' in job ? job.run : job.bot}: ${message(err)}`)
    }
  })
  const add = (id: string, label: string) =>
    sources.push(
      failures[id].length
        ? { id, label, ok: false, count: counts[id], error: failures[id].join(' / ') }
        : { id, label, ok: true, count: counts[id] }
    )
  add('chats', 'Bot のチャット（送信者の名前の解決）')
  add('items', 'Items')
  add('tasks', 'worker への依頼（Run のタスク）')

  const order = ['inbox', 'tasks', 'automationRuns', 'items', 'chats', 'bots', 'runs', 'automations']
  sources.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id))
  return { raw, sources }
}

/** Commands whose answers barely change (names, chat ids, run and automation lists). */
export const SLOW_CHANGING: readonly string[] = ['bot list', 'bot chats', 'orchestration run-list', 'automations list']

/** Wraps a runner so slow-changing answers are reused for `ttlMs`; everything else runs fresh. */
export function cachingRunner(base: CliRunner, ttlMs = 5 * 60_000, now: () => number = Date.now): CliRunner {
  const cache = new Map<string, { at: number; value: Promise<unknown> }>()
  return (args) => {
    const words = args.filter((a) => !a.startsWith('-'))
    const slow = SLOW_CHANGING.some((cmd) => cmd.split(' ').every((p, i) => words[i] === p))
    if (!slow) return base(args)
    const key = args.join('\u0000')
    const hit = cache.get(key)
    if (hit && now() - hit.at < ttlMs) return hit.value
    const value = base(args)
    cache.set(key, { at: now(), value })
    value.catch(() => cache.delete(key))
    return value
  }
}
