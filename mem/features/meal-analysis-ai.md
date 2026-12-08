# 食事の写真の AI 分析（analyze-meal）のモデル（2026-11-09）

> 2026-12-02 から、写真を何枚かまとめて・文章だけでも分析し、食事ごとに AI と会話できる（meal-chat）。
> 同じモデル・同じ聞き直しを使う。詳細は `mem/features/meal-photos-text-chat.md`。
> AI の呼び出しは `_shared/aiGateway.ts` に移した。デプロイの印は `2026-12-02-meal-photos-text`。
>
> 🔴 **2026-12-08 から主は `google/gemini-4-hydrogen`**。宗本さん「アプリの食事の AI をジェミニの一番下のモデルに変更して」→
> 一番小さい `gemini-3.1-flash-lite` を試したうえで「Gemini 4 Hydrogenにして」。下の「2026-12-08」の節。

宗本さん「アプリの食事管理の AI の精度、一番賢いまで上げて」（2026-11-09）。

## いまの形

- `supabase/functions/analyze-meal/index.ts` が Lovable AI Gateway（`https://ai.gateway.lovable.dev/v1/chat/completions`・`LOVABLE_API_KEY`）を2回呼ぶ
  1. 写真 → 料理の特定（料理名・グラム・食材の JSON）
  2. 料理の一覧 → 栄養の計算とアドバイス（JSON）
- モデルは `supabase/functions/_shared/mealAiModel.ts`
  - 主: **`google/gemini-4-hydrogen`**（2026-12-08〜。Gateway の一覧で "Fast, efficient Gemini model"・正式版・廃止予定なし）。
    2026-11-09〜12-07 は `google/gemini-4-argon`（Google の最上位 "Frontier Gemini model"）
  - 予備: `google/gemini-3.8-flash`（主が失敗・時間切れ・読めない答えのときだけ1回聞き直す）
  - 429（混雑）・402（クレジット不足）は予備でも同じなので聞き直さない（画面は今まで通りの案内）
  - 時間切れ: 1段目 主50秒＋予備25秒、2段目 主40秒＋予備25秒（Edge Function の約150秒に収まる。最悪140秒）
- 以前は `google/gemini-2.5-flash`（速さ重視）。**廃止予定で、廃止日 2026-10-20 を過ぎていた**（2026-11-09 時点ではまだ動いていた）

## 選んだ理由と、選ばなかったもの

Gateway で使えるモデルは、2026-11-09 に Lovable のエージェントに `listModels()`（`@lovable.dev/ai-gateway`）で読んでもらった
（docs.lovable.dev はこのコンテナのネットワークから開けない）。最上位クラスは3つ:

| モデル | 呼び方 | メモ |
|---|---|---|
| `google/gemini-4-argon` | chat/completions（今のまま） | **採用** |
| `openai/gpt-6-astra` | chat/completions | OpenAI の最上位。ワークスペースのチャットの既定 |
| `anthropic/claude-fable-5-1`（Claude の最上位）・`claude-opus-5-5` | **messages 専用** | 呼び方を変える必要がある |

食事の写真でどれが一番かを比べた公表データは無い。今の呼び方のまま差し替えられる Google の最上位を選んだ。
比べたくなったら、同じ写真（お客様の写真は使わない）で3つを並べて試すこと。

## 試しの結果（2026-11-09・Lovable のエージェントのサンドボックス）

公開されている和朝食の写真（Wikimedia Commons「Breakfast at Tamahan Ryokan, Kyoto」）を、1段目と同じ形で送った:

| モデル | 結果 | 時間 | 料理 |
|---|---|---|---|
| gemini-4-argon | 200 | 7.5秒 | 8品（JSON だけ） |
| gemini-3.8-flash | 200 | 8.9秒 | 10品（薬味・タレも別の品に。JSON は ```json の囲み付き） |
| gemini-4-argon ＋ `reasoning_effort: "high"` | 200（受け付けた） | 26.6秒 | 6品（味噌汁を落とした） |

→ `reasoning_effort` は付けない。写真1枚・各1回なので、精度の優劣までは言えない。

## 4つのモデルを比べた結果と判断（2026-11-12）

宗本さん「gemini 以外の AI ある？」→「試してみる」→ 結果を見て **「Gemini のまま」と決めた**（変える決め手が無い）。

試し方: Lovable のエージェントのサンドボックスで、analyze-meal と同じ2段の聞き方（1段目・2段目の文面とパラメータはそのまま、
変えたのはモデル名だけ。Claude は messages の形）。Wikimedia Commons の公開写真5枚 × 4モデル × 2回。お客様の写真は使っていない。
アプリの待ち時間（50秒・40秒）と予備への聞き直しは通していない。

写真: A 旅館の和朝食（Breakfast at Tamahan Ryokan, Kyoto）／B 吉野家の牛丼（Gyudon @ Yoshinoya @ Shimbashi）／
C ビッグマック（Big Mac hamburger）／D 醤油ラーメン（Shoyu Ramen）／E 骨付き鶏・長粒米・ブロッコリー・さつまいもの皿
（鶏むね肉の写真が無く代用。ファイル名は "Healthy low-fat chicken, rice, broccoli, and sweet potato plate"）

| | gemini-4-argon（採用中） | gpt-6-astra | claude-fable-5-1 | claude-opus-5-5 |
|---|---|---|---|---|
| 成功 | 10/10 | 10/10 | 10/10 | 10/10 |
| B 牛丼（目安 633kcal・第三者DB） | 730・674 | 1020・1089 | 780・740 | 736・722 |
| C ビッグマック（目安 525kcal・日本） | 546・530 | 660・617 | 546・560 | 626・607 |
| 2回の差の平均（5枚） | 50kcal | 60kcal | 37kcal | 28kcal |
| 平均秒数（1段目＋2段目） | 20.7 | 50.3（2段目が最大 65.8） | 29.3（2段目が最大 37.1） | 28.6（2段目が最大 35.4） |
| E のオレンジ色の輪切り | にんじん | にんじん | にんじん | **さつまいも**（正しい） |

- gpt-6-astra は向かない: アプリの2段目の待ち時間（40秒）を超える回がある・牛丼を 1,000kcal 超と見積もる・
  アドバイス欄の書き出しが「〜と仮定した推計です」と計算の前提の説明になる。
- gemini-4-argon: 一番速く、チェーン店の公表値に一番近い（ビッグマックは PFC もほぼ公表値どおり）。料理の分け方は粗め
  （ラーメンを1品で見る）で、手作りの皿は量を少なめに読む（E が 341〜408kcal、ほかは 450〜704kcal）。
- claude-opus-5-5: 2回の差が一番小さく、料理の見分けも一番細かい（ラーメンの具まで分ける・さつまいもを当てた）。
  数字は多めに出る（2段目の指示「自信がない場合は少し多めに」どおり）。品数の多い和定食では2段目が 35秒前後で、
  アプリの待ち時間（40秒）に近い。使うなら呼び出しを messages の形に作り替え、待ち時間の配分も見直す必要がある。
- 写真1種類につき2回だけなので、正確さの順位までは決められない。決めるなら、店で用意して量を量った食事の写真で比べる
  （お客様の写真は使わない）。

## 確かめ方

- デプロイ: 応答の `x-gymboard-build` が analyze-meal `2026-12-08-meal-hydrogen`・meal-chat `2026-12-08-meal-chat-hydrogen` か
  （12/04〜 は `2026-12-04-meal-retry`・`2026-12-04-meal-chat`、12/02〜 は `2026-12-02-meal-photos-text`、
  11/09〜12/01 は `2026-11-09-gemini-4-argon`）（Edge Function は push でも Publish でも出ない。
  `mem/ops/edge-function-deploy.md`）
- どちらのモデルが答えたか: 成功時の応答に `models: { dishes, nutrition }`、Edge Function のログに
  `[analyze-meal] models stage1=… stage2=…`。予備に落ちたときは `[analyze-meal] stageN: …で聞き直します`
- 見張り: `src/test/mealAiModel.test.ts`

## 2026-12-08: 主を gemini-4-hydrogen にした（一番小さいモデルを試したうえで）

宗本さん「アプリの食事の AI をジェミニの一番下のモデルに変更して」→ 一番小さいモデルを調べて試した（下）→
同じ日に宗本さん「Gemini 4 Hydrogenにして」。**主は `google/gemini-4-hydrogen`**（価格は gemini-4-argon の約 3/8）。

### どれが「一番下」か（2026-12-08 に Lovable のエージェントが `listModels()` で確認）

Gateway で chat/completions に画像つきで使える Google のモデルは10個。一番小さいのは **`google/gemini-3.1-flash-lite`**
（lite が付くのはこれだけ・説明文 "Cost-efficient Gemini 3.1 model for high-volume chat and extraction tasks."・価格が最安・
正式版・廃止予定なし）。

| ID | 廃止予定 | 価格（入力／出力・1トークンあたりのクレジット） |
|---|---|---|
| gemini-3.1-flash-lite（一番小さい） | なし | 0.000001／0.000006 |
| gemini-3-flash-preview（プレビュー） | なし | 0.000002／0.000012 |
| gemini-3.8-flash（**予備**） | なし | 0.000003／0.000015 |
| gemini-3.7-flash | 2027-01-28 | 0.000003／0.000015 |
| gemini-3.5-flash | あり（日付なし） | 0.000006／0.000036 |
| gemini-4-hydrogen（**主**・"Fast, efficient Gemini model"） | なし | 0.000006／0.00003 |
| gemini-3.1-pro-preview（プレビュー） | なし | 0.000008／0.000048 |
| gemini-4-neon | なし | 0.000012／0.00006 |
| gemini-4-argon（12/07 までの主） | なし | 0.000016／0.00008 |
| gemini-4-carbon | なし | 0.000016／0.00008 |

- `gemini-2.5-flash-lite` は**廃止済み**（後継 3.1-flash-lite）。呼んでもエラーにならず、Gateway が黙って 3.1-flash-lite で答える
- 11/9 より後に増えたのは gemini-4-carbon（11/10）・gemini-4-hydrogen（11/12）・gemini-4-neon（11/18）

### 一番小さいモデルの試し（Lovable のエージェントのサンドボックス・11/12 と同じ公開写真5枚・アプリと同じ2段の聞き方）

hydrogen はこの試しに入れていない（決まる前の試し）。hydrogen の試しは、デプロイのときに同じ写真で回す（下の「本番に出した記録」）。

| モデル | 成功 | 平均秒数（1段目＋2段目） | B 牛丼（目安 633kcal） | C ビッグマック（目安 525kcal） |
|---|---|---|---|---|
| gemini-3.1-flash-lite（2回ずつ） | 10/10 | 4.2（最長 5.9） | 715・765 | 588・615 |
| gemini-4-argon（基準・1回ずつ） | 5/5 | 19.3（最長 32.8） | 681 | 530 |

- 3.1-flash-lite の答えは40回とも JSON だけ（2段目の total・dishes・questions も毎回そろう）
- 料理の見分けは粗い: ビッグマックを「ダブルハンバーガー（3段バンズ）」と呼び、ラーメンのチャーシュー・水菜や和朝食の海苔を拾わない
- 数字: ラーメン 545〜615（argon 727）、和朝食 834〜937（argon 777）。チェーン店の2つは argon のほうが目安に近い
- 食事の種類: 和朝食を4回中3回「夕食」と答えた（argon は「朝食」）。お客様が種類を選んでいれば、そちらが使われる
- 写真5枚・各1〜2回なので、正確さの順位までは言えない
- 試しにかかった費用: Lovable のクレジット 4.2（エージェントへの依頼1回）

### 変えたこと・変えていないこと

- `MEAL_PRIMARY_MODEL` だけ。予備（gemini-3.8-flash）・時間切れ・聞き直しの決まりはそのまま
- analyze-meal と meal-chat の両方が `_shared/mealAiModel.ts` を読むので、**両方をデプロイし直す**
  （印は `2026-12-08-meal-hydrogen`・`2026-12-08-meal-chat-hydrogen`）
- 戻すとき: `MEAL_PRIMARY_MODEL` を `google/gemini-4-argon` にし、`src/test/mealAiModel.test.ts` を直して、両方をデプロイし直す

### 🔴 この依頼のとき、Lovable が頼んでいないコミットを2つ push した

`5a850e8 Work in progress`（`.env`・`previewAuthStorage.ts`・`types.ts`）と `84b6de1 Changes`（`.lovable/mcp/manifest.json`）。
`.env` の接続先が `*.lovable.cloud` に変わったが、同じバックエンドで Google の戻り先も変わらないことを確かめた
（`mem/auth/social-login.md`）。main の CI は緑。戻していない。

### gemini-4-hydrogen の試し（2026-12-08・デプロイの前に同じ写真で）

| | gemini-4-hydrogen（**主**・2回ずつ） | gemini-3.1-flash-lite（2回ずつ） | gemini-4-argon（1回ずつ） |
|---|---|---|---|
| 成功 | 10/10 | 10/10 | 5/5 |
| 平均秒数（1段目＋2段目） | 18.2（最長 1段目 11.1・2段目 17.2） | 4.2 | 19.3 |
| B 牛丼（目安 633kcal） | 700・713 | 715・765 | 681 |
| C ビッグマック（目安 525kcal） | 548・564 | 588・615 | 530 |
| 料理の見分け | 和朝食 9〜10品・ラーメンのチャーシューも拾う | 粗め（海苔・チャーシュー・水菜を落とす） | 細かい |

- 答えたモデルは20回とも `google/gemini-4-hydrogen`（別のモデルへの読み替えは無い）
- 20回中16回が ```json の囲みつき。今の読み取り方（`{…}` を取り出す）で全部読めた
- 試しは Gateway を直接呼んでいる（アプリの時間切れ・予備への聞き直しは通していない）

### 本番に出した記録（2026-12-08）

1. PR #542 をマージ（`5055cc8`）。Lovable の同期が `5055cc8` に追いついてから依頼した
2. Lovable のエージェントに「hydrogen の試し → 10回中9回以上成功・1段目 45秒以内・2段目 35秒以内ならデプロイ」を1回で頼んだ
   → 基準を満たし、`analyze-meal` と `meal-chat` をデプロイ（このときは main にコミットを push していない）
3. DB から叩いて確かめた: analyze-meal 401・`2026-12-08-meal-hydrogen`／meal-chat 401・`2026-12-08-meal-chat-hydrogen`／
   対照の send-push-notification 401・`2026-11-11-push-quiet`／無い関数 404
4. 画面の変更は無いので、Publish・アプリのビルドは不要（サーバー側なので、どの版のアプリにもすぐ効く）
5. Lovable のクレジット: 一番小さいモデルの試し 4.2 ＋ hydrogen の試しとデプロイ 2.4 ＝ 6.6
