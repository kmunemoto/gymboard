/**
 * analyze-meal: 写真のパスで service_role の Storage API を好きに叩けた（2026-10-31・点検 analyze-meal-1・critical）。
 *
 * 以前はリクエストの imageUrl をそのまま service_role の `storage.from("meal-photos").createSignedUrl(imageUrl)` に
 * 渡していた。storage-js は `${url}/object/sign/meal-photos/${path}` と文字列をつなぐだけで、fetch が URL を読むときに
 * 「..」が畳まれる。`../../../bucket/<バケット>/empty` で「バケットを空にする」API に届き、
 * ログインした誰でも、全部のジムの体の写真・姿勢の写真・チャットの添付・アイコン・ロゴを消せた（戻せない）。
 *
 * 🔴 壊しやすいもの:
 *   1. リクエストの imageUrl を使う → 行を見ても意味がない
 *   2. 行の image_url を確かめずに使う → 行の image_url も本人が書けるので、同じ攻撃が通る
 *   3. 「..」だけ見る → %2e%2e・バックスラッシュ・タブ入りが URL の解析で同じところへ化ける
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { isSafeOwnStoragePath } from "../../supabase/functions/_shared/storagePath";

const UID = "941a39ea-0000-4000-8000-000000000001";
const OTHER = "0758dd30-0000-4000-8000-000000000002";
/** storage-js 2.7.1 の createSignedUrl が組み立てる URL（Edge Function が実際に使う版） */
const signUrl = (path: string) => `https://example.supabase.co/storage/v1/object/sign/meal-photos/${path}`;

const code = (path: string) =>
  readFileSync(path, "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .map((l) => l.replace(/(^|[^:"'`])\/\/.*$/, "$1"))
    .join("\n");

describe("isSafeOwnStoragePath: 本人のフォルダの中の普通のファイル名だけ", () => {
  it("アプリが作るパス（<user_id>/<時刻>-<名前>）は通す", () => {
    expect(isSafeOwnStoragePath(`${UID}/1793460000000-photo.jpg`, UID)).toBe(true);
    expect(isSafeOwnStoragePath(`${UID}/1793460000000-IMG 0001.jpg`, UID)).toBe(true);
    expect(isSafeOwnStoragePath(`${UID}/1793460000000-朝ごはん.jpg`, UID)).toBe(true);
  });

  const ATTACKS: Array<[string, string]> = [
    ["バケットを空にする（指摘の手口）", "../../../bucket/meal-photos/empty"],
    ["本人のフォルダから上がる", `${UID}/../../../../bucket/progress-photos/empty`],
    ["エンコードした ..", `${UID}/%2e%2e/%2e%2e/%2e%2e/%2e%2e/bucket/posture-photos/empty`],
    ["バックスラッシュ", `${UID}/..\\..\\..\\..\\bucket/message-attachments/empty`],
    ["タブ入りの ..", `${UID}/.\t./.\t./.\t./.\t./bucket/avatars/empty`],
    ["service_role 専用の関数", `${UID}/../../../../../../functions/v1/diag-ios-push`],
    ["他のバケットの写真に署名させる", `../progress-photos/${OTHER}/1793460000000-front.jpg`],
    ["他人のフォルダ", `${OTHER}/1793460000000-photo.jpg`],
    ["先頭が /", `/${UID}/1793460000000-photo.jpg`],
    ["クエリ", `${UID}/x.jpg?download=1`],
    ["フラグメント", `${UID}/x.jpg#a`],
    ["空の段", `${UID}//x.jpg`],
    [". の段", `${UID}/./x.jpg`],
    ["フォルダだけ", `${UID}/`],
    ["空", ""],
    ["長すぎる", `${UID}/${"a".repeat(600)}.jpg`],
  ];

  for (const [label, path] of ATTACKS) {
    it(`🔴 拒む: ${label}`, () => {
      expect(isSafeOwnStoragePath(path, UID)).toBe(false);
    });
  }

  it("文字列以外・本人の ID が空なら拒む", () => {
    expect(isSafeOwnStoragePath(undefined, UID)).toBe(false);
    expect(isSafeOwnStoragePath(123, UID)).toBe(false);
    expect(isSafeOwnStoragePath(`${UID}/x.jpg`, "")).toBe(false);
  });

  it("（前提の確認）拒んだ手口は、URL の解析で本当に meal-photos の外へ出る", () => {
    // ここが通らないなら、ライブラリか URL の解析が変わった。判定の前提を見直すこと
    for (const path of [
      "../../../bucket/meal-photos/empty",
      `${UID}/%2e%2e/%2e%2e/%2e%2e/%2e%2e/bucket/posture-photos/empty`,
      `${UID}/..\\..\\..\\..\\bucket/message-attachments/empty`,
      `${UID}/.\t./.\t./.\t./.\t./bucket/avatars/empty`,
    ]) {
      expect(new URL(signUrl(path)).pathname, path).toMatch(/^\/storage\/v1\/bucket\//);
    }
  });

  it("通したパスは、URL の解析でも本人のフォルダから出ない", () => {
    for (const path of [`${UID}/1793460000000-photo.jpg`, `${UID}/1793460000000-IMG 0001.jpg`, `${UID}/a/b/c.jpg`]) {
      expect(isSafeOwnStoragePath(path, UID)).toBe(true);
      expect(new URL(signUrl(path)).pathname.startsWith(`/storage/v1/object/sign/meal-photos/${UID}/`), path).toBe(true);
    }
  });
});

describe("analyze-meal: 写真は行から読み、確かめてから署名する", () => {
  const src = code("supabase/functions/analyze-meal/index.ts");

  it("🔴 リクエストの imageUrl を受け取らない", () => {
    // retryToken: cron のやり直しの合言葉（2026-12-04。写真の場所ではない）
    expect(src).toMatch(/const \{ mealId, mealTypeHint, quantityNote, askQuestions, retryToken \} = await req\.json\(\);/);
    expect(src).not.toMatch(/const \{[^}]*\bimageUrl\b[^}]*\} = await req\.json\(\)/);
  });

  it("写真の場所・文章は食事の行（image_urls / image_url / description）から読む", () => {
    // 2026-12-02 から写真は1回の食事に最大10枚（image_urls）。今までの行は image_url の1枚。
    // select("*") は、新しい列が DB に入る前に関数だけ先に出ても動くように
    expect(src).toContain('.from("meals").select("*").eq("id", mealId).maybeSingle();');
    expect(src).toContain("const photoRefs = mealPhotoRefs(mealRow);");
    expect(src).toContain("const description = cleanMealText(mealRow.description, MAX_MEAL_DESCRIPTION);");
  });

  it("🔴 署名の前に、1枚ずつ本人のフォルダの普通のパスかを確かめる", () => {
    const checkAt = src.indexOf("if (!isSafeOwnStoragePath(imagePath, userId)) {");
    const signAt = src.indexOf(".createSignedUrl(imagePath, 600)");
    expect(checkAt).toBeGreaterThan(-1);
    expect(signAt).toBeGreaterThan(-1);
    expect(checkAt).toBeLessThan(signAt);
    // 持ち主の確認（mealId の行が本人のもの）より後・写真の一覧を作るより後
    expect(src.indexOf("if (mealRow.user_id !== userId) {")).toBeLessThan(checkAt);
    expect(src.indexOf("const photoRefs = mealPhotoRefs(mealRow);")).toBeLessThan(checkAt);
    // 署名は1か所だけ（確かめずに署名する別の道を作らない）
    expect(src.match(/\.createSignedUrl\(/g)?.length).toBe(1);
  });

  it("🔴 行の写真の一覧が読めない（URL・空・文字列以外が混ざる）ときは 400 で止める", () => {
    const at = src.indexOf("if (photoRefs === null) {");
    expect(at).toBeGreaterThan(-1);
    expect(src.slice(at, at + 200)).toContain('"Invalid image path"');
  });

  it("アプリは写真・文章を analyze-meal に送らない（食事の行に入れて、mealId だけ渡す）", () => {
    const app = readFileSync("src/components/customer/CustomerMeals.tsx", "utf8");
    const call = app.slice(app.indexOf('supabase.functions.invoke("analyze-meal"'));
    const body = call.slice(0, call.indexOf("});"));
    expect(body).toContain("mealId: newMeal.id");
    expect(body).toContain("askQuestions: true");
    expect(body).not.toMatch(/imageUrl|quantityNote|description/);
    // 行は buildMealInsert で作る（image_url = 1枚目・image_urls = 全部・description = 文章）
    expect(app).toMatch(/const row = buildMealInsert\(\{ userId: user\.id, paths: uploaded, description, mealType \}\);/);
    expect(app).toMatch(/\.insert\(withTenant\(row, tenantId\)\)/);
  });
});

describe("service_role で Storage を触る Edge Function は、確かめた所だけ", () => {
  it("🔴 Storage を触る関数が増えたら、パスの確かめ（isSafeOwnStoragePath）を通してから一覧に足す", () => {
    const dir = "supabase/functions";
    const users = readdirSync(dir)
      .filter((n) => n !== "_shared" && existsSync(`${dir}/${n}/index.ts`))
      .filter((n) => /\.storage\b/.test(code(`${dir}/${n}/index.ts`)))
      .sort();
    expect(users).toEqual(["analyze-meal"]);
  });
});
