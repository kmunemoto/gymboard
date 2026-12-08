// Lovable AI Gateway を1回呼ぶ（食事の分析 analyze-meal・食事の会話 meal-chat で共通）。
//
// - モデルと聞き直しは _shared/mealAiModel.ts（主: gemini-4-hydrogen・予備: 速いモデル。2026-12-08〜）が決める
// - 時間切れは AbortController で切る（Edge Function 全体の時間（約150秒）に収めるため）
// - 推論の深さの指定は付けない（2026-11-09 の試しで遅く、料理を落とした。mem/features/meal-analysis-ai.md）
// - 失敗は status つきの Error で投げる（429・402 は呼ぶ側がそのまま案内する）
//
// import なし（src/test/mealAiModel.test.ts が中身を読んで確かめる）。

export const AI_GATEWAY_URL = "https://ai.gateway.lovable.dev/v1/chat/completions";

export async function callAI(apiKey: string, messages: unknown[], model: string, timeoutMs: number): Promise<string> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(AI_GATEWAY_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model, messages }),
      signal: ctrl.signal,
    });
    if (!res.ok) {
      const text = await res.text();
      throw Object.assign(new Error(`AI error ${res.status}: ${text}`), { status: res.status });
    }
    const data = await res.json();
    return data.choices?.[0]?.message?.content || "";
  } finally {
    clearTimeout(timer);
  }
}
