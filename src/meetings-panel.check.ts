// `orca plugin check` / `orca plugin shot --scenario` for the 会議タイムライン panel. The worker's
// answer is made from the invented records in src/meeting-fixtures.ts; a check never reads the
// real meeting folder.
import { defineCheck, hostError } from 'orca/testing'
import { demoMeetings, meetingFiles } from './meeting-fixtures'

const FULL = '2026-12-03-video-topics.json'
const RUNNING = '2026-12-04-video-topics.json'
const DECIDED = '2026-11-27-video-topics.json'

const answer = (input: { selected?: string | null } | undefined, files?: Record<string, string>) => demoMeetings(input?.selected ?? null, files)
const openOk = () => ({ opened: true, via: 'chat' as const })

export default defineCheck({
  // The list: newest first, one waiting for the owner, one broken file.
  list: {
    requests: {
      'meetings.load': (input: { selected?: string | null }) => answer(input),
      'bots.open': openOk
    }
  },
  // A whole meeting waiting for the owner: the decision first, then agenda and timeline.
  full: {
    persisted: { plugin: { selectedMeeting: FULL } },
    requests: {
      'meetings.load': (input: { selected?: string | null }) => answer(input),
      'bots.open': openOk
    }
  },
  // A meeting already decided by the owner: decision box with accent chair chat button.
  decided: {
    persisted: { plugin: { selectedMeeting: DECIDED } },
    requests: {
      'meetings.load': (input: { selected?: string | null }) => answer(input),
      'bots.open': openOk
    }
  },
  running: {
    persisted: { plugin: { selectedMeeting: RUNNING } },
    requests: {
      'meetings.load': (input: { selected?: string | null }) => answer(input),
      'bots.open': openOk
    }
  },
  // Only a half-written file in the folder.
  broken: {
    requests: {
      'meetings.load': (input: { selected?: string | null }) => answer(input, { 'x.json': meetingFiles()['2026-12-04-half.json'] })
    }
  },
  empty: {
    requests: { 'meetings.load': (input: { selected?: string | null }) => answer(input, {}) }
  },
  failed: {
    requests: {
      'meetings.load': () => {
        throw hostError('action_failed', '会議フォルダを読めません')
      }
    }
  }
})
