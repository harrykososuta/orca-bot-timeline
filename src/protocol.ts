// The panel <-> worker contract, declared once: panels and src/worker.ts both read it.
import type { BotChatsData, BotOpenResult, BotsData } from './bots'
import type { GuardData } from './guard'
import type { MeetingsData } from './meetings'
import type { NoteDoc, NotesData } from './notes'
import type { TimelineData } from './model'
import type { ScheduleData, ScheduleToggleResult } from './schedule'
export {}

declare module 'orca' {
  interface PluginRequests {
    /** Answers the timeline at once from what the worker last read (read-only), and starts a
     * background re-read when that is older than 15 seconds. `force` re-reads now (the 更新
     * button), `peek` never starts one, `wait` answers only after it ends (tests, timing).
     * `days` is the period shown (default 7, 0 = all). */
    'timeline.load': { input: { force?: boolean; peek?: boolean; wait?: boolean; days?: number }; output: TimelineData }
    /** Returns the list and full selected record. Null shows all Bots; an array selects specific chairs. */
    'meetings.load': { input: { selected?: string | null; bots?: string[] | null }; output: MeetingsData }
    /** Loads every bot, joined with its avatar and live workspace status. Cached in memory and
     * `bots-cache.json`; `force` re-reads `orca bot list`. */
    'bots.load': { input: { force?: boolean } | undefined; output: BotsData }
    /** Loads one bot's open chats on demand (`orca bot chats --bot <name> --json`). */
    'bots.chats': { input: { bot: string }; output: BotChatsData }
    /** Opens a bot's workspace, or focuses one of its chats. */
    'bots.open': {
      input: { bot: string; workspaceId?: string | null; chatId?: string | null; preferHomeChat?: boolean }
      output: BotOpenResult
    }
    /** Notes the bots wrote into the Obsidian vault in the last `days` days (read-only). */
    'notes.load': { input: { days?: number } | undefined; output: NotesData }
    /** One note in full, by its path inside the vault. */
    'notes.read': { input: { path: string }; output: NoteDoc }
    /** Opens a note in the Obsidian app (obsidian:// link). */
    'notes.openObsidian': { input: { path: string }; output: { opened: boolean } }
    /** Every automation with its readable schedule, next run and last result (read-only CLI). */
    'schedule.load': { input: undefined; output: ScheduleData }
    /** Pauses or resumes one automation through `automation.update`; Orca asks the person first. */
    'schedule.setEnabled': { input: { id: string; enabled: boolean }; output: ScheduleToggleResult }
    /** The safety guard's rules and the tool calls it stopped or warned about, newest first. */
    'guard.load': { input: undefined; output: GuardData }
    /** Empties the safety guard's log. */
    'guard.clear': { input: undefined; output: { cleared: boolean } }
  }
  interface PluginPanelEvents {
    /** The worker's memory changed (a source landed, or a re-read started or ended). */
    'timeline.changed': { refreshing: boolean; pending: string[] }
    /** The safety guard stopped or warned about a tool call. */
    'guard.changed': { count: number }
  }
}
