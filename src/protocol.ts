// The panel <-> worker contract, declared once: src/panel.tsx and src/worker.ts both read it.
import type { MeetingsData } from './meetings'
import type { TimelineData } from './model'
export {}

declare module 'orca' {
  interface PluginRequests {
    /** Reads bot mail, tasks, automation runs and items (read-only) and answers the timeline.
     * `force` skips the worker's 15-second cache. */
    'timeline.load': { input: { force?: boolean }; output: TimelineData }
    /** Reads kawa's meeting records (read-only): the list, plus the meeting file `selected` in
     * full. Files are re-read when their modification time changes. */
    'meetings.load': { input: { selected?: string | null }; output: MeetingsData }
  }
}
