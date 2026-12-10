import { afterEach, assert, hostError, mockHost, mount, test, type TestPanel } from 'orca/testing'
import type { BotChatsData, BotOpenResult, BotsData } from './bots'
import { demoBotChats, demoBotsData } from './bots-fixtures'
import * as panelModule from './bots-panel'

let panel: TestPanel | undefined
afterEach(() => panel?.unmount())

const tree = (p: TestPanel) => JSON.stringify(p.tree())
const has = (p: TestPanel, s: string) => tree(p).includes(s)
const unreadBells = (p: TestPanel) => p.findAll({ type: 'Image' }).filter((image) => image.props.src === 'assets/kinds/unread.png').map((image) => image.props.alt)

interface OpenOptions {
  data?: BotsData
  persisted?: { plugin?: Record<string, unknown> }
  loads?: ({ force?: boolean } | undefined)[]
  chatLoads?: string[]
  opens?: { bot: string; workspaceId?: string | null; chatId?: string | null }[]
  openAnswer?: (input: { bot: string; workspaceId?: string | null; chatId?: string | null }) => BotOpenResult
  chatsAnswer?: (bot: string) => BotChatsData
}

async function openPanel(options: OpenOptions = {}): Promise<TestPanel> {
  const host = mockHost({
    requests: {
      'bots.load': (input: { force?: boolean } | undefined) => {
        options.loads?.push(input)
        return options.data ?? demoBotsData()
      },
      'bots.chats': (input: { bot: string }) => {
        options.chatLoads?.push(input.bot)
        return options.chatsAnswer ? options.chatsAnswer(input.bot) : demoBotChats(input.bot)
      },
      'bots.open': (input: { bot: string; workspaceId?: string | null; chatId?: string | null }) => {
        options.opens?.push(input)
        return options.openAnswer ? options.openAnswer(input) : { opened: true, via: input.chatId ? 'chat' : 'workspace' }
      }
    }
  })
  panel = await mount(panelModule, { host, persisted: options.persisted })
  return panel
}

test('list view shows header counts, mascots, status badges, agent names and specialty', async () => {
  const chatLoads: string[] = []
  const p = await openPanel({ chatLoads })
  assert.ok(p.find({ text: 'Bots' }))
  for (const s of ['稼働中 1', '確認待ち 1', '未読 2', '稼働中', '確認待ち', '未読', '停止中', 'Claude', 'Codex', 'Antigravity', 'チャット 2件']) {
    assert.ok(has(p, s), s)
  }
  assert.ok(has(p, '"assets/mascots/E1-f8cfa8.png"'), 'kawa mascot')
  assert.ok(has(p, '"assets/mascots/J1-f8cfa8.png"'), 'Kani mascot')
  assert.deepEqual(unreadBells(p), ['kawa に未読があります', 'Kani に未読があります'])
  assert.deepEqual(chatLoads, [], 'bots.chats is not loaded until expanded')
  assert.deepEqual(p.errors, [])
  assert.deepEqual(p.refusals, [])
})

test('switches between list and grid views and persists the preference', async () => {
  const p = await openPanel()
  assert.ok(has(p, 'チャット一覧'), 'starts in list view')
  await p.press({ text: 'グリッド' })
  assert.ok(!has(p, 'チャット一覧'), 'grid view is compact without chat toggle')
  assert.ok(has(p, 'kawa') && has(p, 'Mendako'))
  assert.deepEqual(unreadBells(p), ['kawa に未読があります', 'Kani に未読があります'])
  assert.equal(p.persisted.plugin.botsView, 'grid')

  // Clicking a bot in grid view opens it
  await p.press({ text: 'リスト' })
  assert.ok(has(p, 'チャット一覧'))
  assert.equal(p.persisted.plugin.botsView, 'list')
  assert.deepEqual(p.errors, [])
})

test('sorts by recent activity and filters by search query', async () => {
  const p = await openPanel()
  const before = tree(p)
  assert.ok(before.indexOf('"Mendako"') < before.indexOf('"Topic research"'), 'default order keeps Mendako before Topic research')

  await p.select({ label: '並び順' }, 'recent')
  const after = tree(p)
  assert.ok(after.indexOf('"Topic research"') < after.indexOf('"Mendako"'), 'recent order puts Topic research first')
  assert.equal(p.persisted.plugin.botsSort, 'recent')

  await p.type({ label: '検索' }, 'TTS')
  assert.ok(has(p, 'TTS check'))
  assert.ok(!has(p, 'Mendako'))

  await p.type({ label: '検索' }, '該当なしワード', { replace: true })
  assert.ok(has(p, '条件に合う Bot はありません'))
  assert.deepEqual(p.errors, [])
})

test('clicking a bot opens it via bots.open, and grid click also opens it', async () => {
  const opens: { bot: string; workspaceId?: string | null; chatId?: string | null }[] = []
  const p = await openPanel({ opens })
  await p.press({ label: 'kawa を開く' })
  assert.deepEqual(opens, [{ bot: 'kawa', workspaceId: 'ws-kawa' }])

  await p.press({ type: 'Link', text: 'TTS check' })
  assert.deepEqual(opens.at(-1), { bot: 'TTS check', workspaceId: 'ws-tts' })

  await p.press({ text: 'グリッド' })
  await p.press({ text: 'Kani' })
  assert.deepEqual(opens.at(-1), { bot: 'Kani', workspaceId: 'ws-kani' })
  assert.deepEqual(p.errors, [])
})

test('expanding chats loads bots.chats on demand and clicking a chat opens it with chatId', async () => {
  const chatLoads: string[] = []
  const opens: { bot: string; workspaceId?: string | null; chatId?: string | null }[] = []
  const p = await openPanel({ chatLoads, opens })

  const toggles = p.findAll({ text: 'チャット一覧' })
  assert.ok(toggles.length >= 1)
  await p.press(toggles[0])
  assert.deepEqual(chatLoads, ['kawa'])
  assert.ok(has(p, '"Home"'))
  assert.ok(has(p, 'ボット運用の相談'))
  assert.ok(!has(p, '古い Home'), 'closed chats are hidden')

  await p.press({ label: 'ボット運用の相談' })
  assert.deepEqual(opens, [{ bot: 'kawa', workspaceId: 'ws-kawa', chatId: 'chat-kawa-sub' }])
  assert.deepEqual(p.errors, [])
})

test('shows an error callout when opening fails and lets the user dismiss it', async () => {
  const p = await openPanel({
    openAnswer: () => ({ opened: false, via: 'chat', error: 'ワークスペースが見つかりません' })
  })
  await p.press({ label: 'kawa を開く' })
  assert.ok(has(p, 'Bot を開けませんでした'))
  assert.ok(has(p, 'ワークスペースが見つかりません'))
  await p.press({ text: '閉じる' })
  assert.ok(!has(p, 'Bot を開けませんでした'))
})

test('refresh forces reload, and workspace.changed triggers a live refresh while visible', async () => {
  const loads: ({ force?: boolean } | undefined)[] = []
  const data = demoBotsData()
  const p = await openPanel({ loads, data })
  assert.equal(loads.length, 1)
  assert.equal(loads[0]?.force, false)

  await p.press({ label: '更新' })
  assert.equal(loads.at(-1)?.force, true)

  const before = loads.length
  const kawa = data.bots.find((bot) => bot.name === 'kawa')!
  kawa.unread = false
  await p.emit('workspace.changed', {
    context: { workspaceId: 'ws-kawa', branch: '', displayName: 'kawa', terminals: [] }
  })
  assert.equal(loads.length, before + 1)
  assert.equal(loads.at(-1)?.force, false)
  assert.deepEqual(unreadBells(p), ['Kani に未読があります'])
})

test('empty bots list and failed load show proper states with retry', async () => {
  const empty = await openPanel({ data: demoBotsData([]) })
  assert.ok(has(empty, 'Bot はまだありません'))
  assert.deepEqual(empty.errors, [])
  await empty.unmount()

  let calls = 0
  const host = mockHost({
    requests: {
      'bots.load': () => {
        calls++
        if (calls === 1) throw hostError('action_failed', 'orca が応答しません')
        return demoBotsData()
      }
    }
  })
  panel = await mount(panelModule, { host })
  assert.ok(has(panel, '読み込めませんでした'))
  assert.ok(has(panel, 'orca が応答しません'))
  await panel.press({ text: '再試行' })
  assert.ok(has(panel, 'kawa'))
  assert.deepEqual(panel.errors, [])
})
