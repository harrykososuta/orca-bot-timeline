// `orca plugin check` / `orca plugin shot --scenario` render the panel once per scenario (the
// `timeline` one shows kawa and TTS check with their Orca mascots). The
// worker's request is stubbed with made-up data so a check never runs the real CLI.
import { defineCheck, hostError } from 'orca/testing'
import { demoTimeline } from './demo'

export default defineCheck({
  timeline: {
    requests: { 'timeline.load': () => demoTimeline() }
  },
  // Only the cards with an answer inside: request → reply / completion report in one block.
  chains: {
    requests: {
      'timeline.load': async () => {
        const d = await demoTimeline()
        return { ...d, needsYou: [], threads: d.threads.filter((t) => t.entries.length > 1) }
      }
    }
  },
  // bot.json unreadable or naming a mascot this build has no picture for: initial badges.
  noMascots: {
    requests: {
      'timeline.load': async () => ({ ...(await demoTimeline()), avatars: { kawa: { mascot: 'Z9', color: '#f8cfa8' } } })
    }
  },
  empty: {
    requests: {
      'timeline.load': () => ({ threads: [], bots: [], needsYou: [], sources: [], fetchedAt: Date.now() })
    }
  },
  failed: {
    requests: {
      'timeline.load': () => {
        throw hostError('action_failed', 'orca CLI が見つかりません')
      }
    }
  }
})
