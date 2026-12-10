import { afterEach, assert, hostError, mockHost, mount, test, type TestPanel, type TreeSnapshot } from 'orca/testing'
import { demoMeetings, meetingFiles, SHAPED_MEETING } from './meeting-fixtures'
import * as panelModule from './meetings-panel'

let panel: TestPanel | undefined
afterEach(() => panel?.unmount())

const FULL = '2026-12-03-video-topics.json'

type OpenInput = { bot: string; workspaceId?: string | null; chatId?: string | null; preferHomeChat?: boolean }

async function open(
  options: {
    files?: Record<string, string>
    selected?: string
    visibleBots?: string[] | null
    calls?: (string | null | undefined)[]
    openCalls?: OpenInput[]
    openHandler?: (input: OpenInput) => { opened: boolean; via: 'workspace' | 'chat'; error?: string }
  } = {}
) {
  const host = mockHost({
    requests: {
      'meetings.load': (input: { selected?: string | null; bots?: string[] | null }) => {
        options.calls?.push(input?.selected)
        return demoMeetings(input?.selected ?? null, options.files, input?.bots)
      },
      'bots.open': (input: OpenInput) => {
        options.openCalls?.push(input)
        return options.openHandler ? options.openHandler(input) : { opened: true, via: 'chat' as const }
      }
    }
  })
  panel = await mount(panelModule, {
    host,
    persisted: { plugin: {
      ...(options.selected ? { selectedMeeting: options.selected } : {}),
      ...(options.visibleBots !== undefined ? { visibleMeetingBots: options.visibleBots } : {})
    } }
  })
  return panel
}

const tree = (p: TestPanel) => JSON.stringify(p.tree())
const has = (p: TestPanel, s: string) => tree(p).includes(s)

function chatRow(node: TreeSnapshot | string | null, speaker: string): TreeSnapshot | undefined {
  if (!node || typeof node === 'string') return
  const children = node.children ?? []
  const hasAvatar = children.some((child) => typeof child !== 'string' && child.props?.height === 32)
  if (node.type === 'Row' && hasAvatar && JSON.stringify(node).includes(`"children":["${speaker}"]`)) return node
  for (const child of children) {
    const row = chatRow(child, speaker)
    if (row) return row
  }
}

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

test('opening a meeting asks the worker for it and shows header, agenda, chat by round', async () => {
  const calls: (string | null | undefined)[] = []
  const p = await open({ calls })
  await p.press({ label: '「動画 Topic 会議（2026-12-03）」を開く' })
  assert.equal(calls.at(-1), FULL)
  // header and participants with roles
  for (const s of ['医学・一次情報', '構成・技術', '議長']) assert.ok(has(p, s), s)
  // compact agenda: field chip + title; sources as short labels inside 候補にした理由と出典
  assert.ok(has(p, 'AVF 成熟不全をエコーで早く見つける'))
  assert.ok(has(p, '"VA"') && has(p, '"心電図"'))
  assert.ok(has(p, '候補にした理由と出典'))
  assert.ok(has(p, 'https://pubmed.ncbi.nlm.nih.gov/10000001/') && has(p, '"PMID 10000001"'))
  assert.ok(has(p, 'https://doi.org/10.9999/fake.ecg.2026'))
  assert.ok(has(p, '"example.org"'), 'a URL shows as its domain')
  // round dividers in plain words, in order
  const t = tree(p)
  const order = ['議題提示', '1回目の意見', '2回目の反論', 'まとめ'].map((r) => t.indexOf(`"${r}"`))
  assert.ok(order.every((i, k) => i >= 0 && (k === 0 || i > order[k - 1])), order.join(','))
  // stance chips (結論 is the default and not shown) and the reply line
  for (const s of ['賛成', '反対', '質問', '補足']) assert.ok(has(p, `"${s}"`), s)
  assert.ok(has(p, '↳ Topic research（1回目の意見）への返事：'))
  // no bare agenda ids in what the owner reads
  assert.ok(!/[^A-Za-z0-9/_.-]t[123][^A-Za-z0-9_]/.test(t.replace(/"(key|value|src|href)":"[^"]*"/g, '')), 'no bare t1/t2/t3')
  assert.deepEqual(p.errors, [])
})

test('waiting for the owner: the summary is pinned first: decided, outline, why, question, then details', async () => {
  const p = await open({ selected: FULL })
  const t = tree(p)
  const at = (s: string) => t.indexOf(s)
  const decided = at('決まったこと')
  assert.ok(decided >= 0)
  assert.ok(at('「AVF 成熟不全をエコーで早く見つける」で作る') > decided)
  assert.ok(at('オーナーへの質問：これで作る／別の候補にする／見送る') > decided)
  const details = at('結論の詳細（構成案・理由・意見が分かれた点）')
  assert.ok(details > at('オーナーへの質問'))
  assert.ok(at('構成案') > details && at('エコーで見る 3 点') > at('構成案'))
  assert.ok(at('なぜこの案か（kawa のまとめ）') > at('構成案'))
  assert.ok(at('"意見が分かれた点"') > at('なぜこの案か'))
  // the conversation comes right after the pinned summary; the agenda is folded below it
  assert.ok(at('会議の会話') > details && at('候補だった議題') > at('会議の会話'))
  for (const s of ['理由：国内で使える製品がなく', '「AI案」を次回に回すか']) assert.ok(has(p, s), s)
})

test('filter the chat by agenda topic', async () => {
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
  assert.ok(!has(p, '決まったこと'))
  await p.press({ text: '← 会議の一覧' })
  assert.ok(has(p, '動画 Topic 会議（2026-11-27）'))
  assert.deepEqual(p.persisted.plugin.selectedMeeting, '')
})

test('a decided meeting shows the owner decision in the summary', async () => {
  const p = await open({ selected: '2026-11-27-video-topics.json' })
  const t = tree(p)
  assert.ok(t.indexOf('オーナーの判断"') < t.indexOf('会議の会話'))
  assert.ok(has(p, '「プロンプトの基本」で進める'))
  assert.ok(!has(p, 'オーナーへの質問'))
  assert.ok(has(p, '"オーナーの判断"'), 'the round in plain words')
  assert.ok(has(p, '"assets/actors/owner.png"'), 'owner badge for the owner entry')
})

const SHAPED = '2026-12-05-video-topics.json'
const shapedFiles = () => ({ ...meetingFiles(), [SHAPED]: JSON.stringify(SHAPED_MEETING) })

test('the shape kawa writes now: title headline, chosen sentence and outline list, ids resolved', async () => {
  const p = await open({ selected: SHAPED, files: shapedFiles() })
  const t = tree(p)
  assert.ok(has(p, '心電図から AI は誰を拾えるか ── 精度の正しい読み方'))
  assert.ok(has(p, '「AI が心電図から弁膜症を見つける時代」と「医療 AI の論文の読み方」を 1 本にまとめる'))
  assert.ok(has(p, '構成案（3 枚）') && has(p, '1. つかみ') && has(p, '3. まとめ'))
  assert.ok(t.indexOf('"採用"') >= 0 && t.indexOf('"見送り"') >= 0, 'agenda rows marked')
  assert.ok(has(p, '"children":["example.org"]'), 'a long URL shows as its domain')
  assert.ok(!has(p, '"children":["https://www.example.org/'), 'never as the raw URL')
  // "2回目 反論" is the second round, not an unknown one after まとめ
  assert.ok(t.indexOf('"2回目の反論"') < t.lastIndexOf('"まとめ"'))
  assert.ok(!/[「\s：]t[124][^A-Za-z0-9_]/.test(t.replace(/"(key|value|src|href)":"[^"]*"/g, '')), 'no bare ids')
  assert.deepEqual(p.errors, [])
})

test('renamed bots keep their mascots: by bot.json name, by folder name; unknown gets a letter', async () => {
  const p = await open({ selected: SHAPED, files: shapedFiles() })
  assert.ok(has(p, '"assets/mascots/G1-b3dbf4.png"'), 'Mendako')
  assert.ok(has(p, '"assets/mascots/J1-f8cfa8.png"'), 'Kani')
  // the entry written as "antigravity" (the folder) also gets Mendako's mascot
  const row = chatRow(p.tree(), 'antigravity')
  assert.ok(JSON.stringify(row?.children?.at(-1)).includes('assets/mascots/G1-b3dbf4.png'), 'mascot next to antigravity')
})

test('the chair speaks from the left and the other speakers from the right', async () => {
  const files = shapedFiles()
  const meeting = JSON.parse(files[SHAPED])
  meeting.chair = 'Mendako'
  files[SHAPED] = JSON.stringify(meeting)
  const openCalls: OpenInput[] = []
  const p = await open({ selected: SHAPED, files, openCalls })
  const snapshot = p.tree()
  const chair = chatRow(snapshot, 'Mendako')
  const participant = chatRow(snapshot, 'kawa')
  assert.equal(chair?.props?.justify, 'start')
  assert.equal(participant?.props?.justify, 'end')
  assert.equal(chatRow(snapshot, 'antigravity')?.props?.justify, 'start', 'the chair can also speak under a former name')
  assert.ok(JSON.stringify(chair?.children?.[0]).includes('"type":"Image"'), 'chair mascot comes first')
  assert.ok(JSON.stringify(participant?.children?.at(-1)).includes('"type":"Image"'), 'participant mascot comes last')
  assert.ok(JSON.stringify(chair?.children?.[1]).includes('"align":"start"'))
  assert.ok(JSON.stringify(participant?.children?.[0]).includes('"align":"end"'))
  assert.equal(p.find({ type: 'Row', text: /↳ Kani（1回目の意見）への返事/ })?.props.justify, 'start')
  await p.press({ type: 'Button', text: 'Mendako のチャット' })
  assert.equal(openCalls.at(-1)?.bot, 'Mendako')
})

test('a chat: one header per run of a speaker, a bubble per paragraph, notes folded, reply quoted', async () => {
  const p = await open({ selected: SHAPED, files: shapedFiles() })
  const t = tree(p)
  // Kani's messages a minute apart share one header (one Link in the chat section)
  const chatPart = t.slice(t.indexOf('会議の会話'))
  assert.equal(chatPart.split('"type":"Link","props":{"onPress":"[handler]"},"children":["Kani"]').length - 1, 1)
  // 発言: three paragraphs → three bubbles, in spoken words; the メモ is behind メモと出典
  for (const s of ['Kani です。結論から言うと', '根拠は外部検証まであって', 'Mendako さん、見出しに数字を出すなら']) assert.ok(has(p, s), s)
  assert.ok(!has(p, '## 発言') && !has(p, '## メモ'), 'the headings are not shown')
  const memo = t.indexOf('"title":"メモと出典"')
  assert.ok(memo >= 0 && t.indexOf('メモの 4 行目') > memo, 'notes inside メモと出典')
  assert.ok((t.match(/"radius":"lg"/g) ?? []).length >= 3, 'bubbles')
  // an old-style long report: its start in a bubble, the rest behind 全文を見る
  assert.ok(has(p, '"title":"全文を見る"'))
  // a reply quotes one plain line of the message it answers
  assert.ok(has(p, '↳ Kani（1回目の意見）への返事：Kani です。結論から言うと「心電図案」を推します。'))
  assert.deepEqual(p.errors, [])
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

test('a meeting excluded by the Bot setting returns to the list without a missing-file warning', async () => {
  const p = await open({ selected: FULL, visibleBots: ['Kani'] })
  assert.ok(has(p, '指定した Bot の会議はありません'))
  assert.ok(!has(p, 'この会議の記録は見つかりません'))
  assert.equal(p.persisted.plugin.selectedMeeting, '')
})

test('the Bot checkboxes start checked, persist a selection, and can restore all meetings', async () => {
  const files = { ...meetingFiles(), 'other.json': '{"title":"別の Bot の会議","chair":"antigravity"}' }
  const picker = { type: 'Collapsible', label: '表示する Bot' }
  const checkbox = { type: 'Checkbox', label: 'Mendako' }
  const p = await open({ files })
  await p.toggle(picker)
  assert.equal(p.valueOf(checkbox), true)
  assert.equal(p.valueOf({ type: 'Checkbox', label: 'kawa' }), true)
  assert.equal(p.valueOf({ type: 'Checkbox', label: 'Kani' }), true, 'a known Bot can be selected before it chairs a meeting')
  assert.ok(has(p, '"assets/mascots/J1-f8cfa8.png"'), 'Kani has a mascot in the picker even without a meeting')
  await p.toggle(checkbox)
  assert.ok(!has(p, '別の Bot の会議'))
  await p.press({ type: 'Button', text: 'すべて外す' })
  assert.ok(has(p, '指定した Bot の会議はありません'))
  await p.toggle(checkbox)
  assert.ok(has(p, '別の Bot の会議') && !has(p, '動画 Topic 会議（2026-12-03）'))
  const saved = p.persisted.plugin.visibleMeetingBots as string[]
  assert.deepEqual(saved, ['mendako'])
  await p.unmount()

  const reopened = await open({ files, visibleBots: saved })
  assert.ok(has(reopened, '別の Bot の会議') && !has(reopened, '動画 Topic 会議（2026-12-03）'))
  await reopened.toggle(picker)
  await reopened.press({ type: 'Button', text: 'すべて表示' })
  assert.ok(has(reopened, '動画 Topic 会議（2026-12-03）'))
  assert.equal(reopened.persisted.plugin.visibleMeetingBots, null)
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

test('chat jump buttons in Summary (waiting-owner & decided), MeetingHeader, MeetingCard, and speaker links call bots.open', async () => {
  // 1. waiting-owner meeting: Summary has warning solid "kawa のチャットで返事する", header has "kawa のチャット", speakers are Links
  const openCalls: OpenInput[] = []
  const p = await open({ selected: FULL, openCalls })
  const replyBtn = p.find({ type: 'Button', text: 'kawa のチャットで返事する' })
  assert.ok(replyBtn, 'waiting-owner summary button')
  assert.equal(replyBtn!.props.variant, 'solid')
  assert.equal(replyBtn!.props.tone, 'warning')
  assert.equal(replyBtn!.props.icon, 'open-external')
  await p.press(replyBtn!)
  assert.deepEqual(openCalls.at(-1), { bot: 'kawa', chatId: null, preferHomeChat: true })

  // Header button
  await p.press({ type: 'Button', text: 'kawa のチャット' })
  assert.deepEqual(openCalls.at(-1), { bot: 'kawa', chatId: null, preferHomeChat: true })

  // Participant Link in header & speaker Link in chat
  const ttsLinks = p.findAll({ type: 'Link', text: 'TTS check' })
  assert.ok(ttsLinks.length >= 2, 'participant link and chat speaker link')
  await p.press(ttsLinks[0])
  assert.deepEqual(openCalls.at(-1), { bot: 'TTS check', chatId: null, preferHomeChat: true })
  await p.press(ttsLinks[ttsLinks.length - 1])
  assert.deepEqual(openCalls.at(-1), { bot: 'TTS check', chatId: null, preferHomeChat: true })
  await p.unmount()

  // 2. decided meeting: Summary has accent solid "kawa のチャットを開く", owner speaker is NOT a Link
  const decidedCalls: OpenInput[] = []
  const p2 = await open({ selected: '2026-11-27-video-topics.json', openCalls: decidedCalls })
  const openBtn = p2.find({ type: 'Button', text: 'kawa のチャットを開く' })
  assert.ok(openBtn, 'decided summary button')
  assert.equal(openBtn!.props.variant, 'solid')
  assert.equal(openBtn!.props.tone, 'accent')
  assert.equal(openBtn!.props.icon, 'open-external')
  await p2.press(openBtn!)
  assert.deepEqual(decidedCalls.at(-1), { bot: 'kawa', chatId: null, preferHomeChat: true })
  assert.equal(p2.find({ type: 'Link', text: 'オーナー' }), null, 'owner is not a bot link')
  await p2.unmount()

  // 3. Meeting list card IconButton jumps directly (passing chatId when present in JSON)
  const listCalls: OpenInput[] = []
  const files = meetingFiles()
  const fullObj = JSON.parse(files[FULL])
  fullObj.chatId = 'chat-meeting-kawa'
  files[FULL] = JSON.stringify(fullObj)
  const p3 = await open({ files, openCalls: listCalls })
  const cardChatBtns = p3.findAll({ type: 'IconButton', label: 'kawa のチャットを開く' })
  assert.equal(cardChatBtns.length, 3)
  await p3.press(cardChatBtns[1]) // FULL is second newest (2026-12-03)
  assert.deepEqual(listCalls.at(-1), { bot: 'kawa', chatId: 'chat-meeting-kawa', preferHomeChat: false })
  assert.deepEqual(p3.errors, [])
})

test('failed bots.open shows a warning callout that can be dismissed', async () => {
  const p = await open({
    selected: FULL,
    openHandler: () => ({ opened: false, via: 'chat', error: 'チャットが見つかりません' })
  })
  await p.press({ type: 'Button', text: 'kawa のチャットで返事する' })
  assert.ok(has(p, 'チャットを開けませんでした'))
  assert.ok(has(p, 'チャットが見つかりません'))
  await p.press({ type: 'Button', text: '閉じる' })
  assert.ok(!has(p, 'チャットを開けませんでした'))
  assert.deepEqual(p.errors, [])
})
