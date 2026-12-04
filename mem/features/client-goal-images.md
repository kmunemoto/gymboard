# カルテの「目標・トレーニング目的」に画像を付ける（2026-12-04）

宗本さん「お客様のカルテの部分の目標、トレーニング目的の欄を画像添付できるようにして」。

全部のジムのカルテに入る（ジムごとの出し分けは無い）。

## できること

| | 中身 |
|---|---|
| 付ける | 目標を編集するときに「画像を追加」。1つの目標に **6枚まで**（何枚かまとめて選べる・あとから外せる） |
| 見る | 目標の文章の下に並ぶ。押すと大きく見られる（前後に送れる） |
| 画像だけ | 文章なしで画像だけの目標も「未設定」にならない |
| 見える人 | **そのジムのスタッフ（オーナー・インストラクター。限定のインストラクターも）だけ**。お客様の画面には出ない（目標の文章も出していない）。編集の画面にもそう書いた |

## しくみ

### DB（`supabase/migrations/20261204020000_client_goal_images.sql`）

- `profiles.training_goal_images text[]`（既定は空）。文章は今まで通り `training_goal`
- 制約 `profiles_training_goal_images_shape`（`_training_goal_image_paths_ok`）: 6枚まで・重複なし・
  **そのお客様のフォルダ**の `<tenant_id>/<user_id>/<uuid>.jpg|png|webp` だけ
- 非公開バケット `client-goal-images`（1枚5MB・JPEG / PNG / WebP）
- ストレージの RLS（読む・上げる・消す）: `_may_touch_client_goal_image(name)` = 決まった形のパスで、
  ログインした人がそのジムの有効なスタッフ（owner / trainer）で、お客様がそのジムに在籍している。書き換え（UPDATE）は作らない
  - カルテの目標の文章を読める・直せる人（profiles の「Trainers can view / update all profiles」）と揃えた

### 画面

- `src/components/trainer/clientDetail/ClientGoalSection.tsx`（TrainerClientDetail から切り出した）
- `src/lib/clientGoalImages.ts`（パスの形・上げる・消す・署名）
- 🔴 画像は**保存を押したときに**上げる（選んだだけ・やめたときにごみを残さない）。行の保存に失敗したら上げた分を片付ける。
  外した画像は**保存できてから**消す（やめたのに画像が消える、を起こさない）
- 🔴 署名は `createSignedUrls` でまとめて（1枚ずつの `createSignedUrl(path)` はパスが URL の一部になり、`..` で別の API に届く。
  2026-12-02 の食事の写真で見つけた穴）
- 長い辺 1600px の JPEG にしてから上げる（お知らせの画像と同じ。シートの文字が読める大きさ）

## 知っておくこと

- 古いアプリ（次のビルドより前）: 画像は出ない（文章は今まで通り）。古いアプリで文章を直しても画像は消えない（`training_goal` だけを送るため）
- 目標（文章・画像）は**お客様ごとに1つ**（profiles の列）。2つのジムに在籍するお客様は、文章は両方のジムで同じものが見えるが、
  画像はそれを付けたジムのスタッフにしか見えない（置き場がジムのフォルダのため）
- お客様をジムから外す・ジムを消すと、画像のファイルは置き場に残る（行からも見えなくなる。SQL からはファイルを消せない）

## 見張り

- `src/test/clientGoalImages.test.ts`（置き場・RLS・DB の制約・パスの形・上げる・消す・署名・カルテへのつなぎ方）
- `src/test/clientGoalSection.test.tsx`（見え方・保存・外す・やめる・6枚まで・失敗したときの片付け）
