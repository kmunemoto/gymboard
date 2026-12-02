/**
 * 食事の写真を送る前に小さくする（2026-12-02）。`src/lib/mealImage.ts`
 *
 * 写真を最大10枚まとめて送れるようにしたので、スマホの写真（1枚 3〜5MB）をそのまま送ると遅い。
 * 長い辺を 2048px までの JPEG にする。
 *
 * 🔴 壊しやすいもの:
 *   1. 小さい JPEG まで作り直して画質を落とす
 *   2. 読めない写真で記録ごと止まる（送れる形式なら元のまま送る）
 *   3. 読み込みの合図が来ない端末で、いつまでも待つ（時間で切る）
 */
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from "vitest";
import { MEAL_PHOTO_MAX_EDGE, mealPhotoScale, prepareMealPhoto } from "@/lib/mealImage";

let imageSize = { w: 4032, h: 3024 };
let imageOutcome: "load" | "error" | "never" = "load";
const drawn: { w: number; h: number }[] = [];

class FakeImage {
  naturalWidth = 0;
  naturalHeight = 0;
  width = 0;
  height = 0;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  set src(_v: string) {
    setTimeout(() => {
      if (imageOutcome === "load") {
        this.naturalWidth = this.width = imageSize.w;
        this.naturalHeight = this.height = imageSize.h;
        this.onload?.();
      } else if (imageOutcome === "error") {
        this.onerror?.();
      }
    }, 0);
  }
}

const realImage = globalThis.Image;
const realGetContext = HTMLCanvasElement.prototype.getContext;
const realToBlob = HTMLCanvasElement.prototype.toBlob;
beforeAll(() => {
  Object.assign(URL, { createObjectURL: () => "blob:x", revokeObjectURL: () => {} });
  globalThis.Image = FakeImage as unknown as typeof Image;
  HTMLCanvasElement.prototype.getContext = function getContext(this: HTMLCanvasElement) {
    const canvas = this;
    return {
      fillStyle: "",
      fillRect: () => {},
      drawImage: () => drawn.push({ w: canvas.width, h: canvas.height }),
    } as unknown as CanvasRenderingContext2D;
  } as unknown as HTMLCanvasElement["getContext"];
  HTMLCanvasElement.prototype.toBlob = function toBlob(cb: BlobCallback, type?: string) {
    cb(new Blob(["jpeg"], { type: type ?? "image/png" }));
  };
});
afterAll(() => {
  globalThis.Image = realImage;
  HTMLCanvasElement.prototype.getContext = realGetContext;
  HTMLCanvasElement.prototype.toBlob = realToBlob;
});
afterEach(() => {
  imageSize = { w: 4032, h: 3024 };
  imageOutcome = "load";
  drawn.length = 0;
  vi.useRealTimers();
});

const file = (name: string, type: string, bytes = 10) => new File([new Uint8Array(bytes)], name, { type });

describe("縮める倍率", () => {
  it("長い辺が 2048px を超えたら 2048px に。超えなければそのまま", () => {
    expect(MEAL_PHOTO_MAX_EDGE).toBe(2048);
    expect(mealPhotoScale(4032, 3024)).toBeCloseTo(2048 / 4032);
    expect(mealPhotoScale(3024, 4032)).toBeCloseTo(2048 / 4032);
    expect(mealPhotoScale(2048, 1000)).toBe(1);
    expect(mealPhotoScale(800, 600)).toBe(1);
  });
});

describe("送る前の写真", () => {
  it("大きい写真は 2048px の JPEG にする（名前は .jpg に）", async () => {
    const out = await prepareMealPhoto(file("IMG_0001.HEIC", "image/heic"));
    expect(out.type).toBe("image/jpeg");
    expect(out.name).toBe("IMG_0001.jpg");
    expect(drawn).toEqual([{ w: 2048, h: 1536 }]);
  });

  it("🔴 もともと小さい JPEG は作り直さない（画質を落とさない）", async () => {
    imageSize = { w: 1200, h: 900 };
    const original = file("small.jpg", "image/jpeg");
    expect(await prepareMealPhoto(original)).toBe(original);
    expect(drawn).toEqual([]);
  });

  it("小さくても PNG は JPEG にする（白で塗ってから描く）", async () => {
    imageSize = { w: 600, h: 400 };
    const out = await prepareMealPhoto(file("a.png", "image/png"));
    expect(out.type).toBe("image/jpeg");
    expect(drawn).toEqual([{ w: 600, h: 400 }]);
  });

  it("🔴 読めない写真: 送れる形式なら元のまま、送れない形式は失敗にする", async () => {
    imageOutcome = "error";
    const jpeg = file("broken.jpg", "image/jpeg");
    expect(await prepareMealPhoto(jpeg)).toBe(jpeg);
    await expect(prepareMealPhoto(file("x.heic", "image/heic"))).rejects.toThrow();
  });

  it("🔴 読み込みの合図が来なくても、時間で切って元のまま送る", async () => {
    vi.useFakeTimers();
    imageOutcome = "never";
    const jpeg = file("slow.jpg", "image/jpeg");
    const p = prepareMealPhoto(jpeg);
    await vi.advanceTimersByTimeAsync(15_000);
    await expect(p).resolves.toBe(jpeg);
  });
});
