# 食事の AI の分析: 失敗したら自動で分析し直す・仮の数字を入れない・残高切れを知らせる（2026-12-04）

きっかけ: `mem/incidents/2026-12-04-ai-credit-outage.md`（Lovable のクレジット切れで、お客様の食事が全部 500kcal になった）。

宗本さん「進めて」（提案した 3 つ）:

1. サーバーで自動で分析し直す（アプリの更新なしで効く）
2. AI が残高切れで断ったら、宗本さんにすぐ知らせる
3. アプリは失敗した食事に仮の数字を入れない。「分析できませんでした」と出して、もう一度分析できるようにする

## 全体の流れ

```
お客様が記録 → analyze-meal（回数の予約 meal_ai_usage）
  ├ 成功 → 記録に結果・失敗の印を消す・予約を「終わった」に・（止まっていたなら）運営に「戻りました」
  └ 失敗 → 失敗の印（meals.analysis_failed_at）・予約を「終わった」に
            402（残高切れ）なら運営のスマホに「止まっています」（届くまで5分ごと・届いたら6時間ごと）
pg_cron（10分ごと）→ claim_meal_analysis_retries → 印のある食事を最大4件・合言葉つき
                   → analyze-meal（x-cron-secret ＋ 合言葉。take_meal_analysis_retry で1回だけ使える）
```

## しくみ

### DB（`supabase/migrations/20261204010000_meal_analysis_retry.sql`）

| もの | 中身 |
|---|---|
| `meals.analysis_failed_at` | 分析に失敗した時刻（最初の1回）。NULL = 失敗していない・直った |
| `meals.analysis_error` | 失敗の種類: `ai_credit`（402）・`ai_busy`（429）・`ai_failed`（読めない答え）・`invalid`（写真のパス・文章なし。やり直さない）・`error`・`stalled`（止まったまま）・`app_fallback`（古いアプリの仮の数字） |
| `meals.analysis_retries` | サーバーのやり直しを**始めた**回数（合言葉を使った時に数える＝関数が時間切れで落ちても数える）。残高切れ・混雑で断られた回は戻す。2 回で止める |
| `meals.analysis_retry_at` / `analysis_retry_token` | やり直しを予約した時刻（9分あける）と合言葉（1回だけ・5分以内） |
| `meal_ai_usage.settled_at` | 分析の予約が「終わった」印。成功（`settle_meal_analysis`）・失敗（`mark_meal_analysis_failed`）・cron の確認（10分より古いものを全部）で付く |
| トリガー `meals_guard_analysis` | 🔴 印の5列はアプリから書かせない（INSERT は空・UPDATE は前のまま）。分析済みを未分析に戻させない。古いアプリの仮の数字を受け付けない（下） |
| `claim_meal_analysis_retries` | a) 終わっていない予約から10分たっても結果も印も無い食事に `stalled` a2) 10分より古い予約を全部終わらせる b) 印のある食事に合言葉を付けて返す（14日以内・2回未満・持ち主あり・`invalid` 以外・SKIP LOCKED。🔴 順番は「まだやり直していない食事 → やり直しが古い順」） |
| `take_meal_analysis_retry` | 合言葉を1回だけ使う（予約から5分以内）。使ったら回数を1つ数える |
| `ops_alert_recipients` | 運用の知らせの宛先（**本番で入れる**。リポジトリは public なので migration には書かない） |
| `ops_alert_state` ＋ `note_ops_outage` / `ops_alert_delivered` / `resolve_ops_outage` | いまの障害。🔴 「知らせた」は届いたときだけ（宛先が空・送れなかったら、5分後の次の 402 でもう一度） |
| cron `retry-meal-analysis` | `*/10 * * * *`。`claim_meal_analysis_retries(4)` の食事ごとに analyze-meal を呼ぶ（body に mealId と retryToken） |

全部 service_role 専用（RLS 有効・ポリシー無し・関数は `REVOKE … FROM PUBLIC, anon, authenticated`）。
`is_meal_dummy_feedback` だけはトリガーがお客様の権限で呼ぶので、ログインした人も呼べる（文字列を見分けるだけ）。

🔴 **出す順番**: migration → analyze-meal / meal-chat のデプロイ → Web の Publish。新しい analyze-meal は成功の更新に
`analysis_*` の列を含むので、関数だけ先に出すと分析が全部 500 になる（migration だけ先なら今の関数のまま動く）。

### 古いアプリの「仮の数字」を受け付けない（トリガー）

ストアに出ているアプリ（iOS 2.0.2 まで・Android 12/02 のビルドまで）は、分析に失敗すると
500kcal・P20・F15・C60・食物繊維5 と説明文（`meals.dummyFeedback`・5言語）を書く。トリガーがこう扱う:

| そのときの行 | 扱い | 古いアプリの見え方 |
|---|---|---|
| サーバーが分析を終えていた（アプリが結果を受け取れなかっただけ） | 仮の数字を捨て、分析の結果を残す | 本物の数字 |
| サーバーが失敗の印を付けていた | 仮の数字を捨てる（食事の種類だけ受け取る） | 「AI分析中...」→ サーバーが分析し直すと本物の数字 |
| それ以外（サーバーに届かなかった・関数が落ちた・上限で断った等） | 今まで通り受け取る | 500kcal（関数が落ちたときは、10分後に cron が `stalled` を付けて分析し直す） |

### analyze-meal（`x-gymboard-build: 2026-12-04-meal-retry`）

- **やり直しの入口**: `x-cron-secret` が `CRON_SECRET` と同じなら、JWT の代わりに使う（`_shared/mealRetry.ts`）。
  cron は JWT を付けないので `supabase/config.toml` で `verify_jwt = false`（認証は関数の中。今までもアプリの JWT を getUser で確かめていた）
  - 🔴 cron が配った**合言葉を1回だけ**使えたときだけ（`take_meal_analysis_retry`）。秘密が漏れても、合言葉なしでは使えず、
    同じ合言葉で何本も分析させることもできない
  - 食事の**持ち主として**分析する（写真は持ち主のフォルダの中だけ・`isSafeOwnStoragePath` は今まで通り）
  - お客様の回数の上限（`reserve_meal_ai_call`）には数えない。回数は `analysis_retries < 2` で抑える
  - 量の補足（古いアプリのリクエストの値）は残っていないので使わない。種類は行の `meal_type`（選べる4種類のときだけ）
  - AI の質問（会話の最初の発言）は残さない（お客様が待っていないときに、後から質問を出さない）
- **失敗の印**: 回数の予約の**後**の失敗はすべて `mark_meal_analysis_failed`（認証・持ち主・上限で断ったものには付けない）
  - 🔴 やり直しが残高切れ（402）・混雑（429）で断られたら、数えた1回を戻す（止まっている間に使い切ると、AI が戻っても直らない）
- 成功したら印を消し（`ANALYSIS_CLEARED`）、予約を終わらせる（`settle_meal_analysis`）

### 運用の知らせ（`_shared/opsAlert.ts`・`_shared/opsPush.ts`）

- 402 を見たら `note_ops_outage('ai_credit')`: 始まったとき `alert`（届くまで5分ごと）・届いてから6時間ごと `remind`・それ以外は送らない
- 届いたら `ops_alert_delivered`。分析・会話が通ったら `resolve_ops_outage`: 止まっていたなら「戻りました」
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
  - `mealServerWillRetry`: 🔴 「自動で分析し直します」と書くのは、印があり・`invalid` ではなく・2回未満・14日以内のときだけ。
    それ以外は「「もう一度分析する」を押してください」（2026-12-04 のレビュー: できない約束をしていた）
- お客様（`CustomerMeals.tsx`）: 🔴 仮の数字を書かない。失敗は「分析できませんでした」＋「もう一度分析する」。
  サーバーに届かず印が付かなかった食事も、その画面の間は失敗として出す（やり直せる）。やり直しで上限に達しても記録は消さない
- 記録するときに選んだ食事の種類を行に入れる（`buildMealInsert({ … mealType })`）。失敗しても「昼食」などと出し、やり直しの手がかりにする
- トレーナー（`ClientMealCard.tsx`）: 失敗は「分析できませんでした」。数字・アドバイス・会話は出さない
- 月のまとめ（`CustomerMonthlyReport.tsx`）: 仮の数字を平均に入れない

## 本番での運用

- **宛先の登録**（本番の SQL。ID はリポジトリに書かない）:
  `INSERT INTO public.ops_alert_recipients (user_id) VALUES ('<宗本さんの user_id>') ON CONFLICT DO NOTHING;`
- 止まっている食事を見る:
  `SELECT id, analysis_error, analysis_failed_at, analysis_retries, analysis_retry_at FROM meals WHERE analysis_failed_at IS NOT NULL ORDER BY analysis_failed_at;`
- いまの障害: `SELECT * FROM ops_alert_state;`
- cron の結果: `SELECT * FROM cron.job_run_details WHERE jobid = (SELECT jobid FROM cron.job WHERE jobname = 'retry-meal-analysis') ORDER BY start_time DESC LIMIT 5;`
  関数の応答は `net._http_response`（200 = 分析できた・402 = まだ残高切れ・409 = 合言葉が使えなかった）

## 本番で試したこと（2026-12-04・全部 ROLLBACK）

migration と確かめの SQL を1回の問い合わせで流し、最後に例外で全部戻した（`CREATE TABLE …; DO $$ RAISE …` で、
問い合わせごと戻ることを先に確かめた）。レビューの指摘を直したあとにもう2回:

- 今ある仮の数字の行 8 件に印・cron 1 件（持ち主 postgres・body に合言葉）・`net.http_post` に `timeout_milliseconds` がある
- migration のあと、分析済みの食事の予約で終わっていないもの 0 件
- お客様を演じて: 自分の食事を読める／印の付いた分析前の行に仮の数字を書く → 入らない（種類だけ入る）／
  分析済みの行に仮の数字を書く → 数字もアドバイスも残る／印を消す・書き換える・合言葉を書く → 変わらない／
  印つきで INSERT → 印は空／**分析済みを未分析に戻す → 戻らない**／日時の変更は通る／
  サーバー専用の関数7つ・知らせの表2つ → 42501
- 🔴 レビューの攻撃: 分析済みの食事を消して同じ id で入れ直す → cron は選ばない
- サーバーを演じて: 関数が落ちた分析（終わっていない11分前の予約）→ `stalled`・予約は終わる／選ぶ 9 件 → すぐもう一度 0 件／
  合言葉: 違う → false・正しい → true・2回目 → false・6分前の予約 → false／402 で回数が 1 → 0 に戻る／
  2回落ちた食事 → もう選ばない／知らせ: alert → quiet → （届かないまま5分）alert → 届いた → quiet → 6時間後 remind／
  戻った → 時刻・2回目は NULL
- 未ログイン: 食事 0 件

## 本番に出した記録（2026-12-04）

1. DB: `20261204010000_meal_analysis_retry.sql` を本番に流した（#535 のマージ前・追加だけの変更）。演じて確かめた:
   列5・トリガー・cron（`*/10`・有効）・仮の数字の行 8 件に印・終わっていない予約 6 件（仮の数字の食事の分だけ）／
   オーナー: 食事を今まで通り読める（178件）・知らせの表は 42501／お客様: 自分の食事（41件）・サーバー専用の関数は 42501／未ログイン: 0件
2. 宛先: 宗本さんを `ops_alert_recipients` に登録（端末2台）
3. Edge Function: Lovable に頼んでデプロイ（`0916c2d`）。DB から叩いて確かめた: analyze-meal に cron の秘密＋違う合言葉 → 409・
   `x-gymboard-build: 2026-12-04-meal-retry`／JWT なし → 401／meal-chat → 401・`2026-12-04-meal-chat`／無い関数（対照）→ 404。
   Lovable が `types.ts` の並びだけ直したコミットを足した（`5d516a6`・CI 緑）
4. 17:20・17:30 の cron: まだ残高切れで 402 × 8 → やり直しの回数は 0 のまま（戻す処理が効いた）。17:20 に「止まっています」の通知を送った（送信は成功）
5. Web の Publish（`5d516a6`）
6. 宗本さんがクレジットを補充 → 17:40 の cron で 4 件、17:46（cron と同じ手順を手で1回）で残り 4 件を分析し直した。
   仮の数字の行 0 件・印の残り 0 件。17:40 に「戻りました」の通知を送った
   - 🔴 11/26 の間食（以前サーバーが出していた 258kcal を、古いアプリが 500kcal で上書きしていた行）は、分析し直すと 966kcal に。
     同じ写真でも AI の答えがここまで変わることがある。宗本さんに伝えた（お客様に確かめるか、AI との会話で直してもらう）

## 見張り

- `src/test/mealAnalysisRetry.test.ts`（5言語の説明文の一致・DB・やり直しの決まり・合言葉・予約の終わらせ方・analyze-meal・meal-chat・知らせ）
- `src/test/customerMealsMulti.test.tsx`（仮の数字を書かない・失敗の表示・約束の出し分け・もう一度分析・合計）
- `src/test/clientMealCard.test.tsx`（トレーナーの表示）

## 知っておくこと

- アプリの「分析できませんでした」＋「もう一度分析」は **iOS 2.0.3 から**（#196・12/05 アップロード・審査前）・
  Android は次の手元のビルドから（Web は Publish から）。
  それまでのアプリでも、トリガーとサーバーのやり直しは効く（仮の数字は入らず、AI が戻れば直る）
- 残高切れの間も cron は10分ごとに最大4件を試す（402 はすぐ返り、費用はかからない。回数も減らない）
- Lovable のクレジットはワークスペース全体で共通。Lovable に作業を頼むたび（このセッションからの依頼も）減る。
  食事の AI が使うのはわずか（12/1〜12/4 で 2.83 クレジット）
- 2026-12-04 のレビュー（別のエージェント）の指摘: 終わった予約の使い回し（🔴 回数の上限をすり抜けられた）・
  合言葉が何度でも使えた・最初の知らせが消える・できない約束・効かない索引・出す順番 → 全部直した。
  自分で見つけたもの: 時間切れで落ちるやり直しが数えられず14日間繰り返す → 合言葉を使った時に数える
