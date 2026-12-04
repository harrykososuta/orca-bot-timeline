// The panel <-> worker contract, declared once: src/panel.tsx and src/worker.ts both read it.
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
  }
  interface PluginPanelEvents {
    /** The worker's memory changed (a source landed, or a re-read started or ended). */
    'timeline.changed': { refreshing: boolean; pending: string[] }
  }
}
