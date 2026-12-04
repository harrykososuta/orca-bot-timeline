// Runs src/worker.ts's activate(orca) over a mock host, with the CLI replaced by fixtures.
import { afterEach, assert, mountWorker, test } from 'orca/testing'
import { fixtureAvatarReader, fixtureCli } from './fixtures'
import type { TimelineData } from './model'
import * as main from './worker'

afterEach(() => {
  main.setCliRunnerForTests(null)
  main.setAvatarReaderForTests(null)
})

test('timeline.load answers threads and caches for a moment', async () => {
  const calls: string[][] = []
  main.setCliRunnerForTests(fixtureCli(calls))
  main.setAvatarReaderForTests(fixtureAvatarReader())
  const worker = await mountWorker(main)
  const first = (await worker.request('timeline.load', {})) as TimelineData
  assert.ok(first.threads.length > 5)
  assert.deepEqual(first.avatars?.kawa, { mascot: 'E1', color: '#f8cfa8' })
  assert.ok(first.sources.some((s) => s.id === 'avatars' && s.ok))
  assert.ok(first.sources.length >= 5)
  assert.ok(first.fetchedAt > 0)
  const n = calls.length
  await worker.request('timeline.load', {})
  assert.equal(calls.length, n, 'second load within 15 s is cached')
  await worker.request('timeline.load', { force: true })
  assert.ok(calls.length > n, 'force re-reads')
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('never runs a command that changes anything', async () => {
  const calls: string[][] = []
  main.setCliRunnerForTests(fixtureCli(calls))
  main.setAvatarReaderForTests(fixtureAvatarReader())
  const worker = await mountWorker(main)
  await worker.request('timeline.load', { force: true })
  for (const c of calls) {
    const words = c.filter((a) => !a.startsWith('-'))
    assert.ok(!['send', 'reply', 'set', 'done', 'cancel', 'add', 'run', 'remove', 'edit', 'comment', 'link'].includes(words[1]), c.join(' '))
    assert.ok(!['set', 'done', 'cancel', 'add', 'comment', 'link'].includes(words[2] ?? ''), c.join(' '))
  }
  await worker.deactivate()
})

test('fitAnswer keeps the answer under the bridge limit', () => {
  const big = 'あ'.repeat(6000)
  const data: TimelineData = {
    threads: Array.from({ length: 300 }, (_, i) => ({
      id: `t${i}`,
      lastAt: i,
      entries: [
        { id: `e${i}`, at: i, from: 'a', to: 'b', kind: 'status', subject: 's', body: big, preview: 'p', flags: {}, source: 'message', rawType: 'status' }
      ],
      waiting: false,
      working: false,
      failed: false,
      blocker: false,
      skipped: false
    })),
    bots: [],
    needsYou: [],
    sources: [],
    fetchedAt: 1
  }
  const fitted = main.fitAnswer(data, 400_000)
  assert.ok(JSON.stringify(fitted).length <= 400_000)
  assert.ok(fitted.threads.length >= 20)
})

test('resolveOrcaPath honours the setting', () => {
  assert.equal(main.resolveOrcaPath('  C:/x/orca.exe '), 'C:/x/orca.exe')
  assert.equal(typeof main.resolveOrcaPath(''), 'string')
})

test('a changed avatar shows on the next forced load; a failing reader only marks its source', async () => {
  main.setCliRunnerForTests(fixtureCli([]))
  let mascot = 'E1'
  main.setAvatarReaderForTests(() => ({
    avatars: { kawa: { mascot } },
    source: { id: 'avatars', label: 'Bot のアバター（bot.json）', ok: true, count: 1 }
  }))
  const worker = await mountWorker(main)
  assert.equal(((await worker.request('timeline.load', {})) as TimelineData).avatars?.kawa.mascot, 'E1')
  mascot = 'B1'
  assert.equal(((await worker.request('timeline.load', { force: true })) as TimelineData).avatars?.kawa.mascot, 'B1')
  main.setAvatarReaderForTests(() => {
    throw new Error('EACCES')
  })
  const failed = (await worker.request('timeline.load', { force: true })) as TimelineData
  assert.deepEqual(failed.avatars, {})
  assert.ok(failed.threads.length > 5)
  assert.ok(failed.sources.some((s) => s.id === 'avatars' && !s.ok && s.error === 'EACCES'))
  await worker.deactivate()
})
