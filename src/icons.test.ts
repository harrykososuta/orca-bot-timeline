import { assert, test } from 'orca/testing'
import { existsSync } from 'node:fs'
import { actorIcon, actorRole, botColor, botInitial, kindIcon } from './icons'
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
  for (const path of [...KIND_ORDER.map(kindIcon), ...names.map(actorIcon)]) {
    assert.ok(existsSync(new URL(`../${path}`, import.meta.url)), path)
  }
  for (let c = 0; c < 8; c++) {
    for (const ch of 'abcdefghijklmnopqrstuvwxyz0123456789') {
      assert.ok(existsSync(new URL(`../assets/actors/bot-${c}-${ch}.png`, import.meta.url)), `${c}-${ch}`)
    }
  }
})
