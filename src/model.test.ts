import { assert, test } from 'orca/testing'
import { fixture, fixtureCli, KAWA_CHAT, TOPIC_CHAT, TTS_CHAT } from './fixtures'
import {
  ALL,
  buildTimeline,
  capBody,
  dayLabel,
  filterThreads,
  groupByDay,
  parseTime,
  preview,
  threadChatTarget,
  type Filter,
  type RawInput,
  type Thread
} from './model'
import { collect } from './refresh'

async function built() {
  const { raw } = await collect(fixtureCli())
  return buildTimeline(raw)
}

function thread(threads: Thread[], id: string): Thread {
  const t = threads.find((x) => x.id === id)
  assert.ok(t, `thread ${id} exists`)
  return t!
}

const noFilter: Filter = { bot: ALL, kind: ALL, query: '', attentionOnly: false, hideSkipped: false }

test('parses both timestamp formats as UTC', () => {
  assert.equal(parseTime('2026-12-04 02:53:04'), Date.UTC(2026, 11, 4, 2, 53, 4))
  assert.equal(parseTime('2026-12-04T03:07:29Z'), Date.UTC(2026, 11, 4, 3, 7, 29))
  assert.equal(parseTime('2026-12-04T03:07:29.016Z'), Date.UTC(2026, 11, 4, 3, 7, 29, 16))
  assert.equal(parseTime(1796353229755), 1796353229755)
  assert.equal(parseTime(''), 0)
  assert.equal(parseTime('nonsense'), 0)
})

test('preview flattens whitespace and caps length; capBody marks the cut', () => {
  assert.equal(preview('a\n\n b\tc'), 'a b c')
  assert.equal(preview('x'.repeat(200)).length, 141)
  assert.ok(capBody('y'.repeat(10), 5).endsWith('（長いので以下省略）'))
})

test('a question and its reply form one thread with bot names, oldest first', async () => {
  const t = thread((await built()).threads, 'msg_question')
  assert.deepEqual(
    t.entries.map((e) => [e.kind, e.from, e.to]),
    [
      ['question', 'kawa', 'TTS check'],
      ['reply', 'TTS check', 'kawa']
    ]
  )
  assert.equal(t.waiting, false)
  assert.equal(t.lastAt, parseTime('2026-12-04T03:01:57Z'))
})

test('an unanswered question is marked 返事待ち', async () => {
  const t = thread((await built()).threads, 'msg_open')
  assert.equal(t.waiting, true)
  assert.equal(t.entries[0].note, '返事待ち')
  assert.equal(t.entries[0].to, 'Topic research')
})

test('worker task → worker_done is one chain, linked to its item through the dispatch', async () => {
  const t = thread((await built()).threads, 'task:task_tts')
  assert.deepEqual(
    t.entries.map((e) => [e.kind, e.from, e.to, e.note ?? '']),
    [
      ['request', 'kawa', 'worker', ''],
      ['report', 'worker', 'kawa', '成功']
    ]
  )
  assert.equal(t.item?.number, 9)
  assert.equal(t.item?.statusLabel, '完了')
  assert.equal(t.working, false)
})

test('a report missing from the inbox is rebuilt from the task result', async () => {
  const t = thread((await built()).threads, 'task:task_report')
  assert.equal(t.entries.length, 2)
  assert.equal(t.entries[1].id, 'msg_pruned')
  assert.equal(t.entries[1].body, '27 番として追加しました。')
})

test('a dispatched task with no report is 作業中', async () => {
  const t = thread((await built()).threads, 'task:task_live')
  assert.equal(t.working, true)
  assert.equal(t.entries[0].note, '作業中')
})

test('failures and blockers are flagged', async () => {
  const { threads } = await built()
  const img = thread(threads, 'task:task_img')
  assert.equal(img.failed, true)
  assert.equal(img.entries[1].note, '失敗')
  assert.equal(img.entries[0].from, 'コーディネーター', 'run with no known owner')
  const esc = thread(threads, 'msg_escalation')
  assert.equal(esc.blocker, true)
  assert.equal(esc.entries[0].kind, 'question')
  assert.equal(esc.entries[0].from, 'worker')
  assert.equal(thread(threads, 'auto:run-c').failed, true)
})

test('automation runs name the automation, its bot and whether they ran', async () => {
  const { threads } = await built()
  const a = thread(threads, 'auto:run-a').entries[0]
  assert.equal(a.kind, 'automation')
  assert.equal(a.from, '自動化')
  assert.equal(a.to, 'kawa')
  assert.equal(a.subject, 'TTS 未作成チェック（毎日12時）（予定どおり）')
  assert.equal(a.body, 'TTS check に頼みました。')
  const b = thread(threads, 'auto:run-b')
  assert.equal(b.skipped, true)
  assert.match(b.entries[0].body, /事前チェック: node check\.mjs（終了コード 1）/)
})

test('item notices from orca:items read as the owner and carry the item', async () => {
  const t = thread((await built()).threads, 'msg_owner_done')
  assert.equal(t.entries[0].from, 'オーナー')
  assert.equal(t.entries[0].kind, 'status')
  assert.equal(t.item?.title, '2講義に TTS 音声を付ける')
})

test('needs-you items are listed; bots keep their configured order', async () => {
  const b = await built()
  assert.deepEqual(
    b.needsYou.map((i) => i.number),
    [12]
  )
  assert.deepEqual(b.bots.slice(0, 3), ['kawa', 'TTS check', 'Topic research'])
  assert.ok(b.bots.includes('worker'))
})

test('threads are newest first', async () => {
  const { threads } = await built()
  for (let i = 1; i < threads.length; i++) assert.ok(threads[i - 1].lastAt >= threads[i].lastAt)
  assert.equal(threads[0].id, 'task:task_live')
})

test('filters by bot, kind, text, attention and skipped runs', async () => {
  const { threads } = await built()
  const ids = (f: Partial<Filter>) => filterThreads(threads, { ...noFilter, ...f }).map((t) => t.id)
  assert.ok(ids({ bot: 'Topic research' }).every((id) => id === 'msg_open'))
  assert.deepEqual(ids({ kind: 'automation' }).sort(), ['auto:run-a', 'auto:run-b', 'auto:run-c'])
  assert.deepEqual(ids({ query: '未作成 tts' }).sort(), ['auto:run-a', 'msg_question'])
  assert.ok(!ids({ hideSkipped: true }).includes('auto:run-b'))
  const attention = ids({ attentionOnly: true }).sort()
  assert.deepEqual(attention, ['auto:run-c', 'msg_escalation', 'msg_open', 'task:task_img', 'task:task_live'])
  assert.deepEqual(ids({ query: '#9' }).sort(), ['msg_owner_done', 'task:task_tts'])
})

test('groups by local day and labels today / yesterday', () => {
  const now = new Date(2026, 11, 4, 15, 0).getTime()
  const mk = (id: string, at: number) => ({ id, lastAt: at }) as Thread
  const groups = groupByDay([mk('a', new Date(2026, 11, 4, 9).getTime()), mk('b', new Date(2026, 11, 3, 23).getTime()), mk('c', new Date(2026, 10, 30, 8).getTime())], now)
  assert.deepEqual(
    groups.map((g) => g.label),
    ['今日 ・ 12月4日（金）', '昨日 ・ 12月3日（木）', '11月30日（月）']
  )
  assert.equal(dayLabel(new Date(2025, 0, 2).getTime(), now), '2025年1月2日（木）')
})

test('survives missing sources and odd rows', () => {
  const raw: RawInput = {
    messages: [
      { id: 'm1', from_handle: 'orca_session_id:unknown-chat-id', to_handle: 'run:run_x', type: 'question', subject: '', body: '', payload: 'not json' },
      { id: 'm2', from_handle: 'someone', to_handle: 'owner', type: 'mystery', created_at: 'bad' },
      { from_handle: 'no id' } as never
    ],
    automationRuns: [{ id: 'r1', status: 'running' }]
  }
  const b = buildTimeline(raw)
  const m1 = b.threads.find((t) => t.id === 'm1')!
  assert.equal(m1.entries[0].from, 'チャット unknown-')
  assert.equal(m1.entries[0].to, 'コーディネーター')
  assert.equal(m1.entries[0].subject, '(件名なし)')
  assert.equal(b.threads.find((t) => t.id === 'm2')!.entries[0].kind, 'status')
  assert.equal(b.threads.find((t) => t.id === 'auto:r1')!.working, true)
  assert.equal(buildTimeline({}).threads.length, 0)
})

test('the fixture has one unanswered question, one live task and one needs-you item', () => {
  assert.equal(fixture.messages.filter((m) => m.type === 'question').length, 2)
})

test('Orca item notices are shown in Japanese', async () => {
  const { translateSubject } = await import('./model')
  assert.equal(translateSubject('Your owner marked it Done (item 8 "二重実行を止める")'), 'オーナーが 完了にしました（Item 8 "二重実行を止める"）')
  assert.equal(translateSubject('Your owner marked it Needs you (item 3 "x")'), 'オーナーが 要対応にしました（Item 3 "x"）')
  assert.equal(translateSubject('TTS 未作成チェック'), 'TTS 未作成チェック')
  const t = thread((await built()).threads, 'msg_owner_done')
  assert.equal(t.entries[0].subject, 'オーナーが 完了にしました（Item 9）')
})

test('entries and items keep chatIds, and threadChatTarget picks the best bot destination', async () => {
  const b = await built()
  // needsYou item carries its chatId
  assert.equal(b.needsYou[0].chatId, KAWA_CHAT)

  // Message between two bots keeps both fromChatId and toChatId; chatBot prefers `to`
  const q = thread(b.threads, 'msg_question')
  assert.equal(q.entries[0].fromChatId, KAWA_CHAT)
  assert.equal(q.entries[0].toChatId, TTS_CHAT)
  assert.equal(q.entries[0].chatBot, 'TTS check')
  assert.equal(q.entries[0].chatId, TTS_CHAT)
  assert.deepEqual(threadChatTarget(q), { bot: 'TTS check', chatId: TTS_CHAT })

  // Reply from TTS check to run_main (kawa): fromChatId is TTS_CHAT, to is kawa (no session id)
  assert.equal(q.entries[1].fromChatId, TTS_CHAT)
  assert.equal(q.entries[1].toChatId, undefined)
  assert.equal(q.entries[1].chatBot, 'kawa')

  // Unanswered question to Topic research
  const open = thread(b.threads, 'msg_open')
  assert.deepEqual(threadChatTarget(open), { bot: 'Topic research', chatId: TOPIC_CHAT })

  // Task linked to item #9 uses the item's bot and chatId
  const ttsTask = thread(b.threads, 'task:task_tts')
  assert.equal(ttsTask.item?.chatId, KAWA_CHAT)
  assert.equal(ttsTask.entries[0].chatBot, 'kawa')
  assert.equal(ttsTask.entries[0].chatId, KAWA_CHAT)
  assert.deepEqual(threadChatTarget(ttsTask), { bot: 'kawa', chatId: KAWA_CHAT })

  // Task without linked item falls back to run owner bot without chatId
  const liveTask = thread(b.threads, 'task:task_live')
  assert.deepEqual(threadChatTarget(liveTask), { bot: 'kawa' })

  // Automation run with bot + chatSessionId
  const autoA = thread(b.threads, 'auto:run-a')
  assert.equal(autoA.entries[0].chatBot, 'kawa')
  assert.equal(autoA.entries[0].chatId, KAWA_CHAT)
  assert.equal(autoA.entries[0].toChatId, KAWA_CHAT)
  assert.deepEqual(threadChatTarget(autoA), { bot: 'kawa', chatId: KAWA_CHAT })

  // Automation without bot and task without known owner return null
  assert.equal(threadChatTarget(thread(b.threads, 'auto:run-c')), null)
  assert.equal(threadChatTarget(thread(b.threads, 'task:task_img')), null)
})
