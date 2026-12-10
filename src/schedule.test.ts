// 自動化スケジュール (src/schedule.ts) and the worker's schedule.* handlers.
import { afterEach, assert, mockHost, mountWorker, test } from 'orca/testing'
import { buildSchedule, describeRrule, scheduleDayLabel, type ScheduleData } from './schedule'
import * as main from './worker'

afterEach(() => {
  main.setCliRunnerForTests(null)
  main.setAvatarReaderForTests(null)
})

test('describes the rules Orca writes', () => {
  assert.equal(describeRrule('FREQ=WEEKLY;BYDAY=SU;BYHOUR=7;BYMINUTE=0'), '毎週 日 7:00')
  assert.equal(describeRrule('FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=7;BYMINUTE=0'), '平日 7:00')
  assert.equal(describeRrule('FREQ=WEEKLY;BYDAY=SA,SU;BYHOUR=9;BYMINUTE=30'), '土日 9:30')
  assert.equal(describeRrule('FREQ=WEEKLY;BYDAY=WE,MO;BYHOUR=8;BYMINUTE=5'), '毎週 月・水 8:05')
  assert.equal(describeRrule('FREQ=HOURLY;BYMINUTE=0'), '毎時 0分')
  assert.equal(describeRrule('FREQ=HOURLY;INTERVAL=3'), '3時間ごと')
  assert.equal(describeRrule('FREQ=DAILY;BYHOUR=12;BYMINUTE=0'), '毎日 12:00')
  assert.equal(describeRrule('FREQ=MONTHLY;BYMONTHDAY=1;BYHOUR=7;BYMINUTE=0'), '毎月 1日 7:00')
  assert.equal(describeRrule(''), '予定なし（手動のみ）')
  assert.equal(describeRrule('FREQ=SECONDLY'), 'FREQ=SECONDLY')
})

test('joins automations with their latest run and bot, enabled first by next run', () => {
  const names = new Map([['b1', 'kawa']])
  const list = buildSchedule(
    [
      { id: 'a', name: 'Later', enabled: true, rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0', nextRunAt: 2000, bot: { botId: 'b1' }, agentId: 'claude' },
      { id: 'b', name: 'Paused', enabled: false, rrule: 'FREQ=DAILY', nextRunAt: 500 },
      { id: 'c', name: 'Sooner', enabled: true, rrule: 'FREQ=HOURLY;BYMINUTE=0', nextRunAt: 1000, lastRunAt: 50 }
    ],
    [
      { automationId: 'a', status: 'completed', startedAt: 100 },
      { automationId: 'a', status: 'failed', startedAt: 300, error: 'boom' },
      { automationId: 'c', status: 'skipped_precheck', createdAt: 200 }
    ],
    names
  )
  assert.deepEqual(
    list.map((e) => e.id),
    ['c', 'a', 'b']
  )
  const a = list.find((e) => e.id === 'a')!
  assert.equal(a.bot, 'kawa')
  assert.equal(a.lastOutcome, 'failed')
  assert.equal(a.lastError, 'boom')
  assert.equal(a.lastRunAt, 300)
  assert.equal(list[0].lastOutcome, 'skipped')
  assert.equal(list[2].bot, null)
})

test('groups by the day of the next run', () => {
  const now = new Date(2026, 11, 10, 9, 0).getTime()
  assert.equal(scheduleDayLabel(new Date(2026, 11, 10, 23, 0).getTime(), true, now), '今日')
  assert.equal(scheduleDayLabel(new Date(2026, 11, 11, 1, 0).getTime(), true, now), '明日')
  assert.equal(scheduleDayLabel(new Date(2026, 11, 13, 7, 0).getTime(), true, now), '12/13（日）')
  assert.equal(scheduleDayLabel(123, false, now), '停止中')
})

test('schedule.load reads the CLI read-only; setEnabled goes through automation.update', async () => {
  const calls: string[][] = []
  main.setCliRunnerForTests(async (args) => {
    calls.push(args)
    const key = args.slice(0, 2).join(' ')
    if (key === 'automations list')
      return { automations: [{ id: 'a1', name: 'AITopic', enabled: true, rrule: 'FREQ=WEEKLY;BYDAY=SU;BYHOUR=7;BYMINUTE=0', nextRunAt: 5, bot: { botId: 'b1' } }] }
    if (key === 'automations runs') return { runs: [{ automationId: 'a1', status: 'completed', startedAt: 3 }] }
    if (key === 'bot list') return { bots: [{ id: 'b1', name: 'Topic research' }] }
    throw new Error('unexpected ' + args.join(' '))
  })
  main.setAvatarReaderForTests(() => ({ avatars: {}, aliases: {}, folders: {}, source: { id: 'avatars', label: 'a', ok: true } }))
  const host = mockHost({ results: { 'automation.update': () => ({ updated: false, reason: 'cancelled' }) } })
  const worker = await mountWorker(main, { host })
  const d = (await worker.request('schedule.load')) as ScheduleData
  assert.equal(d.entries.length, 1)
  assert.equal(d.entries[0].rule, '毎週 日 7:00')
  assert.equal(d.entries[0].bot, 'Topic research')
  assert.equal(d.entries[0].lastOutcome, 'completed')
  assert.ok(calls.every((c) => ['automations list', 'automations runs', 'bot list'].includes(c.slice(0, 2).join(' '))))

  const res = await worker.request('schedule.setEnabled', { id: 'a1', enabled: false })
  assert.equal(res.updated, false)
  assert.match(res.reason ?? '', /取りやめ/)
  assert.deepEqual(host.callsOf('automation.update'), [{ automationId: 'a1', enabled: false }])
  await assert.rejects(worker.request('schedule.setEnabled', { id: '../x', enabled: true }))
  await worker.deactivate()
})
