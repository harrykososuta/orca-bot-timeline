// Reads Orca's data through the `orca` CLI, read-only. The plugin host API has no method for
// orchestration mail, bot chats, bot items or automation run history, so the worker runs the
// same list/show commands a person would. Every command goes through `READ_ONLY_COMMANDS`; a
// command that sends, replies, changes an item or runs an automation is refused before it runs.
// What is read when, and the in-memory cache, live in src/refresh.ts.

/** Runs `orca <args>` and answers the parsed JSON's `result`. */
export type CliRunner = (args: string[]) => Promise<unknown>

export const READ_ONLY_COMMANDS: readonly string[] = [
  'bot list',
  'bot chats',
  'bot item list',
  'orchestration inbox',
  'orchestration run-list',
  'orchestration task-list',
  'automations list',
  'automations runs'
]

export function assertReadOnly(args: readonly string[]): void {
  const leading: string[] = []
  for (const a of args) {
    if (a.startsWith('-')) break
    leading.push(a)
  }
  const ok = READ_ONLY_COMMANDS.some((cmd) => {
    const parts = cmd.split(' ')
    return leading.length === parts.length && parts.every((p, i) => leading[i] === p)
  })
  if (!ok) throw new Error(`read-only plugin refused: orca ${args.join(' ')}`)
}
