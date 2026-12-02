# 食事: 写真を何枚かまとめて分析・文章で記録・AI と会話（2026-12-02）

宗本さん:

> お客様側の画面の、食事の画像を送って AI が食事のなんか栄養素の判断してくれるやつやねんけど、
> コース料理とか食べた時にこう1個送ってるとあれやっていう意見があって、複数の画像を同時に送って、
> すべての画像を一度に判断できるような機能をつけてほしい。あと、食事の写真を撮り忘れた時用に、
> 文章でも食事の内容を送れるようにしてほしい。どんな食事内容やったかみたいなのも、AI で、お客さん、
> なんか会話できるようにもしてほしい。で、詳細に食事の内容を聞けるようにとかにもしてほしい。

全部のジムの食事の画面に入る（食事の機能は `MEALS_ENABLED` で全体に出ている。ジムごとの出し分けは無い）。

## できること

| | 中身 |
|---|---|
| 写真で記録 | 1回で**最大10枚**選べる（あとから足す・外すもできる）。全部で**1回の食事**として分析する（同じ料理が2枚に写っていても1回だけ数える） |
| 文章で記録 | 写真なしで「食べたもの」を書く（例: 醤油ラーメンと餃子6個、ビール1杯）。写真にメモ（補足）を付けることもできる |
| AI の質問 | 分析のあと、カロリーが大きく変わりそうな点を AI が**最大2つ**質問する（「ご飯は普通盛りでしたか？」）。カードに「AIから質問があります」 |
| AI と話す | 食事ごとの会話。量・味付け・残した分を伝えると AI が**料理の一覧・数字・アドバイスを直す**。栄養の質問にも答える |
| トレーナー | お客様詳細の食事タブで、写真（めくれる）・文章・メモ・**AI とのやりとり（読むだけ）**が見える。会話の画面に「担当トレーナーも見られます」と出している |

## 決めたこと（聞かずに決めた既定）

- 会話は**記録の見直し＋質問への回答**の両方（「AI が聞く」「お客様が聞く」のどちらの読み方でも足りるように）
- トレーナーは会話を**読める**（食事の記録と同じ範囲）。お客様の画面にそう書いた
- 回数の上限: **1つの食事に20回・1日（直近24時間）に40回**（お客様の発言の数。AI の費用と使いすぎを抑える）
- 発言は500文字まで。AI の返事は600文字まで
- 写真は送る前に**長い辺 2048px の JPEG**にする（1枚 3〜5MB × 10枚を送らない）。もともと小さい JPEG はそのまま

## しくみ

### DB（`supabase/migrations/20261202010000_meal_photos_text_chat.sql`）

- `meals.image_urls text[]`（最大10）・`meals.description text`（最大1000文字）
- 🔴 **`image_url` は残し、新しい行でも1枚目を入れる**。古いアプリ（ストアの更新前）は `image_url` しか読まない
  → 何枚かの食事も、古いアプリでは1枚目だけ出る
- 🔴 文章だけの記録は **`image_url = ''`**（NULL にしない）。古いアプリは `image_url.startsWith(...)` で落ちて
  一覧ごと出なくなる。空文字なら壊れた画像が1つ出るだけ
- 今までの行は `image_urls = NULL`。読む側は `mealPhotoPaths`（`src/lib/mealEntry.ts`）で「image_urls が無ければ image_url」
- `meal_ai_messages`（食事ごとの会話）: 読めるのは本人とそのジムのオーナー・トレーナー。
  🔴 **書けるのはサーバー（service_role）だけ**（お客様が AI の発言を作れないように、authenticated には SELECT だけ）。
  食事を消すと会話も消える（`ON DELETE CASCADE`）。`delete_my_gym` にも足した

### Edge Function

- `analyze-meal`（作り直し・`x-gymboard-build: 2026-12-02-meal-photos-text`）
  - 写真・文章は**食事の行から**読む（リクエストの値は信じない。2026-10-31 の点検の 🔴）。`image_urls` の1枚ずつ
    `isSafeOwnStoragePath` で確かめてから署名。`image_urls` に URL が混ざっていたら 400
  - 1段目に写真を全部まとめて渡す（何枚でも1回）。文章だけなら文章から料理を推定
  - 2段目で `questions`（0〜2個）も出させ、`meal_ai_messages` の最初の AI の発言として残す（もう会話があれば足さない）
  - 古いアプリの呼び方（`imageUrl`・`quantityNote` を送る）もそのまま動く
- `meal-chat`（新規・`x-gymboard-build: 2026-12-02-meal-chat`）
  - 本人の食事だけ。分析が終わってから。上限は **AI を呼ぶ前に**数える
  - AI には料理の一覧・合計・お客様の文を渡す（**写真は渡さない**＝ Storage を触らない。速さと費用）
  - AI が直した料理の一覧は `sanitizeDishes` で確かめる（負の値・1食 5,000kcal 超・名前なし → 直さない）。
    **合計は料理の合計から計算し直す**
  - お客様の発言・AI の答えの中身はログに出さない
- 共通: `_shared/aiGateway.ts`（AI を1回呼ぶ・時間切れ）、`_shared/mealAiModel.ts`（主 gemini-4-argon・予備 gemini-3.8-flash。
  会話の時間切れは 主40秒＋予備25秒）、`_shared/mealInput.ts`（分析の聞き方）、`_shared/mealChat.ts`（会話の決まり）

### 画面

- お客様: `CustomerMeals.tsx`（「写真で記録」「文章で記録」）・`customer/meals/MealComposerDialog`（入力）・
  `MealChatSheet`（下から出る会話の板。高さは画面の 85%＝キーボードで WebView が縮むのに付いてくる）・`MealChatEntry`
- 共通: `components/meals/MealPhotoStrip`（横にめくる・「1/4」）・`MealChatLog`（吹き出し）
- トレーナー: `trainer/clientDetail/ClientMealCard.tsx`（会話は開いたときだけ読む）

## 見張り

- `src/test/mealPhotosTextChat.migration.test.ts`（DB・RLS・delete_my_gym）
- `src/test/mealInput.test.ts`（行から写真を読む・聞き方・アプリの行の作り方・置き場所が isSafeOwnStoragePath を通る）
- `src/test/mealChat.test.ts`（会話の決まり・meal-chat のつなぎ方・アプリの送り方）
- `src/test/customerMealsMulti.test.tsx`（お客様の画面）・`src/test/clientMealCard.test.tsx`（トレーナー）・`src/test/mealImage.test.ts`
- 変異14件をすべて赤で確認（2026-12-02）

## 知っておくこと

- 🔴 **出す順番**: DB → Edge Function（Lovable に頼む・`mem/ops/edge-function-deploy.md`）→ Web の Publish。
  関数より先に画面を出すと、文章だけの記録を古い analyze-meal が「Invalid image path」で断り、ダミーの数字（500kcal）が入る
- ネイティブ（iOS・Android）は**次のビルドから**。それまでアプリのお客様は今まで通り（1枚ずつ）
- 古いアプリで何枚かの食事を消すと、2枚目以降の写真が Storage に残る（行は消える。見えないだけ）
- 開発用ダミーデータ（`npm run dev:fixtures`）にお客様の食事3件と会話を入れてある（`src/dev/fixtures.ts`）
