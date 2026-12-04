// 食事の分析に失敗したとき、サーバーが自動で分析し直すための決まり（2026-12-04）。
//
// 2026-12-04 に Lovable のクレジットが切れて AI が止まり、アプリが「仮の数字（500kcal）」を記録に書いていた。
// 今は、分析に失敗した食事に「失敗の印」（meals.analysis_failed_at）を付け、pg_cron が10分ごとに
// analyze-meal を呼んで分析し直す（x-cron-secret ＋ やり直しの合言葉。claim_meal_analysis_retries が配る）。
// 詳しくは supabase/migrations/20261204010000_meal_analysis_retry.sql・mem/features/meal-analysis-retry.md。
//
// import なし（vitest からもそのまま読める）。

/** 分析に成功したら、失敗の印を消す（成功した記録の更新に混ぜる） */
export const ANALYSIS_CLEARED = {
  analysis_failed_at: null,
  analysis_error: null,
  analysis_retries: 0,
  analysis_retry_at: null,
  analysis_retry_token: null,
} as const;

/** 失敗の種類（meals.analysis_error）。AI の応答の HTTP の状態から */
export const analysisErrorCode = (status: unknown): string =>
  status === 402 ? "ai_credit" : status === 429 ? "ai_busy" : "error";

/**
 * サーバーのやり直しの「失敗」として数えるか。
 * 残高切れ（402）・混雑（429）は AI 側の都合で、食事のせいではない。数えると、止まっている間に
 * やり直しの回数を使い切って、AI が戻っても分析し直されなくなる（数えない回は mark_meal_analysis_failed の _undo_retry で戻す）
 */
export const countsAsRetryFailure = (code: string): boolean => code !== "ai_credit" && code !== "ai_busy";

/** 文字列を、かかる時間が中身によらないように比べる（秘密の比較） */
const timingSafeEqual = (a: string, b: string): boolean => {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
};

/** pg_cron からの呼び出しか（x-cron-secret が CRON_SECRET と同じ）。秘密が設定されていなければ常に false */
export const isCronRequest = (req: Request, secret: string | null | undefined): boolean => {
  const got = req.headers.get("x-cron-secret");
  if (!secret || !got) return false;
  return timingSafeEqual(got, secret);
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * やり直しの合言葉（claim_meal_analysis_retries が配る uuid）の形か。
 * 🔴 合言葉は take_meal_analysis_retry で1回だけ使える（予約から5分以内）。x-cron-secret が漏れても、
 *    合言葉なしではやり直しの入口を使えず、同じ合言葉で何本も分析させることもできない
 */
export const isRetryToken = (v: unknown): v is string => typeof v === "string" && UUID.test(v);

/** お客様が選べる食事の種類（src/lib/mealEntry.ts の MEAL_TYPE_OPTIONS と同じ） */
const MEAL_TYPES = ["朝食", "昼食", "夕食", "間食"];

/** やり直しのときの食事の種類の手がかり（記録の種類がお客様の選べる種類のときだけ。既定の「食事」は手がかりにしない） */
export const retryMealTypeHint = (mealType: unknown): string =>
  typeof mealType === "string" && MEAL_TYPES.includes(mealType) ? mealType : "";
