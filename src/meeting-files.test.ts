import { assert, test } from 'orca/testing'
import { join, resolve } from 'node:path'
import { fakeMeetingFs, FULL_MEETING } from './meeting-fixtures'
import { meetingsReader } from './meeting-files'
import { loadMeetings } from './meetings'

const roots = () => ['bots']
const kawaFolder = 'bots/kawa/meetings'

test('no folder yet means no meetings, not an error', () => {
  const r = meetingsReader(fakeMeetingFs({}), roots)()
  assert.deepEqual(r.meetings, [])
  assert.deepEqual(r.broken, [])
  assert.equal(r.source.ok, true)
  assert.equal(r.source.count, 0)
})

test('reads a file again only when its time changes; a half-written file is retried until it parses', () => {
  const full = JSON.stringify(FULL_MEETING)
  const meetingFile = `${kawaFolder}/2026-12-03-video-topics.json`
  const brokenFile = `${kawaFolder}/2026-12-04-x.json`
  const files: Record<string, { text: string; mtime: number }> = {
    [meetingFile]: { text: full, mtime: 1 },
    [brokenFile]: { text: full.slice(0, 120), mtime: 1 },
    [`${kawaFolder}/README.md`]: { text: '#', mtime: 1 }
  }
  const reads: string[] = []
  const read = meetingsReader(fakeMeetingFs(files, reads), roots)

  const first = read()
  assert.equal(first.meetings.length, 1)
  assert.deepEqual(
    first.broken.map((b) => b.file),
    ['2026-12-04-x.json']
  )
  assert.match(first.broken[0].reason, /書き込み途中/)
  assert.equal(first.source.ok, false)
  assert.equal(reads.length, 2, 'README is not read')

  read()
  assert.equal(reads.filter((r) => r.endsWith('video-topics.json')).length, 1, 'unchanged meeting not re-read')
  assert.equal(reads.filter((r) => r.endsWith('x.json')).length, 2, 'broken file re-read')

  // kawa finishes writing it, and appends to the other meeting.
  files[brokenFile] = { text: JSON.stringify({ ...FULL_MEETING, id: 'x', startedAt: '2026-12-04T09:00:00+09:00' }), mtime: 2 }
  files[meetingFile] = {
    text: JSON.stringify({ ...FULL_MEETING, entries: [...FULL_MEETING.entries, { at: '2026-12-03T11:00:00+09:00', round: 'オーナー判断', speaker: 'owner', text: 'OK' }] }),
    mtime: 2
  }
  const after = read()
  assert.deepEqual(after.broken, [])
  assert.equal(after.source.ok, true)
  assert.deepEqual(
    after.meetings.map((m) => m.id),
    ['x', '2026-12-03-video-topics'],
    'newest first'
  )
  assert.equal(after.meetings[1].entries.length, 9)

  delete files[brokenFile]
  assert.equal(read().meetings.length, 1, 'a removed file drops out')
})

test('a file that cannot be read becomes a broken record, the rest still load', () => {
  const fs = fakeMeetingFs({
    [`${kawaFolder}/a.json`]: { text: JSON.stringify(FULL_MEETING), mtime: 1 },
    [`${kawaFolder}/b.json`]: { text: '{}', mtime: 1 }
  })
  const readText = fs.readText
  fs.readText = (p) => {
    if (p.replace(/\\/g, '/').endsWith('b.json')) throw new Error('EBUSY')
    return readText(p)
  }
  const r = meetingsReader(fs, roots)()
  assert.equal(r.meetings.length, 1)
  assert.match(r.broken[0].reason, /EBUSY/)
})

test('discovers Bot meetings across roots and opens files with the same name independently', () => {
  const name = '2026-12-03-agenda.json'
  const anotherFile = join('other-bots', 'Research', 'meetings', name)
  const fs = fakeMeetingFs({
    [`${kawaFolder}/${name}`]: { text: '{"title":"Kawa の会議"}', mtime: 1 },
    [`other-bots/Research/meetings/${name}`]: { text: '{"title":"Research の会議"}', mtime: 1 }
  })
  const read = meetingsReader(fs, () => ['bots', 'other-bots'])
  const legacy = loadMeetings(read, name)
  assert.equal(legacy.meetings.length, 2)
  assert.equal(legacy.selected?.chair, 'kawa')
  const other = loadMeetings(read, anotherFile)
  assert.equal(other.selected?.chair, 'Research')
  assert.equal(other.selected?.title, 'Research の会議')
  assert.equal(other.selected?.id, '2026-12-03-agenda')
  assert.equal(other.selected?.startedAt, new Date(2026, 11, 3).getTime())
})

test('adds a configured folder, deduplicates it and reports an unavailable path without hiding Bot records', () => {
  const extra = resolve('additional-meetings').replace(/\\/g, '/')
  const fs = fakeMeetingFs({
    [`${kawaFolder}/same.json`]: { text: '{"title":"Kawa の会議"}', mtime: 1 },
    [`${extra}/same.json`]: { text: '{"title":"共有会議","chair":"別の議長"}', mtime: 1 }
  })
  const read = meetingsReader(fs, roots)
  assert.deepEqual(read(extra).meetings.map((meeting) => meeting.chair).sort(), ['kawa', '別の議長'])
  assert.equal(read(resolve(kawaFolder)).meetings.length, 1)
  assert.equal(read('relative/path').meetings.length, 1)
  assert.match(read('relative/path').folderError!, /絶対パス/)
  const missing = read(resolve('missing-meetings'))
  assert.equal(missing.meetings.length, 1)
  assert.match(missing.folderError!, /読み込めません/)
  assert.equal(read().folderError, undefined)
})
