// `orca plugin check` / `orca plugin shot --scenario` render the panel once per scenario (the
// `timeline` one shows kawa and TTS check with their Orca mascots; `updating` the saved timeline
// with 更新中…; `firstOpen` the skeleton before anything was ever read). The
// worker's request is stubbed with made-up data so a check never runs the real CLI.
import { defineCheck, hostError } from 'orca/testing'
import { demoTimeline } from './demo'

const openOk = () => ({ opened: true, via: 'chat' as const })

export default defineCheck({
  timeline: {
    requests: { 'timeline.load': () => demoTimeline(), 'bots.open': openOk }
  },
  // Only the cards with an answer inside: request → reply / completion report in one block.
  chains: {
    requests: {
      'timeline.load': async () => {
        const d = await demoTimeline()
        return { ...d, needsYou: [], threads: d.threads.filter((t) => t.entries.length > 1) }
      },
      'bots.open': openOk
    }
  },
  // bot.json unreadable or naming a mascot this build has no picture for: initial badges.
  noMascots: {
    requests: {
      'timeline.load': async () => ({ ...(await demoTimeline()), avatars: { kawa: { mascot: 'Z9', color: '#f8cfa8' } } }),
      'bots.open': openOk
    }
  },
  // The last timeline shown at once while the worker re-reads in the background.
  updating: {
    requests: {
      'timeline.load': async () => ({ ...(await demoTimeline()), refreshing: true, pending: ['Items', 'Run のタスク'], days: 7, olderCount: 12 }),
      'bots.open': openOk
    }
  },
  // The very first open, nothing saved yet: a skeleton and what is being read.
  firstOpen: {
    requests: {
      'timeline.load': () => ({ threads: [], bots: [], needsYou: [], sources: [], fetchedAt: 0, refreshing: true, pending: ['Bot 間のメッセージ', 'Run 一覧'] })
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
