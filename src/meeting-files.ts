// Reads kawa's meeting records (read-only): every `*.json` in ~/.orca/bots/kawa/meetings/.
// A file is parsed again only when its modification time changes (a broken one every time), so a meeting kawa
// is still writing shows its new entries on the next load. A file that cannot be read or parsed
// becomes a "読み込めない記録" row; it never stops the other meetings from showing.
import { homedir } from 'node:os'
import { join } from 'node:path'
import { nodeFs, type AvatarFs } from './avatars'
import { isBroken, meetingsSource, MEETINGS_SOURCE_LABEL, parseMeeting, sortMeetings, type BrokenMeeting, type Meeting, type MeetingsReader } from './meetings'

export function meetingsFolder(home = homedir()): string {
  return join(home, '.orca', 'bots', 'kawa', 'meetings')
}

export function meetingsReader(fs: AvatarFs = nodeFs, folder: () => string = () => meetingsFolder()): MeetingsReader {
  const cache = new Map<string, { mtime: number; result: Meeting | BrokenMeeting }>()
  return () => {
    const dir = folder()
    let names: string[]
    try {
      names = fs.readdir(dir)
    } catch {
      cache.clear()
      // No folder yet: no meetings, which is not an error.
      return { meetings: [], broken: [], source: { id: 'meetings', label: MEETINGS_SOURCE_LABEL, ok: true, count: 0 } }
    }
    const meetings: Meeting[] = []
    const broken: BrokenMeeting[] = []
    const seen = new Set<string>()
    for (const name of names.filter((n) => /\.json$/i.test(n)).sort()) {
      const path = join(dir, name)
      const mtime = fs.mtime(path)
      if (mtime === null) continue // removed between readdir and stat
      seen.add(path)
      let hit = cache.get(path)
      if (!hit || hit.mtime !== mtime) {
        let result: Meeting | BrokenMeeting
        try {
          result = parseMeeting(name, fs.readText(path), mtime)
        } catch (err) {
          result = { file: name, reason: `ファイルを読めません：${err instanceof Error ? err.message : String(err)}`, mtime }
        }
        hit = { mtime, result }
        // A half-written file is read again next time even if its time did not move.
        if (!isBroken(result)) cache.set(path, hit)
        else cache.delete(path)
      }
      if (isBroken(hit.result)) broken.push(hit.result)
      else meetings.push(hit.result)
    }
    for (const key of [...cache.keys()]) if (!seen.has(key)) cache.delete(key)
    return { meetings: sortMeetings(meetings), broken, source: meetingsSource(meetings.length, broken.length) }
  }
}
