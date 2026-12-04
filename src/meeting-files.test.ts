import { assert, test } from 'orca/testing'
import { fakeMeetingFs, FULL_MEETING } from './meeting-fixtures'
import { meetingsFolder, meetingsReader } from './meeting-files'

test('the folder is ~/.orca/bots/kawa/meetings', () => {
  assert.match(meetingsFolder('C:/Users/u').replace(/\\/g, '/'), /^C:\/Users\/u\/\.orca\/bots\/kawa\/meetings$/)
})

test('no folder yet means no meetings, not an error', () => {
  const r = meetingsReader(fakeMeetingFs({}), () => 'M')()
  assert.deepEqual(r.meetings, [])
  assert.deepEqual(r.broken, [])
  assert.equal(r.source.ok, true)
  assert.equal(r.source.count, 0)
})

test('reads a file again only when its time changes; a half-written file is retried until it parses', () => {
  const full = JSON.stringify(FULL_MEETING)
  const files: Record<string, { text: string; mtime: number }> = {
    'M/2026-12-03-video-topics.json': { text: full, mtime: 1 },
    'M/2026-12-04-x.json': { text: full.slice(0, 120), mtime: 1 },
    'M/README.md': { text: '#', mtime: 1 }
  }
  const reads: string[] = []
  const read = meetingsReader(fakeMeetingFs(files, reads), () => 'M')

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
  files['M/2026-12-04-x.json'] = { text: JSON.stringify({ ...FULL_MEETING, id: 'x', startedAt: '2026-12-04T09:00:00+09:00' }), mtime: 2 }
  files['M/2026-12-03-video-topics.json'] = {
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

  delete files['M/2026-12-04-x.json']
  assert.equal(read().meetings.length, 1, 'a removed file drops out')
})

test('a file that cannot be read becomes a broken record, the rest still load', () => {
  const fs = fakeMeetingFs({ 'M/a.json': { text: JSON.stringify(FULL_MEETING), mtime: 1 }, 'M/b.json': { text: '{}', mtime: 1 } })
  const readText = fs.readText
  fs.readText = (p) => {
    if (p.replace(/\\/g, '/').endsWith('b.json')) throw new Error('EBUSY')
    return readText(p)
  }
  const r = meetingsReader(fs, () => 'M')()
  assert.equal(r.meetings.length, 1)
  assert.match(r.broken[0].reason, /EBUSY/)
})
