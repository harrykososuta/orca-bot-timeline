// Invented fixture data for the Bots panel tests and `orca plugin check` scenarios.
// Never reads real bot folders or runs the real CLI.
import { buildBotsList, parseBotChats, type BotChatsData, type BotsData, type RawBotChat, type RawBotListItem, type RawWorkspace } from './bots'
import { fixtureAliases, fixtureAvatars } from './fixtures'

export const FIXTURE_NOW = Date.parse('2026-12-04T04:00:00Z')

export const fixtureRawBots: RawBotListItem[] = [
  {
    id: 'bot-kawa',
    name: 'kawa',
    agent: 'claude',
    paused: false,
    linked: ['Obsidian'],
    specialty: 'オーナーの Bot たちを統括し、リサーチ結果の確認やレポート整理を進めるアシスタント。',
    chats: { count: 2, home: true }
  },
  {
    id: 'bot-tts',
    name: 'TTS check',
    agent: 'antigravity',
    paused: false,
    linked: [],
    specialty: '講義スライドのうち **TTS 音声** が未作成・要再生成のものを調べて一覧化する担当。',
    chats: { count: 1, home: true }
  },
  {
    id: 'bot-kani',
    name: 'Kani',
    agent: 'codex',
    paused: false,
    linked: [],
    specialty: '動画 Topic 会議の参加者。正確さ・一次情報の視点から根拠をチェックする担当。',
    chats: { count: 1, home: true }
  },
  {
    id: 'bot-mendako',
    name: 'Mendako',
    agent: 'antigravity',
    paused: true,
    linked: [],
    specialty: '動画 Topic 会議の参加者。視聴者に届く構成・演出の視点からレビューする担当。',
    chats: { count: 1, home: true }
  },
  {
    id: 'bot-topic',
    name: 'Topic research',
    agent: 'codex',
    paused: false,
    linked: [],
    specialty: 'AI・VA・呼吸療法の最新情報を毎週リサーチしてノートを作成する担当。',
    chats: { count: 1, home: true }
  }
]

export const fixtureBotFolders: Record<string, string> = {
  kawa: 'C:\\Users\\owner\\.orca\\bots\\kawa',
  'TTS check': 'C:\\Users\\owner\\.orca\\bots\\tts-check',
  Kani: 'C:\\Users\\owner\\.orca\\bots\\codex-2',
  Mendako: 'C:\\Users\\owner\\.orca\\bots\\antigravity',
  'Topic research': 'C:\\Users\\owner\\.orca\\bots\\topic-research'
}

export const fixtureWorkspaces: RawWorkspace[] = [
  {
    id: 'ws-kawa',
    kind: 'folder',
    name: 'kawa',
    path: 'C:/Users/owner/.orca/bots/kawa',
    branch: null,
    hostId: 'local',
    status: {
      state: 'working',
      unread: true,
      terminalCount: 2,
      lastActivityAt: FIXTURE_NOW - 2 * 60_000
    }
  },
  {
    id: 'ws-tts',
    kind: 'folder',
    name: 'TTS check',
    path: 'c:\\users\\owner\\.orca\\bots\\tts-check\\',
    branch: null,
    hostId: 'local',
    status: {
      state: 'permission',
      unread: false,
      terminalCount: 1,
      lastActivityAt: FIXTURE_NOW - 5 * 60_000
    }
  },
  {
    id: 'ws-kani',
    kind: 'folder',
    name: 'codex-2',
    path: 'C:\\Users\\owner\\.orca\\bots\\codex-2',
    branch: null,
    hostId: 'local',
    status: {
      state: 'done',
      unread: true,
      terminalCount: 1,
      lastActivityAt: FIXTURE_NOW - 10 * 60_000
    }
  },
  {
    id: 'ws-mendako',
    kind: 'folder',
    name: 'antigravity',
    path: 'C:/Users/owner/.orca/bots/antigravity',
    branch: null,
    hostId: 'local',
    status: {
      state: 'inactive',
      unread: false,
      terminalCount: 0,
      lastActivityAt: FIXTURE_NOW - 120 * 60_000
    }
  },
  {
    id: 'ws-topic',
    kind: 'folder',
    name: 'topic research',
    path: 'C:/Users/owner/other-location/topic',
    branch: null,
    hostId: 'local',
    status: {
      state: 'active',
      unread: false,
      terminalCount: 1,
      lastActivityAt: FIXTURE_NOW - 30 * 60_000
    }
  }
]

export const fixtureRawChats: Record<string, RawBotChat[]> = {
  kawa: [
    {
      id: 'chat-kawa-home',
      title: 'Home',
      home: true,
      closed: false,
      lastActivityAt: FIXTURE_NOW - 2 * 60_000,
      lastAsked: '今日の進捗を教えて',
      lastSaid: '2 件の会議と 1 件のデプロイが完了しています。'
    },
    {
      id: 'chat-kawa-sub',
      title: 'ボット運用の相談',
      home: false,
      closed: false,
      lastActivityAt: FIXTURE_NOW - 45 * 60_000,
      lastAsked: '自動化との違いは？',
      lastSaid: 'スケジュール実行の仕組みは同じです。'
    },
    {
      id: 'chat-kawa-closed',
      title: '古い Home',
      home: true,
      closed: true,
      lastActivityAt: FIXTURE_NOW - 86_400_000,
      lastAsked: 'old',
      lastSaid: 'closed'
    }
  ],
  'TTS check': [
    {
      id: 'chat-tts-home',
      title: 'Home',
      home: true,
      closed: false,
      lastActivityAt: FIXTURE_NOW - 5 * 60_000,
      lastAsked: '未作成をチェックして',
      lastSaid: '未作成は 0 件でした。'
    }
  ]
}

export function demoBotsData(rawBots: readonly RawBotListItem[] = fixtureRawBots): BotsData {
  const bots = buildBotsList(rawBots, fixtureWorkspaces, fixtureBotFolders)
  return {
    bots,
    avatars: { ...fixtureAvatars },
    avatarAliases: { ...fixtureAliases },
    sources: [
      { id: 'bots', label: 'Bot 一覧（orca bot list）', ok: true, count: bots.length, ms: 420 },
      { id: 'avatars', label: 'Bot のアバター（bot.json）', ok: true, count: Object.keys(fixtureAvatars).length },
      { id: 'workspaces', label: 'ワークスペース状態（workspace.list）', ok: true, count: fixtureWorkspaces.length, ms: 4 }
    ],
    fetchedAt: FIXTURE_NOW
  }
}

export function demoBotChats(bot: string): BotChatsData {
  return {
    bot,
    chats: parseBotChats({ chats: fixtureRawChats[bot] ?? [] }),
    fetchedAt: FIXTURE_NOW
  }
}
