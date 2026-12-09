/**
 * 食事の写真を画面に出す URL（`src/lib/mealPhotoUrl.ts`・2026-12-02）。
 *
 * 🔴 写真のパスはお客様が自分の行に好きに書ける。以前は1枚ずつ createSignedUrl(path) を呼んでいて、
 *    storage-js がパスを URL につなぐだけなので、`../../../../../auth/v1/logout` のようなパスで
 *    **それを開いたトレーナーの権限で**別の API を叩けた（トレーナーが全部の端末からログアウトされる）。
 *
 * 🔴 壊しやすいもの:
 *   1. 1枚ずつ createSignedUrl(path) に戻す（パスが URL に入る）
 *   2. 「..」や % 入りのパスの署名を頼む
 *   3. 新しい行の写真（image_urls）に入った URL をそのまま出す（よその画像を読み込ませる）
 *   4. 今までの行の公開 URL（image_url）が出なくなる
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";

const createSignedUrls = vi.fn();
const createSignedUrl = vi.fn();
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { storage: { from: () => ({ createSignedUrls: (...a: unknown[]) => createSignedUrls(...a), createSignedUrl }) } },
}));

import { getMealPhotoUrl, isPlainStoragePath, mealPhotoDisplayUrls, mealPhotoSources, resolveMealPhotoUrls } from "@/lib/mealPhotoUrl";

const U = "941a39ea-0000-4000-8000-000000000001";
const p = (n: number) => `${U}/1793460000000-${n}-photo.jpg`;

beforeEach(() => {
  createSignedUrls.mockReset();
  createSignedUrl.mockReset();
  createSignedUrls.mockImplementation((paths: string[]) =>
    Promise.resolve({ data: paths.map((path) => ({ path, signedUrl: `signed:${path}`, error: null })), error: null }),
  );
});

describe("署名を頼んでよいパス", () => {
  it("普通のパスは通す（持ち主のフォルダでなくても。昔の行に1件ある）", () => {
    expect(isPlainStoragePath(p(0))).toBe(true);
    expect(isPlainStoragePath("other-user/1-a.jpg")).toBe(true);
  });

  it("🔴 化けるパスは通さない", () => {
    for (const bad of [
      "../../../../../auth/v1/logout", `${U}/../../x`, `${U}/./x.jpg`, `${U}//x.jpg`, `/${U}/x.jpg`,
      `${U}/%2e%2e/x`, `${U}\\..\\x`, `${U}/x.jpg?download=1`, `${U}/x#a`, `${U}/.\t./x`, "", `${U}/${"a".repeat(600)}`, 3,
    ]) {
      expect(isPlainStoragePath(bad), String(bad)).toBe(false);
    }
  });
});

describe("写真の一覧", () => {
  it("新しい行は image_urls（パスだけ・同じパスは1回）。🔴 URL が混ざっていても出さない", () => {
    expect(mealPhotoSources({ image_url: p(0), image_urls: [p(0), p(1), p(0), "https://evil.example/x.gif"] })).toEqual([
      { path: p(0) }, { path: p(1) }, {},
    ]);
  });

  it("今までの行の公開 URL はそのまま。文章だけは写真なし", () => {
    expect(mealPhotoSources({ image_url: "https://images.example.com/a.jpg" })).toEqual([{ url: "https://images.example.com/a.jpg" }]);
    expect(mealPhotoSources({ image_url: "", image_urls: null })).toEqual([]);
  });
});

describe("🔴 まとめて署名を頼む（パスは URL ではなく本文で送られる）", () => {
  it("一覧の全部の写真を1回で頼み、食事ごとに戻す", async () => {
    const out = await resolveMealPhotoUrls([
      { id: "a", image_url: p(0), image_urls: [p(0), p(1)] },
      { id: "b", image_url: "https://images.example.com/b.jpg", image_urls: null },
      { id: "c", image_url: "", image_urls: null },
      { id: "d", image_url: "../../../../../auth/v1/logout", image_urls: null },
    ]);
    expect(createSignedUrls).toHaveBeenCalledTimes(1);
    expect(createSignedUrls).toHaveBeenCalledWith([p(0), p(1)], 3600);
    expect(createSignedUrl).not.toHaveBeenCalled();
    expect(out.map((m) => m.resolved_image_urls)).toEqual([
      [`signed:${p(0)}`, `signed:${p(1)}`], ["https://images.example.com/b.jpg"], [], [],
    ]);
    expect(out.map((m) => m.resolved_image_url)).toEqual([`signed:${p(0)}`, "https://images.example.com/b.jpg", "", ""]);
  });

  it("署名できなかった写真は出さない（ほかは出す）", async () => {
    createSignedUrls.mockResolvedValue({
      data: [{ path: p(0), signedUrl: `signed:${p(0)}`, error: null }, { path: p(1), signedUrl: "", error: "Object not found" }],
      error: null,
    });
    const [m] = await resolveMealPhotoUrls([{ image_url: p(0), image_urls: [p(0), p(1)] }]);
    expect(m.resolved_image_urls).toEqual([`signed:${p(0)}`]);
  });

  it("1枚だけでも同じ頼み方", async () => {
    await expect(getMealPhotoUrl(p(3))).resolves.toBe(`signed:${p(3)}`);
    await expect(getMealPhotoUrl("https://x.example/a.jpg")).resolves.toBe("https://x.example/a.jpg");
    await expect(getMealPhotoUrl("")).resolves.toBe("");
    expect(createSignedUrl).not.toHaveBeenCalled();
  });

  it("🔴 アプリのどこからも、食事の写真を1枚ずつ createSignedUrl で頼まない", () => {
    const lib = readFileSync("src/lib/mealPhotoUrl.ts", "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    expect(lib).not.toMatch(/\.createSignedUrl\(/);
    expect(lib).toMatch(/\.createSignedUrls\(chunk, 3600\)/);
  });
});


describe("mealPhotoDisplayUrls（カード・会話の板・全体表示が同じ並びを使う。2026-12-09）", () => {
  it("何枚かあれば、署名つき URL の一覧をそのまま", () => {
    expect(mealPhotoDisplayUrls({
      image_url: p(0), image_urls: [p(0), p(1)], resolved_image_url: "s:0", resolved_image_urls: ["s:0", "s:1"],
    })).toEqual(["s:0", "s:1"]);
  });

  it("今までの行（1枚）は resolved_image_url。まだ署名できていなければ image_url", () => {
    expect(mealPhotoDisplayUrls({ image_url: p(0), image_urls: null, resolved_image_url: "s:0", resolved_image_urls: [] })).toEqual(["s:0"]);
    expect(mealPhotoDisplayUrls({ image_url: "https://example.com/a.jpg", image_urls: null })).toEqual(["https://example.com/a.jpg"]);
  });

  it("🔴 文章だけの記録（写真なし）は空。空の URL の写真を1枚出さない", () => {
    expect(mealPhotoDisplayUrls({ image_url: "", image_urls: null, resolved_image_url: "", resolved_image_urls: [] })).toEqual([]);
    expect(mealPhotoDisplayUrls({ image_url: null, image_urls: [] })).toEqual([]);
  });
});
