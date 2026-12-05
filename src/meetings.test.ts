import { assert, test } from 'orca/testing'
import * as meetingsModule from './meetings'
import { DECIDED_MEETING, FULL_MEETING, meetingFiles, RUNNING_MEETING } from './meeting-fixtures'
import {
  ALL_TOPICS,
  filterByTopic,
  fitMeeting,
  groupByRound,
  isBroken,
  normalizeRound,
  parseMeeting,
  readMeetingTexts,
  sortMeetings,
  sourceHref,
  speakers,
  type Meeting
} from './meetings'
import { OWNER } from './model'

function parsed(value: unknown, file = '2026-12-03-video-topics.json'): Meeting {
  const m = parseMeeting(file, JSON.stringify(value))
  assert.ok(!isBroken(m), isBroken(m) ? m.reason : '')
  return m as Meeting
}

test('a full meeting keeps every part of the README format', () => {
  const m = parsed(FULL_MEETING)
  assert.equal(m.id, '2026-12-03-video-topics')
  assert.equal(m.status, 'waiting-owner')
  assert.equal(m.chair, 'kawa')
  assert.deepEqual(
    m.participants.map((p) => `${p.bot}:${p.role}`),
    ['kawa:議長', 'Topic research:医学・一次情報', 'TTS check:構成・技術']
  )
  assert.equal(m.agenda.length, 3)
  assert.deepEqual(m.agenda[0].sources, ['https://example.org/va/avf-maturation', 'PMID: 10000001'])
  assert.equal(m.entries.length, 8)
  assert.equal(m.skipped, 0)
  assert.equal(m.entries[4].replyTo, 1)
  assert.equal(m.entries[4].stance, '質問')
  assert.equal(m.entries[4].topic, 't1')
  assert.deepEqual(m.decision?.chosen, ['t1'])
  assert.equal(m.decision?.rejected[1].id, 't3')
  assert.equal(m.decision?.disagreements.length, 1)
  assert.ok(m.startedAt > 0 && m.updatedAt > m.startedAt)
})

test('entries come out in time order even when written out of order', () => {
  const m = parsed({
    ...FULL_MEETING,
    entries: [
      { at: '2026-12-03T10:30:00+09:00', round: 'まとめ', speaker: 'kawa', text: 'b' },
      { at: '2026-12-03T10:00:00+09:00', round: '議題提示', speaker: 'kawa', text: 'a' },
      { round: 'まとめ', speaker: 'kawa', text: 'no time: stays after a, its neighbour in the file' }
    ]
  })
  assert.deepEqual(
    m.entries.map((e) => e.text),
    ['a', 'no time: stays after a, its neighbour in the file', 'b']
  )
  assert.deepEqual(
    m.entries.map((e) => e.index),
    [1, 2, 0],
    'index is still the place in the file, which replyTo points at'
  )
})

test('a running meeting: no decision, unreadable entries skipped and counted', () => {
  const m = parsed(RUNNING_MEETING, '2026-12-04-video-topics.json')
  assert.equal(m.status, 'running')
  assert.equal(m.decision, null)
  assert.equal(m.entries.length, 2)
  assert.equal(m.skipped, 1)
  assert.ok(m.updatedAt >= m.startedAt, 'updatedAt falls back to the last entry')
})

test('owner as a speaker becomes オーナー; replyTo as text or number', () => {
  const m = parsed(DECIDED_MEETING, '2026-11-27-video-topics.json')
  assert.equal(m.entries[1].speaker, OWNER)
  assert.equal(m.decision?.ownerDecision, 'a1 で進める')
  const r = parsed({ title: 'x', entries: [{ text: 'a' }, { text: 'b', replyTo: '0' }, { text: 'c', replyTo: 1 }, { text: 'd', replyTo: 'x' }] })
  assert.deepEqual(
    r.entries.map((e) => e.replyTo),
    [undefined, 0, 1, undefined]
  )
  assert.ok(speakers(m).includes(OWNER))
})

test('broken or half-written files say why instead of throwing', () => {
  const cases: [string, RegExp][] = [
    ['', /空のファイル/],
    ['{"id":"x","entries":[{"at":"2026', /JSON として読めません/],
    ['[1,2]', /オブジェクト）ではありません/],
    ['{"status":"running"}', /id も title もありません/],
    ['{"title":"x","entries":{}}', /entries が配列ではありません/]
  ]
  for (const [text, reason] of cases) {
    const r = parseMeeting('f.json', text, 5)
    assert.ok(isBroken(r), text)
    if (isBroken(r)) {
      assert.match(r.reason, reason)
      assert.equal(r.file, 'f.json')
    }
  }
  // A BOM and missing optional parts are fine.
  const ok = parseMeeting('2026-12-01-a.json', '﻿{"title":"最小"}')
  assert.ok(!isBroken(ok))
  if (!isBroken(ok)) {
    assert.equal(ok.status, 'unknown')
    assert.deepEqual(ok.entries, [])
    assert.ok(ok.startedAt > 0, 'date from the file name')
  }
})

test('rounds come in meeting order, spelling variants merge, unknown rounds last', () => {
  const m = parsed({
    title: 'x',
    entries: [
      { at: '2026-12-03T10:00:00Z', round: '雑談', speaker: 'a', text: '1' },
      { at: '2026-12-03T10:01:00Z', round: 'まとめ', speaker: 'a', text: '2' },
      { at: '2026-12-03T10:02:00Z', round: '1回目意見', speaker: 'a', text: '3' },
      { at: '2026-12-03T10:03:00Z', round: '議題提示', speaker: 'a', text: '4' }
    ]
  })
  assert.deepEqual(
    groupByRound(m.entries).map((g) => g.round),
    ['議題提示', '1回目 意見', 'まとめ', '雑談']
  )
  assert.equal(normalizeRound(' 2 回目 相互レビュー '), '2回目 相互レビュー')
  const full = parsed(FULL_MEETING)
  assert.deepEqual(
    groupByRound(full.entries).map((g) => `${g.round}:${g.entries.length}`),
    ['議題提示:1', '1回目 意見:3', '2回目 相互レビュー:3', 'まとめ:1']
  )
})

test('filter by agenda topic', () => {
  const m = parsed(FULL_MEETING)
  assert.equal(filterByTopic(m.entries, ALL_TOPICS).length, 8)
  assert.deepEqual(
    filterByTopic(m.entries, 't1').map((e) => e.index),
    [1, 4, 5]
  )
  assert.equal(filterByTopic(m.entries, 'none').length, 0)
})

test('sources become links when they are URLs, PMIDs or DOIs', () => {
  assert.equal(sourceHref('https://example.org/a'), 'https://example.org/a')
  assert.equal(sourceHref('PMID: 10000001'), 'https://pubmed.ncbi.nlm.nih.gov/10000001/')
  assert.equal(sourceHref('10000001'), 'https://pubmed.ncbi.nlm.nih.gov/10000001/')
  assert.equal(sourceHref('doi:10.9999/fake.ecg.2026'), 'https://doi.org/10.9999/fake.ecg.2026')
  assert.equal(sourceHref('院内勉強会のメモ'), null)
  assert.equal(sourceHref('javascript:alert(1)'), null)
})

test('the folder reads newest first, broken files listed apart, README ignored', () => {
  const r = readMeetingTexts(meetingFiles())
  assert.deepEqual(
    r.meetings.map((m) => m.file),
    ['2026-12-04-video-topics.json', '2026-12-03-video-topics.json', '2026-11-27-video-topics.json']
  )
  assert.deepEqual(
    r.broken.map((b) => b.file),
    ['2026-12-04-half.json']
  )
  assert.equal(r.source.ok, false)
  assert.equal(r.source.count, 3)
  assert.deepEqual(sortMeetings([]), [])
})

test('fitMeeting shortens long texts to stay under the bridge limit', () => {
  const m = parsed({ ...FULL_MEETING, entries: Array.from({ length: 50 }, (_, i) => ({ round: 'まとめ', speaker: 'kawa', text: 'あ'.repeat(20_000), at: `2026-12-03T10:${String(i).padStart(2, '0')}:00Z` })) })
  const fitted = fitMeeting(m, 100_000)
  assert.ok(JSON.stringify(fitted).length <= 100_000)
  assert.equal(fitted.entries.length, 50)
  assert.match(fitted.entries[0].text, /以下省略/)
})

test('rounds in plain words; "2回目 反論" is the second round', () => {
  const { roundLabel: label, normalizeRound: norm } = meetingsModule
  assert.equal(label('1回目 意見'), '1回目の意見')
  assert.equal(label('2回目 反論'), '2回目の反論')
  assert.equal(norm('2回目 反論'), '2回目 相互レビュー')
  assert.equal(label('まとめ'), 'まとめ')
  assert.equal(label('オーナー判断'), 'オーナーの判断')
  assert.equal(label('雑談'), '雑談')
})

test('agenda ids become names; URLs and words keep theirs', () => {
  const agenda = [
    { id: 't1', field: '心電図', title: 'AI が心電図から弁膜症を見つける時代（到達点と限界）' },
    { id: 't4', field: 'AI', title: '医療 AI の論文の読み方：AUROC と外部検証' }
  ]
  const r = meetingsModule.resolveTopicIds
  assert.equal(r('t1 と t4 を 1 本に', agenda), '「AI が心電図から弁膜症を見つける時代」と「医療 AI の論文の読み方」を 1 本に')
  assert.equal(r('Mendako：t1→t4', agenda, 'field'), 'Mendako：「心電図案」→「AI案」')
  assert.equal(r('**t1【心電図】を推す**', agenda, 'field'), '**「心電図案」を推す**')
  assert.equal(r('- t4 AI**：論文', agenda, 'field'), '- 「AI案」**：論文')
  assert.equal(r('see https://x.org/t1 and st1 and t10', agenda), 'see https://x.org/t1 and st1 and t10')
})

test('the collapsed view never ends inside a link or bold', () => {
  const { previewMarkdown: pv } = meetingsModule
  assert.deepEqual(pv('one\ntwo'), { preview: 'one\ntwo', cut: false })
  assert.equal(pv('a\nb\nc\nd').preview, 'a\nb\nc …')
  const link = pv('**bold ' + 'x'.repeat(10) + ' [label](https://example.org/very/long)', 3, 30)
  assert.ok(link.cut && !link.preview.includes('[') && link.preview.split('**').length % 2 === 1, link.preview)
})

test('chat blocks: dividers where the round changes; one header per run of a speaker', () => {
  const m = parseMeeting('x.json', JSON.stringify(FULL_MEETING))
  assert.ok(!isBroken(m))
  const blocks = meetingsModule.chatBlocks(m.entries, m.startedAt)
  assert.deepEqual(
    blocks.filter((b) => b.kind === 'divider').map((b) => (b as { label: string }).label),
    ['議題提示', '1回目の意見', '2回目の反論', 'まとめ']
  )
  // TTS check speaks twice in a row in round 1: one group of two
  const groups = blocks.filter((b) => b.kind === 'group') as { speaker: string; entries: unknown[] }[]
  assert.ok(groups.some((g) => g.speaker === 'TTS check' && g.entries.length === 2))
})

test('decision: title, chosen as a sentence, outline as a list', () => {
  const m = parseMeeting('x.json', JSON.stringify({ id: 'x', agenda: [{ id: 't1', title: 'AAAAAAAAAA タイトル' }], decision: { title: 'T', chosen: 't1 で作る', outline: ['a', 'b'] } }))
  assert.ok(!isBroken(m))
  assert.equal(m.decision?.title, 'T')
  assert.deepEqual(m.decision?.steps, ['a', 'b'])
  assert.deepEqual(meetingsModule.chosenIds(m), ['t1'])
  assert.equal(meetingsModule.chosenSentence(m), '「AAAAAAAAAA タイトル」で作る')
})

test('a reply in 発言 / メモ form splits; anything else stays whole', () => {
  const { splitSpeech, bubbles, plainLine } = meetingsModule
  assert.deepEqual(splitSpeech('## 発言\nA です。\n\nB です。\n\n## メモ\n- 出典'), { say: 'A です。\n\nB です。', memo: '- 出典' })
  assert.deepEqual(splitSpeech('ただの文'), { say: 'ただの文', memo: '' })
  assert.deepEqual(bubbles('a\nb\n\nc'), ['a\nb', 'c'])
  assert.equal(plainLine('**太字** と [リンク](https://x.org) - です'), '太字 と リンク - です')
  const m = parseMeeting('x.json', JSON.stringify({ id: 'x', entries: [{ speaker: 'Kani', text: '## 発言\nやあ\n## メモ\n詳細' }, { speaker: 'k', text: 't', detail: 'd' }] }))
  assert.ok(!isBroken(m))
  assert.equal(m.entries[0].text, 'やあ')
  assert.equal(m.entries[0].detail, '詳細')
  assert.equal(m.entries[1].detail, 'd')
})

test('Meeting and MeetingSummary carry chair (with fallbacks) and optional chatId / chairChatId', () => {
  const { summarize } = meetingsModule
  const withChairChat = parsed({ ...FULL_MEETING, chatId: 'chat-meeting-1' })
  assert.equal(withChairChat.chatId, 'chat-meeting-1')
  const s1 = summarize(withChairChat)
  assert.equal(s1.chair, 'kawa')
  assert.equal(s1.chatId, 'chat-meeting-1')

  const fromRole = parsed({
    id: 'm2',
    participants: [
      { bot: 'Mendako', role: '構成' },
      { bot: 'Kani', role: '議長' }
    ],
    chairChatId: 'chat-kani-9'
  })
  assert.equal(fromRole.chatId, 'chat-kani-9')
  const s2 = summarize(fromRole)
  assert.equal(s2.chair, 'Kani')
  assert.equal(s2.chatId, 'chat-kani-9')

  const noChair = parsed({ id: 'm3', title: '議長なし' })
  const s3 = summarize(noChair)
  assert.equal(s3.chair, 'kawa')
  assert.equal(s3.chatId, undefined)
})
