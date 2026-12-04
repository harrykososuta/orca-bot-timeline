import { afterEach, assert, hostError, mockHost, mount, test, type TestPanel } from 'orca/testing'
import { demoTimeline } from './demo'
import { actorIcon } from './icons'
import * as panelModule from './panel'

let panel: TestPanel | undefined
afterEach(() => panel?.unmount())

async function open(loads: { force?: boolean }[] = []) {
  const data = await demoTimeline()
  const host = mockHost({
    requests: {
      'timeline.load': (input: { force?: boolean }) => {
        loads.push(input ?? {})
        return data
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
  const loads: { force?: boolean }[] = []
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
