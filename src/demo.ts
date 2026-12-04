// The fixture as the worker would answer it, for panel tests and `orca plugin check` scenarios.
import { fixtureCli } from './fixtures'
import { buildTimeline, plain, type TimelineData } from './model'
import { collect } from './sources'

export async function demoTimeline(now = Date.now()): Promise<TimelineData> {
  const { raw, sources } = await collect(fixtureCli())
  return plain({ ...buildTimeline(raw), sources, fetchedAt: now })
}
