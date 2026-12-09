import { supabase } from "@/integrations/supabase/client";
import { MAX_MEAL_PHOTOS, mealPhotoPaths } from "@/lib/mealEntry";

/**
 * 食事の写真を画面に出せる URL にする。
 *
 * 🔴 2026-12-02（レビューの指摘）: 写真のパスは**お客様が自分の行に好きに書ける**。以前は1枚ずつ
 *    `createSignedUrl(path)` を呼んでいて、storage-js はパスを URL に**つなぐだけ**なので、
 *    `../../../../../auth/v1/logout` のようなパスで、**それを開いたトレーナーの権限で**別の API を叩けた
 *    （トレーナーが全部の端末からログアウトされる）。サーバー側の同じ穴は 2026-10-31 に塞いだ（_shared/storagePath.ts）。
 *    → まとめて `createSignedUrls(paths)` で頼む（パスは URL ではなく本文で送られる）。さらに「普通のパス」だけを頼む。
 *       ついでに、写真の数だけ飛んでいた署名の問い合わせが1回になる。
 *
 * - 今までの行の image_url（1枚）に入っている公開 URL（http/https）は今まで通りそのまま出す
 * - 🔴 新しい行の写真（image_urls）はパスだけ。URL が混ざっていても出さない（よその画像を読み込ませない）
 * - 文章だけの記録（image_url = ''）は写真なし
 */

// 制御文字・バックスラッシュ・%・?・#（URL の解析で化けるもの）
const UNSAFE_CHARS = /[\u0000-\u001f\u007f\\%?#]/;

/** 署名を頼んでよい「普通のパス」か（段が空・. ・.. でない。化ける文字が無い。長すぎない） */
export const isPlainStoragePath = (path: unknown): path is string =>
  typeof path === "string" &&
  path.length > 0 &&
  path.length <= 512 &&
  !UNSAFE_CHARS.test(path) &&
  path.split("/").every((seg) => seg !== "" && seg !== "." && seg !== "..");

const isHttpUrl = (s: string): boolean => s.startsWith("http://") || s.startsWith("https://");

export interface MealPhotoSource {
  image_url: string | null;
  image_urls?: string[] | null;
}

/** 食事の写真の一覧（表示する順）。URL はそのまま、パスは署名を頼む */
export const mealPhotoSources = (meal: MealPhotoSource): { url?: string; path?: string }[] => {
  const list = (meal.image_urls ?? []).filter((p): p is string => typeof p === "string" && p !== "");
  if (list.length > 0) {
    return [...new Set(list)].slice(0, MAX_MEAL_PHOTOS).map((p) => (isHttpUrl(p) ? {} : { path: p }));
  }
  if (!meal.image_url) return [];
  return [isHttpUrl(meal.image_url) ? { url: meal.image_url } : { path: meal.image_url }];
};

/** 食事の写真の一覧に、署名つき URL がついたもの（お客様の食事の画面・トレーナーのカードの行） */
export interface MealPhotoDisplayFields extends MealPhotoSource {
  resolved_image_url?: string | null;
  resolved_image_urls?: string[] | null;
}

/**
 * 画面に出す写真の URL の一覧（カードの写真・会話の板の写真・全体表示で、同じ並びを使う。2026-12-09）。
 * 写真の無い（文章だけの）記録は空。何枚かあれば署名つき URL の一覧、今までの行（1枚）は `resolved_image_url`。
 */
export const mealPhotoDisplayUrls = (meal: MealPhotoDisplayFields): string[] => {
  if (mealPhotoPaths(meal).length === 0) return [];
  return meal.resolved_image_urls?.length ? meal.resolved_image_urls : [meal.resolved_image_url || meal.image_url || ""];
};

const SIGN_CHUNK = 100;

/** パスの署名をまとめて頼む（普通のパスだけ。署名できなかったものは入らない） */
async function signMealPhotoPaths(paths: string[]): Promise<Map<string, string>> {
  const unique = [...new Set(paths.filter(isPlainStoragePath))];
  const out = new Map<string, string>();
  for (let i = 0; i < unique.length; i += SIGN_CHUNK) {
    const chunk = unique.slice(i, i + SIGN_CHUNK);
    const { data, error } = await supabase.storage.from("meal-photos").createSignedUrls(chunk, 3600);
    if (error || !data) {
      console.error("Failed to create signed URLs for meal photos:", error);
      continue;
    }
    for (const row of data) {
      if (row.path && row.signedUrl && !row.error) out.set(row.path, row.signedUrl);
    }
  }
  return out;
}

/** 1枚だけ（今まで通りの呼び方。中はまとめて頼む形） */
export async function getMealPhotoUrl(imageUrl: string): Promise<string> {
  if (!imageUrl) return "";
  if (isHttpUrl(imageUrl)) return imageUrl;
  return (await signMealPhotoPaths([imageUrl])).get(imageUrl) ?? "";
}

/**
 * 食事の一覧の写真をまとめて URL にする。
 * resolved_image_url は1枚目（今まで通り）、resolved_image_urls は出せる写真の全部（2026-12-02〜 最大10枚）。
 */
export async function resolveMealPhotoUrls<T extends MealPhotoSource>(
  meals: T[]
): Promise<(T & { resolved_image_url: string; resolved_image_urls: string[] })[]> {
  const sources = meals.map(mealPhotoSources);
  const signed = await signMealPhotoPaths(sources.flat().flatMap((s) => (s.path ? [s.path] : [])));
  return meals.map((meal, i) => {
    const urls = sources[i]
      .map((s) => s.url ?? (s.path ? signed.get(s.path) : undefined))
      .filter((u): u is string => !!u);
    return { ...meal, resolved_image_url: urls[0] ?? "", resolved_image_urls: urls };
  });
}
