# Bot タイムライン

Bot どうしが何を頼み、どう答えたかを、Orca の右サイドバーに **新しい順・日ごと** に並べて見せるパネルです。
依頼 → 返事 → 完了報告 がひとつのまとまり（スレッド）として表示され、返事待ち・作業中・失敗・ブロッカーは色で目立ちます。

**読むだけです。** メッセージの送信・返事、Item の変更、自動化の実行は一切しません
（`src/sources.ts` の `READ_ONLY_COMMANDS` 以外の `orca` コマンドは実行前に拒否します）。

## インストール

Orca のターミナルで次を実行します。権限の一覧が表示されるので、内容を確認して承認してください。

```sh
orca plugin install harrykososuta/orca-bot-timeline
```

Orca 1.4.259 以降が必要です。表示されるのは、インストールした人自身の Bot・やり取り・会議記録です。

## 表示するもの

| 種類 | 元データ | from → to |
| --- | --- | --- |
| 依頼 | `orchestration inbox` の handoff、Run のタスク（`orchestration task-list --run <id> --full`）の spec | Bot → Bot / Bot → worker |
| 質問 | inbox の question（escalation は「ブロッカー」） | Bot → Bot、worker → Bot |
| 返事 | inbox で `thread_id` / `payload.requestId` を持つもの → 元の依頼・質問の下に ↳ で並ぶ | Bot → Bot |
| 完了報告 | inbox の worker_done（`payload.taskId` でタスクの下に並ぶ）。inbox から消えた古い報告はタスクの `result` から復元 | worker → Bot |
| 自動化の実行 | `automations runs`（自動化の名前と担当 Bot は `automations list` と `bot list` から） | 自動化 → Bot |
| 状態 | それ以外の status（Item の通知はオーナーの操作として表示） | オーナー/Bot → Bot |

- 名前の解決：`orca_session_id:<id>` は `bot chats --bot <name> --all` のチャット id と同じなので Bot 名に変換。`run:<id>` 宛ては、その Run の返事を書いた Bot か、Run の dispatch を Item にリンクした Bot。分からないときは「コーディネーター」。
- Item：`bot item list --bot <name> --all` の dispatch リンクと、通知の `payload.botItems` で、やり取りに Item のタイトルと状態（要対応・進行中・完了 など）を付けます。要対応の Item は先頭にまとめて表示。
- 見えないもの：オーナーと Bot のチャットの会話そのもの（Orca のプラグイン API にも CLI にも全文はありません）、Run のタスクに残っていない worker への依頼文、Orca が inbox から消した古いメッセージ。

## しくみ

- `src/worker.ts`：パネルの `timeline.load` に答える Node worker。`orca` CLI を `execFile` で呼びます（Orca 同梱の `resources/bin/orca(.exe)` を自動で探す。設定 `orcaPath` で上書き可）。
- 速さのしくみ（`src/refresh.ts`）：`orca` の 1 回の呼び出しに約 2 秒かかるため、
  - **すぐ表示**：worker は最後に読んだ内容をメモリと、プラグインのデータフォルダ（Orca のユーザーデータの `plugins-data/<プラグインキー>/timeline-cache.json`、見つからなければ `~/.orca/plugin-cache/bot-timeline/`）に持ち、パネルを開いた瞬間にそれを返します。中身は CLI が返したメッセージ・タスク等そのもので、この PC の外には出ません。
  - **裏で更新**：15 秒より古ければバックグラウンドで読み直し、見出しに「更新中…」。届いたソースから順に（メッセージが最初）`timeline.changed` をパネルへ送り、パネルは `peek` で取り直して差し替えます（通知を取りこぼしても 2 秒ごとに確認）。
  - **読み直すのは変わりうるものだけ**：メッセージ・Run 一覧・自動化の実行履歴は毎回、Items は 2 分ごと、Bot 一覧・チャット・自動化の一覧は 30 分ごと（更新ボタンでは 5 分より古ければ。知らないチャットからのメールがあればチャットだけ早めに）。Run のタスクは、新しい Run・`updated_at` が変わった Run・未完了のタスクがある Run・新しいメールが来た Run だけ（完了済みの Run も 10 分ごとに念のため）。
  - **既定は最近 7 日**：表示も Run のタスクの読み込みも 7 日分。下の「もっと見る」で 30 日 → すべて。要対応の Item のスレッドは古くても出します。
  - 読めなかったソースは前回の内容を残して「読めませんでした（前回の内容を表示中）」。「データの取得元」に各ソースの所要時間を出します。worker のログ（`orca plugin logs`）にも 1 回の更新の時間を残します。
- `src/sources.ts`：読み取り専用コマンドの許可リストと収集。`src/model.ts`：CLI の JSON → スレッドへの変換・フィルタ・日付（純粋関数）。
- 見た目：やり取りはスレッドごとにカード（枠・余白つき）で、依頼の下に返事・完了報告が枠つきで ↳ 並びます。返事待ちは黄色、失敗・ブロッカーは赤の枠と色味。種類ごとのアイコン（依頼・質問・返事・完了報告・自動化の実行・状態）と、送り手・受け手のバッジ（Bot は Orca で設定したマスコットとその背景色、オーナー・worker・自動化は専用の記号）を付けます。アイコンは `assets/` の PNG で、`tools/make-icons.py` が描きます（Orca の `Image` は SVG を受け付けず、単体のアイコン部品もないため）。色つきの地に白い記号なので、ライト・ダークどちらでも読めます。対応は `src/icons.ts`。
- Bot のアバター：`src/avatars.ts` が Orca の Bot フォルダ（`~/.orca/bots/<フォルダ>/bot.json`、なければ Orca のユーザーデータの `bots`）を読むだけで、`"avatar": "mascot:<ID>"` と `"avatarColor"` を取ります（CLI の `bot list` には出ないため）。ファイルの更新時刻が変わったときだけ読み直すので、Orca でアバターを変えると次の更新で反映されます。画像は `assets/mascots/<ID>-<色>.png`（Orca の全マスコット 20 種 × Orca の背景色 11 色、Orca と同じ角丸、暗い背景では Orca と同じく縁取りあり）。パレットにない色は一番近い色、`avatarColor` がなければ Orca の既定色 `#b3dbf4`。マスコット以外（アップロード画像など）や未知の ID は従来の頭文字バッジ。衣装（`avatarOutfit`）は描きません。
- `src/panel.tsx`：components パネル。検索、Bot・種類の絞り込み、「要確認だけ」、「スキップされた自動化を隠す」、更新ボタン、見えている間の自動更新（設定 `refreshSeconds`、既定 60 秒、0 で停止）。
- プラグイン API に Bot 間メッセージ・Items・自動化の実行履歴を読むメソッドはないため、worker（`trusted-worker`）から CLI を読んでいます。要求する権限は `settings:own` だけです。

## 会議タイムライン（2 つ目のパネル）

各 Bot が JSON に保存した会議をまとめて表示します。1 会議につき JSON ファイルを 1 つ用意します。

- Bot のフォルダに `meetings` を作り、その中に JSON を保存します。たとえば `~/.orca/bots/research/meetings/企画会議.json` です。既存の `~/.orca/bots/kawa/meetings/` も自動で読み込みます。
- ほかの場所に保存する場合は、Orca の **設定 → プラグイン → Bot タイムライン → 会議記録の追加フォルダ** に、そのフォルダの絶対パスを指定します。設定は省略できます。
- 表示する会議を絞る場合は、会議タイムラインの **表示する Bot** を開き、議長の Bot にチェックを入れます。初期状態と **すべて表示** を選んだ状態では全件を表示し、チェックの変更はプラグインに保存されます。
- 一覧は新しい順で、題名・日時・状態・議長・参加 Bot を表示します。記録がまだなければ「まだ会議はありません」と表示します。壊れたファイルには理由を出し、次の更新で読み直します。
- 発言は議長が左、ほかの参加者が右に並びます。議長は JSON の `chair`、参加者の `role: "議長"`、保存元の Bot の順で判定します。追加フォルダに保存する場合は JSON に `chair` を指定できます。
- 会議を開くと：見出し（状態・参加者と役割）→ 議題（分野タグ AI / VA / 呼吸器 / 心電図、理由、出典はリンク：URL、PMID → PubMed、DOI → doi.org）
  → タイムライン（議題提示 → 1回目 意見 → 2回目 相互レビュー → まとめ → オーナー判断 の順に区切り、各発言はマスコット・名前・時刻・立場（賛成/反対/補足/質問/結論）・Markdown 本文。
  `replyTo` のある発言は ↳ で字下げし、返答先の発言を引用表示。議題で絞り込み可）→ 決定（採用案・意見が分かれた点・見送りと理由・構成案・オーナーの判断）。
  状態が「オーナーの判断待ち」のときは、決定を見出しのすぐ下に黄色で出します（最初に読むところ）。
- `replyTo` は `entries` 配列の 0 始まりの位置。パネルの `#n` は 1 始まりで表示します。読めない発言（本文なし等）は飛ばして件数だけ出します。
- 更新：見えている間、設定 `refreshSeconds` の間隔（ただし最長 15 秒）で読み直し。更新ボタンでも即時。

会議 JSON の例です。`chair` と `speaker` には Bot 名を使います。

```json
{
  "id": "planning-2026-12-10",
  "title": "次回の企画会議",
  "chair": "Research",
  "status": "running",
  "entries": [
    { "speaker": "Research", "round": "議題提示", "text": "次回のテーマ候補を出してください。" },
    { "speaker": "Editor", "round": "1回目 意見", "text": "入門編を提案します。", "replyTo": 0 }
  ]
}
```

## 開発

```sh
orca plugin types .        # .orca/types を生成（tsconfig が参照）
npx -p typescript tsc -p . --noEmit
orca plugin test . --json  # src/*.test.ts(x)（架空データ src/fixtures.ts を使用）
orca plugin check . --json # src/panel.check.ts（timeline / chains / noMascots / updating / firstOpen / empty / failed）と src/meetings-panel.check.ts（list / full / running / broken / empty / failed）
python tools/make-icons.py # assets/ のアイコンを描き直す（Pillow が必要）
node tools/extract-mascots.mjs # Orca 更新後に assets/mascots/ と src/mascots.ts を作り直す（インストール済み Orca の app.asar を読むだけ）
orca plugin shot . --scenario timeline --json   # Orca のウィンドウを最小化した状態で
orca plugin dev request . timeline.load --data '{"force":true,"wait":true}' --timeout-ms 120000 --json  # 全部読み終わるまでの時間
orca plugin dev request . timeline.load --data '{}' --json  # 開いた瞬間に返る内容（最後に読んだもの）
```

読み込み・有効化はオーナーの承認が必要です（`orca plugin dev watch .` が承認コマンドを表示します）。

## ライセンス

MIT（`LICENSE` を参照）。`assets/mascots/` の Bot マスコットは [Orca](https://github.com/stablyai/orca)（MIT License, © 2026 Lovecast Inc.）の画像を PNG に描き直したものです。
