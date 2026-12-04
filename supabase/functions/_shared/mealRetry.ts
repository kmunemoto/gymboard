// 食事の分析に失敗したとき、サーバーが自動で分析し直すための決まり（2026-12-04）。
//
// 2026-12-04 に Lovable のクレジットが切れて AI が止まり、アプリが「仮の数字（500kcal）」を記録に書いていた。
// 今は、分析に失敗した食事に「失敗の印」（meals.analysis_failed_at）を付け、pg_cron が10分ごとに
// analyze-meal を呼んで分析し直す（x-cron-secret。claim_meal_analysis_retries がいま予約した食事だけ）。
// 詳しくは supabase/migrations/20261204010000_meal_analysis_retry.sql・mem/features/meal-analysis-retry.md。
//
// import なし（vitest からもそのまま読める）。

/** 分析に成功したら、失敗の印を消す（成功した記録の更新に混ぜる） */
export const ANALYSIS_CLEARED = {
  analysis_failed_at: null,
  analysis_error: null,
  analysis_retries: 0,
  analysis_retry_at: null,
} as const;

/** 失敗の種類（meals.analysis_error）。AI の応答の HTTP の状態から */
export const analysisErrorCode = (status: unknown): string =>
  status === 402 ? "ai_credit" : status === 429 ? "ai_busy" : "error";

/**
 * サーバーのやり直しの「失敗」として数えるか。
 * 残高切れ（402）・混雑（429）は AI 側の都合で、食事のせいではない。数えると、止まっている間に
 * やり直しの回数を使い切って、AI が戻っても分析し直されなくなる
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

/** やり直しを始めてから、analyze-meal に届くまでに待つ長さ（これより古い予約ではやり直さない） */
export const RETRY_CLAIM_WINDOW_MS = 5 * 60_000;

/**
 * cron がいま予約した食事か（失敗の印があり、claim_meal_analysis_retries が analysis_retry_at を付けてから5分以内）。
 * 🔴 やり直しの入口（x-cron-secret）は、これに当たる食事しか分析しない。秘密が漏れても、
 *    「失敗した食事を、cron の予定より少し早くやり直す」以上のことには使えない
 */
export const isClaimedRetry = (
  row: { analysis_failed_at?: unknown; analysis_retry_at?: unknown },
  now: number,
): boolean => {
  if (typeof row.analysis_failed_at !== "string" || typeof row.analysis_retry_at !== "string") return false;
  const at = Date.parse(row.analysis_retry_at);
  if (!Number.isFinite(at)) return false;
  // DB とこの関数の時計のずれは1分まで許す
  return at - now <= 60_000 && now - at < RETRY_CLAIM_WINDOW_MS;
};

/** お客様が選べる食事の種類（src/lib/mealEntry.ts の MEAL_TYPE_OPTIONS と同じ） */
const MEAL_TYPES = ["朝食", "昼食", "夕食", "間食"];

/** やり直しのときの食事の種類の手がかり（記録の種類がお客様の選べる種類のときだけ。既定の「食事」は手がかりにしない） */
export const retryMealTypeHint = (mealType: unknown): string =>
  typeof mealType === "string" && MEAL_TYPES.includes(mealType) ? mealType : "";
