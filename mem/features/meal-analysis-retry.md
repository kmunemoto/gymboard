# 食事の AI の分析: 失敗したら自動で分析し直す・仮の数字を入れない・残高切れを知らせる（2026-12-04）

きっかけ: `mem/incidents/2026-12-04-ai-credit-outage.md`（Lovable のクレジット切れで、お客様の食事が全部 500kcal になった）。

宗本さん「進めて」（提案した 3 つ）:

1. サーバーで自動で分析し直す（アプリの更新なしで効く）
2. AI が残高切れで断ったら、宗本さんにすぐ知らせる
3. アプリは失敗した食事に仮の数字を入れない。「分析できませんでした」と出して、もう一度分析できるようにする

## 全体の流れ

```
お客様が記録 → analyze-meal
  ├ 成功 → 記録に結果・失敗の印を消す・（止まっていたなら）運営に「戻りました」
  └ 失敗 → 失敗の印（meals.analysis_failed_at）を付ける
            402（残高切れ）なら運営のスマホに「止まっています」（始まったとき・6時間ごと）
pg_cron（10分ごと）→ claim_meal_analysis_retries → 印のある食事を最大4件 → analyze-meal（x-cron-secret）
```

## しくみ

### DB（`supabase/migrations/20261204010000_meal_analysis_retry.sql`）

| もの | 中身 |
|---|---|
| `meals.analysis_failed_at` | 分析に失敗した時刻（最初の1回）。NULL = 失敗していない・直った |
| `meals.analysis_error` | 失敗の種類: `ai_credit`（402）・`ai_busy`（429）・`ai_failed`（読めない答え）・`invalid`（写真のパス・文章なし）・`error`・`stalled`（止まったまま）・`app_fallback`（古いアプリの仮の数字） |
| `meals.analysis_retries` | サーバーのやり直しが**残高切れ・混雑以外で**失敗した回数。2 回で止める |
| `meals.analysis_retry_at` | サーバーがやり直しを始めた時刻（同じ食事を同時に2回やらない・9分あける） |
| トリガー `meals_guard_analysis` | 🔴 印の4列はアプリから書かせない（INSERT は空・UPDATE は前のまま）。古いアプリの仮の数字を受け付けない（下） |
| `mark_meal_analysis_failed` | 印を付ける（analyze-meal が呼ぶ）。分析済みの本物の記録には付けない |
| `claim_meal_analysis_retries` | a) 止まったままの分析に印 b) 印のある食事を「やり直し中」にして返す（14日以内・失敗2回未満・持ち主あり・`invalid` 以外・SKIP LOCKED）。🔴 順番は「まだやり直していない食事 → やり直しが古い順」（止まっている間、同じ4件ばかり選んでほかを待たせない） |
| `ops_alert_recipients` | 運用の知らせの宛先（**本番で入れる**。リポジトリは public なので migration には書かない） |
| `ops_alert_state` ＋ `note_ops_outage` / `resolve_ops_outage` | いまの障害（同じ知らせを何度も送らない） |
| cron `retry-meal-analysis` | `*/10 * * * *`。`claim_meal_analysis_retries(4)` の食事ごとに analyze-meal を呼ぶ |

全部 service_role 専用（RLS 有効・ポリシー無し・関数は `REVOKE … FROM PUBLIC, anon, authenticated`）。

### 古いアプリの「仮の数字」を受け付けない（トリガー）

ストアに出ているアプリ（iOS 2.0.2 まで・Android 12/02 のビルドまで）は、分析に失敗すると
500kcal・P20・F15・C60・食物繊維5 と説明文（`meals.dummyFeedback`・5言語）を書く。トリガーがこう扱う:

| そのときの行 | 扱い | 古いアプリの見え方 |
|---|---|---|
| サーバーが分析を終えていた（アプリが結果を受け取れなかっただけ） | 仮の数字を捨て、分析の結果を残す | 本物の数字 |
| サーバーが失敗の印を付けていた | 仮の数字を捨てる（食事の種類だけ受け取る） | 「AI分析中...」→ サーバーが分析し直すと本物の数字 |
| それ以外（サーバーに届かなかった・上限で断った等） | 今まで通り受け取る | 500kcal（印が無く、やり直す手がかりが無いため） |

🔴 3つ目を「捨てる」にしなかった理由: 印を付ける手がかりが無いので、ずっと「AI分析中...」のまま
直らない。ただし「サーバーに届いていた」（分析の予約 `meal_ai_usage` がある）なら、
`claim_meal_analysis_retries` の a) が10分後に印を付けて、やり直しで直す。

### analyze-meal（`x-gymboard-build: 2026-12-04-meal-retry`）

- **やり直しの入口**: `x-cron-secret` が `CRON_SECRET` と同じなら、JWT の代わりに使う（`_shared/mealRetry.ts`）。
  cron は JWT を付けないので `supabase/config.toml` で `verify_jwt = false`（認証は関数の中。今までもアプリの JWT を getUser で確かめていた）
  - 🔴 cron が**いま予約した**食事だけ（失敗の印があり、`analysis_retry_at` から5分以内）。秘密が漏れても、
    失敗した食事を少し早くやり直す以上には使えない
  - 食事の**持ち主として**分析する（写真は持ち主のフォルダの中だけ・`isSafeOwnStoragePath` は今まで通り）
  - お客様の回数の上限（`reserve_meal_ai_call`）には数えない。回数は `analysis_retries < 2` で抑える
  - 量の補足（古いアプリのリクエストの値）は残っていないので使わない。種類は行の `meal_type`（選べる4種類のときだけ）
  - AI の質問（会話の最初の発言）は残さない（お客様が待っていないときに、後から質問を出さない）
- **失敗の印**: 回数の予約の**後**の失敗はすべて `mark_meal_analysis_failed`（認証・持ち主・上限で断ったものには付けない）
  - やり直しの失敗は回数に数える。🔴 残高切れ（402）・混雑（429）は数えない（止まっている間に使い切ると、AI が戻っても直らない）
- 成功したら印を消す（`ANALYSIS_CLEARED`）

### 運用の知らせ（`_shared/opsAlert.ts`・`_shared/opsPush.ts`）

- 402 を見たら `note_ops_outage('ai_credit')`: 始まったとき `alert`・6時間ごと `remind`・それ以外は送らない
- 分析・会話が通ったら `resolve_ops_outage('ai_credit')`: 止まっていたなら「戻りました」
- 送り先は `ops_alert_recipients` の全員に `send-push-notification`（service_role）
- 知らせに失敗しても分析・会話は止めない（ログだけ）

| いつ | 題 | 本文 |
|---|---|---|
| 始まった | 食事のAIが止まっています | Lovable のクレジットが足りず…クレジットを追加してください。戻れば、止まっていた間の食事は自動で分析し直します。 |
| 6時間ごと | 食事のAIがまだ止まっています | … |
| 戻った | 食事のAIが戻りました | 止まっていた間の食事は、10分ごとに自動で分析し直します。 |

### meal-chat（`2026-12-04-meal-chat`）

- 古いアプリの仮の数字の行は「分析が終わっていない」（`not_analyzed`）。偽の数字を本物として直させない
- 402 は運営に知らせる・通ったら「戻りました」

### 画面

- `src/lib/mealAnalysisState.ts`: `ok`（分析済み）・`analyzing`・`failed`（印がある・仮の数字の行・**記録から10分たっても結果も印も無い**）。合計・月のまとめは分析済みの本物の数字だけ
  - 10分の決まり: 分析がサーバーに届かなかった食事（記録の直後にアプリを閉じた・電波が切れた）は予約が無く、
    サーバーは自動ではやり直さない（回数の上限を通っていない食事を cron が分析すると、上限をすり抜けられる）。
    画面で「もう一度分析」を出して、お客様が押せば上限を通って分析される
- お客様（`CustomerMeals.tsx`）: 🔴 仮の数字を書かない。失敗は「分析できませんでした」＋「もう一度分析する」。
  サーバーに届かず印が付かなかった食事も、その画面の間は失敗として出す（やり直せる）。やり直しで上限に達しても記録は消さない
- 記録するときに選んだ食事の種類を行に入れる（`buildMealInsert({ … mealType })`）。失敗しても「昼食」などと出し、やり直しの手がかりにする
- トレーナー（`ClientMealCard.tsx`）: 失敗は「分析できませんでした（自動で分析し直します）」。数字・アドバイス・会話は出さない
- 月のまとめ（`CustomerMonthlyReport.tsx`）: 仮の数字を平均に入れない

## 本番での運用

- **宛先の登録**（本番の SQL。ID はリポジトリに書かない）:
  `INSERT INTO public.ops_alert_recipients (user_id) VALUES ('<宗本さんの user_id>') ON CONFLICT DO NOTHING;`
- 止まっている食事を見る:
  `SELECT id, analysis_error, analysis_failed_at, analysis_retries, analysis_retry_at FROM meals WHERE analysis_failed_at IS NOT NULL ORDER BY analysis_failed_at;`
- いまの障害: `SELECT * FROM ops_alert_state;`
- cron の結果: `SELECT * FROM cron.job_run_details WHERE jobid = (SELECT jobid FROM cron.job WHERE jobname = 'retry-meal-analysis') ORDER BY start_time DESC LIMIT 5;`
  関数の応答は `net._http_response`（200 = 分析できた・402 = まだ残高切れ・409 = 予約が古い）

## 本番で試したこと（2026-12-04・全部 ROLLBACK）

migration と確かめの SQL を1回の問い合わせで流し、最後に例外で全部戻した（`CREATE TABLE …; DO $$ RAISE …` で、
問い合わせごと戻ることを先に確かめた）:

- 今ある仮の数字の行 8 件に印・cron 1 件（持ち主 postgres）・`net.http_post` に `timeout_milliseconds` がある
- お客様を演じて: 自分の食事を読める（42件）／印の付いた分析前の行に仮の数字を書く → 入らない（種類だけ入る）／
  分析済みの行に仮の数字を書く → 数字もアドバイスも残る／印を消す・書き換える → 変わらない／印つきで INSERT → 印は空／
  日時の変更は通る／サーバー専用の関数4つ・知らせの表2つ → 42501
- サーバーを演じて: 予約 4・4・1 件（仮の数字の行 8 ＋試しの行 1）／知らせ alert → quiet／戻った → 時刻・2回目は NULL／
  印を消す更新は通る
- 未ログイン: 食事 0 件

## 見張り

- `src/test/mealAnalysisRetry.test.ts`（5言語の説明文の一致・DB・やり直しの決まり・analyze-meal・meal-chat・知らせ）
- `src/test/customerMealsMulti.test.tsx`（仮の数字を書かない・失敗の表示・もう一度分析・合計）
- `src/test/clientMealCard.test.tsx`（トレーナーの表示）

## 知っておくこと

- アプリの「分析できませんでした」＋「もう一度分析」は**次のビルドから**（iOS・Android とも。Web は Publish から）。
  それまでのアプリでも、トリガーとサーバーのやり直しは効く（仮の数字は入らず、AI が戻れば直る）
- 残高切れの間も cron は10分ごとに最大4件を試す（402 はすぐ返り、費用はかからない）
- Lovable のクレジットはワークスペース全体で共通。Lovable に作業を頼むたび（このセッションからの依頼も）減る。
  食事の AI が使うのはわずか（12/1〜12/4 で 2.83 クレジット）
