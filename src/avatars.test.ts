import { assert, test } from 'orca/testing'
import { avatarReader, botsRoots, parseBotJson, type AvatarFs } from './avatars'

test('bot.json gives the mascot id and the background colour', () => {
  assert.deepEqual(parseBotJson('{"id":"x","name":"kawa","avatar":"mascot:E1","avatarColor":"#F8CFA8"}'), {
    name: 'kawa',
    id: 'x',
    avatar: { mascot: 'E1', color: '#f8cfa8' }
  })
  assert.deepEqual(parseBotJson('\uFEFF{"name":"TTS check","avatar":"mascot:I1"}'), { name: 'TTS check', id: '', avatar: { mascot: 'I1' } })
  // An uploaded picture or an odd value is not a mascot; the panel falls back to the initial.
  assert.deepEqual(parseBotJson('{"name":"up","avatar":"upload:3","avatarColor":"blue"}'), { name: 'up', id: '', avatar: {} })
  assert.equal(parseBotJson('not json'), null)
  assert.equal(parseBotJson('{"avatar":"mascot:E1"}'), null)
})

test('the bot folders are ~/.orca/bots, then Orca user data', () => {
  const roots = botsRoots({ APPDATA: 'C:/Users/u/AppData/Roaming' }, 'win32', 'C:/Users/u')
  assert.match(roots[0].replace(/\\/g, '/'), /\/\.orca\/bots$/)
  assert.match(roots[1].replace(/\\/g, '/'), /Roaming\/orca\/bots$/)
})

function fakeFs(files: Record<string, { text: string; mtime: number }>, reads: string[]): AvatarFs {
  const norm = (p: string) => p.replace(/\\/g, '/')
  return {
    readdir: (p) => {
      const prefix = norm(p) + '/'
      const out = new Set<string>()
      for (const f of Object.keys(files)) if (f.startsWith(prefix)) out.add(f.slice(prefix.length).split('/')[0])
      if (!out.size) throw new Error('ENOENT')
      return [...out]
    },
    mtime: (p) => files[norm(p)]?.mtime ?? null,
    readText: (p) => {
      reads.push(norm(p))
      const f = files[norm(p)]
      if (!f) throw new Error('ENOENT')
      return f.text
    }
  }
}

test('reads every bot once and again only when its bot.json changes', () => {
  const files: Record<string, { text: string; mtime: number }> = {
    'R/kawa/bot.json': { text: '{"name":"kawa","avatar":"mascot:E1","avatarColor":"#f8cfa8"}', mtime: 1 },
    'R/tts/bot.json': { text: '{"name":"TTS check","avatar":"mascot:I1"}', mtime: 1 },
    'R/broken/bot.json': { text: '{', mtime: 1 }
  }
  const reads: string[] = []
  const read = avatarReader(fakeFs(files, reads), () => ['missing', 'R'])
  const first = read()
  assert.deepEqual(first.avatars, { kawa: { mascot: 'E1', color: '#f8cfa8' }, 'TTS check': { mascot: 'I1' } })
  assert.equal(first.source.ok, true)
  assert.equal(first.source.count, 2)
  assert.equal(reads.length, 3)

  read()
  assert.equal(reads.length, 3, 'unchanged files are not read again')

  // The owner picks another mascot and colour in Orca.
  files['R/kawa/bot.json'] = { text: '{"name":"kawa","avatar":"mascot:B1","avatarColor":"#3a3f4b"}', mtime: 2 }
  const after = read()
  assert.deepEqual(after.avatars.kawa, { mascot: 'B1', color: '#3a3f4b' })
  assert.equal(reads.length, 4)

  delete files['R/tts/bot.json']
  assert.equal('TTS check' in read().avatars, false, 'a removed bot drops out')
})

test('no bot folder at all is not an error', () => {
  const read = avatarReader(fakeFs({}, []), () => ['nowhere'])
  const r = read()
  assert.deepEqual(r.avatars, {})
  assert.equal(r.source.ok, true)
  assert.equal(r.source.count, 0)
})

test('aliases and folders: folder name, id and folder path map to the bot.json name', () => {
  const files: Record<string, { text: string; mtime: number }> = {
    'R/antigravity/bot.json': { text: '{"id":"19f2","name":"Mendako","avatar":"mascot:G1"}', mtime: 1 },
    'R/codex-2/bot.json': { text: '{"id":"0d6a","name":"Kani","avatar":"mascot:J1","avatarColor":"#f8cfa8"}', mtime: 1 }
  }
  const r = avatarReader(fakeFs(files, []), () => ['R'])()
  assert.deepEqual(r.aliases, { antigravity: 'Mendako', '19f2': 'Mendako', 'bot:19f2': 'Mendako', 'codex-2': 'Kani', '0d6a': 'Kani', 'bot:0d6a': 'Kani' })
  assert.equal(r.folders?.Mendako.replace(/\\/g, '/'), 'R/antigravity')
  assert.equal(r.folders?.Kani.replace(/\\/g, '/'), 'R/codex-2')
})
