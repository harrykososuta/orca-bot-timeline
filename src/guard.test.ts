// Safety guard rules (src/guard.ts) and the worker's agent.tool.before hook.
import { afterEach, assert, mockHost, mountWorker, test } from 'orca/testing'
import { canBlock, checkCommand, checkToolCall, DEFAULT_GUARD, isSecretPath, parseGuardLog, serializeGuardLog, splitCommands } from './guard'
import type { GuardData } from './guard'
import { fixtureCli } from './fixtures'
import * as main from './worker'

afterEach(() => {
  main.setCliRunnerForTests(null)
  main.setGuardLogIoForTests(null)
  main.setAvatarReaderForTests(null)
})

const rule = (cmd: string) => checkCommand(cmd)?.rule ?? null

test('splits command lines into simple commands', () => {
  assert.deepEqual(splitCommands('cd a && git push -f origin x; echo "a b" | cat'), [
    ['cd', 'a'],
    ['git', 'push', '-f', 'origin', 'x'],
    ['echo', 'a b'],
    ['cat']
  ])
})

test('force push is refused, --force-with-lease passes', () => {
  assert.equal(rule('git push --force origin feature'), 'forcePush')
  assert.equal(rule('git push -f'), 'forcePush')
  assert.equal(rule('git push -uf origin feature'), 'forcePush')
  assert.equal(rule('git push origin +feature'), 'forcePush')
  assert.equal(rule('cd repo && git -C sub push --force'), 'forcePush')
  assert.equal(rule('git push --force-with-lease origin feature'), null)
  assert.equal(rule('git push origin feature'), null)
  assert.equal(rule('echo "git push --force"'), null)
})

test('pushes that name main or master are refused', () => {
  assert.equal(rule('git push origin main'), 'pushMain')
  assert.equal(rule('git push -u origin HEAD:master'), 'pushMain')
  assert.equal(rule('git push origin refs/heads/main'), 'pushMain')
  assert.equal(rule('git push origin main-fix'), null)
  assert.equal(rule('git push --dry-run origin main'), null)
  assert.equal(rule('git pull origin main'), null)
})

test('adding secret files is refused, examples pass', () => {
  assert.equal(rule('git add .env'), 'secretAdd')
  assert.equal(rule('git add src/.env.local'), 'secretAdd')
  assert.equal(rule('git add -f certs/server.pem'), 'secretAdd')
  assert.equal(rule('git add ~/.ssh/id_ed25519'), 'secretAdd')
  assert.equal(rule('git add config/credentials.json'), 'secretAdd')
  assert.equal(rule('git add .env.example README.md'), null)
  assert.equal(rule('git add src/env.ts'), null)
  assert.equal(rule('git add -A'), null)
  assert.ok(isSecretPath('.npmrc'))
  assert.ok(!isSecretPath('keyboard.ts'))
})

test('deleting a root, home or drive is refused; ordinary folders pass', () => {
  assert.equal(rule('rm -rf /'), 'rmRoot')
  assert.equal(rule('sudo rm -rf ~'), 'rmRoot')
  assert.equal(rule('rm -r -f $HOME'), 'rmRoot')
  assert.equal(rule('rm -rf *'), 'rmRoot')
  assert.equal(rule('Remove-Item -Recurse -Force C:\\'), 'rmRoot')
  assert.equal(rule('Remove-Item -Path C:\\Users\\narik -Recurse'), 'rmRoot')
  assert.equal(rule('rm -rf /c/Users/narik'), 'rmRoot')
  assert.equal(rule('rm -rf node_modules dist'), null)
  assert.equal(rule('rm -rf ./build'), null)
  assert.equal(rule('rm /'), null, 'not recursive')
  assert.equal(rule('Remove-Item -Recurse C:\\Users\\narik\\Projects\\tmp'), null)
})

test('rules can be turned off one by one', () => {
  assert.equal(checkCommand('git push --force origin x', { ...DEFAULT_GUARD, forcePush: false }), null)
  assert.equal(checkCommand('git push origin main', { ...DEFAULT_GUARD, pushMain: false }), null)
})

test('only shell tools are checked; only Claude can be stopped', () => {
  assert.equal(checkToolCall('Bash', { command: 'git push -f' })?.rule, 'forcePush')
  assert.equal(checkToolCall('PowerShell', { command: 'Remove-Item -Recurse -Force C:\\' })?.rule, 'rmRoot')
  assert.equal(checkToolCall('Write', { file_path: '.env', content: 'git push -f' }), null)
  assert.equal(checkToolCall('Bash', 'git push -f'), null)
  assert.ok(canBlock('claude'))
  assert.ok(!canBlock('codex'))
})

test('the log round-trips and ignores junk', () => {
  const e = { at: 1, rule: 'forcePush' as const, reason: 'r', snippet: 's', tool: 'Bash', agent: 'claude', blocked: true, workspaceId: null, bot: null }
  assert.deepEqual(parseGuardLog(serializeGuardLog([e])), [e])
  assert.deepEqual(parseGuardLog('{"version":2}'), [])
  assert.deepEqual(parseGuardLog('nope'), [])
})

test('the hook denies Claude, records it, and passes safe calls', async () => {
  main.setCliRunnerForTests(fixtureCli([]))
  let saved: string | null = null
  main.setGuardLogIoForTests({ load: () => saved, save: (t) => (saved = t) })
  const worker = await mountWorker(main, { host: mockHost({ settings: {} }) })
  const safe = await worker.hooks.fire('agent.tool.before', {
    agent: 'claude',
    workspaceId: null,
    tool: 'Bash',
    input: { command: 'git status' }
  })
  assert.equal(safe.kind, 'continue')
  const denied = await worker.hooks.fire('agent.tool.before', {
    agent: 'claude',
    workspaceId: null,
    tool: 'Bash',
    input: { command: 'git push --force origin main' }
  })
  assert.equal(denied.kind, 'deny')
  if (denied.kind === 'deny') assert.match(denied.reason, /安全ガード/)
  await new Promise((r) => setTimeout(r, 20))
  const d = (await worker.request('guard.load')) as GuardData
  assert.equal(d.enabled, true)
  assert.equal(d.events.length, 1)
  assert.equal(d.events[0].blocked, true)
  assert.equal(d.events[0].rule, 'forcePush')
  assert.ok(saved && parseGuardLog(saved).length === 1)
  assert.ok(worker.posts.some((p) => p.event === 'guard.changed'))
  await worker.request('guard.clear')
  assert.equal(((await worker.request('guard.load')) as GuardData).events.length, 0)
  await worker.deactivate()
})

test('the hook records other agents as warnings and obeys the master switch', async () => {
  main.setCliRunnerForTests(fixtureCli([]))
  const worker = await mountWorker(main, { host: mockHost({ settings: { guardEnabled: false } }) })
  const off = await worker.hooks.fire('agent.tool.before', {
    agent: 'claude',
    workspaceId: null,
    tool: 'Bash',
    input: { command: 'rm -rf /' }
  })
  assert.equal(off.kind, 'continue', 'guard switched off')
  await worker.deactivate()

  const worker2 = await mountWorker(main, { host: mockHost({ settings: {} }) })
  await worker2.hooks.fire('agent.tool.before', { agent: 'codex', workspaceId: null, tool: 'shell', input: { command: 'git push -f' } })
  await new Promise((r) => setTimeout(r, 20))
  const d = (await worker2.request('guard.load')) as GuardData
  assert.equal(d.events[0]?.blocked, false)
  await worker2.deactivate()
})
