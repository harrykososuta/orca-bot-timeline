import { afterEach, assert, hostError, mockHost, mount, test, type TestPanel } from 'orca/testing'
import { demoMeetings, meetingFiles } from './meeting-fixtures'
import * as panelModule from './meetings-panel'

let panel: TestPanel | undefined
afterEach(() => panel?.unmount())

const FULL = '2026-12-03-video-topics.json'

async function open(options: { files?: Record<string, string>; selected?: string; calls?: (string | null | undefined)[] } = {}) {
  const host = mockHost({
    requests: {
      'meetings.load': (input: { selected?: string | null }) => {
        options.calls?.push(input?.selected)
        return demoMeetings(input?.selected ?? null, options.files)
      }
    }
  })
  panel = await mount(panelModule, {
    host,
    persisted: options.selected ? { plugin: { selectedMeeting: options.selected } } : undefined
  })
  return panel
}

const tree = (p: TestPanel) => JSON.stringify(p.tree())
const has = (p: TestPanel, s: string) => tree(p).includes(s)

test('the list: newest first, status badges, mascots, the broken file apart', async () => {
  const p = await open()
  assert.ok(p.find({ text: '会議タイムライン' }))
  const t = tree(p)
  const a = t.indexOf('動画 Topic 会議（2026-12-04）')
  const b = t.indexOf('動画 Topic 会議（2026-12-03）')
  const c = t.indexOf('動画 Topic 会議（2026-11-27）')
  assert.ok(a >= 0 && a < b && b < c, 'newest first')
  for (const s of ['進行中', 'オーナーの判断待ち', '決定', 'オーナーの判断待ちの会議 1 件']) assert.ok(has(p, s), s)
  assert.ok(has(p, '"assets/mascots/E1-f8cfa8.png"'), 'kawa mascot')
  assert.ok(has(p, '"assets/mascots/I1-b3dbf4.png"'), 'TTS check mascot')
  assert.ok(has(p, '読み込めない記録 1 件'))
  assert.ok(has(p, '2026-12-04-half.json'))
  assert.deepEqual(p.errors, [])
  assert.deepEqual(p.refusals, [])
})

test('opening a meeting asks the worker for it and shows header, agenda, timeline by round', async () => {
  const calls: (string | null | undefined)[] = []
  const p = await open({ calls })
  await p.press({ label: '「動画 Topic 会議（2026-12-03）」を開く' })
  assert.equal(calls.at(-1), FULL)
  // header and participants with roles
  for (const s of ['医学・一次情報', '構成・技術', '議長']) assert.ok(has(p, s), s)
  // agenda cards with field tags and links
  assert.ok(has(p, 'AVF 成熟不全をエコーで早く見つける'))
  assert.ok(has(p, '"VA"') && has(p, '"心電図"'))
  assert.ok(has(p, 'https://pubmed.ncbi.nlm.nih.gov/10000001/'))
  assert.ok(has(p, 'https://doi.org/10.9999/fake.ecg.2026'))
  // rounds in order
  const t = tree(p)
  const order = ['議題提示', '1回目 意見', '2回目 相互レビュー', 'まとめ'].map((r) => t.indexOf(`"${r}"`))
  assert.ok(order.every((i, k) => i >= 0 && (k === 0 || i > order[k - 1])), order.join(','))
  // stance chips and the reply link
  for (const s of ['賛成', '反対', '質問', '補足', '結論']) assert.ok(has(p, `"${s}"`), s)
  assert.ok(has(p, '↩ #2'), 'entry #5 answers #2')
  assert.ok(has(p, 'Topic research への返答'))
  assert.deepEqual(p.errors, [])
})

test('waiting for the owner: the decision comes first and shows chosen, disagreements, rejected, outline', async () => {
  const p = await open({ selected: FULL })
  const t = tree(p)
  const decision = t.indexOf('判断のために：オーナーの判断待ち')
  assert.ok(decision >= 0)
  assert.ok(decision < t.indexOf('"タイムライン"'), 'before the timeline')
  assert.ok(decision < t.indexOf('議題（候補'), 'before the agenda')
  for (const s of ['採用案', '意見が分かれた点', '論点 1', '見送り', '理由：国内で使える製品がなく', '構成案', 'エコーで見る 3 点']) assert.ok(has(p, s), s)
})

test('filter the timeline by agenda topic', async () => {
  const p = await open({ selected: FULL })
  assert.ok(has(p, '画面録画だけで作れる'))
  await p.select({ label: '議題で絞り込み' }, 't1')
  assert.ok(!has(p, '画面録画だけで作れる'), 't2 entry hidden')
  assert.ok(has(p, '計測の手順'))
  assert.ok(has(p, '公開されている教材動画'))
  await p.select({ label: '議題で絞り込み' }, 'all')
  assert.ok(has(p, '画面録画だけで作れる'))
})

test('a running meeting: no decision yet, skipped entries noted; back to the list', async () => {
  const p = await open({ selected: '2026-12-04-video-topics.json' })
  assert.ok(has(p, '会議は進行中です'))
  assert.ok(has(p, '読めない発言 1 件'))
  assert.ok(!has(p, '採用案'))
  await p.press({ text: '← 会議の一覧' })
  assert.ok(has(p, '動画 Topic 会議（2026-11-27）'))
  assert.deepEqual(p.persisted.plugin.selectedMeeting, '')
})

test('a decided meeting shows the owner decision at the end', async () => {
  const p = await open({ selected: '2026-11-27-video-topics.json' })
  const t = tree(p)
  assert.ok(t.indexOf('オーナーの判断"') > t.indexOf('"タイムライン"'))
  assert.ok(has(p, 'a1 で進める'))
  assert.ok(has(p, '"assets/actors/owner.png"'), 'owner badge for the owner entry')
})

test('a selected file that turned broken says so and shows the list', async () => {
  const files = meetingFiles()
  files[FULL] = '{"id":'
  const p = await open({ selected: FULL, files })
  assert.ok(has(p, 'この会議はいま読み込めない記録です'))
  assert.ok(has(p, '動画 Topic 会議（2026-12-04）'))
})

test('empty folder: まだ会議はありません', async () => {
  const p = await open({ files: {} })
  assert.ok(has(p, 'まだ会議はありません'))
  assert.deepEqual(p.errors, [])
})

test('only broken files: no empty state, the broken list instead', async () => {
  const p = await open({ files: { 'a.json': '' } })
  assert.ok(!has(p, 'まだ会議はありません'))
  assert.ok(has(p, '読み込めない記録 1 件'))
  assert.ok(has(p, '空のファイル'))
})

test('a failed load shows the error in Japanese', async () => {
  const host = mockHost({
    requests: {
      'meetings.load': () => {
        throw hostError('action_failed', '会議フォルダを読めません')
      }
    }
  })
  panel = await mount(panelModule, { host })
  assert.ok(has(panel, '読み込めませんでした'))
  assert.ok(has(panel, '会議フォルダを読めません'))
})
