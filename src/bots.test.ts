import { assert, test } from 'orca/testing'
import {
  agentLabel,
  botsSummaryCounts,
  buildBotsList,
  filterBots,
  matchWorkspace,
  normalizePath,
  parseBotChats,
  parseBotsCache,
  pickFallbackChat,
  sortBots,
  summarizeSpecialty
} from './bots'
import { FIXTURE_NOW, fixtureBotFolders, fixtureRawBots, fixtureRawChats, fixtureWorkspaces } from './bots-fixtures'

test('normalizePath handles Windows and POSIX separators, trailing slashes and letter case', () => {
  assert.equal(normalizePath('C:\\Users\\Owner\\.orca\\bots\\Kawa\\'), 'c:/users/owner/.orca/bots/kawa')
  assert.equal(normalizePath('  c:/Users/owner/.orca/bots/kawa///  '), 'c:/users/owner/.orca/bots/kawa')
  assert.equal(normalizePath(''), '')
  assert.equal(normalizePath(null), '')
})

test('matchWorkspace prefers normalized folder path, then falls back to case-insensitive name', () => {
  // Renamed bot: workspace name is "codex-2" but folder path matches Kani's bot.json folder.
  const kani = matchWorkspace('Kani', fixtureBotFolders, fixtureWorkspaces)
  assert.equal(kani?.id, 'ws-kani')

  // Windows backslash + uppercase vs forward slash + lowercase
  const tts = matchWorkspace('TTS check', fixtureBotFolders, fixtureWorkspaces)
  assert.equal(tts?.id, 'ws-tts')

  // Different path, matched by case-insensitive workspace name fallback
  const topic = matchWorkspace('Topic research', fixtureBotFolders, fixtureWorkspaces)
  assert.equal(topic?.id, 'ws-topic')

  // No match
  assert.equal(matchWorkspace('nonexistent', fixtureBotFolders, fixtureWorkspaces), null)
})

test('matchWorkspace prefers folder workspaces over worktrees with the same name', () => {
  const ws = [
    { id: 'wt-1', kind: 'worktree' as const, name: 'kawa', path: 'C:/worktrees/kawa' },
    { id: 'fl-1', kind: 'folder' as const, name: 'kawa', path: 'C:/bots/kawa' }
  ]
  assert.equal(matchWorkspace('kawa', undefined, ws)?.id, 'fl-1')
})

test('buildBotsList merges bot list rows with workspace statuses and preserves order', () => {
  const bots = buildBotsList(fixtureRawBots, fixtureWorkspaces, fixtureBotFolders)
  assert.deepEqual(
    bots.map((b) => b.name),
    ['kawa', 'TTS check', 'Kani', 'Mendako', 'Topic research']
  )
  assert.equal(bots[0].workspaceId, 'ws-kawa')
  assert.equal(bots[0].status, 'working')
  assert.equal(bots[0].unread, true)
  assert.equal(bots[0].chatCount, 2)
  assert.equal(bots[0].hasHomeChat, true)
  assert.equal(bots[0].terminalCount, 2)

  assert.equal(bots[1].status, 'permission')
  assert.equal(bots[1].unread, false)

  assert.equal(bots[2].workspaceId, 'ws-kani')
  assert.equal(bots[2].status, 'done')
  assert.equal(bots[2].unread, true)

  assert.equal(bots[3].paused, true)
  assert.equal(bots[3].status, 'inactive')
})

test('sortBots keeps default order or sorts by lastActivityAt descending', () => {
  const bots = buildBotsList(fixtureRawBots, fixtureWorkspaces, fixtureBotFolders)
  // Put Topic research (30m ago) before Mendako (120m ago) in recent mode
  assert.deepEqual(
    sortBots(bots, 'default').map((b) => b.name),
    ['kawa', 'TTS check', 'Kani', 'Mendako', 'Topic research']
  )
  assert.deepEqual(
    sortBots(bots, 'recent').map((b) => b.name),
    ['kawa', 'TTS check', 'Kani', 'Topic research', 'Mendako']
  )
})

test('filterBots matches name, specialty, agent and linked tags with multiple terms', () => {
  const bots = buildBotsList(fixtureRawBots, fixtureWorkspaces, fixtureBotFolders)
  assert.deepEqual(
    filterBots(bots, 'codex').map((b) => b.name),
    ['Kani', 'Topic research']
  )
  assert.deepEqual(
    filterBots(bots, '動画 演出').map((b) => b.name),
    ['Mendako']
  )
  assert.deepEqual(
    filterBots(bots, 'obsidian').map((b) => b.name),
    ['kawa']
  )
  assert.equal(filterBots(bots, '存在しない').length, 0)
})

test('parseBotChats drops closed chats, puts Home first, and pickFallbackChat picks Home or newest', () => {
  const kawaChats = parseBotChats({ chats: fixtureRawChats.kawa })
  assert.deepEqual(
    kawaChats.map((c) => c.id),
    ['chat-kawa-home', 'chat-kawa-sub']
  )
  assert.equal(pickFallbackChat(kawaChats)?.id, 'chat-kawa-home')

  // Without a Home chat, pick the newest open chat.
  const noHome = parseBotChats({
    chats: [
      { id: 'c1', title: 'older', home: false, closed: false, lastActivityAt: FIXTURE_NOW - 10_000 },
      { id: 'c2', title: 'newer', home: false, closed: false, lastActivityAt: FIXTURE_NOW - 1_000 }
    ]
  })
  assert.equal(pickFallbackChat(noHome)?.id, 'c2')
  assert.equal(pickFallbackChat([]), null)
})

test('agentLabel, summarizeSpecialty, botsSummaryCounts and parseBotsCache', () => {
  assert.equal(agentLabel('claude'), 'Claude')
  assert.equal(agentLabel('codex'), 'Codex')
  assert.equal(agentLabel('antigravity'), 'Antigravity')
  assert.equal(agentLabel('custom'), 'custom')

  assert.equal(summarizeSpecialty('**太字** と `コード` と [リンク](https://example.com)\n改行'), '太字 と コード と リンク 改行')
  assert.equal(summarizeSpecialty('あ'.repeat(100), 10), 'あああああああああ…')

  const bots = buildBotsList(fixtureRawBots, fixtureWorkspaces, fixtureBotFolders)
  assert.deepEqual(botsSummaryCounts(bots), { total: 5, working: 1, permission: 1, unread: 2 })

  assert.equal(parseBotsCache(null), null)
  assert.equal(parseBotsCache('{bad'), null)
  assert.equal(parseBotsCache('{"version":2,"bots":[]}'), null)
  assert.deepEqual(parseBotsCache('{"version":1,"bots":[{"name":"kawa"}],"botsAt":123}'), {
    version: 1,
    bots: [{ name: 'kawa' }],
    botsAt: 123,
    botsMs: undefined
  })
})
