// Reads JSON records from each Bot's meetings folder and an optional user-selected folder.
// Unchanged files reuse their parsed records. Broken files are retried on the next load.
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { botsRoots, nodeFs, type AvatarFs } from './avatars'
import { isBroken, meetingsSource, parseMeeting, sortMeetings, type BrokenMeeting, type Meeting, type MeetingsReader } from './meetings'

interface MeetingFolder {
  path: string
  bot?: string
  legacy?: boolean
  configured?: boolean
}

export function meetingsReader(fs: AvatarFs = nodeFs, roots: () => string[] = botsRoots): MeetingsReader {
  const cache = new Map<string, { mtime: number; result: Meeting | BrokenMeeting }>()
  const pathKey = (path: string) => {
    const normalized = resolve(path)
    return process.platform === 'win32' ? normalized.toLowerCase() : normalized
  }
  return (additionalFolder) => {
    const candidates = new Map<string, MeetingFolder>()
    const botRoots = roots()
    for (const [index, root] of botRoots.entries()) {
      let bots: string[]
      try {
        bots = fs.readdir(root)
      } catch {
        continue // A fresh Orca profile may not have any Bot folders yet.
      }
      for (const bot of bots) {
        const path = join(root, bot, 'meetings')
        const key = pathKey(path)
        if (!candidates.has(key)) {
          // Keep the saved selection from versions that identified Kawa's meetings by file name.
          candidates.set(key, { path, bot, legacy: index === 0 && bot.toLowerCase() === 'kawa' })
        }
      }
    }

    let folderError: string | undefined
    const setting = additionalFolder?.trim()
    if (setting) {
      const path = /^~(?:$|[\\/])/.test(setting) ? join(homedir(), setting.slice(2)) : setting
      if (!isAbsolute(path)) {
        folderError = '会議記録の追加フォルダには絶対パスを指定してください。'
      } else {
        const key = pathKey(path)
        candidates.set(key, { ...(candidates.get(key) ?? { path: resolve(path) }), configured: true })
      }
    }

    const meetings: Meeting[] = []
    const broken: BrokenMeeting[] = []
    const folders: string[] = []
    const seen = new Set<string>()
    for (const folder of candidates.values()) {
      let names: string[]
      try {
        names = fs.readdir(folder.path)
      } catch {
        if (folder.configured) folderError = `会議記録の追加フォルダを読み込めません。場所とアクセス権を確認してください（${folder.path}）。`
        continue
      }
      folders.push(folder.path)
      for (const name of names.filter((n) => /\.json$/i.test(n)).sort()) {
        const path = join(folder.path, name)
        const file = folder.legacy ? name : path
        const mtime = fs.mtime(path)
        if (mtime === null) continue // removed between readdir and stat
        seen.add(path)
        let hit = cache.get(path)
        if (!hit || hit.mtime !== mtime) {
          let result: Meeting | BrokenMeeting
          try {
            result = { ...parseMeeting(name, fs.readText(path), mtime, folder.bot), file }
          } catch (err) {
            result = { file, reason: `ファイルを読めません：${err instanceof Error ? err.message : String(err)}`, mtime }
          }
          hit = { mtime, result }
          if (!isBroken(result)) cache.set(path, hit)
          else cache.delete(path)
        }
        if (isBroken(hit.result)) broken.push(hit.result)
        else meetings.push(hit.result)
      }
    }
    for (const path of cache.keys()) if (!seen.has(path)) cache.delete(path)
    return { meetings: sortMeetings(meetings), broken, folders, folderError, source: meetingsSource(meetings.length, broken.length) }
  }
}
