// `orca plugin check` / `orca plugin shot --scenario` for the Bots panel.
// Uses pure fixtures from src/bots-fixtures.ts; never reads real bot folders.
import { defineCheck, hostError } from 'orca/testing'
import { demoBotChats, demoBotsData, demoGuardData, demoScheduleData } from './bots-fixtures'

export default defineCheck({
  list: {
    persisted: { plugin: { botsView: 'list', botsSort: 'default' } },
    requests: {
      'bots.load': () => demoBotsData(),
      'bots.chats': (input: { bot: string }) => demoBotChats(input.bot),
      'bots.open': () => ({ opened: true, via: 'workspace' as const }),
      'guard.load': () => demoGuardData()
    }
  },
  schedule: {
    persisted: { plugin: { botsTab: 'schedule' } },
    requests: {
      'bots.load': () => demoBotsData(),
      'schedule.load': () => demoScheduleData(),
      'schedule.setEnabled': () => ({ updated: true }),
      'guard.load': () => demoGuardData()
    }
  },
  guard: {
    persisted: { plugin: { botsTab: 'guard' } },
    requests: {
      'bots.load': () => demoBotsData(),
      'guard.load': () => demoGuardData(),
      'guard.clear': () => ({ cleared: true })
    }
  },
  grid: {
    persisted: { plugin: { botsView: 'grid', botsSort: 'recent' } },
    requests: {
      'bots.load': () => demoBotsData(),
      'bots.chats': (input: { bot: string }) => demoBotChats(input.bot),
      'bots.open': () => ({ opened: true, via: 'workspace' as const })
    }
  },
  empty: {
    requests: {
      'bots.load': () => demoBotsData([])
    }
  },
  failed: {
    requests: {
      'bots.load': () => {
        throw hostError('action_failed', 'orca bot list を実行できませんでした')
      }
    }
  }
})
