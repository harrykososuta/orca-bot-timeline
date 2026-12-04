import { assert, test } from 'orca/testing'
import { fixture, fixtureCli, KAWA_CHAT } from './fixtures'
import { collect, MINUTE, parseSnapshot, TimelineStore, TTL } from './refresh'
import type { CliRunner } from './sources'

const NOW = Date.parse('2026-12-04T04:00:00Z')
const words = (c: string[]) => c.filter((a) => !a.startsWith('-'))
const kinds = (calls: string[][]) => calls.map((c) => words(c).slice(0, 2).join(' '))

function storeWith(cli: CliRunner, clock: { t: number }) {
  return new TimelineStore({ cli: () => cli, now: () => clock.t })
}

test('collect reads every source once per bot and run, skipping legacy runs', async () => {
  const calls: string[][] = []
  const { raw, sources } = await collect(fixtureCli(calls))
  const cmds = kinds(calls)
  assert.equal(cmds.filter((c) => c === 'bot chats').length, 3)
  assert.equal(cmds.filter((c) => c === 'bot item').length, 3)
  const runs = calls.filter((c) => c[1] === 'task-list').map((c) => c[c.indexOf('--run') + 1])
  assert.deepEqual(runs.sort(), ['run_main', 'run_old'])
  assert.equal(raw.messages?.length, 7)
  assert.equal(raw.tasks?.length, 4)
  assert.ok(sources.every((s) => s.ok))
  assert.equal(sources[0].id, 'inbox')
  assert.ok(sources.every((s) => typeof s.ms === 'number'), 'each source says how long it took')
})

test('mail is read first', async () => {
  const calls: string[][] = []
  await collect(fixtureCli(calls))
  assert.equal(kinds(calls)[0], 'orchestration inbox')
})

test('a failing source is reported and the rest still load', async () => {
  const base = fixtureCli()
  const { raw, sources } = await collect(async (args) => {
    if (args[1] === 'inbox') throw new Error('runtime not running')
    if (args[0] === 'bot' && args[1] === 'item' && args.includes('kawa')) throw new Error('no items')
    return base(args)
  })
  assert.deepEqual(raw.messages, [])
  const inbox = sources.find((s) => s.id === 'inbox')!
  assert.equal(inbox.ok, false)
  assert.match(inbox.error ?? '', /runtime not running/)
  const items = sources.find((s) => s.id === 'items')!
  assert.equal(items.ok, false)
  assert.match(items.error ?? '', /kawa: no items/)
  assert.equal(sources.find((s) => s.id === 'tasks')!.ok, true)
})

test('a later refresh re-reads only what changes; finished Runs are left alone', async () => {
  const calls: string[][] = []
  const clock = { t: NOW }
  const store = storeWith(fixtureCli(calls), clock)
  await store.refresh({ days: 0 })
  const first = calls.length
  clock.t += TTL.volatile + 1
  await store.refresh({ days: 0 })
  const again = calls.slice(first)
  const cmds = kinds(again)
  assert.ok(cmds.includes('orchestration inbox') && cmds.includes('automations runs') && cmds.includes('orchestration run-list'))
  assert.ok(!cmds.includes('bot list') && !cmds.includes('bot chats') && !cmds.includes('automations list') && !cmds.includes('bot item'))
  const runs = again.filter((c) => c[1] === 'task-list').map((c) => c[c.indexOf('--run') + 1])
  assert.deepEqual(runs, ['run_main'], 'run_main has an unfinished task; run_old is done')
  // Items come back after 2 minutes, names after 30.
  clock.t += TTL.items
  const before = calls.length
  await store.refresh({ days: 0 })
  assert.ok(kinds(calls.slice(before)).includes('bot item'))
  assert.ok(!kinds(calls.slice(before)).includes('bot chats'))
})

test('the 更新 button re-reads tasks and items but not the names it read a minute ago', async () => {
  const calls: string[][] = []
  const clock = { t: NOW }
  const store = storeWith(fixtureCli(calls), clock)
  await store.refresh({ days: 0 })
  const first = calls.length
  clock.t += MINUTE
  await store.refresh({ days: 0, force: true })
  const cmds = kinds(calls.slice(first))
  assert.ok(cmds.includes('bot item') && cmds.filter((c) => c === 'orchestration task-list').length === 2)
  assert.ok(!cmds.includes('bot list') && !cmds.includes('bot chats'))
})

test('only Runs of the shown period are read; asking for more reads the older ones', async () => {
  const calls: string[][] = []
  const clock = { t: NOW }
  const store = storeWith(fixtureCli(calls), clock)
  await store.refresh({ days: 7 })
  const runs = () => calls.filter((c) => c[1] === 'task-list').map((c) => c[c.indexOf('--run') + 1])
  assert.deepEqual(runs(), ['run_main'], 'run_old last had mail on 11-11')
  assert.ok(store.isStale(30), 'a wider period is not covered yet')
  assert.ok(!store.isStale(7))
  await store.refresh({ days: 30 })
  assert.deepEqual(runs().sort(), ['run_main', 'run_old'])
})

test('a failed read keeps the last good answer and says so', async () => {
  const clock = { t: NOW }
  let broken = false
  const base = fixtureCli()
  const store = storeWith(async (args) => {
    if (broken && args[1] === 'inbox') throw new Error('timeout')
    return base(args)
  }, clock)
  await store.refresh({ days: 0 })
  broken = true
  clock.t += TTL.volatile + 1
  await store.refresh({ days: 0 })
  assert.equal(store.raw().messages?.length, fixture.messages.length)
  const inbox = store.sources().find((s) => s.id === 'inbox')!
  assert.equal(inbox.ok, false)
  assert.equal(inbox.error, 'timeout')
  assert.equal(inbox.count, fixture.messages.length)
})

test('a saved snapshot answers without running anything', async () => {
  const clock = { t: NOW }
  const store = storeWith(fixtureCli(), clock)
  await store.refresh({ days: 0 })
  const text = JSON.stringify(store.snapshot)
  const calls: string[][] = []
  const restored = new TimelineStore({ cli: () => fixtureCli(calls), snapshot: parseSnapshot(text), now: () => clock.t })
  assert.deepEqual(restored.raw(), store.raw())
  assert.equal(calls.length, 0)
  assert.ok(restored.isStale(7), 'a new worker still re-reads in the background')
  assert.deepEqual(parseSnapshot('not json').tasks, {})
  assert.deepEqual(parseSnapshot('{"version":99}').chats, {})
})

test('mail from a chat no bot has re-reads chats, at most every 5 minutes', async () => {
  const clock = { t: NOW }
  const calls: string[][] = []
  const base = fixtureCli(calls)
  const extra = {
    id: 'msg_new_chat',
    from_handle: 'orca_session_id:dddddddd-0000-4000-8000-000000000004',
    to_handle: `orca_session_id:${KAWA_CHAT}`,
    subject: 'こんにちは',
    body: '',
    type: 'question',
    created_at: '2026-12-04T04:01:00Z'
  }
  let withNew = false
  const store = storeWith(async (args) => {
    const r = await base(args)
    if (withNew && args[1] === 'inbox') return { messages: [extra, ...(r as { messages: unknown[] }).messages] }
    return r
  }, clock)
  await store.refresh({ days: 0 })
  withNew = true
  clock.t += TTL.volatile + 1
  let before = calls.length
  await store.refresh({ days: 0 })
  assert.ok(!kinds(calls.slice(before)).includes('bot chats'), 'chats were read under 5 minutes ago')
  clock.t = NOW + 6 * MINUTE
  before = calls.length
  await store.refresh({ days: 0 })
  assert.ok(kinds(calls.slice(before)).includes('bot chats'))
  clock.t += TTL.volatile + 1
  before = calls.length
  await store.refresh({ days: 0 })
  assert.ok(!kinds(calls.slice(before)).includes('bot chats'), 'the same mail does not re-read again')
})

test('every command is still read-only', async () => {
  const calls: string[][] = []
  const clock = { t: NOW }
  const store = storeWith(fixtureCli(calls), clock)
  await store.refresh({ days: 0, force: true })
  for (const c of calls) {
    const w = words(c)
    assert.ok(['list', 'chats', 'item', 'inbox', 'run-list', 'task-list', 'runs'].includes(w[1]), c.join(' '))
  }
})

test('a first read starts chats and Items for bots named in their bot.json, before the bot list lands', async () => {
  const calls: string[][] = []
  const base = fixtureCli(calls)
  let releaseBots: () => void = () => {}
  const botsGate = new Promise<void>((r) => (releaseBots = r))
  const store = new TimelineStore({
    cli: () => async (args) => {
      if (args[0] === 'bot' && args[1] === 'list') await botsGate
      return base(args)
    },
    botHint: () => ['kawa', 'gone'],
    now: () => NOW
  })
  const done = store.refresh({ days: 0 })
  await new Promise((r) => setTimeout(r, 20))
  assert.ok(calls.some((c) => c[1] === 'item' && c.includes('kawa')), 'kawa read before bot list answered')
  releaseBots()
  await done
  assert.ok(!('gone' in store.snapshot.items), 'a bot not in the list is dropped')
  assert.ok('TTS check' in store.snapshot.items)
})
