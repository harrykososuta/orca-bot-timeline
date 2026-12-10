// Made-up meeting records in the format of ~/.orca/bots/kawa/meetings/README.md, for the tests
// and the `orca plugin check` scenarios of the 会議タイムライン panel. Every name, URL and PMID
// here is invented.
import type { AvatarFs } from './avatars'
import { fixtureAvatarReader } from './fixtures'
import { loadMeetings, readMeetingTexts, type MeetingsData } from './meetings'

/** A whole meeting: two opinions, a cross review, kawa's summary; waiting for the owner. */
export const FULL_MEETING = {
  id: '2026-12-03-video-topics',
  title: '動画 Topic 会議（2026-12-03）',
  status: 'waiting-owner',
  startedAt: '2026-12-03T10:00:00+09:00',
  updatedAt: '2026-12-03T10:48:00+09:00',
  chair: 'kawa',
  participants: [
    { bot: 'kawa', role: '議長' },
    { bot: 'Topic research', role: '医学・一次情報' },
    { bot: 'TTS check', role: '構成・技術' }
  ],
  agenda: [
    {
      id: 't1',
      field: 'VA',
      title: 'AVF 成熟不全をエコーで早く見つける',
      why: '透析室の質問が多く、手順を動画で見せると伝わりやすい。',
      sources: ['https://example.org/va/avf-maturation', 'PMID: 10000001']
    },
    {
      id: 't2',
      field: 'AI',
      title: '生成 AI で退院サマリーの下書きを作る',
      why: '院内で試行が始まり、注意点の解説が求められている。',
      sources: ['https://example.org/ai/discharge-summary']
    },
    {
      id: 't3',
      field: '心電図',
      title: 'AI 心電図で左室機能低下を拾う',
      why: '話題性はあるが、日本の現場で使える段階かは要確認。',
      sources: ['doi:10.9999/fake.ecg.2026', '院内勉強会のメモ']
    }
  ],
  entries: [
    {
      at: '2026-12-03T10:00:00+09:00',
      round: '議題提示',
      speaker: 'kawa',
      text: '今週の候補は 3 つです。\n- t1 AVF 成熟不全\n- t2 退院サマリー\n- t3 AI 心電図\n\n**1 本** に絞ります。'
    },
    {
      at: '2026-12-03T10:06:00+09:00',
      round: '1回目 意見',
      speaker: 'Topic research',
      topic: 't1',
      stance: '賛成',
      text: 't1 を推します。一次情報が揃っていて、**計測の手順** をそのまま映像にできます。'
    },
    {
      at: '2026-12-03T10:09:00+09:00',
      round: '1回目 意見',
      speaker: 'TTS check',
      topic: 't2',
      stance: '賛成',
      text: 't2 は画面録画だけで作れるので制作が軽いです。'
    },
    {
      at: '2026-12-03T10:12:00+09:00',
      round: '1回目 意見',
      speaker: 'TTS check',
      topic: 't3',
      stance: '反対',
      text: 't3 は国内で使える製品がまだなく、視聴者が試せません。'
    },
    {
      at: '2026-12-03T10:20:00+09:00',
      round: '2回目 相互レビュー',
      speaker: 'TTS check',
      replyTo: 1,
      topic: 't1',
      stance: '質問',
      text: 'エコー動画の素材はありますか？ なければ撮影が必要です。'
    },
    {
      at: '2026-12-03T10:24:00+09:00',
      round: '2回目 相互レビュー',
      speaker: 'Topic research',
      replyTo: 4,
      topic: 't1',
      stance: '補足',
      text: '公開されている教材動画の引用で足ります。撮影は不要です。'
    },
    {
      at: '2026-12-03T10:27:00+09:00',
      round: '2回目 相互レビュー',
      speaker: 'Topic research',
      replyTo: 2,
      topic: 't2',
      stance: '反対',
      text: '患者情報の扱いの説明が長くなり、10 分に収まりません。'
    },
    {
      at: '2026-12-03T10:40:00+09:00',
      round: 'まとめ',
      speaker: 'kawa',
      stance: '結論',
      text: 't1 を採用案とします。t2 は次回に回し、t3 は見送りです。\n判断をお願いします。'
    }
  ],
  decision: {
    chosen: ['t1'],
    rejected: [
      { id: 't2', reason: '患者情報の説明で尺が足りない。次回に回す。' },
      { id: 't3', reason: '国内で使える製品がなく、視聴者が試せない。' }
    ],
    outline: '1. 成熟不全とは\n2. エコーで見る 3 点\n3. 計測の手順（動画）\n4. 透析室での相談の目安',
    disagreements: ['t2 を次回に回すか、今回の 2 本目にするか（TTS check は今回 2 本目を希望）']
  }
}

/** A meeting still in round 1. */
export const RUNNING_MEETING = {
  id: '2026-12-04-video-topics',
  title: '動画 Topic 会議（2026-12-04）',
  status: 'running',
  startedAt: '2026-12-04T09:00:00+09:00',
  chair: 'kawa',
  participants: [
    { bot: 'kawa', role: '議長' },
    { bot: 'Topic research', role: '医学・一次情報' },
    { bot: 'TTS check', role: '構成・技術' }
  ],
  agenda: [
    { id: 'r1', field: '呼吸器', title: 'ハイフローの止めどき', why: '病棟からの質問が続いている。', sources: ['https://example.org/resp/hfnc'] }
  ],
  entries: [
    { at: '2026-12-04T09:00:00+09:00', round: '議題提示', speaker: 'kawa', text: '候補は r1 の 1 つです。意見をお願いします。' },
    { at: '2026-12-04T09:05:00+09:00', round: '1回目 意見', speaker: 'Topic research', topic: 'r1', stance: '補足', text: '指標は ROX index を中心にします。' },
    'これは発言ではない'
  ]
}

/** An older meeting the owner already decided. */
export const DECIDED_MEETING = {
  id: '2026-11-27-video-topics',
  title: '動画 Topic 会議（2026-11-27）',
  status: 'decided',
  startedAt: '2026-11-27T10:00:00+09:00',
  chair: 'kawa',
  participants: [{ bot: 'kawa', role: '議長' }, { bot: 'Topic research', role: '医学・一次情報' }],
  agenda: [{ id: 'a1', field: 'AI', title: 'プロンプトの基本', why: '入門編', sources: [] }],
  entries: [
    { at: '2026-11-27T10:00:00+09:00', round: '議題提示', speaker: 'kawa', text: '候補は a1 です。' },
    { at: '2026-11-27T10:30:00+09:00', round: 'オーナー判断', speaker: 'owner', stance: '結論', text: 'a1 で進めてください。' }
  ],
  decision: { chosen: ['a1'], rejected: [], outline: '1. 役割\n2. 例\n3. 確認', disagreements: [], ownerDecision: 'a1 で進める' }
}

/**
 * The shape kawa writes today: `decision.chosen` as a sentence naming ids, `decision.title`,
 * `decision.outline` as a list, round "2回目 反論", and bots the owner renamed (Mendako was
 * "antigravity", Kani was "codex-2"; one entry still uses the old folder name).
 */
export const SHAPED_MEETING = {
  id: '2026-12-05-video-topics',
  title: '動画 Topic 会議（2026-12-05）',
  status: 'waiting-owner',
  startedAt: '2026-12-05T15:00:00+09:00',
  chair: 'kawa',
  participants: [
    { bot: 'kawa', role: '議長' },
    { bot: 'Mendako', role: '視聴者・構成・演出' },
    { bot: 'Kani', role: '正確さ・一次情報' }
  ],
  agenda: [
    {
      id: 't1',
      field: '心電図',
      title: 'AI が心電図から弁膜症を見つける時代（到達点と限界）',
      why: '報告が相次いだ。',
      sources: ['https://www.example.org/news/2026/a-very-long-path/that-should-not-be-shown-in-full/']
    },
    { id: 't2', field: 'VA', title: '新しい人工血管は AVF の代わりになるか：中間解析', why: '関心が高い。', sources: ['PMID 10000002'] },
    { id: 't4', field: 'AI', title: '医療 AI の論文の読み方：AUROC と外部検証', why: '数字が独り歩きしやすい。', sources: [] }
  ],
  entries: [
    { at: '2026-12-05T15:00:00+09:00', round: '議題提示', speaker: 'kawa', text: '候補は t1・t2・t4 です。' },
    {
      at: '2026-12-05T15:02:00+09:00',
      round: '1回目 意見',
      speaker: 'Kani',
      stance: '結論',
      replyTo: 0,
      text:
        '## 発言\nKani です。結論から言うと t1 を推します。\n\n根拠は外部検証まであって、中くらいの強さです。\n\nMendako さん、見出しに数字を出すなら病名も添えてください。\n\n## メモ\n- 根拠は中。[JAHA](https://example.org/jaha)\n- メモの 4 行目。'
    },
    { at: '2026-12-05T15:03:00+09:00', round: '1回目 意見', speaker: 'Kani', text: '追記：t2 は抄録だけです。' },
    {
      at: '2026-12-05T15:03:30+09:00',
      round: '1回目 意見',
      speaker: 'Kani',
      text: '**古い形の長い報告**\n' + '- 長い報告の行です。\n'.repeat(60)
    },
    { at: '2026-12-05T15:04:00+09:00', round: '1回目 意見', speaker: 'antigravity', stance: '結論', replyTo: 0, text: '### 構成の視点\nt4 を推します。' },
    { at: '2026-12-05T15:10:00+09:00', round: '2回目 反論', speaker: 'Mendako', stance: '反論', replyTo: 1, text: 't1→t4 の順なら納得です。' },
    {
      at: '2026-12-05T15:20:00+09:00',
      round: 'まとめ',
      speaker: 'kawa',
      stance: '結論',
      text: '**まとめ（kawa）**\n\n**t1 と t4 を 1 本にまとめる**ことで一致しました。'
    }
  ],
  decision: {
    chosen: 't1 と t4 を 1 本にまとめる（入口は t1、後半は t4）',
    title: '心電図から AI は誰を拾えるか ── 精度の正しい読み方',
    rejected: [{ id: 't2', reason: '中間解析の段階。次の VA 候補として保留' }],
    outline: ['つかみ', '2026 年の AI-ECG', 'まとめ'],
    disagreements: ['主軸を t1 と t4 のどちらに置くか'],
    ownerDecision: null
  }
}

/** File name → contents, as the meeting folder would hold them. */
export function meetingFiles(): Record<string, string> {
  return {
    'README.md': '# 会議の記録',
    '2026-11-27-video-topics.json': JSON.stringify(DECIDED_MEETING, null, 2),
    '2026-12-03-video-topics.json': JSON.stringify(FULL_MEETING, null, 2),
    '2026-12-04-video-topics.json': JSON.stringify(RUNNING_MEETING, null, 2),
    // kawa was still writing it.
    '2026-12-04-half.json': '{"id":"2026-12-04-half","title":"書きかけ","entries":[{"at":"2026-12-04T'
  }
}

export const FIXTURE_FOLDER = 'M'

/** An in-memory folder for meetingsReader; `reads` records each file actually read. */
export function fakeMeetingFs(files: Record<string, { text: string; mtime: number }>, reads: string[] = []): AvatarFs {
  const norm = (p: string) => p.replace(/\\/g, '/')
  return {
    readdir: (p) => {
      const prefix = norm(p) + '/'
      const names = Object.keys(files)
        .filter((f) => f.startsWith(prefix))
        .map((f) => f.slice(prefix.length).split('/')[0])
      if (!names.length) throw new Error('ENOENT')
      return [...new Set(names)]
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

export const DEMO_FOLDER = 'C:\\Users\\owner\\.orca\\bots\\kawa\\meetings'

/** What the worker answers for these files (the panel tests and check scenarios). */
export function demoMeetings(selected: string | null = null, files: Record<string, string> = meetingFiles(), bots: string[] | null = null): MeetingsData {
  return loadMeetings(() => ({ ...readMeetingTexts(files), folders: [DEMO_FOLDER] }), selected, fixtureAvatarReader(), bots)
}
