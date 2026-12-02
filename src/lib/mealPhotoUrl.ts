import { supabase } from "@/integrations/supabase/client";
import { mealPhotoPaths } from "@/lib/mealEntry";

/**
 * Resolves a meal image_url to a displayable URL.
 * - Old records store full public URLs → returned as-is
 * - New records store storage paths like "userId/filename.jpg" → signed URL generated
 * - 文章だけの記録（image_url = ''）は '' のまま（署名を頼まない）
 */
export async function getMealPhotoUrl(imageUrl: string): Promise<string> {
  if (!imageUrl) return "";
  // If it's already a full URL, return as-is (backward compat)
  if (imageUrl.startsWith("http://") || imageUrl.startsWith("https://")) {
    return imageUrl;
  }

  // Otherwise it's a storage path — create a signed URL (1 hour)
  const { data, error } = await supabase.storage
    .from("meal-photos")
    .createSignedUrl(imageUrl, 3600);

  if (error || !data?.signedUrl) {
    console.error("Failed to create signed URL for meal photo:", error);
    return imageUrl; // fallback
  }

  return data.signedUrl;
}

/**
 * Resolves multiple meal photo URLs in parallel.
 * resolved_image_url は1枚目（今まで通り）、resolved_image_urls は全部の写真（2026-12-02〜 最大10枚）。
 */
export async function resolveMealPhotoUrls<T extends { image_url: string; image_urls?: string[] | null }>(
  meals: T[]
): Promise<(T & { resolved_image_url: string; resolved_image_urls: string[] })[]> {
  const results = await Promise.all(
    meals.map(async (meal) => {
      const urls = await Promise.all(mealPhotoPaths(meal).map(getMealPhotoUrl));
      return {
        ...meal,
        resolved_image_url: urls[0] ?? "",
        resolved_image_urls: urls,
      };
    })
  );
  return results;
}
