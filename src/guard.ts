// 安全ガード: pure rules that look at a tool call an agent is about to make (Bash / PowerShell
// command lines) and say whether it is dangerous. The worker's `agent.tool.before` hook refuses
// the call for Claude Code; other agents only report their calls, so those are logged as warnings.
// Rules must decide quickly and never await: Orca lets a call through after 2 s.

export type GuardRuleId = 'forcePush' | 'pushMain' | 'secretAdd' | 'rmRoot'

export interface GuardRule {
  id: GuardRuleId
  settingKey: string
  title: string
}

export const GUARD_RULES: readonly GuardRule[] = [
  { id: 'forcePush', settingKey: 'guardForcePush', title: '強制 push（git push --force）' },
  { id: 'pushMain', settingKey: 'guardPushMain', title: 'main / master への直接 push' },
  { id: 'secretAdd', settingKey: 'guardSecretFiles', title: '.env や鍵ファイルの git add' },
  { id: 'rmRoot', settingKey: 'guardRmRoot', title: 'ホームやドライブ全体の削除（rm -rf / など）' }
]

export type GuardSettings = Record<GuardRuleId, boolean>
export const DEFAULT_GUARD: GuardSettings = { forcePush: true, pushMain: true, secretAdd: true, rmRoot: true }

export interface GuardHit {
  rule: GuardRuleId
  /** Short Japanese reason shown to the agent and in the panel. */
  reason: string
  /** The offending piece of the command line. */
  snippet: string
}

export interface GuardEvent {
  at: number
  rule: GuardRuleId
  reason: string
  snippet: string
  tool: string
  agent: string
  /** True when the call was refused (Claude Code); false when the agent only reported it. */
  blocked: boolean
  workspaceId: string | null
  bot: string | null
}

export interface GuardData {
  enabled: boolean
  rules: { id: GuardRuleId; title: string; on: boolean; settingKey: string }[]
  events: GuardEvent[]
}

const MAX_SNIPPET = 200

/** Agents whose tool calls Orca waits for, so a deny really stops them. */
export function canBlock(agent: string): boolean {
  return /claude/i.test(agent)
}

/** The command line of a shell tool call, or null for other tools. */
export function commandOf(tool: string, input: unknown): string | null {
  if (!input || typeof input !== 'object') return null
  const cmd = (input as Record<string, unknown>).command
  if (typeof cmd !== 'string' || !cmd.trim()) return null
  if (/^(bash|powershell|pwsh|shell|run_shell_command|exec|terminal)$/i.test(tool) || /shell|bash|command/i.test(tool)) return cmd
  return null
}

/** Splits a command line into simple commands at `&&`, `||`, `;`, `|`, newlines, and tokenises
 * each with plain quote handling. Good enough to spot commands; not a full shell parser. */
export function splitCommands(line: string): string[][] {
  const out: string[][] = []
  let cur: string[] = []
  let tok = ''
  let has = false
  let quote: '"' | "'" | null = null
  const push = () => {
    if (has) cur.push(tok)
    tok = ''
    has = false
  }
  const end = () => {
    push()
    if (cur.length) out.push(cur)
    cur = []
  }
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (quote) {
      if (c === quote) quote = null
      else tok += c
      continue
    }
    if (c === '"' || c === "'") {
      quote = c
      has = true
      continue
    }
    if (c === ';' || c === '\n' || c === '\r' || c === '|' || c === '&') {
      end()
      continue
    }
    if (c === '(' || c === ')' || c === '{' || c === '}') {
      push()
      continue
    }
    if (/\s/.test(c)) {
      push()
      continue
    }
    tok += c
    has = true
  }
  end()
  return out
}

const PROTECTED_BRANCHES = new Set(['main', 'master'])

/** Drops leading `sudo`, `env VAR=x`, `VAR=x` and `command` so the real program comes first. */
function program(words: string[]): string[] {
  let i = 0
  while (i < words.length) {
    const w = words[i]
    if (w === 'sudo' || w === 'command' || w === 'exec' || w === 'env' || w === 'nohup' || w === 'time') i++
    else if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w)) i++
    else break
  }
  return words.slice(i)
}

/** For `git [-C dir] [-c k=v] <sub> args…` answers `[sub, args]`. */
function gitSub(words: string[]): [string, string[]] | null {
  const w = program(words)
  if (!w.length || !/(^|[\\/])git(\.exe)?$/i.test(w[0])) return null
  let i = 1
  while (i < w.length && w[i].startsWith('-')) {
    if (w[i] === '-C' || w[i] === '-c' || w[i] === '--git-dir' || w[i] === '--work-tree') i += 2
    else i++
  }
  if (i >= w.length) return null
  return [w[i], w.slice(i + 1)]
}

function checkPush(args: string[], settings: GuardSettings, snippet: string): GuardHit | null {
  const flags = args.filter((a) => a.startsWith('-'))
  const positional = args.filter((a) => !a.startsWith('-'))
  if (settings.forcePush) {
    const forced =
      flags.some((f) => f === '--force' || f === '-f' || /^-[a-zA-Z]*f[a-zA-Z]*$/.test(f) && !f.startsWith('--')) ||
      positional.slice(1).some((r) => r.startsWith('+'))
    if (forced && !flags.some((f) => f.startsWith('--force-with-lease') || f === '--force-if-includes'))
      return {
        rule: 'forcePush',
        reason: '強制 push（--force）は履歴を壊すおそれがあるため、安全ガードが止めました。必要なら --force-with-lease を使うか、ユーザーに確認してください。',
        snippet
      }
  }
  if (settings.pushMain && !flags.includes('--dry-run') && !flags.includes('-n')) {
    // positional[0] is the remote; the rest are refspecs. Look at the destination of each.
    for (const spec of positional.slice(1)) {
      const dst = (spec.includes(':') ? spec.slice(spec.indexOf(':') + 1) : spec).replace(/^\+/, '').replace(/^refs\/heads\//, '')
      if (PROTECTED_BRANCHES.has(dst.toLowerCase()))
        return {
          rule: 'pushMain',
          reason: `${dst} ブランチへの直接 push は安全ガードが止めました。作業ブランチに push してプルリクエストを作るか、ユーザーに確認してください。`,
          snippet
        }
    }
  }
  return null
}

const SECRET_FILE =
  /(^|[\\/])(\.env(\.(?!example$|sample$|template$|dist$)[^\\/]+)?|id_(rsa|dsa|ecdsa|ed25519)|[^\\/]*\.(pem|key|p12|pfx|keystore|jks)|credentials\.json|service[-_]account[^\\/]*\.json|\.npmrc|\.pypirc|\.netrc|secrets?\.(json|ya?ml|toml))$/i

export function isSecretPath(path: string): boolean {
  return SECRET_FILE.test(path.trim())
}

function checkAdd(args: string[], snippet: string): GuardHit | null {
  for (const a of args) {
    if (a.startsWith('-')) continue
    if (isSecretPath(a))
      return {
        rule: 'secretAdd',
        reason: `秘密情報を含むおそれのあるファイル（${a}）を git に追加しようとしたため、安全ガードが止めました。.gitignore に入れるか、ユーザーに確認してください。`,
        snippet
      }
  }
  return null
}

function isRootTarget(t: string): boolean {
  const s = t.replace(/["']/g, '').trim()
  if (!s) return false
  if (/^(\/|\/\*|~|~\/|~\/\*|\$HOME|\$HOME\/|\$HOME\/\*|\$\{HOME\}|\$env:USERPROFILE|%USERPROFILE%|\.|\.\/|\.\.|\.\.\/|\*|\/\.\*)$/i.test(s)) return true
  if (/^[A-Za-z]:[\\/]?\*?$/.test(s)) return true // C:\  C:/  C:
  if (/^\/(bin|boot|dev|etc|home|lib|opt|root|sbin|usr|var|Users|System|Library|mnt\/c)\/?\*?$/i.test(s)) return true
  if (/^[A-Za-z]:[\\/](Windows|Users|Program Files( \(x86\))?)[\\/]?\*?$/i.test(s)) return true
  if (/^(\/c\/Users|\/mnt\/c\/Users|[A-Za-z]:[\\/]Users)[\\/][^\\/]+[\\/]?\*?$/i.test(s)) return true // a whole user folder
  return false
}

function checkRm(words: string[], snippet: string): GuardHit | null {
  const w = program(words)
  if (!w.length) return null
  const cmd = w[0].toLowerCase()
  let recursive = false
  let targets: string[] = []
  if (cmd === 'rm' || cmd.endsWith('/rm')) {
    for (const a of w.slice(1)) {
      if (a === '--recursive' || (/^-[a-zA-Z]+$/.test(a) && /r/i.test(a))) recursive = true
      else if (!a.startsWith('-')) targets.push(a)
    }
  } else if (cmd === 'remove-item' || cmd === 'rmdir' || cmd === 'rd' || cmd === 'del' || cmd === 'ri') {
    for (const a of w.slice(1)) {
      if (/^-r(ecurse)?$/i.test(a) || /^\/s$/i.test(a)) recursive = true
      else if (/^-(path|literalpath)$/i.test(a)) continue
      else if (!a.startsWith('-') && !a.startsWith('/')) targets.push(a)
      else if (a.startsWith('/') && a.length > 2) targets.push(a)
    }
  } else return null
  if (!recursive) return null
  targets = targets.filter(Boolean)
  const bad = targets.find(isRootTarget)
  if (!bad) return null
  return {
    rule: 'rmRoot',
    reason: `「${bad}」をまるごと削除しようとしたため、安全ガードが止めました。消す範囲を具体的なフォルダに絞ってください。`,
    snippet
  }
}

/** Checks one shell command line; answers the first rule it breaks, or null. */
export function checkCommand(line: string, settings: GuardSettings = DEFAULT_GUARD): GuardHit | null {
  for (const words of splitCommands(line)) {
    const snippet = words.join(' ').slice(0, MAX_SNIPPET)
    const git = gitSub(words)
    if (git) {
      const [sub, args] = git
      if (sub === 'push') {
        const hit = checkPush(args, settings, snippet)
        if (hit) return hit
      } else if (sub === 'add' && settings.secretAdd) {
        const hit = checkAdd(args, snippet)
        if (hit) return hit
      }
      continue
    }
    if (settings.rmRoot) {
      const hit = checkRm(words, snippet)
      if (hit) return hit
    }
  }
  return null
}

/** Checks any tool call: shell commands go through `checkCommand`; others pass. */
export function checkToolCall(tool: string, input: unknown, settings: GuardSettings = DEFAULT_GUARD): GuardHit | null {
  const cmd = commandOf(tool, input)
  return cmd ? checkCommand(cmd, settings) : null
}

export const MAX_GUARD_EVENTS = 50

export function parseGuardLog(text: string | null | undefined): GuardEvent[] {
  if (!text) return []
  try {
    const v = JSON.parse(text) as { version?: number; events?: unknown }
    if (!v || v.version !== 1 || !Array.isArray(v.events)) return []
    return (v.events as GuardEvent[])
      .filter((e) => e && typeof e.at === 'number' && typeof e.rule === 'string')
      .slice(0, MAX_GUARD_EVENTS)
  } catch {
    return []
  }
}

export function serializeGuardLog(events: readonly GuardEvent[]): string {
  return JSON.stringify({ version: 1, events: events.slice(0, MAX_GUARD_EVENTS) })
}
