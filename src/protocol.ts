// The panel <-> worker contract, declared once: src/panel.tsx and src/worker.ts both read it.
import type { TimelineData } from './model'
export {}

declare module 'orca' {
  interface PluginRequests {
    /** Reads bot mail, tasks, automation runs and items (read-only) and answers the timeline.
     * `force` skips the worker's 15-second cache. */
    'timeline.load': { input: { force?: boolean }; output: TimelineData }
  }
}
