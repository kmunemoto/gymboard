/**
 * 食事の AI の分析がどうなっているか（2026-12-04）。
 *
 * 2026-12-04 に Lovable のクレジットが切れて AI が止まり、アプリが「仮の数字」（500kcal・P20・F15・C60・
 * 食物繊維5）を記録に書いていた。お客様の食事が全部 500kcal になり、1日の合計も狂った
 * （お客様「昨日の夜からカロリーが反映されていません」）。
 *
 * 今のアプリは仮の数字を書かない。分析に失敗した食事は「分析できませんでした」と出し、合計に入れない。
 * サーバーは失敗した食事に印（meals.analysis_failed_at）を付け、AI が使えるようになったら
 * 10分ごとに自動で分析し直す（analyze-meal・claim_meal_analysis_retries）。
 *
 * - ok:        分析済み（数字を出す・合計に入れる）
 * - analyzing: 分析中（まだ結果も失敗の印も無い）
 * - failed:    分析に失敗した（サーバーの失敗の印がある・古いアプリが書いた仮の数字の行・
 *              記録から10分たっても結果も印も無い＝分析がサーバーに届かなかった）
 */

/**
 * 古いアプリが分析に失敗したときに書いていた説明文（src/locales/*.json の meals.dummyFeedback・5言語）。
 * 同じ一覧: DB の public.is_meal_dummy_feedback・サーバーの supabase/functions/_shared/mealDummy.ts
 * （src/test/mealAnalysisRetry.test.ts が一致を見張る）
 */
export const MEAL_DUMMY_FEEDBACKS: readonly string[] = [
  "AI分析に一時的に接続できませんでした。ダミーデータを表示しています。",
  "Couldn't connect to AI analysis temporarily. Showing sample data.",
  "AI 분석에 일시적으로 연결할 수 없습니다. 샘플 데이터를 표시하고 있습니다.",
  "暂时无法连接 AI 分析。正在显示示例数据。",
  "暫時無法連接 AI 分析。正在顯示範例資料。",
];

/** 古いアプリが書いた仮の数字の行か（説明文で見分ける。数字は本物ではない） */
export const isMealDummyFeedback = (feedback: unknown): boolean =>
  typeof feedback === "string" && MEAL_DUMMY_FEEDBACKS.includes(feedback);

export type MealAnalysisState = "ok" | "analyzing" | "failed";

export interface MealAnalysisFields {
  analyzed: boolean;
  feedback?: string | null;
  /** サーバーが付ける「分析に失敗した」印（2026-12-04〜） */
  analysis_failed_at?: string | null;
  /** 失敗の種類（invalid = 写真のパスが壊れている・写真も文章も無い。サーバーはやり直さない） */
  analysis_error?: string | null;
  /** サーバーのやり直しの回数（2回でやめる） */
  analysis_retries?: number | null;
  /** 記録の日時（記録したときは記録した時刻。お客様があとで変えられる） */
  created_at?: string | null;
}

/**
 * 記録からこれだけたっても結果も失敗の印も無ければ、分析はサーバーに届かなかった（アプリが閉じられた・電波が切れた）。
 * サーバーは分析の予約が無い食事を自動ではやり直さない（回数の上限を通っていないため）ので、
 * 画面で「分析できませんでした」＋「もう一度分析」を出す（ずっと「AI分析中...」のままにしない）。
 * 分析はふつう1分以内・長くても約2分半（Edge Function の上限）で終わる
 */
export const MEAL_ANALYSIS_STALE_MS = 10 * 60_000;

export const mealAnalysisState = (meal: MealAnalysisFields, now: number = Date.now()): MealAnalysisState => {
  if (meal.analyzed) return isMealDummyFeedback(meal.feedback) ? "failed" : "ok";
  if (meal.analysis_failed_at) return "failed";
  const at = meal.created_at ? Date.parse(meal.created_at) : NaN;
  return Number.isFinite(at) && now - at > MEAL_ANALYSIS_STALE_MS ? "failed" : "analyzing";
};

/** サーバーが自動で分析し直す期間（claim_meal_analysis_retries と同じ） */
export const MEAL_SERVER_RETRY_DAYS = 14;
/** サーバーのやり直しの回数の上限（claim_meal_analysis_retries と同じ） */
export const MEAL_SERVER_RETRY_MAX = 2;

/**
 * 失敗した食事を、サーバーが自動で分析し直すか（画面で「自動で分析し直します」と約束してよいか）。
 * 印があり・直しようのある失敗（invalid ではない）・やり直しが残っている・14日以内、のときだけ。
 * 🔴 それ以外（印が無い＝サーバーに届かなかった・回数切れ等）で約束しない（2026-12-04 のレビュー）
 */
export const mealServerWillRetry = (meal: MealAnalysisFields, now: number = Date.now()): boolean => {
  if (!meal.analysis_failed_at || meal.analysis_error === "invalid") return false;
  if ((meal.analysis_retries ?? 0) >= MEAL_SERVER_RETRY_MAX) return false;
  const at = Date.parse(meal.analysis_failed_at);
  return Number.isFinite(at) && now - at < MEAL_SERVER_RETRY_DAYS * 86_400_000;
};

/** 1日の合計・月のまとめに入れてよいか（分析済みの本物の数字だけ） */
export const countsTowardMealTotals = (meal: MealAnalysisFields): boolean =>
  meal.analyzed && !isMealDummyFeedback(meal.feedback);
