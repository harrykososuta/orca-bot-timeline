import { assert, test } from 'orca/testing'
import { assertReadOnly } from './sources'

test('only list/show commands may run', () => {
  assertReadOnly(['orchestration', 'inbox', '--full', '--json'])
  assertReadOnly(['bot', 'item', 'list', '--bot', 'kawa', '--all', '--json'])
  for (const bad of [
    ['orchestration', 'send', '--to', 'x'],
    ['orchestration', 'reply', '--id', 'm'],
    ['bot', 'item', 'set', '9'],
    ['bot', 'item', 'done', '9'],
    ['automations', 'run', '--id', 'a'],
    ['automations', 'remove', '--id', 'a'],
    ['orchestration', 'task-update', '--note', 'x'],
    ['bot', 'reply'],
    ['bot', 'chats', 'open', 'chat-1', '--bot', 'kawa', '--focus', '--json']
  ]) {
    assert.throws(() => assertReadOnly(bad), /read-only/)
  }
})
