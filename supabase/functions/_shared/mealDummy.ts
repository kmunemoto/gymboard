// アプリが AI の分析に失敗したときに記録へ書いていた「仮の数字」の説明文（2026-12-04）。
//
// 古いアプリ（2026-12-04 より前のビルド）は、分析に失敗すると 500kcal・P20・F15・C60・食物繊維5 と
// この説明文（src/locales/*.json の meals.dummyFeedback・5言語）を記録に書く。
// この説明文が付いた行は「分析に失敗した行」として扱う（数字は本物ではない）。
//
// 同じ一覧: DB の public.is_meal_dummy_feedback（20261204010000_meal_analysis_retry.sql）・
//          アプリの src/lib/mealAnalysisState.ts。src/test/mealAnalysisRetry.test.ts が一致を見張る。
//
// import なし（vitest からもそのまま読める）。

export const MEAL_DUMMY_FEEDBACKS: readonly string[] = [
  "AI分析に一時的に接続できませんでした。ダミーデータを表示しています。",
  "Couldn't connect to AI analysis temporarily. Showing sample data.",
  "AI 분석에 일시적으로 연결할 수 없습니다. 샘플 데이터를 표시하고 있습니다.",
  "暂时无法连接 AI 分析。正在显示示例数据。",
  "暫時無法連接 AI 分析。正在顯示範例資料。",
];

/** アプリが書いた仮の数字の行か（説明文で見分ける） */
export const isMealDummyFeedback = (feedback: unknown): boolean =>
  typeof feedback === "string" && MEAL_DUMMY_FEEDBACKS.includes(feedback);
