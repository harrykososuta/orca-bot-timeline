// Pure parsing: raw `orca` CLI JSON in, timeline threads out. No I/O here, so it is unit-tested
// directly (src/model.test.ts) and shared by the worker and the panel.

export type Kind = 'request' | 'question' | 'reply' | 'report' | 'automation' | 'status'

export const KIND_LABEL: Record<Kind, string> = {
  request: '依頼',
  question: '質問',
  reply: '返事',
  report: '完了報告',
  automation: '自動化の実行',
  status: '状態'
}

export const KIND_ORDER: Kind[] = ['request', 'question', 'reply', 'report', 'automation', 'status']

export const OWNER = 'オーナー'
export const WORKER = 'worker'
export const AUTOMATION = '自動化'
export const COORDINATOR = 'コーディネーター'

export const ITEM_STATUS_LABEL: Record<string, string> = {
  needs_you: '要対応',
  in_progress: '進行中',
  waiting: '待機中',
  planned: '予定',
  done: '完了',
  cancelled: '中止',
  canceled: '中止'
}

/** What an entry still needs, or what went wrong. */
export interface Flags {
  /** A question or request nobody has answered yet. */
  waiting?: boolean
  /** A worker task that has not reported yet. */
  working?: boolean
  /** A failed report, task or automation run. */
  failed?: boolean
  /** An escalation: someone is blocked until it is answered. */
  blocker?: boolean
  /** An automation run its precheck skipped. */
  skipped?: boolean
}

export interface Entry {
  id: string
  at: number
  from: string
  to: string
  kind: Kind
  subject: string
  body: string
  preview: string
  /** Short extra label such as 成功 / 失敗 / スキップ. */
  note?: string
  flags: Flags
  source: 'message' | 'task' | 'automation'
  /** Raw message type, task status or run status, for the full view. */
  rawType: string
  /** Chat session id for the sender when it is a bot chat. */
  fromChatId?: string
  /** Chat session id for the recipient when it is a bot chat. */
  toChatId?: string
  /** Primary bot to open when jumping from this entry. */
  chatBot?: string
  /** Primary chat session id to focus when jumping from this entry. */
  chatId?: string
}

export interface ItemRef {
  uid: string
  number: number
  bot: string
  title: string
  status: string
  statusLabel: string
  question?: string
  chatId?: string
}

export interface Thread {
  id: string
  /** Newest activity in the thread (ms). */
  lastAt: number
  /** Oldest first: the request, then its answers and results. */
  entries: Entry[]
  item?: ItemRef
  waiting: boolean
  working: boolean
  failed: boolean
  blocker: boolean
  skipped: boolean
}

export interface SourceStatus {
  id: string
  label: string
  ok: boolean
  count?: number
  error?: string
  /** How long the last read took (ms). */
  ms?: number
  /** When it was last read successfully (ms). */
  at?: number
  /** Being read right now. */
  loading?: boolean
}

/** A bot's picture as Orca's bot.json sets it: `"avatar": "mascot:<ID>"`, `"avatarColor"`. */
export interface BotAvatar {
  /** Mascot id such as `E1`; absent for an uploaded picture or no picture. */
  mascot?: string
  /** `#rrggbb` background; absent means Orca's default. */
  color?: string
}

export interface TimelineData {
  threads: Thread[]
  bots: string[]
  needsYou: ItemRef[]
  sources: SourceStatus[]
  fetchedAt: number
  /** Bot name → its avatar (from bot.json). Bots missing here get the initial badge. */
  avatars?: Record<string, BotAvatar>
  /** Folder names and ids (lower-cased) → bot.json name, so a renamed bot keeps its mascot. */
  avatarAliases?: Record<string, string>
  /** The worker is re-reading in the background; this answer is the last one it had. */
  refreshing?: boolean
  /** What is still being read, in Japanese. */
  pending?: string[]
  /** The period shown: the last `days` days, 0 = all. */
  days?: number
  /** Threads older than the period, left out of this answer. */
  olderCount?: number
}

// ---------- raw shapes (only the fields we read; everything optional) ----------

export interface RawBot {
  id?: string
  name?: string
}
export interface RawChat {
  id?: string
  title?: string
}
export interface RawItemLink {
  kind?: string
  ref?: string
}
export interface RawItem {
  uid?: string
  number?: number
  owner?: { botId?: string; name?: string }
  title?: string
  status?: string
  question?: unknown
  chat?: { id?: string }
  links?: RawItemLink[]
}
export interface RawMessage {
  id?: string
  run_id?: string | null
  from_handle?: string
  to_handle?: string
  subject?: string
  body?: string
  type?: string
  thread_id?: string | null
  payload?: unknown
  created_at?: string
}
export interface RawTask {
  id?: string
  run_id?: string
  task_title?: string
  display_name?: string
  spec?: string
  status?: string
  result?: unknown
  created_at?: string
  completed_at?: string | null
  dispatch_id?: string | null
}
export interface RawAutomation {
  id?: string
  name?: string
  bot?: { botId?: string } | null
}
export interface RawAutomationRun {
  id?: string
  automationId?: string
  title?: string
  status?: string
  trigger?: string
  chatSessionId?: string | null
  workspaceDisplayName?: string | null
  outputSnapshot?: { content?: string } | null
  precheckResult?: { command?: string; exitCode?: number; stderr?: string; stdout?: string } | null
  error?: string | null
  startedAt?: number | null
  createdAt?: number | null
  scheduledFor?: number | null
}

export interface RawInput {
  bots?: RawBot[]
  /** Bot name → its chats (`orca bot chats --bot <name> --all`). */
  chats?: Record<string, RawChat[]>
  /** Bot name → its items (`orca bot item list --bot <name> --all`). */
  items?: Record<string, RawItem[]>
  messages?: RawMessage[]
  tasks?: RawTask[]
  automations?: RawAutomation[]
  automationRuns?: RawAutomationRun[]
}

// ---------- helpers ----------

export const BODY_LIMIT = 6000
const PREVIEW_LIMIT = 140

export function parseTime(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value !== 'string' || value === '') return 0
  // task-list prints "2026-12-04 02:53:04" (UTC, no zone); inbox prints ISO with Z.
  let s = value.trim().replace(' ', 'T')
  if (!/[zZ]|[+-]\d\d:?\d\d$/.test(s)) s += 'Z'
  const t = Date.parse(s)
  return Number.isFinite(t) ? t : 0
}

export function parseJson(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>
  if (typeof value !== 'string' || value === '') return {}
  try {
    const parsed = JSON.parse(value)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

export function preview(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > PREVIEW_LIMIT ? flat.slice(0, PREVIEW_LIMIT) + '…' : flat
}

export function capBody(text: string, limit = BODY_LIMIT): string {
  return text.length > limit ? text.slice(0, limit) + '\n…（長いので以下省略）' : text
}

function sessionId(handle: string): string | null {
  const m = /^orca_session_id:(.+)$/i.exec(handle)
  return m ? m[1].toLowerCase() : null
}

function rawSessionId(handle: string): string | undefined {
  const m = /^orca_session_id:(.+)$/i.exec(handle.trim())
  return m ? m[1].trim() || undefined : undefined
}

/** True when `name` refers to a real bot we can jump to (not owner, worker, automation, placeholder). */
export function isBotActor(name: string): boolean {
  const n = name.trim()
  if (!n || n === '—' || n === OWNER || n === WORKER || n === AUTOMATION || n === COORDINATOR || n === '不明') return false
  if (n.startsWith('チャット ')) return false
  return true
}

function isWorkerHandle(handle: string): boolean {
  return /^(structworker_|term_)/.test(handle)
}

function itemQuestion(q: unknown): string | undefined {
  if (typeof q === 'string') return q
  if (q && typeof q === 'object') {
    const o = q as Record<string, unknown>
    return str(o.text) || str(o.question) || str(o.title) || undefined
  }
  return undefined
}

const OWNER_ACTION: Record<string, string> = {
  done: '完了にしました',
  cancelled: '中止にしました',
  canceled: '中止にしました',
  'in progress': '進行中に戻しました',
  'needs you': '要対応にしました',
  waiting: '待機中にしました',
  planned: '予定にしました'
}

/** Orca's own item notices are English ("Your owner marked it Done (item 8 ...)"). */
export function translateSubject(subject: string): string {
  const m = /^Your owner marked it ([A-Za-z ]+?)\s*\((?:item\s*)?(.*)\)\s*$/i.exec(subject)
  if (m) {
    const action = OWNER_ACTION[m[1].toLowerCase()] ?? `「${m[1]}」にしました`
    return `オーナーが ${action}（Item ${m[2]}）`
  }
  const c = /^Your owner commented on (?:item\s*)?(.*)$/i.exec(subject)
  if (c) return `オーナーがコメントしました（Item ${c[1]}）`
  return subject
}

// ---------- build ----------

export function buildTimeline(raw: RawInput): Omit<TimelineData, 'sources' | 'fetchedAt'> {
  const messages = (raw.messages ?? []).filter((m) => typeof m.id === 'string')
  const tasks = (raw.tasks ?? []).filter((t) => typeof t.id === 'string')

  // Names.
  const botNameById = new Map<string, string>()
  for (const b of raw.bots ?? []) if (b.id && b.name) botNameById.set(b.id, b.name)
  const botByChat = new Map<string, string>()
  for (const [bot, chats] of Object.entries(raw.chats ?? {})) {
    for (const c of chats ?? []) if (c.id) botByChat.set(c.id.toLowerCase(), bot)
  }

  // Items, and the dispatches / messages / tasks they link to.
  const itemByUid = new Map<string, ItemRef>()
  const itemByRef = new Map<string, string>() // dispatch id / message id / task id → item uid
  for (const [botKey, list] of Object.entries(raw.items ?? {})) {
    for (const it of list ?? []) {
      if (!it.uid) continue
      const status = str(it.status)
      const bot = it.owner?.name || botKey
      const chatId = str(it.chat?.id).trim() || undefined
      itemByUid.set(it.uid, {
        uid: it.uid,
        number: typeof it.number === 'number' ? it.number : 0,
        bot,
        title: str(it.title),
        status,
        statusLabel: ITEM_STATUS_LABEL[status] ?? status,
        question: itemQuestion(it.question),
        ...(chatId ? { chatId } : {})
      })
      if (it.chat?.id && !botByChat.has(it.chat.id.toLowerCase())) botByChat.set(it.chat.id.toLowerCase(), bot)
      for (const link of it.links ?? []) if (link.ref) itemByRef.set(link.ref, it.uid)
    }
  }

  const taskById = new Map<string, RawTask>()
  for (const t of tasks) taskById.set(t.id!, t)
  const runByTask = new Map<string, string>()
  for (const t of tasks) if (t.run_id) runByTask.set(t.id!, t.run_id)

  // Dispatch ids per task: from the task itself, and from worker_done payloads.
  const dispatchByTask = new Map<string, string>()
  for (const t of tasks) if (t.dispatch_id) dispatchByTask.set(t.id!, t.dispatch_id)
  for (const m of messages) {
    const p = parseJson(m.payload)
    const taskId = str(p.taskId)
    const dispatchId = str(p.dispatchId)
    if (taskId && dispatchId && !dispatchByTask.has(taskId)) dispatchByTask.set(taskId, dispatchId)
    if (taskId && m.run_id && !runByTask.has(taskId)) runByTask.set(taskId, m.run_id)
  }

  // Which bot coordinates each Run: whoever answers mail sent to `run:<id>`, or the bot whose
  // item links one of the Run's dispatches.
  const runOwner = new Map<string, string>()
  const byId = new Map<string, RawMessage>()
  for (const m of messages) byId.set(m.id!, m)
  for (const m of messages) {
    const p = parseJson(m.payload)
    const replyTo = str(p.requestId) || str(m.thread_id)
    const parent = replyTo ? byId.get(replyTo) : undefined
    const sid = sessionId(str(m.from_handle))
    const bot = sid ? botByChat.get(sid) : undefined
    const runTarget = parent ? /^run:(.+)$/.exec(str(parent.to_handle)) : null
    if (runTarget && bot && !runOwner.has(runTarget[1])) runOwner.set(runTarget[1], bot)
  }
  for (const [taskId, dispatchId] of dispatchByTask) {
    const run = runByTask.get(taskId)
    const uid = itemByRef.get(dispatchId)
    const item = uid ? itemByUid.get(uid) : undefined
    if (run && item && !runOwner.has(run)) runOwner.set(run, item.bot)
  }

  const nameOf = (handle: string, payloadName?: string): string => {
    if (payloadName) return payloadName
    const sid = sessionId(handle)
    if (sid) return botByChat.get(sid) ?? `チャット ${sid.slice(0, 8)}`
    const run = /^run:(.+)$/.exec(handle)
    if (run) return runOwner.get(run[1]) ?? COORDINATOR
    if (isWorkerHandle(handle)) return WORKER
    if (handle === 'orca:items' || handle === 'owner' || handle === 'user') return OWNER
    return handle || '不明'
  }

  // ---------- entries ----------
  const entries: Entry[] = []
  const threadOf = new Map<string, string>() // entry id → parent entry id (direct)
  const itemOfEntry = new Map<string, string>() // entry id → item uid

  for (const t of tasks) {
    const id = `task:${t.id}`
    const status = str(t.status)
    const body = capBody(str(t.spec))
    const done = status === 'completed'
    const failed = status === 'failed' || status === 'blocked'
    const cancelled = status === 'cancelled' || status === 'canceled'
    const from = runOwner.get(str(t.run_id)) ?? COORDINATOR
    const dispatchId = dispatchByTask.get(t.id!)
    const uid = (dispatchId && itemByRef.get(dispatchId)) || itemByRef.get(t.id!)
    const linkedItem = uid ? itemByUid.get(uid) : undefined
    const itemIsBot = !!linkedItem && isBotActor(linkedItem.bot)
    const chatBot = itemIsBot ? linkedItem.bot : isBotActor(from) ? from : undefined
    const chatId = itemIsBot ? linkedItem.chatId : undefined
    const fromChatId = itemIsBot && from === linkedItem.bot ? linkedItem.chatId : undefined
    entries.push({
      id,
      at: parseTime(t.created_at),
      from,
      to: WORKER,
      kind: 'request',
      subject: str(t.task_title) || str(t.display_name) || '(件名なし)',
      body,
      preview: preview(body),
      note: failed ? '失敗' : cancelled ? '中止' : done ? undefined : '作業中',
      flags: { working: !done && !failed && !cancelled, failed },
      source: 'task',
      rawType: `task ${status}`,
      ...(fromChatId ? { fromChatId } : {}),
      ...(chatBot ? { chatBot } : {}),
      ...(chatId ? { chatId } : {})
    })
    if (uid) itemOfEntry.set(id, uid)
  }

  const seenMessageIds = new Set<string>()
  for (const m of messages) {
    seenMessageIds.add(m.id!)
    const p = parseJson(m.payload)
    const type = str(m.type)
    const botRequest = parseJson(p.botRequest)
    const botAnswer = parseJson(p.botAnswer)
    const replyTo = str(p.requestId) || str(m.thread_id)
    const fromHandle = str(m.from_handle)
    const toHandle = str(m.to_handle)
    let kind: Kind
    const flags: Flags = {}
    let note: string | undefined
    if (type === 'worker_done') {
      kind = 'report'
      const outcome = str(p.outcome)
      if (outcome && outcome !== 'succeeded') {
        flags.failed = true
        note = outcome === 'failed' ? '失敗' : outcome
      } else note = '成功'
    } else if (type === 'escalation') {
      kind = 'question'
      flags.blocker = true
      note = 'ブロッカー'
    } else if (replyTo && byId.has(replyTo)) {
      kind = 'reply'
    } else if (type === 'question' || type === 'decision_gate' || type === 'gate') {
      kind = 'question'
    } else if (type === 'handoff' || type === 'dispatch' || type === 'request') {
      kind = 'request'
    } else if (replyTo) {
      kind = 'reply'
    } else {
      kind = 'status'
    }
    const from =
      fromHandle === 'orca:items' && /owner/i.test(str(m.subject))
        ? OWNER
        : type === 'worker_done' && isWorkerHandle(fromHandle)
          ? WORKER
          : nameOf(fromHandle, str(botRequest.from) || str(botAnswer.from) || undefined)
    const to = nameOf(toHandle)
    const rawFromSid = rawSessionId(fromHandle)
    const rawToSid = rawSessionId(toHandle)
    const fromChatId = rawFromSid && (isBotActor(from) || botByChat.has(rawFromSid.toLowerCase())) ? rawFromSid : undefined
    const toChatId = rawToSid && (isBotActor(to) || botByChat.has(rawToSid.toLowerCase())) ? rawToSid : undefined
    const chatBot = isBotActor(to) ? to : isBotActor(from) ? from : undefined
    const chatId = isBotActor(to) ? toChatId : isBotActor(from) ? fromChatId : undefined
    const body = capBody(str(m.body))
    entries.push({
      id: m.id!,
      at: parseTime(m.created_at),
      from,
      to,
      kind,
      subject: translateSubject(str(m.subject)) || '(件名なし)',
      body,
      preview: preview(body),
      note,
      flags,
      source: 'message',
      rawType: type,
      ...(fromChatId ? { fromChatId } : {}),
      ...(toChatId ? { toChatId } : {}),
      ...(chatBot ? { chatBot } : {}),
      ...(chatId ? { chatId } : {})
    })
    if (type === 'worker_done' && str(p.taskId) && taskById.has(str(p.taskId))) {
      threadOf.set(m.id!, `task:${str(p.taskId)}`)
    } else if (replyTo && byId.has(replyTo)) {
      threadOf.set(m.id!, replyTo)
    }
    const items = Array.isArray(p.botItems) ? (p.botItems as Record<string, unknown>[]) : []
    const uid =
      items.map((x) => str(x?.uid)).find((u) => u && itemByUid.has(u)) ||
      itemByRef.get(m.id!) ||
      (str(p.dispatchId) && itemByRef.get(str(p.dispatchId))) ||
      undefined
    if (uid) itemOfEntry.set(m.id!, uid)
  }

  // A finished task whose worker_done mail is no longer in the inbox still carries its report.
  for (const t of tasks) {
    const r = parseJson(t.result)
    const messageId = str(r.messageId)
    if (!messageId || seenMessageIds.has(messageId) || !(str(r.subject) || str(r.body))) continue
    const outcome = str(r.outcome)
    const body = capBody(str(r.body))
    const to = runOwner.get(str(t.run_id)) ?? COORDINATOR
    const dispatchId = dispatchByTask.get(t.id!)
    const uid = (dispatchId && itemByRef.get(dispatchId)) || itemByRef.get(t.id!)
    const linkedItem = uid ? itemByUid.get(uid) : undefined
    const itemIsBot = !!linkedItem && isBotActor(linkedItem.bot)
    const chatBot = itemIsBot ? linkedItem.bot : isBotActor(to) ? to : undefined
    const chatId = itemIsBot ? linkedItem.chatId : undefined
    const toChatId = itemIsBot && to === linkedItem.bot ? linkedItem.chatId : undefined
    entries.push({
      id: messageId,
      at: parseTime(t.completed_at) || parseTime(t.created_at),
      from: WORKER,
      to,
      kind: 'report',
      subject: str(r.subject) || '(件名なし)',
      body,
      preview: preview(body),
      note: outcome && outcome !== 'succeeded' ? '失敗' : '成功',
      flags: { failed: !!outcome && outcome !== 'succeeded' },
      source: 'task',
      rawType: 'worker_done',
      ...(toChatId ? { toChatId } : {}),
      ...(chatBot ? { chatBot } : {}),
      ...(chatId ? { chatId } : {})
    })
    threadOf.set(messageId, `task:${t.id}`)
  }

  const automationById = new Map<string, RawAutomation>()
  for (const a of raw.automations ?? []) if (a.id) automationById.set(a.id, a)
  for (const r of raw.automationRuns ?? []) {
    if (!r.id) continue
    const auto = r.automationId ? automationById.get(r.automationId) : undefined
    const botId = auto?.bot?.botId
    const target =
      (botId && botNameById.get(botId)) ||
      (r.chatSessionId && botByChat.get(r.chatSessionId.toLowerCase())) ||
      r.workspaceDisplayName ||
      '—'
    const status = str(r.status)
    const flags: Flags = {}
    let note: string | undefined
    let text = str(r.outputSnapshot?.content)
    if (status === 'completed') note = '完了'
    else if (status.startsWith('skipped')) {
      flags.skipped = true
      note = 'スキップ（事前チェック）'
    } else if (status === 'failed' || status === 'error' || status === 'timed_out' || status === 'timeout') {
      flags.failed = true
      note = '失敗'
    } else if (status === 'cancelled' || status === 'canceled') note = '中止'
    else if (status) {
      flags.working = true
      note = '実行中'
    }
    if (!text) {
      const parts: string[] = []
      if (r.error) parts.push(`エラー: ${r.error}`)
      if (r.precheckResult?.command) {
        parts.push(`事前チェック: ${r.precheckResult.command}（終了コード ${r.precheckResult.exitCode ?? '?'}）`)
        if (r.precheckResult.stderr) parts.push(r.precheckResult.stderr)
      }
      text = parts.join('\n')
    }
    const body = capBody(text)
    const trigger = r.trigger === 'scheduled' ? '予定どおり' : r.trigger === 'manual' ? '手動' : str(r.trigger)
    const runChatId = str(r.chatSessionId).trim() || undefined
    const targetIsBot = isBotActor(target)
    entries.push({
      id: `auto:${r.id}`,
      at: (r.startedAt ?? 0) || (r.createdAt ?? 0) || (r.scheduledFor ?? 0),
      from: AUTOMATION,
      to: target,
      kind: 'automation',
      subject: auto?.name ? `${auto.name}${trigger ? `（${trigger}）` : ''}` : str(r.title) || '(名前なし)',
      body,
      preview: preview(body),
      note,
      flags,
      source: 'automation',
      rawType: status,
      ...(targetIsBot && runChatId ? { toChatId: runChatId } : {}),
      ...(targetIsBot ? { chatBot: target } : {}),
      ...(runChatId ? { chatId: runChatId } : {})
    })
  }

  // ---------- threads ----------
  const entryById = new Map<string, Entry>()
  for (const e of entries) entryById.set(e.id, e)
  const rootOf = (id: string): string => {
    let cur = id
    const seen = new Set<string>()
    while (threadOf.has(cur) && !seen.has(cur)) {
      seen.add(cur)
      const next = threadOf.get(cur)!
      if (!entryById.has(next)) break
      cur = next
    }
    return cur
  }
  const groups = new Map<string, Entry[]>()
  for (const e of entries) {
    const root = rootOf(e.id)
    const list = groups.get(root) ?? []
    list.push(e)
    groups.set(root, list)
  }

  const threads: Thread[] = []
  for (const [rootId, list] of groups) {
    list.sort((a, b) => (a.id === rootId ? -1 : b.id === rootId ? 1 : a.at - b.at))
    const root = list[0]
    const answered = list.some((e) => e !== root && (e.kind === 'reply' || e.kind === 'report'))
    if ((root.kind === 'question' || (root.kind === 'request' && root.source === 'message')) && !answered) {
      root.flags.waiting = true
      root.note = root.note ?? '返事待ち'
    }
    if (root.source === 'task' && root.flags.working && answered) {
      // The report came in even though the task row has not caught up.
      root.flags.working = false
      root.note = undefined
    }
    let item: ItemRef | undefined
    for (const e of list) {
      const uid = itemOfEntry.get(e.id)
      if (uid && itemByUid.has(uid)) {
        item = itemByUid.get(uid)
        break
      }
    }
    threads.push({
      id: rootId,
      lastAt: Math.max(...list.map((e) => e.at)),
      entries: list,
      item,
      waiting: list.some((e) => e.flags.waiting),
      working: list.some((e) => e.flags.working),
      failed: list.some((e) => e.flags.failed),
      blocker: list.some((e) => e.flags.blocker),
      skipped: list.every((e) => e.flags.skipped)
    })
  }
  threads.sort((a, b) => b.lastAt - a.lastAt)

  const botSet = new Set<string>()
  for (const b of raw.bots ?? []) if (b.name) botSet.add(b.name)
  for (const e of entries) {
    for (const n of [e.from, e.to]) if (n && n !== '—') botSet.add(n)
  }
  const named = [...(raw.bots ?? []).map((b) => b.name).filter((n): n is string => !!n)]
  const others = [...botSet].filter((n) => !named.includes(n)).sort()

  const needsYou = [...itemByUid.values()].filter((i) => i.status === 'needs_you')

  return { threads, bots: [...named, ...others], needsYou }
}

// ---------- filtering (used by the panel) ----------

export interface Filter {
  bot: string
  kind: string
  query: string
  attentionOnly: boolean
  hideSkipped: boolean
}

export const ALL = 'all'

/** Primary bot + optional chatId to jump to for a thread; null when no real bot is involved. */
export function threadChatTarget(thread: Thread): { bot: string; chatId?: string } | null {
  if (thread.item && isBotActor(thread.item.bot)) {
    return thread.item.chatId ? { bot: thread.item.bot, chatId: thread.item.chatId } : { bot: thread.item.bot }
  }
  for (const e of thread.entries) {
    if (e.chatBot && isBotActor(e.chatBot)) {
      return e.chatId ? { bot: e.chatBot, chatId: e.chatId } : { bot: e.chatBot }
    }
    if (isBotActor(e.to)) {
      return e.toChatId ? { bot: e.to, chatId: e.toChatId } : { bot: e.to }
    }
    if (isBotActor(e.from)) {
      return e.fromChatId ? { bot: e.from, chatId: e.fromChatId } : { bot: e.from }
    }
  }
  return null
}

export function needsAttention(t: Thread): boolean {
  return t.waiting || t.working || t.failed || t.blocker || t.item?.status === 'needs_you'
}

export function filterThreads(threads: readonly Thread[], f: Filter): Thread[] {
  const q = f.query.trim().toLowerCase()
  const terms = q ? q.split(/\s+/) : []
  return threads.filter((t) => {
    if (f.hideSkipped && t.skipped) return false
    if (f.attentionOnly && !needsAttention(t)) return false
    if (f.bot !== ALL && !t.entries.some((e) => e.from === f.bot || e.to === f.bot)) return false
    if (f.kind !== ALL && !t.entries.some((e) => e.kind === f.kind)) return false
    if (terms.length) {
      const hay = (
        t.entries.map((e) => `${e.from} ${e.to} ${e.subject} ${e.body} ${KIND_LABEL[e.kind]} ${e.note ?? ''}`).join(' ') +
        ' ' +
        (t.item ? `${t.item.title} #${t.item.number} ${t.item.bot}` : '')
      ).toLowerCase()
      if (!terms.every((term) => hay.includes(term))) return false
    }
    return true
  })
}

// ---------- dates (local time) ----------

const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土']

export function dayKey(ms: number): string {
  const d = new Date(ms)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function dayLabel(ms: number, now: number): string {
  const d = new Date(ms)
  const base = `${d.getMonth() + 1}月${d.getDate()}日（${WEEKDAYS[d.getDay()]}）`
  const today = dayKey(now)
  const yesterday = dayKey(now - 86_400_000)
  const key = dayKey(ms)
  if (key === today) return `今日 ・ ${base}`
  if (key === yesterday) return `昨日 ・ ${base}`
  return new Date(now).getFullYear() === d.getFullYear() ? base : `${d.getFullYear()}年${base}`
}

export function timeLabel(ms: number, groupDay: string): string {
  if (!ms) return '--:--'
  const d = new Date(ms)
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  return dayKey(ms) === groupDay ? hm : `${d.getMonth() + 1}/${d.getDate()} ${hm}`
}

export interface DayGroup {
  key: string
  label: string
  threads: Thread[]
}

export function groupByDay(threads: readonly Thread[], now: number): DayGroup[] {
  const out: DayGroup[] = []
  for (const t of threads) {
    const key = dayKey(t.lastAt)
    let g = out[out.length - 1]
    if (!g || g.key !== key) {
      g = { key, label: dayLabel(t.lastAt, now), threads: [] }
      out.push(g)
    }
    g.threads.push(t)
  }
  return out
}

/** Drops `undefined` fields: what crosses the panel bridge must be plain JSON. */
export function plain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}
