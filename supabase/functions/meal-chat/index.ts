import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { MEAL_STAGE_TIMEOUTS, askWithFallback, type AiCaller } from "../_shared/mealAiModel.ts";
import { callAI } from "../_shared/aiGateway.ts";
import {
  MEAL_CHAT_HISTORY, MEAL_CHAT_LIMITS, buildMealChatSystem, normalizeChatMessage, parseMealChatReply, sanitizeDishes,
  totalsOf,
} from "../_shared/mealChat.ts";
import { isMealDummyFeedback } from "../_shared/mealDummy.ts";
import { reportAiCreditOutage, reportAiRecovered, type OpsAlertDb } from "../_shared/opsAlert.ts";
import { sendOpsPush } from "../_shared/opsPush.ts";

// 食事ごとの AI との会話（2026-12-02）。中身の決まりは _shared/mealChat.ts。
//
// - 話せるのは、その食事を記録したお客様本人だけ（トレーナーは読むだけ。meal_ai_messages の RLS）
// - 🔴 会話（meal_ai_messages）を書くのはこの関数（service_role）だけ。お客様は直接書けない（AI の発言を作らせない）
// - お客様の発言で記録が変わるなら、料理の一覧・数字・アドバイスを直す（合計は料理の合計から計算し直す）。
//   直す前の記録は会話の行（before_update）に残す
// - 🔴 回数の上限は AI を呼ぶ**前に**予約して数える（reserve_meal_ai_call。失敗した呼び出しも数える・同時に送っても1本ずつ）
// - 写真は AI に渡さない（料理の一覧で足りる。速さと費用のため）＝ Storage は触らない

// どの版が動いているかを外から確かめるための印（mem/ops/edge-function-deploy.md）
const BUILD = "2026-12-08-meal-chat-hydrogen";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
  "x-gymboard-build": BUILD,
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

const caller = (apiKey: string, messages: unknown[]): AiCaller =>
  (model, timeoutMs) => callAI(apiKey, messages, model, timeoutMs);

const errorText = (e: unknown): string => (e instanceof Error ? e.message : "");

const photoCount = (row: { image_url?: unknown; image_urls?: unknown }): number => {
  if (Array.isArray(row.image_urls) && row.image_urls.length > 0) return row.image_urls.length;
  return typeof row.image_url === "string" && row.image_url !== "" ? 1 : 0;
};

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  // 運用の知らせ（AI の残高切れ・2026-12-04）に使う。サーバーの鍵で作った client
  let opsDb: OpsAlertDb | null = null;

  try {
    // ---- AUTH: verify caller JWT ----
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? Deno.env.get("SUPABASE_PUBLISHABLE_KEY") ?? "";
    const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    if (!token) return json({ error: "Unauthorized" }, 401);
    const authClient = createClient(supabaseUrl, anonKey, { global: { headers: { Authorization: `Bearer ${token}` } } });
    const { data: userData, error: userErr } = await authClient.auth.getUser();
    if (userErr || !userData?.user) return json({ error: "Unauthorized" }, 401);
    const userId = userData.user.id;

    const body = await req.json().catch(() => ({}));
    const mealId = typeof body?.mealId === "string" ? body.mealId : "";
    const message = normalizeChatMessage(body?.message);
    if (!mealId || !message) return json({ error: "mealId and message required", code: "bad_request" }, 400);

    const supabase = createClient(supabaseUrl, serviceKey);
    const ops = supabase as unknown as OpsAlertDb;
    opsDb = ops;

    // ---- OWNERSHIP CHECK（話せるのは記録した本人だけ）----
    const { data: meal, error: mealErr } = await supabase
      .from("meals")
      .select("id, user_id, tenant_id, meal_type, created_at, description, image_url, image_urls, calories, protein, fat, carbs, fiber, dishes, feedback, analyzed")
      .eq("id", mealId)
      .maybeSingle();
    if (mealErr || !meal) return json({ error: "Meal not found" }, 404);
    if (meal.user_id !== userId) return json({ error: "Forbidden" }, 403);
    // 古いアプリが書いた仮の数字（500kcal。AI の分析に失敗した行）は「分析が終わっていない」扱い（2026-12-04）。
    // 偽の数字を本物として直させない。サーバーが分析し直したら話せる
    if (!meal.analyzed || isMealDummyFeedback(meal.feedback)) {
      return json({ error: "分析が終わってからお試しください。", code: "not_analyzed" }, 409);
    }
    if (!meal.tenant_id) return json({ error: "Meal has no gym", code: "bad_request" }, 400);

    // ---- 回数の上限（AI を呼ぶ前に1回分を予約する。上限は MEAL_CHAT_LIMITS と DB の reserve_meal_ai_call で同じ）----
    const { data: quota, error: quotaErr } = await supabase.rpc("reserve_meal_ai_call", {
      _user_id: userId, _meal_id: mealId, _kind: "chat",
    });
    if (quotaErr) throw new Error("Could not reserve AI quota");
    if (quota === "limit_meal") {
      return json({ error: `この食事についての会話は${MEAL_CHAT_LIMITS.perMeal}回までです。`, code: "chat_limit_meal" }, 429);
    }
    if (quota === "limit_day") {
      return json({ error: "今日のAIとの会話の上限に達しました。また明日お試しください。", code: "chat_limit_day" }, 429);
    }
    if (quota !== "ok") throw new Error("Unexpected AI quota answer");

    // ---- 直近の会話 ----
    const { data: history, error: historyErr } = await supabase
      .from("meal_ai_messages")
      .select("role, content, created_at")
      .eq("meal_id", mealId)
      .order("created_at", { ascending: false })
      .limit(MEAL_CHAT_HISTORY);
    if (historyErr) throw new Error("Could not read messages");
    const past = (history ?? []).reverse().map((m) => ({
      role: m.role === "assistant" ? "assistant" : "user",
      content: m.content,
    }));

    const LOVABLE_API_KEY = Deno.env.get("LOVABLE_API_KEY");
    if (!LOVABLE_API_KEY) throw new Error("LOVABLE_API_KEY not configured");

    // 今の料理の一覧（直し方 changes の番号の土台。形がおかしければ「内訳なし」扱いで、全部の料理を返させる）
    const currentDishes = sanitizeDishes(meal.dishes);
    const system = buildMealChatSystem({
      meal_type: meal.meal_type,
      created_at: meal.created_at,
      description: meal.description,
      photo_count: photoCount(meal),
      dishes: currentDishes,
      calories: meal.calories,
      protein: meal.protein,
      fat: meal.fat,
      carbs: meal.carbs,
      fiber: meal.fiber,
      feedback: meal.feedback,
    });

    // 主のモデルで聞き、失敗・時間切れ・読めない答えなら予備で1回だけ聞き直す
    const ask = await askWithFallback(
      caller(LOVABLE_API_KEY, [{ role: "system", content: system }, ...past, { role: "user", content: message }]),
      (text) => parseMealChatReply(text, currentDishes),
      MEAL_STAGE_TIMEOUTS.chat,
      // AI の答えそのもの（お客様の話が入りうる）はログに出さない。失敗の理由（エラーの文）だけ
      (m, detail) => console.error(`[meal-chat] ${m}`, errorText(detail)),
    );
    if (!ask.result) {
      console.error("[meal-chat] answer could not be read (meal " + mealId + ")");
      return json({ error: "AIの返事を受け取れませんでした。もう一度お試しください。", code: "ai_failed" }, 500);
    }

    // ---- 記録を直す（必要なときだけ）----
    let updated = false;
    let mealOut: Record<string, unknown> | null = null;
    // 直す前の記録（おかしな直し方をされても戻せるように、会話の行に残す）
    const beforeUpdate = {
      calories: meal.calories, protein: meal.protein, fat: meal.fat, carbs: meal.carbs, fiber: meal.fiber,
      dishes: meal.dishes, feedback: meal.feedback,
    };
    if (ask.result.update) {
      const patch: Record<string, unknown> = {
        ...totalsOf(ask.result.update.dishes),
        dishes: ask.result.update.dishes,
      };
      if (ask.result.update.feedback) patch.feedback = ask.result.update.feedback;
      const { error: upErr } = await supabase.from("meals").update(patch).eq("id", mealId).eq("user_id", userId);
      if (upErr) {
        console.error("[meal-chat] could not update meal " + mealId + ":", upErr.message);
      } else {
        updated = true;
        mealOut = patch;
      }
    }

    // ---- 会話を残す（お客様 → AI の順。同じ時刻にならないよう 1ms ずらす）----
    const sentAt = new Date();
    const { error: insErr } = await supabase.from("meal_ai_messages").insert([
      {
        meal_id: mealId, user_id: userId, tenant_id: meal.tenant_id,
        role: "user", content: message, created_at: sentAt.toISOString(),
      },
      {
        meal_id: mealId, user_id: userId, tenant_id: meal.tenant_id,
        role: "assistant", content: ask.result.reply, updated_meal: updated,
        before_update: updated ? beforeUpdate : null,
        created_at: new Date(sentAt.getTime() + 1).toISOString(),
      },
    ]);
    if (insErr) console.error("[meal-chat] could not save messages for meal " + mealId + ":", insErr.message);

    console.log(`[meal-chat] model=${ask.model} updated=${updated}`);
    // AI が止まっていたなら、運営に「戻りました」を知らせる（止まっていなければ何もしない）
    await reportAiRecovered(ops, sendOpsPush);
    return json({ success: true, reply: ask.result.reply, updated, meal: mealOut, model: ask.model });
  } catch (e: unknown) {
    console.error("meal-chat error:", e);
    const err = e as { status?: number; message?: string };
    if (err.status === 429) {
      return json({ error: "AIが混み合っています。しばらく待ってから再試行してください。", code: "ai_busy" }, 429);
    }
    if (err.status === 402) {
      // 🔴 AI の残高切れ。402 は AI Gateway の記録に残らないので、運営のスマホに知らせる（_shared/opsAlert.ts）
      if (opsDb) await reportAiCreditOutage(opsDb, sendOpsPush);
      return json({ error: "クレジットが不足しています。", code: "ai_credit" }, 402);
    }
    return json({ error: err.message || "Unknown error", code: "failed" }, 500);
  }
});
