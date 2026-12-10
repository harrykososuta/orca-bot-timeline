// Bot ノート: the vault reader over an in-memory file system, and the worker's notes.* handlers.
import { afterEach, assert, mockHost, mountWorker, test } from 'orca/testing'
import { join } from 'node:path'
import {
  findVault,
  guessFolderBots,
  noteKind,
  notesReader,
  obsidianUrl,
  parseFolderBots,
  pathsIn,
  safeJoin,
  splitFrontmatter,
  toPanelMarkdown,
  type NotesData,
  type NotesFs
} from './notes'
import * as main from './worker'

const ROOT = process.platform === 'win32' ? 'C:\\t' : '/t'
const VAULT = join(ROOT, 'Vault')
const DAY = 86_400_000
const NOW = new Date(2026, 11, 10, 12, 0).getTime()

function memFs(files: Record<string, { text: string; mtime?: number }>, dirs: string[] = []): NotesFs {
  const all = new Map<string, { text: string; mtime: number }>()
  for (const [p, f] of Object.entries(files)) all.set(p, { text: f.text, mtime: f.mtime ?? NOW })
  const dirSet = new Set<string>(dirs)
  for (const p of [...all.keys(), ...dirs]) {
    let d = p
    for (;;) {
      const parent = d.slice(0, Math.max(d.lastIndexOf('\\'), d.lastIndexOf('/')))
      if (!parent || parent === d || parent.length < ROOT.length) break
      dirSet.add(parent)
      d = parent
    }
  }
  return {
    readdir(p) {
      if (!dirSet.has(p)) throw new Error(`ENOENT ${p}`)
      const kids = new Set<string>()
      for (const x of [...all.keys(), ...dirSet]) {
        if (x.length > p.length + 1 && x.startsWith(p) && /[\\/]/.test(x[p.length])) kids.add(x.slice(p.length + 1).split(/[\\/]/)[0])
      }
      return [...kids]
    },
    stat(p) {
      if (dirSet.has(p)) return { mtime: NOW, dir: true, size: 0 }
      const f = all.get(p)
      return f ? { mtime: f.mtime, dir: false, size: f.text.length } : null
    },
    readText(p) {
      const f = all.get(p)
      if (!f) throw new Error(`ENOENT ${p}`)
      return f.text
    }
  }
}

const note = (created: string, body = '本文') => `---\ncreated: ${created}\nurl: "https://example.org/a"\ntags:\n  - AI\n  - "ニュース"\n---\n${body}\n`

function fixtureVault(): NotesFs {
  return memFs(
    {
      [join(ROOT, 'bots', 'writer', 'CLAUDE.md')]: { text: `保管庫（\`${VAULT}\`）の \`News/\` に新着を書く。News/ の規約を守る。` },
      [join(ROOT, 'bots', 'checker', 'CLAUDE.md')]: { text: `\`${VAULT}\` の News/ を確かめる。画像 を添える。` },
      [join(VAULT, 'News', '#2 今日の記事.md')]: { text: note('2026-12-10'), mtime: NOW - 60_000 },
      [join(VAULT, 'News', '#1 先週の記事.md')]: { text: note('2026-12-01'), mtime: NOW - 2 * DAY },
      [join(VAULT, 'News', 'News Index.md')]: { text: 'list', mtime: NOW - 3_600_000 },
      [join(VAULT, 'News', 'old.md')]: { text: note('2026-10-01'), mtime: NOW - 40 * DAY },
      [join(VAULT, '画像', 'memo.md')]: { text: 'x', mtime: NOW - DAY },
      [join(VAULT, 'scripts', 'readme.md')]: { text: 'tooling', mtime: NOW },
      [join(VAULT, 'root note.md')]: { text: 'x', mtime: NOW }
    },
    [join(VAULT, '.obsidian')]
  )
}

const botFolders = { Writer: join(ROOT, 'bots', 'writer'), Checker: join(ROOT, 'bots', 'checker') }

test('finds the vault the bots name, and which bot writes which folder', () => {
  assert.deepEqual(pathsIn('保管庫（`C:\\x\\Obsid`）と (C:/y/z) と `/home/a/b/`'), ['C:\\x\\Obsid', 'C:/y/z', '/home/a/b'])
  const fs = fixtureVault()
  assert.equal(findVault([`\`${join(ROOT, 'nope')}\` and \`${VAULT}\``], fs), VAULT)
  assert.equal(findVault(['no paths here'], fs), null)
  const texts = { Writer: '`News/` と News/ と `Claude公式HP`', Checker: 'News/ を確認。画像 と 画像 と 画像' }
  assert.deepEqual(guessFolderBots(['News', '画像', 'Claude公式HP', '空'], texts), { News: 'Writer', Claude公式HP: 'Writer' })
  assert.deepEqual(guessFolderBots(['News'], { A: 'News/', B: 'News/' }), {}, 'a tie names nobody')
  assert.deepEqual(parseFolderBots('News = Checker\n画像 ＝ \n\nbad line'), { News: 'Checker', 画像: '' })
})

test('lists recent notes newest first, with bot, new/updated and index pages marked', () => {
  const r = notesReader(fixtureVault()).list({ days: 7, vault: '', folderBots: '', botFolders, now: NOW })
  assert.equal(r.vault, VAULT)
  assert.equal(r.vaultName, 'Vault')
  assert.deepEqual(r.folderBots, { News: 'Writer' })
  assert.deepEqual(
    r.notes.map((n) => [n.path, n.bot, n.kind, n.index]),
    [
      ['root note.md', null, 'updated', false],
      ['News/#2 今日の記事.md', 'Writer', 'new', false],
      ['News/News Index.md', 'Writer', 'updated', true],
      ['画像/memo.md', null, 'updated', false],
      ['News/#1 先週の記事.md', 'Writer', 'updated', false]
    ]
  )
  const moved = notesReader(fixtureVault()).list({ days: 7, vault: '', folderBots: 'News = Checker\n画像 = Writer', botFolders, now: NOW })
  assert.deepEqual(moved.folderBots, { News: 'Checker', 画像: 'Writer' })
  const missing = notesReader(fixtureVault()).list({ days: 7, vault: join(ROOT, 'missing'), folderBots: '', botFolders, now: NOW })
  assert.match(missing.problem!, /見つかりません/)
  const relative = notesReader(fixtureVault()).list({ days: 7, vault: 'Vault', folderBots: '', botFolders, now: NOW })
  assert.match(relative.problem!, /絶対パス/)
})

test('new or updated comes from the note\'s created date', () => {
  assert.equal(noteKind('2026-12-10', NOW, NOW - 7 * DAY), 'new')
  assert.equal(noteKind('2026-12-05', NOW, NOW - 7 * DAY), 'new', 'created inside the window')
  assert.equal(noteKind('2026-11-01', NOW, NOW - 7 * DAY), 'updated')
  assert.equal(noteKind(null, NOW, NOW - 7 * DAY), 'updated')
})

test('reads one note: frontmatter fields, Obsidian syntax made plain, never outside the vault', () => {
  const { fm, body } = splitFrontmatter(note('2026-12-10', 'hello'))
  assert.deepEqual(fm, { created: '2026-12-10', url: 'https://example.org/a', tags: ['AI', 'ニュース'], title: null })
  assert.equal(body.trim(), 'hello')
  assert.equal(
    toPanelMarkdown('見て ![[img/a.png]] と [[ノート|別名]] と [[フォルダ/ノート#見出し]]\n> [!note] メモ'),
    '見て 🖼 a.png と 別名 と ノート\n> **note** メモ'
  )
  const reader = notesReader(fixtureVault())
  const doc = reader.read(VAULT, 'News/#2 今日の記事.md', { News: 'Writer' })
  assert.deepEqual([doc.title, doc.bot, doc.folder, doc.url, doc.tags], ['#2 今日の記事', 'Writer', 'News', 'https://example.org/a', ['AI', 'ニュース']])
  assert.throws(() => reader.read(VAULT, '../bots/writer/CLAUDE.md', {}), /外/)
  assert.throws(() => reader.read(VAULT, 'News/nope.md', {}), /見つかりません/)
  assert.equal(safeJoin(VAULT, 'a/../../x.md'), null)
  assert.equal(safeJoin(VAULT, join(ROOT, 'x.md')), null)
  assert.equal(safeJoin(VAULT, 'News/a.md'), join(VAULT, 'News', 'a.md'))
  assert.equal(obsidianUrl('My Vault', 'News/#2 今日.md'), 'obsidian://open?vault=My%20Vault&file=News%2F%232%20%E4%BB%8A%E6%97%A5')
})

afterEach(() => {
  main.setNotesFsForTests(null)
  main.setUrlOpenerForTests(null)
  main.setAvatarReaderForTests(null)
})

test('worker: notes.load, notes.read and notes.openObsidian', async () => {
  const opened: string[] = []
  main.setNotesFsForTests(fixtureVault())
  main.setUrlOpenerForTests(async (url) => {
    opened.push(url)
  })
  main.setAvatarReaderForTests(() => ({
    avatars: { Writer: { mascot: 'E1' }, Checker: {} },
    aliases: {},
    folders: botFolders,
    source: { id: 'avatars', label: 'Bot のアバター', ok: true }
  }))
  const worker = await mountWorker(main, { host: mockHost({ settings: { notesVault: '', notesFolderBots: '' } }) })
  const d = (await worker.request('notes.load', { days: 30 })) as NotesData
  assert.equal(d.days, 30)
  assert.ok(d.notes.some((n) => n.path === 'News/#2 今日の記事.md' && n.bot === 'Writer'))
  assert.deepEqual(d.avatars?.Writer, { mascot: 'E1' })
  const doc = await worker.request('notes.read', { path: 'News/#2 今日の記事.md' })
  assert.equal(doc.bot, 'Writer')
  await assert.rejects(worker.request('notes.read', { path: '../bots/writer/CLAUDE.md' }), /外/)
  await worker.request('notes.openObsidian', { path: 'News/#2 今日の記事.md' })
  assert.deepEqual(opened, [obsidianUrl('Vault', 'News/#2 今日の記事.md')])
  await assert.rejects(worker.request('notes.openObsidian', { path: '../x.md' }), /外/)
  assert.equal(opened.length, 1)
  await worker.deactivate()
})
