// Runs src/worker.ts's activate(orca) over a mock host, with the CLI replaced by fixtures.
import { afterEach, assert, mountWorker, test } from 'orca/testing'
import { fixtureAvatarReader, fixtureCli } from './fixtures'
import { meetingFiles } from './meeting-fixtures'
import { readMeetingTexts, type MeetingsData } from './meetings'
import type { TimelineData } from './model'
import * as main from './worker'

afterEach(() => {
  main.setSnapshotIoForTests(null)
  main.setCliRunnerForTests(null)
  main.setAvatarReaderForTests(null)
  main.setMeetingsReaderForTests(null)
})

test('timeline.load answers threads and caches for a moment', async () => {
  const calls: string[][] = []
  main.setCliRunnerForTests(fixtureCli(calls))
  main.setAvatarReaderForTests(fixtureAvatarReader())
  const worker = await mountWorker(main)
  const first = (await worker.request('timeline.load', { wait: true, days: 0 })) as TimelineData
  assert.ok(first.threads.length > 5)
  assert.deepEqual(first.avatars?.kawa, { mascot: 'E1', color: '#f8cfa8' })
  assert.ok(first.sources.some((s) => s.id === 'avatars' && s.ok))
  assert.ok(first.sources.length >= 5)
  assert.ok(first.fetchedAt > 0)
  assert.equal(first.refreshing, false)
  const n = calls.length
  await worker.request('timeline.load', { days: 0 })
  assert.equal(calls.length, n, 'second load within 15 s is cached')
  await worker.request('timeline.load', { force: true, wait: true, days: 0 })
  assert.ok(calls.length > n, 'force re-reads')
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('answers at once from the saved snapshot, then re-reads in the background and posts', async () => {
  const calls: string[][] = []
  main.setCliRunnerForTests(fixtureCli(calls))
  main.setAvatarReaderForTests(fixtureAvatarReader())
  let saved: string | null = null
  main.setSnapshotIoForTests({ load: () => saved, save: (t) => (saved = t) })
  // A first worker with nothing saved: answers empty at once, fills in the background.
  let worker = await mountWorker(main)
  const cold = (await worker.request('timeline.load', {})) as TimelineData
  assert.equal(cold.threads.length, 0)
  assert.equal(cold.refreshing, true)
  assert.equal(cold.fetchedAt, 0)
  const full = (await worker.request('timeline.load', { wait: true })) as TimelineData
  assert.ok(full.threads.length > 3)
  assert.equal(full.refreshing, false)
  assert.ok(saved, 'the finished refresh was saved')
  assert.ok(worker.posts.some((p) => p.event === 'timeline.changed'))
  await worker.deactivate()

  // A new worker an hour later (Orca restarted, panel reopened): the saved timeline comes back
  // before any read.
  saved = String(saved as unknown).replace(/"(at|tried)":(\d+)/g, (_: string, k: string, n: string) => `"${k}":${Number(n) - 3_600_000}`)
  const before = calls.length
  let release: () => void = () => {}
  const gate = new Promise<void>((r) => (release = r))
  const base = fixtureCli(calls)
  main.setCliRunnerForTests(async (args) => {
    await gate
    return base(args)
  })
  worker = await mountWorker(main)
  const warm = (await worker.request('timeline.load', {})) as TimelineData
  assert.equal(warm.threads.length, full.threads.length)
  assert.equal(warm.refreshing, true, 'and says it is updating')
  assert.ok(warm.pending?.includes('Bot 間のメッセージ'))
  const peek = (await worker.request('timeline.load', { peek: true })) as TimelineData
  assert.equal(peek.threads.length, full.threads.length)
  release()
  const done = (await worker.request('timeline.load', { wait: true })) as TimelineData
  assert.equal(done.refreshing, false)
  assert.ok(calls.length > before)
  await worker.deactivate()
  main.setSnapshotIoForTests(null)
})

test('only the last 7 days by default; asking for more shows the older threads', async () => {
  main.setCliRunnerForTests(fixtureCli())
  main.setAvatarReaderForTests(fixtureAvatarReader())
  const worker = await mountWorker(main)
  const all = (await worker.request('timeline.load', { wait: true, days: 0 })) as TimelineData
  const week = (await worker.request('timeline.load', { wait: true, days: 7 })) as TimelineData
  assert.equal(week.days, 7)
  assert.equal(all.olderCount, 0)
  // The fixture's dates are fixed; how many fall in the last 7 days depends on today.
  assert.equal(week.threads.length + (week.olderCount ?? 0), all.threads.length)
  await worker.deactivate()
})

test('never runs a command that changes anything', async () => {
  const calls: string[][] = []
  main.setCliRunnerForTests(fixtureCli(calls))
  main.setAvatarReaderForTests(fixtureAvatarReader())
  const worker = await mountWorker(main)
  await worker.request('timeline.load', { force: true, wait: true })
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

test('the snapshot lives in the plugin data folder, or ~/.orca when that is missing', () => {
  const folder = main.snapshotFolder({ APPDATA: 'Z:/nowhere' }, 'win32', 'Z:/home')
  assert.equal(folder.split('\\').join('/'), 'Z:/home/.orca/plugin-cache/bot-timeline')
  assert.equal(main.normDays(undefined), 7)
  assert.equal(main.normDays(0), 0)
  assert.equal(main.normDays(30), 30)
  assert.equal(main.normDays(-1), 7)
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
  assert.equal(((await worker.request('timeline.load', { wait: true })) as TimelineData).avatars?.kawa.mascot, 'E1')
  mascot = 'B1'
  assert.equal(((await worker.request('timeline.load', { force: true, wait: true })) as TimelineData).avatars?.kawa.mascot, 'B1')
  main.setAvatarReaderForTests(() => {
    throw new Error('EACCES')
  })
  const failed = (await worker.request('timeline.load', { force: true, wait: true, days: 0 })) as TimelineData
  assert.deepEqual(failed.avatars, {})
  assert.ok(failed.threads.length > 5)
  assert.ok(failed.sources.some((s) => s.id === 'avatars' && !s.ok && s.error === 'EACCES'))
  await worker.deactivate()
})

test('meetings.load lists meetings, sends the selected one in full, and re-reads every time', async () => {
  let files = meetingFiles()
  let reads = 0
  main.setMeetingsReaderForTests(() => {
    reads++
    return readMeetingTexts(files)
  })
  main.setAvatarReaderForTests(fixtureAvatarReader())
  const calls: string[][] = []
  main.setCliRunnerForTests(fixtureCli(calls))
  const worker = await mountWorker(main)
  const list = (await worker.request('meetings.load', {})) as MeetingsData
  assert.equal(list.meetings.length, 3)
  assert.equal(list.broken.length, 1)
  assert.equal(list.selected, null)
  assert.deepEqual(list.avatars?.kawa, { mascot: 'E1', color: '#f8cfa8' })
  const one = (await worker.request('meetings.load', { selected: '2026-12-03-video-topics.json' })) as MeetingsData
  assert.equal(one.selected?.entries.length, 8)
  files = {}
  const empty = (await worker.request('meetings.load', { selected: '2026-12-03-video-topics.json' })) as MeetingsData
  assert.equal(empty.meetings.length, 0)
  assert.equal(empty.selected, null)
  assert.equal(reads, 3)
  assert.deepEqual(calls, [], 'the meetings panel never runs the orca CLI')
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('meetings.load survives a reader that throws', async () => {
  main.setMeetingsReaderForTests(() => {
    throw new Error('EPERM')
  })
  main.setAvatarReaderForTests(fixtureAvatarReader())
  const worker = await mountWorker(main)
  const r = (await worker.request('meetings.load', {})) as MeetingsData
  assert.deepEqual(r.meetings, [])
  assert.ok(r.sources.some((s) => s.id === 'meetings' && !s.ok && s.error === 'EPERM'))
  await worker.deactivate()
})
