import { afterEach, assert, hostError, mockHost, mount, test, type TestPanel } from 'orca/testing'
import { demoTimeline } from './demo'
import { KAWA_CHAT, TTS_CHAT } from './fixtures'
import { actorIcon } from './icons'
import type { TimelineData } from './model'
import * as panelModule from './panel'

let panel: TestPanel | undefined
let demoData: Awaited<ReturnType<typeof demoTimeline>> | undefined
demoTimeline().then((d) => (demoData = d))
afterEach(() => panel?.unmount())

type Load = { force?: boolean; peek?: boolean; days?: number }
type OpenInput = { bot: string; workspaceId?: string | null; chatId?: string | null; preferHomeChat?: boolean }

async function open(
  loads: Load[] = [],
  answer?: (input: Load) => TimelineData,
  openOptions?: {
    calls?: OpenInput[]
    handler?: (input: OpenInput) => { opened: boolean; via: 'workspace' | 'chat'; error?: string }
  }
) {
  const data = await demoTimeline()
  const host = mockHost({
    requests: {
      'timeline.load': (input: Load) => {
        loads.push(input ?? {})
        return answer ? answer(input ?? {}) : data
      },
      'bots.open': (input: OpenInput) => {
        openOptions?.calls?.push(input)
        return openOptions?.handler ? openOptions.handler(input) : { opened: true, via: 'chat' as const }
      }
    }
  })
  panel = await mount(panelModule, { host })
  return panel
}

/** Text anywhere in the drawn tree, props (titles) included. */
const has = (p: TestPanel, s: string) => JSON.stringify(p.tree()).includes(s)

test('shows the timeline in Japanese, newest day first, with summary counts', async () => {
  const p = await open()
  assert.ok(p.find({ text: 'Bot タイムライン' }))
  assert.ok(p.find({ text: /^今日 ・ |月\d+日（/ }))
  assert.ok(has(p, '返事待ち 2'), 'open question + escalation')
  assert.ok(has(p, '失敗・ブロッカー 3'))
  assert.ok(has(p, 'あなたの判断が必要な Item'))
  assert.ok(p.find({ text: 'TTS 未作成チェック' }))
  assert.ok(p.find({ text: 'kawa' }))
  assert.ok(p.find({ text: 'TTS check' }))
  assert.ok(p.find({ text: /Item #9/ }))
  assert.deepEqual(p.errors, [])
  assert.deepEqual(p.refusals, [])
})

test('the reply sits inside its question, marked with ↳', async () => {
  const p = await open()
  const tree = JSON.stringify(p.tree())
  const q = tree.indexOf('TTS 未作成チェック"')
  const r = tree.indexOf('Re: TTS 未作成チェック')
  assert.ok(q >= 0 && r > q)
  assert.ok(tree.slice(q, r).includes('↳'))
})

test('filters by kind, bot and text, and toggles 要確認だけ', async () => {
  const p = await open()
  await p.select({ label: '種類' }, 'automation')
  assert.equal(p.find({ text: 'TTS 未作成チェック' }), null)
  assert.ok(p.find({ text: /TTS 未作成チェック（毎日12時）/ }))
  await p.select({ label: '種類' }, 'all')

  await p.select({ label: 'Bot' }, 'Topic research')
  assert.ok(p.find({ text: '今週の VA トピックは？' }))
  assert.equal(p.find({ text: 'TTS 未作成チェック' }), null)
  await p.select({ label: 'Bot' }, 'all')

  await p.type({ label: '検索' }, '条件未達')
  assert.ok(p.find({ text: '画像生成は条件未達' }))
  assert.equal(p.find({ text: '今週の VA トピックは？' }), null)
  await p.type({ label: '検索' }, '存在しない言葉', { replace: true })
  assert.ok(has(p, '条件に合うやり取りはありません'))
  await p.type({ label: '検索' }, '', { replace: true })

  await p.toggle({ label: '要確認だけ' })
  assert.equal(p.find({ text: 'TTS 未作成チェック' }), null)
  assert.ok(p.find({ text: '今週の VA トピックは？' }))
  await p.toggle({ label: '要確認だけ' })
  assert.deepEqual(p.errors, [])
})

test('each exchange is a card with a kind icon and a badge per sender and recipient', async () => {
  const p = await open()
  const tree = JSON.stringify(p.tree())
  for (const kind of ['request', 'question', 'reply', 'report', 'automation']) {
    assert.ok(tree.includes(`assets/kinds/${kind}.png`), kind)
  }
  // Bots with an Orca mascot show it on their avatar colour; the others keep the initial badge.
  assert.ok(tree.includes('"assets/mascots/E1-f8cfa8.png"'), 'kawa mascot')
  assert.ok(tree.includes('"assets/mascots/I1-b3dbf4.png"'), 'TTS check mascot on the default colour')
  assert.ok(tree.includes(`"${actorIcon('Topic research')}"`), 'initial badge for a bot without a mascot')
  assert.ok(!tree.includes(`"${actorIcon('kawa')}"`), 'no initial badge for kawa')
  assert.ok(tree.includes('"assets/actors/worker.png"'), 'worker badge')
  assert.ok(tree.includes('"assets/actors/automation.png"'), 'automation badge')
  // Blocked or failed threads keep a red card, waiting ones a yellow card.
  assert.ok(/"border":"danger"/.test(tree))
  assert.ok(/"border":"warning"/.test(tree))
  assert.deepEqual(p.errors, [])
})

test('refresh forces a re-read', async () => {
  const loads: Load[] = []
  const p = await open(loads)
  await p.press({ label: '更新' })
  assert.equal(loads.at(-1)?.force, true)
})

test('a failed load shows the error in Japanese', async () => {
  const host = mockHost({
    requests: {
      'timeline.load': () => {
        throw hostError('action_failed', 'orca が見つかりません')
      }
    }
  })
  panel = await mount(panelModule, { host })
  assert.ok(has(panel, '読み込めませんでした'))
  assert.ok(has(panel, 'orca が見つかりません'))
})

test('shows the last timeline at once with 更新中…, and swaps in the new one when the worker posts', async () => {
  const demo = await demoTimeline()
  let current: TimelineData = { ...demo, threads: demo.threads.slice(0, 1), refreshing: true, pending: ['Items'] }
  const loads: Load[] = []
  const p = await open(loads, () => current)
  assert.ok(has(p, '更新中…'))
  assert.equal(loads[0].days, 7, 'the last 7 days by default')
  assert.equal(loads[0].peek, false)
  current = { ...demo, refreshing: false }
  await p.post('timeline.changed', { refreshing: false, pending: [] })
  assert.equal(loads.at(-1)?.peek, true, 'a post only collects; it never starts another read')
  assert.ok(!has(p, '更新中…'))
  assert.ok(p.find({ text: 'TTS 未作成チェック' }))
  assert.deepEqual(p.errors, [])
})

test('the very first open, with nothing saved yet, shows a skeleton and what is loading', async () => {
  const p = await open([], () => ({ threads: [], bots: [], needsYou: [], sources: [], fetchedAt: 0, refreshing: true, pending: ['Bot 間のメッセージ'] }))
  assert.ok(has(p, '読み込み中：Bot 間のメッセージ'))
  assert.ok(!has(p, 'まだやり取りがありません'))
})

test('もっと見る asks for 30 days, then everything', async () => {
  const loads: Load[] = []
  const p = await open(loads, (input) => ({ ...demoData!, days: input.days ?? 7, olderCount: input.days ? 3 : 0 }))
  assert.ok(has(p, 'もっと見る（30 日分・前のやり取り 3 件）'))
  await p.press({ text: /もっと見る/ })
  assert.equal(loads.at(-1)?.days, 30)
  assert.ok(has(p, 'もっと見る（すべて・前のやり取り 3 件）'))
  await p.press({ text: /もっと見る/ })
  assert.equal(loads.at(-1)?.days, 0)
  assert.ok(!has(p, 'もっと見る'))
})

test('chat jump buttons in needsYou, ThreadView, and Actor links call bots.open with chatId', async () => {
  const openCalls: OpenInput[] = []
  const p = await open([], undefined, { calls: openCalls })

  // 1. needsYou item button opens kawa with item's chatId
  const needsBtn = p.find({ type: 'Button', text: 'kawa を開く' })
  assert.ok(needsBtn, 'needsYou open button')
  assert.equal(needsBtn!.props.tone, 'warning')
  assert.equal(needsBtn!.props.icon, 'open-external')
  await p.press(needsBtn!)
  assert.deepEqual(openCalls.at(-1), { bot: 'kawa', chatId: KAWA_CHAT, preferHomeChat: false })

  // 2. ThreadView button opens target bot with chatId (e.g. TTS check)
  const ttsThreadBtn = p.find({ type: 'Button', text: 'TTS check のチャットを開く' })
  assert.ok(ttsThreadBtn, 'thread open button for TTS check')
  await p.press(ttsThreadBtn!)
  assert.deepEqual(openCalls.at(-1), { bot: 'TTS check', chatId: TTS_CHAT, preferHomeChat: false })

  // 3. Actor Link for from/to bot opens that bot's chat; non-bot actors are not Links
  const ttsLinks = p.findAll({ type: 'Link', text: 'TTS check' })
  assert.ok(ttsLinks.length >= 1)
  await p.press(ttsLinks[0])
  assert.deepEqual(openCalls.at(-1), { bot: 'TTS check', chatId: TTS_CHAT, preferHomeChat: false })

  assert.equal(p.find({ type: 'Link', text: 'worker' }), null, 'worker is not a link')
  assert.equal(p.find({ type: 'Link', text: '自動化' }), null, 'automation is not a link')
  assert.equal(p.find({ type: 'Link', text: 'オーナー' }), null, 'owner is not a link')
  assert.equal(p.find({ type: 'Link', text: 'コーディネーター' }), null, 'coordinator is not a link')
  assert.deepEqual(p.errors, [])
})

test('failed bots.open shows a warning callout that can be dismissed', async () => {
  const p = await open([], undefined, {
    handler: () => ({ opened: false, via: 'chat', error: 'ワークスペースが開けません' })
  })
  await p.press({ type: 'Button', text: 'kawa を開く' })
  assert.ok(has(p, 'チャットを開けませんでした'))
  assert.ok(has(p, 'ワークスペースが開けません'))
  await p.press({ type: 'Button', text: '閉じる' })
  assert.ok(!has(p, 'チャットを開けませんでした'))
  assert.deepEqual(p.errors, [])
})
