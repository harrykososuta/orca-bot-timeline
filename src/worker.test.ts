// Runs src/worker.ts's activate(orca) over a mock host, with the CLI replaced by fixtures.
import { afterEach, assert, hostError, mockHost, mountWorker, test } from 'orca/testing'
import type { BotChatsData, BotOpenResult, BotsData } from './bots'
import { fixtureBotFolders, fixtureRawBots, fixtureRawChats, fixtureWorkspaces } from './bots-fixtures'
import { fixtureAliases, fixtureAvatarReader, fixtureAvatars, fixtureCli } from './fixtures'
import { meetingFiles } from './meeting-fixtures'
import { readMeetingTexts, type MeetingsData } from './meetings'
import type { TimelineData } from './model'
import * as main from './worker'

afterEach(() => {
  main.setSnapshotIoForTests(null)
  main.setBotsCacheIoForTests(null)
  main.setCliRunnerForTests(null)
  main.setActionRunnerForTests(null)
  main.setAvatarReaderForTests(null)
  main.setMeetingsReaderForTests(null)
})

test('timeline.load answers threads and caches for a moment', async () => {
  const calls: string[][] = []
  main.setCliRunnerForTests(fixtureCli(calls))
  main.setAvatarReaderForTests(fixtureAvatarReader())
  const worker = await mountWorker(main)
  const first = (await worker.request('timeline.load', { wait: true, days: 0 })) as TimelineData
  assert.ok(first.threads.length > 5)
  assert.deepEqual(first.avatars?.kawa, { mascot: 'E1', color: '#f8cfa8' })
  assert.ok(first.sources.some((s) => s.id === 'avatars' && s.ok))
  assert.ok(first.sources.length >= 5)
  assert.ok(first.fetchedAt > 0)
  assert.equal(first.refreshing, false)
  const n = calls.length
  await worker.request('timeline.load', { days: 0 })
  assert.equal(calls.length, n, 'second load within 15 s is cached')
  await worker.request('timeline.load', { force: true, wait: true, days: 0 })
  assert.ok(calls.length > n, 'force re-reads')
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('answers at once from the saved snapshot, then re-reads in the background and posts', async () => {
  const calls: string[][] = []
  main.setCliRunnerForTests(fixtureCli(calls))
  main.setAvatarReaderForTests(fixtureAvatarReader())
  let saved: string | null = null
  main.setSnapshotIoForTests({ load: () => saved, save: (t) => (saved = t) })
  // A first worker with nothing saved: answers empty at once, fills in the background.
  let worker = await mountWorker(main)
  const cold = (await worker.request('timeline.load', {})) as TimelineData
  assert.equal(cold.threads.length, 0)
  assert.equal(cold.refreshing, true)
  assert.equal(cold.fetchedAt, 0)
  const full = (await worker.request('timeline.load', { wait: true })) as TimelineData
  assert.ok(full.threads.length > 3)
  assert.equal(full.refreshing, false)
  assert.ok(saved, 'the finished refresh was saved')
  assert.ok(worker.posts.some((p) => p.event === 'timeline.changed'))
  await worker.deactivate()

  // A new worker an hour later (Orca restarted, panel reopened): the saved timeline comes back
  // before any read.
  saved = String(saved as unknown).replace(/"(at|tried)":(\d+)/g, (_: string, k: string, n: string) => `"${k}":${Number(n) - 3_600_000}`)
  const before = calls.length
  let release: () => void = () => {}
  const gate = new Promise<void>((r) => (release = r))
  const base = fixtureCli(calls)
  main.setCliRunnerForTests(async (args) => {
    await gate
    return base(args)
  })
  worker = await mountWorker(main)
  const warm = (await worker.request('timeline.load', {})) as TimelineData
  assert.equal(warm.threads.length, full.threads.length)
  assert.equal(warm.refreshing, true, 'and says it is updating')
  assert.ok(warm.pending?.includes('Bot 間のメッセージ'))
  const peek = (await worker.request('timeline.load', { peek: true })) as TimelineData
  assert.equal(peek.threads.length, full.threads.length)
  release()
  const done = (await worker.request('timeline.load', { wait: true })) as TimelineData
  assert.equal(done.refreshing, false)
  assert.ok(calls.length > before)
  await worker.deactivate()
  main.setSnapshotIoForTests(null)
})

test('only the last 7 days by default; asking for more shows the older threads', async () => {
  main.setCliRunnerForTests(fixtureCli())
  main.setAvatarReaderForTests(fixtureAvatarReader())
  const worker = await mountWorker(main)
  const all = (await worker.request('timeline.load', { wait: true, days: 0 })) as TimelineData
  const week = (await worker.request('timeline.load', { wait: true, days: 7 })) as TimelineData
  assert.equal(week.days, 7)
  assert.equal(all.olderCount, 0)
  // The fixture's dates are fixed; how many fall in the last 7 days depends on today.
  assert.equal(week.threads.length + (week.olderCount ?? 0), all.threads.length)
  await worker.deactivate()
})

test('never runs a command that changes anything', async () => {
  const calls: string[][] = []
  main.setCliRunnerForTests(fixtureCli(calls))
  main.setAvatarReaderForTests(fixtureAvatarReader())
  const worker = await mountWorker(main)
  await worker.request('timeline.load', { force: true, wait: true })
  for (const c of calls) {
    const words = c.filter((a) => !a.startsWith('-'))
    assert.ok(!['send', 'reply', 'set', 'done', 'cancel', 'add', 'run', 'remove', 'edit', 'comment', 'link'].includes(words[1]), c.join(' '))
    assert.ok(!['set', 'done', 'cancel', 'add', 'comment', 'link'].includes(words[2] ?? ''), c.join(' '))
  }
  await worker.deactivate()
})

test('fitAnswer keeps the answer under the bridge limit', () => {
  const big = 'あ'.repeat(6000)
  const data: TimelineData = {
    threads: Array.from({ length: 300 }, (_, i) => ({
      id: `t${i}`,
      lastAt: i,
      entries: [
        { id: `e${i}`, at: i, from: 'a', to: 'b', kind: 'status', subject: 's', body: big, preview: 'p', flags: {}, source: 'message', rawType: 'status' }
      ],
      waiting: false,
      working: false,
      failed: false,
      blocker: false,
      skipped: false
    })),
    bots: [],
    needsYou: [],
    sources: [],
    fetchedAt: 1
  }
  const fitted = main.fitAnswer(data, 400_000)
  assert.ok(JSON.stringify(fitted).length <= 400_000)
  assert.ok(fitted.threads.length >= 20)
})

test('the snapshot lives in the plugin data folder, or ~/.orca when that is missing', () => {
  const folder = main.snapshotFolder({ APPDATA: 'Z:/nowhere' }, 'win32', 'Z:/home')
  assert.equal(folder.split('\\').join('/'), 'Z:/home/.orca/plugin-cache/bot-timeline')
  assert.equal(main.normDays(undefined), 7)
  assert.equal(main.normDays(0), 0)
  assert.equal(main.normDays(30), 30)
  assert.equal(main.normDays(-1), 7)
})

test('resolveOrcaPath honours the setting', () => {
  assert.equal(main.resolveOrcaPath('  C:/x/orca.exe '), 'C:/x/orca.exe')
  assert.equal(typeof main.resolveOrcaPath(''), 'string')
})

test('a changed avatar shows on the next forced load; a failing reader only marks its source', async () => {
  main.setCliRunnerForTests(fixtureCli([]))
  let mascot = 'E1'
  main.setAvatarReaderForTests(() => ({
    avatars: { kawa: { mascot } },
    source: { id: 'avatars', label: 'Bot のアバター（bot.json）', ok: true, count: 1 }
  }))
  const worker = await mountWorker(main)
  assert.equal(((await worker.request('timeline.load', { wait: true })) as TimelineData).avatars?.kawa.mascot, 'E1')
  mascot = 'B1'
  assert.equal(((await worker.request('timeline.load', { force: true, wait: true })) as TimelineData).avatars?.kawa.mascot, 'B1')
  main.setAvatarReaderForTests(() => {
    throw new Error('EACCES')
  })
  const failed = (await worker.request('timeline.load', { force: true, wait: true, days: 0 })) as TimelineData
  assert.deepEqual(failed.avatars, {})
  assert.ok(failed.threads.length > 5)
  assert.ok(failed.sources.some((s) => s.id === 'avatars' && !s.ok && s.error === 'EACCES'))
  await worker.deactivate()
})

test('meetings.load lists meetings, sends the selected one in full, and re-reads every time', async () => {
  let files = meetingFiles()
  let reads = 0
  main.setMeetingsReaderForTests(() => {
    reads++
    return readMeetingTexts(files)
  })
  main.setAvatarReaderForTests(fixtureAvatarReader())
  const calls: string[][] = []
  main.setCliRunnerForTests(fixtureCli(calls))
  const worker = await mountWorker(main)
  const list = (await worker.request('meetings.load', {})) as MeetingsData
  assert.equal(list.meetings.length, 3)
  assert.equal(list.broken.length, 1)
  assert.equal(list.selected, null)
  assert.deepEqual(list.avatars?.kawa, { mascot: 'E1', color: '#f8cfa8' })
  const one = (await worker.request('meetings.load', { selected: '2026-12-03-video-topics.json' })) as MeetingsData
  assert.equal(one.selected?.entries.length, 8)
  files = {}
  const empty = (await worker.request('meetings.load', { selected: '2026-12-03-video-topics.json' })) as MeetingsData
  assert.equal(empty.meetings.length, 0)
  assert.equal(empty.selected, null)
  assert.equal(reads, 3)
  assert.deepEqual(calls, [], 'the meetings panel never runs the orca CLI')
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('meetings.load survives a reader that throws', async () => {
  main.setMeetingsReaderForTests(() => {
    throw new Error('EPERM')
  })
  main.setAvatarReaderForTests(fixtureAvatarReader())
  const worker = await mountWorker(main)
  const r = (await worker.request('meetings.load', {})) as MeetingsData
  assert.deepEqual(r.meetings, [])
  assert.ok(r.sources.some((s) => s.id === 'meetings' && !s.ok && s.error === 'EPERM'))
  await worker.deactivate()
})

test('meetings.load uses the current additional folder setting on every refresh', async () => {
  let meetingsFolder = ''
  const host = mockHost({ results: { 'settings.get': () => ({ settings: { meetingsFolder } }) } })
  const calls: (string | undefined)[] = []
  main.setMeetingsReaderForTests((folder) => {
    calls.push(folder)
    return readMeetingTexts({})
  })
  main.setAvatarReaderForTests(fixtureAvatarReader())
  const worker = await mountWorker(main, { host })
  await worker.request('meetings.load', {})
  meetingsFolder = 'C:/meetings'
  await worker.request('meetings.load', {})
  assert.deepEqual(calls, ['', 'C:/meetings'])
  await worker.deactivate()
})

test('meetings.load defaults to all chairs, reads legacy choices, and uses the current selection', async () => {
  let meetingBots = ''
  const host = mockHost({ results: { 'settings.get': () => ({ settings: { meetingBots } }) } })
  main.setMeetingsReaderForTests(() => readMeetingTexts({
    'first.json': '{"title":"First","chair":"kawa"}',
    'second.json': '{"title":"Second","chair":"antigravity"}',
    'third.json': '{"title":"Third","chair":"Kani"}',
    'fourth.json': '{"title":"Fourth","chair":"Other"}',
    'unknown.json': '{"title":"Unknown"}'
  }))
  main.setAvatarReaderForTests(fixtureAvatarReader())
  const worker = await mountWorker(main, { host })
  assert.equal((await worker.request('meetings.load', {})).meetings.length, 5)

  meetingBots = ' Mendako \r\n\r\n  CODEX-2  \r\n'
  const filtered = await worker.request('meetings.load', { selected: 'first.json' })
  assert.deepEqual(filtered.meetings.map((m) => m.file).sort(), ['second.json', 'third.json'])
  assert.equal(filtered.selected, null)
  assert.equal(filtered.selectedHidden, true)
  assert.equal((await worker.request('meetings.load', { selected: 'second.json' })).selected?.title, 'Second')
  assert.ok(filtered.botOptions.includes('kawa') && filtered.botOptions.includes('Mendako'))
  assert.ok(!filtered.botOptions.includes('antigravity'), 'the list shows the current name')

  const picked = await worker.request('meetings.load', { bots: ['Other'] })
  assert.deepEqual(picked.meetings.map((m) => m.title), ['Fourth'])
  const none = await worker.request('meetings.load', { bots: [] })
  assert.deepEqual(none.meetings, [])
  assert.deepEqual(none.visibleBots, [])
  const cleared = await worker.request('meetings.load', { selected: 'first.json', bots: null })
  assert.equal(cleared.meetings.length, 5)
  assert.equal(cleared.selected?.title, 'First')
  assert.equal(cleared.visibleBots, null)
  await worker.deactivate()
})

// ---------- Bots 一覧 ----------

function botsFixtureAvatarReader() {
  return () => ({
    avatars: { ...fixtureAvatars },
    aliases: { ...fixtureAliases },
    folders: { ...fixtureBotFolders },
    source: { id: 'avatars', label: 'Bot のアバター（bot.json）', ok: true, count: Object.keys(fixtureAvatars).length }
  })
}

/** UUID-shaped chat ids (the shape `orca bot chats --json` returns), used wherever a chat is opened. */
const CHAT_IDS = {
  KAWA_HOME: '11111111-0000-4000-8000-000000000001',
  KAWA_SUB: '11111111-0000-4000-8000-000000000002',
  KAWA_CLOSED: '11111111-0000-4000-8000-000000000003',
  KANI_HOME: '22222222-0000-4000-8000-000000000001',
  KANI_SUB: '22222222-0000-4000-8000-000000000002',
  MENDAKO_HOME: '33333333-0000-4000-8000-000000000001'
}
const FIXTURE_CHAT_UUIDS: Record<string, string> = {
  'chat-kawa-home': CHAT_IDS.KAWA_HOME,
  'chat-kawa-sub': CHAT_IDS.KAWA_SUB,
  'chat-kawa-closed': CHAT_IDS.KAWA_CLOSED,
  'chat-kani-home': CHAT_IDS.KANI_HOME,
  'chat-kani-sub': CHAT_IDS.KANI_SUB,
  'chat-mendako-home': CHAT_IDS.MENDAKO_HOME
}

function botsFixtureCli(calls: string[][] = []) {
  return async (args: string[]) => {
    calls.push([...args])
    const cmd = args.filter((a) => !a.startsWith('-')).slice(0, 3).join(' ')
    const flag = (name: string) => {
      const i = args.indexOf(name)
      return i >= 0 ? args[i + 1] : undefined
    }
    if (cmd === 'bot list') return { bots: fixtureRawBots }
    if (cmd.startsWith('bot chats')) {
      // Real Orca chat ids are UUIDs; swap the readable fixture ids for UUID-shaped ones.
      const chats = (fixtureRawChats[flag('--bot') ?? ''] ?? []).map((c) => ({ ...c, id: (c.id ? FIXTURE_CHAT_UUIDS[c.id] : undefined) ?? c.id }))
      return { bot: flag('--bot'), chats }
    }
    throw new Error(`unexpected cli: ${args.join(' ')}`)
  }
}

test('bots.load merges avatars, workspaces and bot list, and caches in memory + bots-cache.json', async () => {
  const cliCalls: string[][] = []
  let savedCache: string | null = null
  main.setCliRunnerForTests(botsFixtureCli(cliCalls))
  main.setAvatarReaderForTests(botsFixtureAvatarReader())
  main.setBotsCacheIoForTests({ load: () => savedCache, save: (t) => (savedCache = t) })

  const host = mockHost({
    results: {
      'workspace.list': { workspaces: fixtureWorkspaces, truncated: false }
    }
  })
  let worker = await mountWorker(main, { host })
  const first = (await worker.request('bots.load', {})) as BotsData
  assert.equal(first.bots.length, 5)
  assert.equal(first.bots[0].name, 'kawa')
  assert.equal(first.bots[0].workspaceId, 'ws-kawa')
  assert.equal(first.bots[0].status, 'working')
  assert.equal(first.bots[0].unread, true)
  // Renamed bot matched by normalized folder path
  assert.equal(first.bots.find((b) => b.name === 'Kani')?.workspaceId, 'ws-kani')
  assert.ok(savedCache, 'bots-cache.json saved')
  assert.equal(cliCalls.length, 1)

  // Second call uses cache without re-running `orca bot list`.
  const second = (await worker.request('bots.load', {})) as BotsData
  assert.equal(second.bots.length, 5)
  assert.equal(cliCalls.length, 1, 'second call reused cached bot list')

  // force: true re-reads `orca bot list`.
  await worker.request('bots.load', { force: true })
  assert.equal(cliCalls.length, 2, 'force re-reads bot list')
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()

  // A new worker instance loads straight from bots-cache.json without invoking the CLI.
  worker = await mountWorker(main, { host })
  const warm = (await worker.request('bots.load', {})) as BotsData
  assert.equal(warm.bots.length, 5)
  assert.equal(cliCalls.length, 2, 'fresh worker served from bots-cache.json')
  await worker.deactivate()
})

test('bots.load survives workspace.list failure and records it in sources', async () => {
  main.setCliRunnerForTests(botsFixtureCli([]))
  main.setAvatarReaderForTests(botsFixtureAvatarReader())
  const host = mockHost({
    results: {
      'workspace.list': () => {
        throw hostError('capability_denied', 'workspace:read not granted')
      }
    }
  })
  const worker = await mountWorker(main, { host })
  const res = (await worker.request('bots.load', {})) as BotsData
  assert.equal(res.bots.length, 5, 'bots still load when workspace.list fails')
  assert.equal(res.bots[0].workspaceId, null)
  assert.ok(res.sources.some((s) => s.id === 'workspaces' && !s.ok && /workspace:read/.test(s.error ?? '')))
  await worker.deactivate()
})

test('bots.chats returns open chats on demand via read-only CLI', async () => {
  const cliCalls: string[][] = []
  main.setCliRunnerForTests(botsFixtureCli(cliCalls))
  main.setAvatarReaderForTests(botsFixtureAvatarReader())
  const worker = await mountWorker(main)
  const res = (await worker.request('bots.chats', { bot: 'kawa' })) as BotChatsData
  assert.equal(res.bot, 'kawa')
  assert.deepEqual(
    res.chats.map((c) => c.id),
    [CHAT_IDS.KAWA_HOME, CHAT_IDS.KAWA_SUB]
  )
  assert.deepEqual(cliCalls, [['bot', 'chats', '--bot', 'kawa', '--json']])
  await worker.deactivate()
})

test('bots.open opens workspace directly, re-resolves workspaceId, falls back to Home chat, and opens explicit chatId', async () => {
  const cliCalls: string[][] = []
  const actionCalls: string[][] = []
  main.setCliRunnerForTests(botsFixtureCli(cliCalls))
  main.setActionRunnerForTests(async (args) => {
    actionCalls.push([...args])
    return { ok: true }
  })
  main.setAvatarReaderForTests(botsFixtureAvatarReader())

  // 1. Direct workspaceId -> workspace.open
  const host = mockHost({
    results: {
      'workspace.list': { workspaces: fixtureWorkspaces, truncated: false },
      'workspace.open': { opened: true }
    }
  })
  const worker = await mountWorker(main, { host })
  const r1 = (await worker.request('bots.open', { bot: 'kawa', workspaceId: 'ws-kawa' })) as BotOpenResult
  assert.deepEqual(r1, { opened: true, via: 'workspace' })
  assert.deepEqual(host.callsOf('workspace.open'), [{ workspaceId: 'ws-kawa' }])
  assert.deepEqual(actionCalls, [])

  // 2. Missing workspaceId -> re-resolves from workspace.list -> workspace.open
  const r2 = (await worker.request('bots.open', { bot: 'Kani' })) as BotOpenResult
  assert.deepEqual(r2, { opened: true, via: 'workspace' })
  assert.deepEqual(host.callsOf('workspace.open').at(-1), { workspaceId: 'ws-kani' })

  // 3. Explicit chatId -> runs `bot chats open <id> --bot <name> --focus --json` via action runner
  const r3 = (await worker.request('bots.open', { bot: 'kawa', chatId: CHAT_IDS.KAWA_SUB })) as BotOpenResult
  assert.deepEqual(r3, { opened: true, via: 'chat' })
  assert.deepEqual(actionCalls.at(-1), ['bot', 'chats', 'open', CHAT_IDS.KAWA_SUB, '--bot', 'kawa', '--focus', '--json'])
  await worker.deactivate()

  // 4. Fallback when workspace.open fails -> finds Home chat via `bot chats` and opens via action runner
  const failingHost = mockHost({
    results: {
      'workspace.open': () => {
        throw hostError('action_failed', 'window unavailable')
      }
    }
  })
  const worker2 = await mountWorker(main, { host: failingHost })
  const r4 = (await worker2.request('bots.open', { bot: 'kawa', workspaceId: 'ws-kawa' })) as BotOpenResult
  assert.deepEqual(r4, { opened: true, via: 'chat' })
  assert.deepEqual(cliCalls.at(-1), ['bot', 'chats', '--bot', 'kawa', '--json'])
  assert.deepEqual(actionCalls.at(-1), ['bot', 'chats', 'open', CHAT_IDS.KAWA_HOME, '--bot', 'kawa', '--focus', '--json'])
  await worker2.deactivate()
})

test('bots.open: preferHomeChat focuses Home chat and caches bot chats; falls back gracefully on failure', async () => {
  const cliCalls: string[][] = []
  const actionCalls: string[][] = []
  main.setCliRunnerForTests(botsFixtureCli(cliCalls))
  main.setActionRunnerForTests(async (args) => {
    actionCalls.push([...args])
    return { ok: true }
  })
  main.setAvatarReaderForTests(botsFixtureAvatarReader())

  const host = mockHost({
    results: {
      'workspace.list': { workspaces: fixtureWorkspaces, truncated: false },
      'workspace.open': { opened: true }
    }
  })
  const worker = await mountWorker(main, { host })

  // preferHomeChat opens workspace AND focuses Home chat
  const r1 = (await worker.request('bots.open', { bot: 'kawa', preferHomeChat: true })) as BotOpenResult
  assert.deepEqual(r1, { opened: true, via: 'chat' })
  assert.deepEqual(host.callsOf('workspace.open').at(-1), { workspaceId: 'ws-kawa' })
  assert.deepEqual(cliCalls, [['bot', 'chats', '--bot', 'kawa', '--json']])
  assert.deepEqual(actionCalls.at(-1), ['bot', 'chats', 'open', CHAT_IDS.KAWA_HOME, '--bot', 'kawa', '--focus', '--json'])

  // Second call within 60 s reuses cached `bot chats`
  const r2 = (await worker.request('bots.open', { bot: 'kawa', preferHomeChat: true })) as BotOpenResult
  assert.deepEqual(r2, { opened: true, via: 'chat' })
  assert.equal(cliCalls.length, 1, 'cached bot chats reused')

  // Bot with no open chats still succeeds via workspace.open
  const r3 = (await worker.request('bots.open', { bot: 'Mendako', preferHomeChat: true })) as BotOpenResult
  assert.deepEqual(r3, { opened: true, via: 'workspace' })
  assert.deepEqual(host.callsOf('workspace.open').at(-1), { workspaceId: 'ws-mendako' })

  // If openChatCli fails while workspace.open succeeded, falls back to via: 'workspace'
  main.setActionRunnerForTests(async () => {
    throw new Error('chat closed')
  })
  const r4 = (await worker.request('bots.open', { bot: 'kawa', preferHomeChat: true })) as BotOpenResult
  assert.deepEqual(r4, { opened: true, via: 'workspace' })
  await worker.deactivate()
})

test('bots.open: explicit chatId falls back to workspace.open when chat open fails, fails only when both fail', async () => {
  main.setCliRunnerForTests(botsFixtureCli([]))
  main.setAvatarReaderForTests(botsFixtureAvatarReader())
  main.setActionRunnerForTests(async () => {
    throw new Error('chat already closed')
  })

  // workspace.open succeeds -> graceful fallback to via: 'workspace'
  const okHost = mockHost({
    results: {
      'workspace.list': { workspaces: fixtureWorkspaces, truncated: false },
      'workspace.open': { opened: true }
    }
  })
  const worker1 = await mountWorker(main, { host: okHost })
  const r1 = (await worker1.request('bots.open', { bot: 'kawa', chatId: CHAT_IDS.KAWA_CLOSED })) as BotOpenResult
  assert.deepEqual(r1, { opened: true, via: 'workspace' })
  assert.deepEqual(okHost.callsOf('workspace.open'), [{ workspaceId: 'ws-kawa' }])
  await worker1.deactivate()

  // Both workspace.open and openChatCli fail -> opened: false with error
  const badHost = mockHost({
    results: {
      'workspace.list': { workspaces: fixtureWorkspaces, truncated: false },
      'workspace.open': () => {
        throw hostError('action_failed', 'workspace missing')
      }
    }
  })
  const worker2 = await mountWorker(main, { host: badHost })
  const r2 = (await worker2.request('bots.open', { bot: 'kawa', chatId: CHAT_IDS.KAWA_CLOSED })) as BotOpenResult
  assert.equal(r2.opened, false)
  assert.equal(r2.via, 'chat')
  assert.match(r2.error ?? '', /chat already closed/)
  await worker2.deactivate()
})

test('bots.open resolves renamed bot aliases (e.g. antigravity -> Mendako, codex-2 -> Kani)', async () => {
  const cliCalls: string[][] = []
  const actionCalls: string[][] = []
  main.setCliRunnerForTests(async (args) => {
    cliCalls.push([...args])
    const i = args.indexOf('--bot')
    const bot = i >= 0 ? args[i + 1] : ''
    if (bot === 'Kani') return { bot, chats: [{ id: CHAT_IDS.KANI_HOME, title: 'Home', home: true, closed: false }] }
    if (bot === 'Mendako') return { bot, chats: [{ id: CHAT_IDS.MENDAKO_HOME, title: 'Home', home: true, closed: false }] }
    return { bot, chats: [] }
  })
  main.setActionRunnerForTests(async (args) => {
    actionCalls.push([...args])
    return { ok: true }
  })
  main.setAvatarReaderForTests(botsFixtureAvatarReader())

  const host = mockHost({
    results: {
      'workspace.list': { workspaces: fixtureWorkspaces, truncated: false },
      'workspace.open': { opened: true }
    }
  })
  const worker = await mountWorker(main, { host })

  const r1 = (await worker.request('bots.open', { bot: 'antigravity', preferHomeChat: true })) as BotOpenResult
  assert.deepEqual(r1, { opened: true, via: 'chat' })
  assert.deepEqual(host.callsOf('workspace.open').at(-1), { workspaceId: 'ws-mendako' })
  assert.deepEqual(cliCalls.at(-1), ['bot', 'chats', '--bot', 'Mendako', '--json'])
  assert.deepEqual(actionCalls.at(-1), ['bot', 'chats', 'open', CHAT_IDS.MENDAKO_HOME, '--bot', 'Mendako', '--focus', '--json'])

  const r2 = (await worker.request('bots.open', { bot: 'codex-2', chatId: CHAT_IDS.KANI_SUB })) as BotOpenResult
  assert.deepEqual(r2, { opened: true, via: 'chat' })
  assert.deepEqual(host.callsOf('workspace.open').at(-1), { workspaceId: 'ws-kani' })
  assert.deepEqual(actionCalls.at(-1), ['bot', 'chats', 'open', CHAT_IDS.KANI_SUB, '--bot', 'Kani', '--focus', '--json'])
  await worker.deactivate()
})

test('bots.open refuses option-like or malformed chatId / bot names without running the CLI', async () => {
  const actionCalls: string[][] = []
  main.setCliRunnerForTests(botsFixtureCli([]))
  main.setActionRunnerForTests(async (args) => {
    actionCalls.push([...args])
    return { ok: true }
  })
  main.setAvatarReaderForTests(botsFixtureAvatarReader())
  const host = mockHost({
    results: {
      'workspace.list': { workspaces: fixtureWorkspaces, truncated: false },
      'workspace.open': { opened: true }
    }
  })
  const worker = await mountWorker(main, { host })

  for (const chatId of ['--help', '-x', 'not-a-uuid', `${CHAT_IDS.KAWA_SUB}\n--help`, `--help\n${CHAT_IDS.KAWA_SUB}`]) {
    const r = (await worker.request('bots.open', { bot: 'kawa', chatId })) as BotOpenResult
    assert.equal(r.opened, false, `chatId ${JSON.stringify(chatId)} is refused`)
    assert.match(r.error ?? '', /チャット ID/)
  }
  assert.deepEqual(actionCalls, [], 'no CLI call for a malformed chatId')
  assert.deepEqual(host.callsOf('workspace.open'), [], 'nothing is opened for a malformed chatId')

  // An empty chatId is "no chatId": the workspace opens and the CLI is not called with ''.
  const empty = (await worker.request('bots.open', { bot: 'kawa', chatId: '' })) as BotOpenResult
  assert.deepEqual(empty, { opened: true, via: 'workspace' })
  assert.deepEqual(actionCalls, [])

  for (const bot of ['--help', '-x', 'ka\nwa', 'ka\u0000wa', 'ka\u001bwa']) {
    for (const extra of [{ chatId: CHAT_IDS.KAWA_SUB }, { preferHomeChat: true }, {}]) {
      const r = (await worker.request('bots.open', { bot, ...extra })) as BotOpenResult
      assert.equal(r.opened, false, `bot ${JSON.stringify(bot)} is refused`)
      assert.match(r.error ?? '', /Bot 名/)
    }
  }
  assert.deepEqual(actionCalls, [], 'no CLI call for a malformed bot name')

  // Valid values still run `bot chats open` as before.
  const ok = (await worker.request('bots.open', { bot: 'kawa', chatId: CHAT_IDS.KAWA_SUB })) as BotOpenResult
  assert.deepEqual(ok, { opened: true, via: 'chat' })
  assert.deepEqual(actionCalls, [['bot', 'chats', 'open', CHAT_IDS.KAWA_SUB, '--bot', 'kawa', '--focus', '--json']])
  await worker.deactivate()
})

test('bots.open never passes a malformed chat id picked from the chat list to the CLI', async () => {
  const actionCalls: string[][] = []
  main.setCliRunnerForTests(async (args) => {
    const i = args.indexOf('--bot')
    return { bot: args[i + 1], chats: [{ id: '--help', title: 'Home', home: true, closed: false }] }
  })
  main.setActionRunnerForTests(async (args) => {
    actionCalls.push([...args])
    return { ok: true }
  })
  main.setAvatarReaderForTests(botsFixtureAvatarReader())

  // preferHomeChat with a working workspace: falls back to the workspace, no CLI call.
  const okHost = mockHost({
    results: {
      'workspace.list': { workspaces: fixtureWorkspaces, truncated: false },
      'workspace.open': { opened: true }
    }
  })
  const worker1 = await mountWorker(main, { host: okHost })
  const r1 = (await worker1.request('bots.open', { bot: 'kawa', preferHomeChat: true })) as BotOpenResult
  assert.deepEqual(r1, { opened: true, via: 'workspace' })
  await worker1.deactivate()

  // Default path with workspace.open failing: opened: false with the Japanese error.
  const badHost = mockHost({
    results: {
      'workspace.list': { workspaces: fixtureWorkspaces, truncated: false },
      'workspace.open': () => {
        throw hostError('action_failed', 'workspace missing')
      }
    }
  })
  const worker2 = await mountWorker(main, { host: badHost })
  const r2 = (await worker2.request('bots.open', { bot: 'kawa' })) as BotOpenResult
  assert.equal(r2.opened, false)
  assert.match(r2.error ?? '', /チャット ID の形式が正しくありません/)
  assert.deepEqual(actionCalls, [])
  await worker2.deactivate()
})

test('isValidChatId / isValidBotName', () => {
  assert.ok(main.isValidChatId(CHAT_IDS.KAWA_HOME))
  assert.ok(main.isValidChatId('9388CE7B-EE52-432F-9A9C-550A91578999'))
  for (const v of ['', '--help', '-x', 'chat-kawa-home', `${CHAT_IDS.KAWA_HOME}\n`, ` ${CHAT_IDS.KAWA_HOME}`, null, 1]) {
    assert.equal(main.isValidChatId(v), false, JSON.stringify(v))
  }
  for (const v of ['kawa', 'TTS check', 'Claude 最新情報check', 'codex-2']) assert.ok(main.isValidBotName(v), v)
  for (const v of ['', '   ', '-x', '--help', 'a\nb', 'a\tb', 'a\u007fb', null]) {
    assert.equal(main.isValidBotName(v), false, JSON.stringify(v))
  }
})
