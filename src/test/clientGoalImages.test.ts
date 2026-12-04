/**
 * カルテの「目標・トレーニング目的」の画像（2026-12-04）: 置き場・DB の決まり・画像の扱い。
 * 画面は clientGoalSection.test.tsx。
 *
 * 宗本さん「お客様のカルテの部分の目標、トレーニング目的の欄を画像添付できるようにして」。
 *
 * 🔴 壊しやすいもの:
 *   1. 置き場を公開にする（URL を知っていれば誰でも見られる。体の写真を載せることもある）
 *   2. 読める人を「ログインした人」にする（よそのジム・お客様本人・ほかのお客様に見える）
 *   3. 行に何でも入れられる（`..` を含むパス・よその人のフォルダ・7枚目）
 *   4. 1枚ずつ createSignedUrl(path) で署名する（パスが URL の一部になり、別の API に届く）
 *   5. 古いアプリで文章を直したら画像が消える
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";

const m = vi.hoisted(() => ({
  upload: vi.fn(),
  remove: vi.fn(),
  createSignedUrls: vi.fn(),
  createSignedUrl: vi.fn(),
  resize: vi.fn(),
  bucket: [] as string[],
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    storage: {
      from: (bucket: string) => {
        m.bucket.push(bucket);
        return {
          upload: (...a: unknown[]) => m.upload(...a),
          remove: (...a: unknown[]) => m.remove(...a),
          createSignedUrls: (...a: unknown[]) => m.createSignedUrls(...a),
          createSignedUrl: (...a: unknown[]) => m.createSignedUrl(...a),
        };
      },
    },
  },
}));
vi.mock("@/lib/imageResize", () => ({ resizeImageToJpeg: (...a: unknown[]) => m.resize(...a) }));

import {
  CLIENT_GOAL_IMAGE_BUCKET, MAX_CLIENT_GOAL_IMAGES, capClientGoalImages, cleanClientGoalImagePaths, isClientGoalImagePath,
  newClientGoalImagePath, removeClientGoalImages, signClientGoalImageUrls, uploadClientGoalImage,
} from "@/lib/clientGoalImages";

const T = "00000000-0000-4000-8000-00000000000a";
const C = "00000000-0000-4000-8000-0000000000c1";
const OTHER = "00000000-0000-4000-8000-0000000000c2";
const P = (n: number, client = C) => `${T}/${client}/00000000-0000-4000-8000-${String(n).padStart(12, "0")}.jpg`;

const read = (path: string) => readFileSync(path, "utf8");
const stripSql = (src: string) => src.split("\n").map((l) => l.replace(/--.*$/, "")).join("\n");
const MIGRATION = "supabase/migrations/20261204020000_client_goal_images.sql";
const sql = stripSql(read(MIGRATION));

beforeEach(() => {
  for (const f of [m.upload, m.remove, m.createSignedUrls, m.createSignedUrl, m.resize]) f.mockReset();
  m.bucket = [];
  m.resize.mockResolvedValue(new Blob(["x"], { type: "image/jpeg" }));
  m.upload.mockResolvedValue({ error: null });
  m.remove.mockResolvedValue({ error: null });
});

describe("置き場（バケット・読める人）", () => {
  it("🔴 非公開・1枚5MBまで・JPEG / PNG / WebP だけ", () => {
    expect(sql).toMatch(/'client-goal-images',\s*'client-goal-images',\s*false,\s*5242880,\s*ARRAY\['image\/jpeg', 'image\/png', 'image\/webp'\]/);
    expect(CLIENT_GOAL_IMAGE_BUCKET).toBe("client-goal-images");
  });

  it("🔴 読む・上げる・消す、の3つとも「そのジムのスタッフで、お客様がそのジムに在籍」だけ（書き換え UPDATE は作らない）", () => {
    for (const [name, cmd, clause] of [
      ["client goal images: staff can read", "SELECT", "USING"],
      ["client goal images: staff can upload", "INSERT", "WITH CHECK"],
      ["client goal images: staff can delete", "DELETE", "USING"],
    ]) {
      const at = sql.indexOf(`CREATE POLICY "${name}"`);
      expect(at, name).toBeGreaterThan(-1);
      const body = sql.slice(at, sql.indexOf(";", at));
      expect(body).toContain(`FOR ${cmd}`);
      expect(body).toContain("TO authenticated");
      expect(body).toContain(clause);
      // 他のバケットの行では関数を呼ばない
      expect(body).toMatch(/WHEN bucket_id <> 'client-goal-images' THEN false\s+ELSE public\._may_touch_client_goal_image\(name\)/);
    }
    expect(sql).not.toMatch(/CREATE POLICY "client goal images[^"]*"\s+ON storage\.objects FOR UPDATE/);
  });

  it("🔴 触ってよいか: 決まった形のパス・ログインした人がそのジムの有効なスタッフ・お客様がそのジムに在籍", () => {
    const at = sql.indexOf("FUNCTION public._may_touch_client_goal_image(");
    const body = sql.slice(at, sql.indexOf("$function$;", at));
    expect(body).toContain("SECURITY DEFINER");
    expect(body).toContain("SET search_path TO 'public'");
    // 形を先に見てから uuid に変える
    expect(body.indexOf("RETURN false;")).toBeLessThan(body.indexOf("::uuid"));
    expect(body).toContain("me.tenant_id = v_tenant");
    expect(body).toContain("me.user_id = auth.uid()");
    expect(body).toContain("me.status = 'active'");
    expect(body).toContain("me.role IN ('owner', 'trainer')");
    expect(body).toContain("c.tenant_id = v_tenant");
    expect(body).toContain("c.user_id = v_client");
    expect(sql).toContain("REVOKE ALL ON FUNCTION public._may_touch_client_goal_image(text) FROM PUBLIC, anon;");
    expect(sql).toContain("GRANT EXECUTE ON FUNCTION public._may_touch_client_goal_image(text) TO authenticated, service_role;");
  });

  it("リポジトリは public: 特定のジム・人の ID を書かない", () => {
    expect(read(MIGRATION)).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
  });
});

describe("行（profiles.training_goal_images）", () => {
  it("列は空の配列が既定（今までのお客様は画像なし）", () => {
    expect(sql).toContain("ADD COLUMN IF NOT EXISTS training_goal_images text[] NOT NULL DEFAULT '{}';");
  });

  it("🔴 6枚まで・そのお客様のフォルダの決まった形だけ・重複なし（DB の制約）", () => {
    const at = sql.indexOf("FUNCTION public._training_goal_image_paths_ok(");
    const body = sql.slice(at, sql.indexOf("$function$;", at));
    expect(body).toContain(`cardinality(p_paths) > ${MAX_CLIENT_GOAL_IMAGES}`);
    expect(body).toContain("count(DISTINCT p)");
    expect(body).toContain("/' || p_user::text");
    expect(body).toContain("\\.(jpg|png|webp)$')");
    expect(sql).toContain("CHECK (public._training_goal_image_paths_ok(training_goal_images, user_id)) NOT VALID;");
    expect(sql).toContain("VALIDATE CONSTRAINT profiles_training_goal_images_shape;");
  });

  it("DB の形と、アプリが作るパスの形が同じ（新しいパスは DB の決まりを通る）", () => {
    const at = sql.indexOf("FUNCTION public._training_goal_image_paths_ok(");
    const body = sql.slice(at, sql.indexOf("$function$;", at));
    const pattern = body.match(/p ~ \('(.+)' \|\| p_user::text\s+\|\| '(.+)'\)/);
    expect(pattern).not.toBeNull();
    const re = new RegExp(`${pattern![1]}${C}${pattern![2]}`);
    const fresh = newClientGoalImagePath(T, C);
    expect(fresh).toMatch(re);
    expect(isClientGoalImagePath(fresh, C)).toBe(true);
  });
});

describe("パスの形（src/lib/clientGoalImages.ts）", () => {
  it("そのお客様のフォルダの <uuid>.jpg|png|webp だけ", () => {
    expect(isClientGoalImagePath(P(1), C)).toBe(true);
    expect(isClientGoalImagePath(P(1).replace(".jpg", ".png"), C)).toBe(true);
    for (const bad of [
      P(1, OTHER), // よそのお客様
      `${T}/${C}/../../${OTHER}/x.jpg`,
      `${T}/${C}/00000000-0000-4000-8000-000000000001.gif`,
      `https://example.com/${P(1)}`,
      `${C}/00000000-0000-4000-8000-000000000001.jpg`,
      P(1).toUpperCase(),
      "",
      null,
      42,
    ]) expect(isClientGoalImagePath(bad, C), String(bad)).toBe(false);
  });

  it("行の値から表示してよいパスだけ（形の違うもの・重複を捨て、6枚まで）", () => {
    expect(cleanClientGoalImagePaths(null, C)).toEqual([]);
    expect(cleanClientGoalImagePaths("x", C)).toEqual([]);
    expect(cleanClientGoalImagePaths([P(1), P(1), "../x", P(2, OTHER), P(3)], C)).toEqual([P(1), P(3)]);
    const many = Array.from({ length: 9 }, (_, i) => P(i + 1));
    expect(cleanClientGoalImagePaths(many, C)).toEqual(many.slice(0, MAX_CLIENT_GOAL_IMAGES));
  });

  it("選んだ画像を上限までに切る（溢れた枚数も返す）", () => {
    expect(capClientGoalImages(0, ["a", "b"])).toEqual({ accepted: ["a", "b"], dropped: 0 });
    expect(capClientGoalImages(5, ["a", "b", "c"])).toEqual({ accepted: ["a"], dropped: 2 });
    expect(capClientGoalImages(6, ["a"])).toEqual({ accepted: [], dropped: 1 });
  });
});

describe("上げる・消す・署名", () => {
  it("縮めた JPEG を、そのジム・そのお客様のフォルダに、上書きなしで上げる", async () => {
    const file = new File(["x"], "goal.heic", { type: "image/heic" });
    const path = await uploadClientGoalImage(file, T, C);
    expect(isClientGoalImagePath(path, C)).toBe(true);
    expect(path.startsWith(`${T}/${C}/`)).toBe(true);
    expect(m.resize).toHaveBeenCalledWith(file, 1600, 0.85);
    expect(m.bucket).toEqual(["client-goal-images"]);
    const [upPath, , opts] = m.upload.mock.calls[0];
    expect(upPath).toBe(path);
    expect(opts).toEqual({ contentType: "image/jpeg", upsert: false });
  });

  it("画像でないファイル・上げられなかったときは投げる", async () => {
    await expect(uploadClientGoalImage(new File(["x"], "a.pdf", { type: "application/pdf" }), T, C)).rejects.toThrow("unsupported");
    m.upload.mockResolvedValue({ error: new Error("denied") });
    await expect(uploadClientGoalImage(new File(["x"], "a.jpg", { type: "image/jpeg" }), T, C)).rejects.toThrow("denied");
  });

  it("消すのはまとめて1回（重複・空は除く）。失敗しても投げない", async () => {
    await removeClientGoalImages([P(1), P(1), "", P(2)]);
    expect(m.remove).toHaveBeenCalledWith([P(1), P(2)]);
    m.remove.mockRejectedValue(new Error("x"));
    await expect(removeClientGoalImages([P(3)])).resolves.toBeUndefined();
    m.remove.mockReset();
    await removeClientGoalImages([]);
    expect(m.remove).not.toHaveBeenCalled();
  });

  it("🔴 署名はまとめて createSignedUrls（1枚ずつの createSignedUrl は使わない）。取れなかったものは入らない", async () => {
    m.createSignedUrls.mockResolvedValue({
      data: [{ signedUrl: "signed:1" }, { signedUrl: null }, { signedUrl: "signed:3" }],
      error: null,
    });
    const map = await signClientGoalImageUrls([P(1), P(2), P(1), P(3)]);
    expect(m.createSignedUrls).toHaveBeenCalledTimes(1);
    expect(m.createSignedUrls).toHaveBeenCalledWith([P(1), P(2), P(3)], 3600);
    expect(m.createSignedUrl).not.toHaveBeenCalled();
    expect([...map.entries()]).toEqual([[P(1), "signed:1"], [P(3), "signed:3"]]);
    expect(await signClientGoalImageUrls([])).toEqual(new Map());
  });

  it("src のどこでも、このバケットを1枚ずつの createSignedUrl で署名していない", () => {
    const lib = read("src/lib/clientGoalImages.ts").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
    expect(lib).not.toMatch(/createSignedUrl\(/);
  });
});

describe("カルテの画面へのつなぎ方（TrainerClientDetail）", () => {
  const src = read("src/components/trainer/TrainerClientDetail.tsx");

  it("目標の欄は ClientGoalSection（文章＋画像）。行の画像は形を確かめてから渡す", () => {
    expect(src).toContain('import ClientGoalSection from "./clientDetail/ClientGoalSection";');
    expect(src).toContain("setTrainingGoalImages(cleanClientGoalImagePaths(data.training_goal_images, clientId));");
    // 画像はいま開いているジムのフォルダに置く（useTenant の tenant。複数のジムのスタッフでも迷わない）
    expect(src).toMatch(/<ClientGoalSection\s+clientId=\{clientId\}\s+tenantId=\{tenant\?\.id \?\? null\}\s+goal=\{trainingGoal\}\s+imagePaths=\{trainingGoalImages\}/);
  });

  it("目標の読み書きに型の抜け道（any への変換）を使わない", () => {
    // 文字をつないで書く（このファイル自身が品質のラチェットの数に入らないように）
    const cast = ["as", "any"].join(" ");
    const lines = src.split("\n").filter((l) => l.includes("training_goal"));
    expect(lines.length).toBeGreaterThan(0);
    for (const l of lines) expect(l, l).not.toContain(cast);
  });
});
