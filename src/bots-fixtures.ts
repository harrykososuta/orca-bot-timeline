// Invented fixture data for the Bots panel tests and `orca plugin check` scenarios.
// Never reads real bot folders or runs the real CLI.
import { buildBotsList, parseBotChats, type BotChatsData, type BotsData, type RawBotChat, type RawBotListItem, type RawWorkspace } from './bots'
import { fixtureAliases, fixtureAvatars } from './fixtures'
import { GUARD_RULES, type GuardData } from './guard'
import { buildSchedule, type RawAutomationDetail, type RawScheduleRun, type ScheduleData } from './schedule'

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

/** 自動化の予定 tab: a few automations relative to `now`, one paused, one failed last time. */
export function demoScheduleData(now = Date.now()): ScheduleData {
  const h = 3_600_000
  const raw: RawAutomationDetail[] = [
    { id: 'a1', name: 'SAKUSURA 自動セキュリティチェック', agentId: 'claude', enabled: true, rrule: 'FREQ=HOURLY;BYMINUTE=0', nextRunAt: now + 0.4 * h, bot: { botId: 'b-kawa' } },
    { id: 'a2', name: 'TTS 未作成チェック', agentId: 'claude', enabled: true, rrule: 'FREQ=DAILY;BYHOUR=12;BYMINUTE=0', nextRunAt: now + 20 * h, bot: { botId: 'b-tts' } },
    { id: 'a3', name: 'AITopic', agentId: 'codex', enabled: true, rrule: 'FREQ=WEEKLY;BYDAY=SU;BYHOUR=7;BYMINUTE=0', nextRunAt: now + 70 * h, bot: { botId: 'b-topic' } },
    { id: 'a4', name: '週報まとめ', agentId: 'claude', enabled: false, rrule: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=18;BYMINUTE=30', nextRunAt: null, bot: { botId: 'b-kani' } }
  ]
  const runs: RawScheduleRun[] = [
    { automationId: 'a1', status: 'skipped_precheck', startedAt: now - 0.6 * h },
    { automationId: 'a2', status: 'failed', startedAt: now - 4 * h, error: 'Precheck exited with code 2.' },
    { automationId: 'a3', status: 'completed', startedAt: now - 98 * h }
  ]
  const names = new Map([
    ['b-kawa', 'kawa'],
    ['b-tts', 'TTS check'],
    ['b-topic', 'Topic research'],
    ['b-kani', 'Kani']
  ])
  return {
    entries: buildSchedule(raw, runs, names),
    avatars: { ...fixtureAvatars },
    avatarAliases: { ...fixtureAliases },
    sources: [
      { id: 'automations', label: '自動化の一覧（orca automations list）', ok: true, count: raw.length, ms: 1800 },
      { id: 'automationRuns', label: '自動化の実行履歴（orca automations runs）', ok: true, count: runs.length, ms: 2100 }
    ],
    fetchedAt: now
  }
}

/** 安全ガード tab: one refused force push, one warning from a Codex bot. */
export function demoGuardData(now = Date.now()): GuardData {
  return {
    enabled: true,
    rules: GUARD_RULES.map((r) => ({ id: r.id, title: r.title, on: r.id !== 'pushMain', settingKey: r.settingKey })),
    events: [
      {
        at: now - 5 * 60_000,
        rule: 'forcePush',
        reason: '強制 push（--force）は履歴を壊すおそれがあるため、安全ガードが止めました。',
        snippet: 'git push --force origin feature/login',
        tool: 'Bash',
        agent: 'claude',
        blocked: true,
        workspaceId: 'ws-kawa',
        bot: 'kawa'
      },
      {
        at: now - 3 * 3_600_000,
        rule: 'secretAdd',
        reason: '秘密情報を含むおそれのあるファイル（.env）を git に追加しようとしたため、安全ガードが止めました。',
        snippet: 'git add .env',
        tool: 'shell',
        agent: 'codex',
        blocked: false,
        workspaceId: 'ws-topic',
        bot: 'Topic research'
      }
    ]
  }
}
