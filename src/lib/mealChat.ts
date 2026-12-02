/**
 * 食事ごとの AI との会話（2026-12-02）。サーバーは supabase/functions/meal-chat（決まりは _shared/mealChat.ts）。
 *
 * 宗本さん「どんな食事内容やったかみたいなのも、AI でお客さん会話できるようにもしてほしい。
 * 詳細に食事の内容を聞けるように」。
 *
 * - 会話（meal_ai_messages）を書くのはサーバーだけ。アプリは読むのと、meal-chat を呼ぶのだけ
 * - 読めるのはお客様本人と、そのジムのオーナー・トレーナー（画面にもそう書く）
 */
import { supabase } from "@/integrations/supabase/client";

/** お客様の1回の発言の上限（サーバーの MEAL_CHAT_MAX_CHARS と同じ。テストが一致を見張る） */
export const MEAL_CHAT_MAX_CHARS = 500;

export interface MealChatMessage {
  id: string;
  meal_id: string;
  role: "user" | "assistant";
  content: string;
  updated_meal: boolean;
  created_at: string;
}

export interface MealChatDish {
  name: string;
  weight_g: number;
  calories: number;
  protein: number;
  fat: number;
  carbs: number;
  fiber: number;
}

/** AI が直した記録（合計・料理の一覧・直したアドバイス） */
export interface MealChatUpdate {
  calories: number;
  protein: number;
  fat: number;
  carbs: number;
  fiber: number;
  dishes: MealChatDish[];
  feedback?: string;
}

export type MealChatErrorCode =
  | "chat_limit_meal"
  | "chat_limit_day"
  | "not_analyzed"
  | "ai_busy"
  | "ai_credit"
  | "failed";

export type MealChatResult =
  | { ok: true; reply: string; updated: boolean; meal: MealChatUpdate | null }
  | { ok: false; code: MealChatErrorCode };

const KNOWN_CODES: MealChatErrorCode[] = ["chat_limit_meal", "chat_limit_day", "not_analyzed", "ai_busy", "ai_credit"];

const toRole = (r: unknown): "user" | "assistant" => (r === "assistant" ? "assistant" : "user");

/** その食事の会話（古い順） */
export async function fetchMealChat(mealId: string): Promise<MealChatMessage[]> {
  const { data, error } = await supabase
    .from("meal_ai_messages")
    .select("id, meal_id, role, content, updated_meal, created_at")
    .eq("meal_id", mealId)
    .order("created_at", { ascending: true })
    .limit(200);
  if (error || !data) return [];
  return data.map((m) => ({ ...m, role: toRole(m.role) }));
}

/** Edge Function の失敗（functions.invoke の error）の本文から、サーバーが返した code を読む。読めなければ null */
export const readFunctionErrorCode = async (error: unknown): Promise<string | null> => {
  const ctx = (error as { context?: unknown } | null)?.context;
  if (!ctx || typeof (ctx as { json?: unknown }).json !== "function") return null;
  try {
    const body = (await (ctx as { json: () => Promise<unknown> }).json()) as { code?: unknown } | null;
    return typeof body?.code === "string" ? body.code : null;
  } catch {
    return null;
  }
};

/** 失敗した呼び出しの本文から、サーバーが返した code を読む（知らない code・読めなければ "failed"） */
const errorCodeOf = async (error: unknown): Promise<MealChatErrorCode> => {
  const code = await readFunctionErrorCode(error);
  return KNOWN_CODES.find((c) => c === code) ?? "failed";
};

/** AI に送る。記録が直ったら meal に直した値が入る */
export async function sendMealChat(mealId: string, message: string): Promise<MealChatResult> {
  const { data, error } = await supabase.functions.invoke("meal-chat", { body: { mealId, message } });
  if (error) return { ok: false, code: await errorCodeOf(error) };
  const body = data as { reply?: unknown; updated?: unknown; meal?: unknown } | null;
  if (!body || typeof body.reply !== "string" || !body.reply) return { ok: false, code: "failed" };
  const updated = body.updated === true;
  const meal = updated && body.meal && typeof body.meal === "object" ? (body.meal as MealChatUpdate) : null;
  return { ok: true, reply: body.reply, updated, meal };
}

/** 食事ごとの会話のまとめ（件数と、まだ答えていない AI の質問） */
export interface MealChatSummary {
  count: number;
  /** AI の最初の発言（質問）。お客様がまだ一度も話していないときだけ */
  pendingQuestion: string | null;
}

/** 会話の行（古い順）を食事ごとにまとめる */
export const summarizeMealChats = (
  rows: { meal_id: string; role: string; content: string }[],
): Map<string, MealChatSummary> => {
  const out = new Map<string, MealChatSummary & { firstAssistant: string | null; hasUser: boolean }>();
  for (const r of rows) {
    const cur = out.get(r.meal_id) ?? { count: 0, pendingQuestion: null, firstAssistant: null, hasUser: false };
    cur.count += 1;
    if (r.role === "user") cur.hasUser = true;
    else if (cur.firstAssistant === null) cur.firstAssistant = r.content;
    out.set(r.meal_id, cur);
  }
  const result = new Map<string, MealChatSummary>();
  for (const [id, s] of out) {
    result.set(id, { count: s.count, pendingQuestion: s.hasUser ? null : s.firstAssistant });
  }
  return result;
};

/**
 * 自分の最近の会話のまとめ（一覧に「AIから質問があります」を出すため。直近30日・最大1000件）。
 * 新しい順に読んでから古い順に並べ直す（1000件で切れるのは古い会話の側。新しい食事の質問を落とさない）
 */
export async function fetchMyMealChatSummaries(userId: string, now = Date.now()): Promise<Map<string, MealChatSummary>> {
  const since = new Date(now - 30 * 24 * 3600 * 1000).toISOString();
  const { data, error } = await supabase
    .from("meal_ai_messages")
    .select("meal_id, role, content, created_at")
    .eq("user_id", userId)
    .gte("created_at", since)
    .order("created_at", { ascending: false })
    .limit(1000);
  if (error || !data) return new Map();
  return summarizeMealChats([...data].reverse());
}
