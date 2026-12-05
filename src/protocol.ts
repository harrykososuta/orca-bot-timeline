// The panel <-> worker contract, declared once: panels and src/worker.ts both read it.
import type { BotChatsData, BotOpenResult, BotsData } from './bots'
import type { MeetingsData } from './meetings'
import type { TimelineData } from './model'
export {}

declare module 'orca' {
  interface PluginRequests {
    /** Answers the timeline at once from what the worker last read (read-only), and starts a
     * background re-read when that is older than 15 seconds. `force` re-reads now (the 更新
     * button), `peek` never starts one, `wait` answers only after it ends (tests, timing).
     * `days` is the period shown (default 7, 0 = all). */
    'timeline.load': { input: { force?: boolean; peek?: boolean; wait?: boolean; days?: number }; output: TimelineData }
    /** Reads kawa's meeting records (read-only): the list, plus the meeting file `selected` in
     * full. Files are re-read when their modification time changes. */
    'meetings.load': { input: { selected?: string | null }; output: MeetingsData }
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
  }
  interface PluginPanelEvents {
    /** The worker's memory changed (a source landed, or a re-read started or ended). */
    'timeline.changed': { refreshing: boolean; pending: string[] }
  }
}
