// Made-up data in the exact shapes the `orca` CLI prints (ids and text are invented), used by
// the tests and by `orca plugin check` scenarios.
import type { AvatarReader } from './avatars'
import type { BotAvatar } from './model'
import type { CliRunner } from './sources'

export const KAWA_CHAT = 'aaaaaaaa-0000-4000-8000-000000000001'
export const TTS_CHAT = 'bbbbbbbb-0000-4000-8000-000000000002'
export const TOPIC_CHAT = 'cccccccc-0000-4000-8000-000000000003'

export const fixture = {
  bots: [
    { id: 'bot-kawa', name: 'kawa' },
    { id: 'bot-tts', name: 'TTS check' },
    { id: 'bot-topic', name: 'Topic research' }
  ],
  chats: {
    kawa: [{ id: KAWA_CHAT, title: 'Home' }],
    'TTS check': [{ id: TTS_CHAT, title: 'Home' }],
    'Topic research': [{ id: TOPIC_CHAT, title: 'Home' }]
  } as Record<string, { id: string; title: string }[]>,
  items: {
    kawa: [
      {
        uid: 'item-9',
        number: 9,
        owner: { botId: 'bot-kawa', name: 'kawa' },
        title: '2講義に TTS 音声を付ける',
        status: 'done',
        chat: { id: KAWA_CHAT },
        links: [{ kind: 'dispatch', ref: 'ctx_tts' }]
      },
      {
        uid: 'item-12',
        number: 12,
        owner: { botId: 'bot-kawa', name: 'kawa' },
        title: '公開してよいか決める',
        status: 'needs_you',
        question: '本番に公開してよいですか？',
        chat: { id: KAWA_CHAT },
        links: []
      }
    ],
    'TTS check': [],
    'Topic research': []
  } as Record<string, unknown[]>,
  messages: [
    {
      id: 'msg_done',
      run_id: 'run_main',
      from_handle: 'structworker_1111',
      to_handle: 'run:run_main',
      subject: 'TTS 34/34 生成',
      body: '生成しました。\n失敗なし。',
      type: 'worker_done',
      thread_id: null,
      payload: '{"taskId":"task_tts","dispatchId":"ctx_tts","outcome":"succeeded"}',
      created_at: '2026-12-04T03:07:29Z'
    },
    {
      id: 'msg_answer',
      run_id: 'run_main',
      from_handle: `orca_session_id:${TTS_CHAT}`,
      to_handle: 'run:run_main',
      subject: 'Re: TTS 未作成チェック',
      body: '未作成は0件です。',
      type: 'status',
      thread_id: 'msg_question',
      payload: '{"requestId":"msg_question","botAnswer":{"from":"TTS check","answers":"your question"}}',
      created_at: '2026-12-04T03:01:57Z'
    },
    {
      id: 'msg_question',
      run_id: 'run_main',
      from_handle: `orca_session_id:${KAWA_CHAT}`,
      to_handle: `orca_session_id:${TTS_CHAT}`,
      subject: 'TTS 未作成チェック',
      body: 'lectures/ を調べてください。',
      type: 'question',
      thread_id: null,
      payload: '{"botRequest":{"from":"kawa","kind":"question"}}',
      created_at: '2026-12-04T03:00:39Z'
    },
    {
      id: 'msg_open',
      run_id: 'run_main',
      from_handle: `orca_session_id:${KAWA_CHAT}`,
      to_handle: `orca_session_id:${TOPIC_CHAT}`,
      subject: '今週の VA トピックは？',
      body: '今週分のまとめを送ってください。',
      type: 'question',
      thread_id: null,
      payload: '{"botRequest":{"from":"kawa","kind":"question"}}',
      created_at: '2026-12-04T02:40:00Z'
    },
    {
      id: 'msg_escalation',
      run_id: 'run_main',
      from_handle: 'structworker_2222',
      to_handle: 'run:run_main',
      subject: 'Blocked: API キーがない',
      body: 'キーがないので止まっています。',
      type: 'escalation',
      thread_id: null,
      payload: '{"taskId":"task_deploy"}',
      created_at: '2026-12-03T10:00:00Z'
    },
    {
      id: 'msg_owner_done',
      run_id: null,
      from_handle: 'orca:items',
      to_handle: `orca_session_id:${KAWA_CHAT}`,
      subject: 'Your owner marked it Done (item 9)',
      body: 'Done.',
      type: 'status',
      thread_id: null,
      payload: '{"botItems":[{"uid":"item-9","number":9,"kind":"status"}]}',
      created_at: '2026-12-03T09:00:00Z'
    },
    {
      id: 'msg_old_fail',
      run_id: 'run_old',
      from_handle: 'term_3333',
      to_handle: 'run:run_old',
      subject: '画像生成は条件未達',
      body: '一部しかできませんでした。',
      type: 'worker_done',
      thread_id: null,
      payload: '{"taskId":"task_img","dispatchId":"ctx_img","outcome":"failed"}',
      created_at: '2026-11-11T11:49:19Z'
    }
  ],
  runs: [
    { id: 'run_main', objective: 'main' },
    { id: 'run_old', objective: 'old' },
    { id: 'run_legacy_local', objective: 'legacy', legacy: true }
  ],
  tasks: {
    run_main: [
      {
        id: 'task_tts',
        run_id: 'run_main',
        task_title: 'Generate TTS audio',
        spec: 'Generate TTS audio for two lectures.',
        status: 'completed',
        result: '{"outcome":"succeeded","messageId":"msg_done","subject":"TTS 34/34 生成","body":"生成しました。"}',
        created_at: '2026-12-04 02:53:04',
        completed_at: '2026-12-04T03:07:29.016Z'
      },
      {
        id: 'task_report',
        run_id: 'run_main',
        task_title: 'Add a report to the library',
        spec: 'Add the report.',
        status: 'completed',
        result: '{"outcome":"succeeded","messageId":"msg_pruned","subject":"レポートを追加","body":"27 番として追加しました。"}',
        created_at: '2026-11-21 03:55:26',
        completed_at: '2026-11-21T04:01:49.994Z'
      },
      {
        id: 'task_live',
        run_id: 'run_main',
        task_title: 'Build the timeline plugin',
        spec: 'Build it.',
        status: 'dispatched',
        result: '',
        created_at: '2026-12-04 03:15:51',
        completed_at: null,
        dispatch_id: 'ctx_live'
      }
    ],
    run_old: [
      {
        id: 'task_img',
        run_id: 'run_old',
        task_title: '画像生成',
        spec: '画像を作ってください。',
        status: 'failed',
        result: '',
        created_at: '2026-11-11 11:00:00',
        completed_at: '2026-11-11T11:49:19Z'
      }
    ]
  } as Record<string, unknown[]>,
  automations: [
    { id: 'auto-tts', name: 'TTS 未作成チェック（毎日12時）', bot: { botId: 'bot-kawa' } },
    { id: 'auto-sec', name: '自動セキュリティチェック', bot: null }
  ],
  automationRuns: [
    {
      id: 'run-a',
      automationId: 'auto-tts',
      title: 'TTS 未作成チェック（毎日12時） run 1',
      status: 'completed',
      trigger: 'scheduled',
      chatSessionId: KAWA_CHAT,
      outputSnapshot: { content: 'TTS check に頼みました。' },
      error: null,
      startedAt: Date.parse('2026-12-04T03:00:29Z'),
      createdAt: Date.parse('2026-12-04T03:00:29Z')
    },
    {
      id: 'run-b',
      automationId: 'auto-sec',
      title: '自動セキュリティチェック run 4',
      status: 'skipped_precheck',
      trigger: 'scheduled',
      chatSessionId: null,
      workspaceDisplayName: null,
      outputSnapshot: null,
      precheckResult: { command: 'node check.mjs', exitCode: 1, stderr: '' },
      error: 'Precheck exited with code 1.',
      startedAt: Date.parse('2026-12-04T03:00:29Z'),
      createdAt: Date.parse('2026-12-04T03:00:29Z')
    },
    {
      id: 'run-c',
      automationId: 'auto-sec',
      title: '自動セキュリティチェック run 2',
      status: 'failed',
      trigger: 'manual',
      chatSessionId: null,
      outputSnapshot: null,
      error: 'Agent exited with code 2.',
      startedAt: Date.parse('2026-12-02T01:00:00Z'),
      createdAt: Date.parse('2026-12-02T01:00:00Z')
    }
  ]
}

/** Answers each read-only command from `fixture`, as the CLI's `result` would be. */
export function fixtureCli(calls: string[][] = []): CliRunner {
  return async (args) => {
    calls.push([...args])
    const cmd = args.filter((a) => !a.startsWith('-')).slice(0, 3).join(' ')
    const flag = (name: string) => {
      const i = args.indexOf(name)
      return i >= 0 ? args[i + 1] : undefined
    }
    if (cmd.startsWith('bot list')) return { bots: fixture.bots }
    if (cmd.startsWith('bot chats')) return { bot: flag('--bot'), chats: fixture.chats[flag('--bot') ?? ''] ?? [] }
    if (cmd.startsWith('bot item list')) return { items: fixture.items[flag('--bot') ?? ''] ?? [] }
    if (cmd.startsWith('orchestration inbox')) return { messages: fixture.messages, count: fixture.messages.length }
    if (cmd.startsWith('orchestration run-list')) return { runs: fixture.runs }
    if (cmd.startsWith('orchestration task-list')) return { tasks: fixture.tasks[flag('--run') ?? ''] ?? [] }
    if (cmd.startsWith('automations list')) return { automations: fixture.automations }
    if (cmd.startsWith('automations runs')) return { runs: fixture.automationRuns }
    throw new Error(`unexpected command: ${args.join(' ')}`)
  }
}

/** What the bots' bot.json files say about their pictures (Topic research has none we know). */
export const fixtureAvatars: Record<string, BotAvatar> = {
  kawa: { mascot: 'E1', color: '#f8cfa8' },
  'TTS check': { mascot: 'I1' },
  // Renamed by the owner: the folder is still "antigravity" / "codex-2".
  Mendako: { mascot: 'G1' },
  Kani: { mascot: 'J1', color: '#f8cfa8' }
}

/** Folder names and ids → bot.json name, as avatarReader finds them. */
export const fixtureAliases: Record<string, string> = {
  kawa: 'kawa',
  'tts-check': 'TTS check',
  antigravity: 'Mendako',
  'codex-2': 'Kani',
  '0d6ab1a0-fake-kani': 'Kani',
  'bot:0d6ab1a0-fake-kani': 'Kani'
}

export function fixtureAvatarReader(): AvatarReader {
  return () => ({
    avatars: { ...fixtureAvatars },
    aliases: { ...fixtureAliases },
    source: { id: 'avatars', label: 'Bot のアバター（bot.json）', ok: true, count: Object.keys(fixtureAvatars).length }
  })
}
