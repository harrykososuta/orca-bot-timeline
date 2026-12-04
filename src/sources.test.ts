import { assert, test } from 'orca/testing'
import { fixtureCli } from './fixtures'
import { assertReadOnly, collect } from './sources'

test('only list/show commands may run', () => {
  assertReadOnly(['orchestration', 'inbox', '--full', '--json'])
  assertReadOnly(['bot', 'item', 'list', '--bot', 'kawa', '--all', '--json'])
  for (const bad of [
    ['orchestration', 'send', '--to', 'x'],
    ['orchestration', 'reply', '--id', 'm'],
    ['bot', 'item', 'set', '9'],
    ['bot', 'item', 'done', '9'],
    ['automations', 'run', '--id', 'a'],
    ['automations', 'remove', '--id', 'a'],
    ['orchestration', 'task-update', '--note', 'x'],
    ['bot', 'reply']
  ]) {
    assert.throws(() => assertReadOnly(bad), /read-only/)
  }
})

test('collect reads every source once per bot and run, skipping legacy runs', async () => {
  const calls: string[][] = []
  const { raw, sources } = await collect(fixtureCli(calls))
  const cmds = calls.map((c) => c.filter((a) => !a.startsWith('-')).slice(0, 2).join(' '))
  assert.equal(cmds.filter((c) => c === 'bot chats').length, 3)
  assert.equal(cmds.filter((c) => c === 'bot item').length, 3)
  const runs = calls.filter((c) => c[1] === 'task-list').map((c) => c[c.indexOf('--run') + 1])
  assert.deepEqual(runs.sort(), ['run_main', 'run_old'])
  assert.equal(raw.messages?.length, 7)
  assert.equal(raw.tasks?.length, 4)
  assert.ok(sources.every((s) => s.ok))
  assert.equal(sources[0].id, 'inbox')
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

test('cachingRunner reuses names and lists, but always re-reads mail, tasks and runs', async () => {
  const { cachingRunner } = await import('./sources')
  let clock = 0
  const calls: string[][] = []
  const cli = cachingRunner(fixtureCli(calls), 1000, () => clock)
  await collect(cli)
  const first = calls.length
  await collect(cli)
  const second = calls.length - first
  const again = calls.slice(first).map((c) => c.slice(0, 2).join(' '))
  assert.ok(!again.includes('bot list') && !again.includes('bot chats'))
  assert.ok(again.includes('orchestration inbox') && again.includes('automations runs') && again.includes('orchestration task-list'))
  assert.ok(second < first)
  clock = 5000
  await collect(cli)
  assert.ok(calls.slice(first + second).some((c) => c[1] === 'chats'), 'expired entries are read again')
})
