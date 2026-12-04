import { assert, test } from 'orca/testing'
import { existsSync } from 'node:fs'
import { actorIcon, actorRole, avatarColor, botColor, botInitial, kindIcon, mascotIcon } from './icons'
import { AVATAR_COLORS, DEFAULT_AVATAR_COLOR, MASCOT_IDS } from './mascots'
import { AUTOMATION, COORDINATOR, KIND_ORDER, OWNER, WORKER } from './model'

test('the owner, workers and automations get their own badge, bots a coloured initial', () => {
  assert.equal(actorRole(OWNER), 'owner')
  assert.equal(actorRole(WORKER), 'worker')
  assert.equal(actorRole(AUTOMATION), 'automation')
  assert.equal(actorRole('—'), 'unknown')
  assert.equal(actorRole(COORDINATOR), 'bot')
  assert.equal(actorIcon(OWNER), 'assets/actors/owner.png')
  assert.equal(actorIcon(WORKER), 'assets/actors/worker.png')
  assert.equal(actorIcon(AUTOMATION), 'assets/actors/automation.png')
  assert.match(actorIcon('kawa'), /^assets\/actors\/bot-[0-7]-k\.png$/)
  assert.match(actorIcon('TTS check'), /^assets\/actors\/bot-[0-7]-t\.png$/)
})

test('a bot keeps its colour; a name without a Latin initial gets the bot glyph', () => {
  assert.equal(botColor('kawa'), botColor('kawa'))
  assert.equal(botInitial('ｋａｗａ'), 'k')
  assert.equal(botInitial('調査ボット'), '')
  assert.match(actorIcon('調査ボット'), /^assets\/actors\/bot-[0-7]\.png$/)
  assert.equal(botInitial('調査 Bot'), 'b')
  const colours = new Set(['kawa', 'TTS check', 'Topic research', 'a', 'b', 'c', 'd', 'e'].map(botColor))
  assert.ok(colours.size > 3, 'names spread over the palette')
})

test('every icon the panel can ask for exists in assets/', () => {
  const names = [OWNER, WORKER, AUTOMATION, '—', COORDINATOR, 'kawa', 'TTS check', 'Topic research', '調査ボット', '9 lives']
  for (const path of [...KIND_ORDER.map(kindIcon), ...names.map((n) => actorIcon(n))]) {
    assert.ok(existsSync(new URL(`../${path}`, import.meta.url)), path)
  }
  for (let c = 0; c < 8; c++) {
    for (const ch of 'abcdefghijklmnopqrstuvwxyz0123456789') {
      assert.ok(existsSync(new URL(`../assets/actors/bot-${c}-${ch}.png`, import.meta.url)), `${c}-${ch}`)
    }
  }
})

test('a bot with an Orca mascot shows it on its avatar colour', () => {
  const avatars = {
    kawa: { mascot: 'E1', color: '#f8cfa8' },
    'TTS check': { mascot: 'I1' },
    odd: { mascot: 'Z9', color: '#f8cfa8' },
    uploaded: {}
  }
  assert.equal(actorIcon('kawa', avatars), 'assets/mascots/E1-f8cfa8.png')
  assert.equal(actorIcon('TTS check', avatars), `assets/mascots/I1-${DEFAULT_AVATAR_COLOR.slice(1)}.png`)
  assert.equal(DEFAULT_AVATAR_COLOR, '#b3dbf4')
  // Unknown mascot, no mascot, or a bot not in bot.json: the initial badge as before.
  assert.match(actorIcon('odd', avatars), /^assets\/actors\/bot-[0-7]-o\.png$/)
  assert.match(actorIcon('uploaded', avatars), /^assets\/actors\/bot-[0-7]-u\.png$/)
  assert.match(actorIcon('Topic research', avatars), /^assets\/actors\/bot-[0-7]-t\.png$/)
  assert.match(actorIcon('constructor', avatars), /^assets\/actors\/bot-[0-7]-c\.png$/)
  // Owner, worker and automation keep their own badges even if a bot had that name.
  assert.equal(actorIcon(OWNER, { [OWNER]: { mascot: 'E1' } }), 'assets/actors/owner.png')
  assert.equal(actorIcon(WORKER, avatars), 'assets/actors/worker.png')
  assert.equal(actorIcon(AUTOMATION, avatars), 'assets/actors/automation.png')
})

test('a colour off the palette shows as the nearest palette colour', () => {
  assert.equal(avatarColor(undefined), DEFAULT_AVATAR_COLOR)
  assert.equal(avatarColor('red'), DEFAULT_AVATAR_COLOR)
  assert.equal(avatarColor('#F8CFA8'), '#f8cfa8')
  assert.equal(avatarColor('#000000'), '#1f2126')
  assert.equal(avatarColor('#fefefe'), '#ffffff')
  assert.equal(mascotIcon(undefined), null)
})

test('every mascot is drawn on every avatar colour', () => {
  assert.ok(MASCOT_IDS.length >= 20)
  for (const id of ['E1', 'B1', 'O1', 'D1', 'I1']) assert.ok(MASCOT_IDS.includes(id), id)
  for (const id of MASCOT_IDS) {
    for (const color of AVATAR_COLORS) {
      const path = mascotIcon({ mascot: id, color })!
      assert.ok(existsSync(new URL(`../${path}`, import.meta.url)), path)
    }
  }
})

test('a renamed bot keeps its mascot: by name, letter case, folder name or id', async () => {
  const { resolveBotName } = await import('./icons')
  const avatars = { Mendako: { mascot: 'G1' }, Kani: { mascot: 'J1', color: '#f8cfa8' } }
  const aliases = { antigravity: 'Mendako', 'codex-2': 'Kani', 'id-k': 'Kani', 'bot:id-k': 'Kani' }
  assert.equal(resolveBotName('Mendako', avatars, aliases), 'Mendako')
  assert.equal(resolveBotName('mendako', avatars, aliases), 'Mendako')
  assert.equal(resolveBotName('Antigravity', avatars, aliases), 'Mendako')
  assert.equal(resolveBotName('codex-2', avatars, aliases), 'Kani')
  assert.equal(resolveBotName('bot:id-k', avatars, aliases), 'Kani')
  assert.equal(resolveBotName('Nobody', avatars, aliases), null)
  assert.equal(actorIcon('Antigravity', avatars, aliases), 'assets/mascots/G1-b3dbf4.png')
  assert.ok(actorIcon('Nobody', avatars, aliases).startsWith('assets/actors/bot-'), 'letter badge when no bot matches')
})
