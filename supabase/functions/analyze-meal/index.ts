import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { isSafeOwnStoragePath } from "../_shared/storagePath.ts";
import { MEAL_STAGE_TIMEOUTS, askWithFallback, type AiCaller } from "../_shared/mealAiModel.ts";
import { callAI } from "../_shared/aiGateway.ts";
import {
  MAX_MEAL_DESCRIPTION, MAX_QUANTITY_NOTE, NOTHING_EATEN_FEEDBACK, acceptStage1, buildStage1System, buildStage2System,
  cleanMealText, cleanQuestions, cleanUnsure, dishListText, mealPhotoRefs, questionsMessage, stage1UserText,
} from "../_shared/mealInput.ts";

// どの版が動いているかを外から確かめるための印（全部の応答に付く。中身は日付だけ）。
// Edge Function は push でも Publish でも出ないので、デプロイの確認に使う（mem/ops/edge-function-deploy.md）。
const BUILD = "2026-12-02-meal-photos-text";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
  "x-gymboard-build": BUILD,
};

// AI を1回呼ぶ（_shared/aiGateway.ts。時間切れは AbortController で切る）。
// モデルは _shared/mealAiModel.ts（主: 一番賢いモデル・予備: 速いモデル）が決める。
const caller = (apiKey: string, messages: unknown[]): AiCaller =>
  (model, timeoutMs) => callAI(apiKey, messages, model, timeoutMs);

const logFallback = (stage: string) => (message: string, detail?: unknown) =>
  console.error(`[analyze-meal] ${stage}: ${message}`, detail ?? "");

function parseJson(text: string) {
  const m = text.match(/\{[\s\S]*\}/);
  return m ? JSON.parse(m[0]) : null;
}

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  try {
    // ---- AUTH: verify caller JWT ----
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? Deno.env.get("SUPABASE_PUBLISHABLE_KEY") ?? "";
    const authHeader = req.headers.get("Authorization") || "";
    const token = authHeader.replace(/^Bearer\s+/i, "");
    if (!token) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    const authClient = createClient(supabaseUrl, anonKey, { global: { headers: { Authorization: `Bearer ${token}` } } });
    const { data: userData, error: userErr } = await authClient.auth.getUser();
    if (userErr || !userData?.user) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    const userId = userData.user.id;

    // 🔴 imageUrl（リクエストの値）は使わない。写真・文章は食事の行（meals.image_urls / image_url / description）から読む
    //    （下の 🔴 参照）。古いアプリが送ってくる imageUrl は meals.image_url と同じ値なので、無視しても動きは変わらない。
    // askQuestions: 新しいアプリだけが true を送る。AI の質問（会話の最初の発言）は、会話を見られるアプリのときだけ残す
    //    （古いアプリのお客様には見えず答えられない。トレーナーには答えの無い質問だけが並んでしまう）
    const { mealId, mealTypeHint, quantityNote, askQuestions } = await req.json();
    if (!mealId) {
      return new Response(JSON.stringify({ error: "mealId required" }), {
        status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const supabase = createClient(supabaseUrl, serviceKey);

    // ---- OWNERSHIP CHECK ----
    // select("*"): 新しい列（image_urls・description）が DB に無い間に関数だけ先に出ても、今まで通り image_url で動く
    const { data: mealRow, error: mealErr } = await supabase
      .from("meals").select("*").eq("id", mealId).maybeSingle();
    if (mealErr || !mealRow) {
      return new Response(JSON.stringify({ error: "Meal not found" }), {
        status: 404, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    if (mealRow.user_id !== userId) {
      return new Response(JSON.stringify({ error: "Forbidden" }), {
        status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const LOVABLE_API_KEY = Deno.env.get("LOVABLE_API_KEY");
    if (!LOVABLE_API_KEY) throw new Error("LOVABLE_API_KEY not configured");

    // ---- 回数の上限（AI を呼ぶ前に1回分を予約する。1つの食事に3回・24時間に30回）----
    // 2026-12-02 から1回に写真を最大10枚送れるので、何度でも呼べないようにする（reserve_meal_ai_call）
    const { data: quota, error: quotaErr } = await supabase.rpc("reserve_meal_ai_call", {
      _user_id: userId, _meal_id: mealId, _kind: "analyze",
    });
    // 予約そのものが失敗したとき（DB に関数がまだ無い等）は、今まで通り分析する（上限は費用の守り。分析を止めない）
    if (quotaErr) console.error("[analyze-meal] could not reserve AI quota:", quotaErr.message);
    else if (quota !== "ok") {
      return new Response(JSON.stringify({ error: "分析の回数の上限に達しました。しばらくしてからお試しください。", code: "analyze_limit" }), {
        status: 429, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // 写真の場所は食事の行から読む（リクエストの値は信じない）。1回の食事に最大10枚（image_urls）。
    // 🔴 2026-10-31 の点検: 以前はリクエストの imageUrl をそのまま service_role の createSignedUrl に渡していた。
    //    storage-js はパスを文字列でつなぐだけなので、`../../../bucket/<バケット>/empty` を渡すと
    //    「バケットを空にする」API に service_role で届き、全部のジムの写真・チャットの添付を消せた
    //    （`../../../../../functions/v1/<名前>` なら service_role 専用の関数も起動できた）。
    //    行の image_url・image_urls も本人が書けるので、1枚ずつ isSafeOwnStoragePath で確かめてから使う。
    const photoRefs = mealPhotoRefs(mealRow);
    if (photoRefs === null) {
      return new Response(JSON.stringify({ error: "Invalid image path" }), {
        status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    const resolvedImageUrls: string[] = [];
    for (const ref of photoRefs) {
      if (ref.kind === "url") {
        // 昔の行（image_url に公開 URL）。今まで通りそのまま渡す
        resolvedImageUrls.push(ref.value);
        continue;
      }
      const imagePath = ref.value;
      // 本人のフォルダの中の普通のファイル名だけ（..・%・\・?・# を含むものは通さない）
      if (!isSafeOwnStoragePath(imagePath, userId)) {
        return new Response(JSON.stringify({ error: "Invalid image path" }), {
          status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      const { data: signedData, error: signError } = await supabase.storage
        .from("meal-photos").createSignedUrl(imagePath, 600);
      if (signError || !signedData?.signedUrl) {
        console.error("Failed to create signed URL:", signError);
        throw new Error("Could not access uploaded image");
      }
      resolvedImageUrls.push(signedData.signedUrl);
    }

    // お客様が書いた食事の内容（文章だけの記録・写真への補足）。これも行から読む
    const description = cleanMealText(mealRow.description, MAX_MEAL_DESCRIPTION);
    // 古いアプリの「量の補足」（リクエストの値。短く切ってから使う）
    const note = cleanMealText(quantityNote, MAX_QUANTITY_NOTE);
    const typeHint = cleanMealText(mealTypeHint, 10);

    if (resolvedImageUrls.length === 0 && !description) {
      return new Response(JSON.stringify({ error: "写真か食事の内容が必要です" }), {
        status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const textOnly = resolvedImageUrls.length === 0;
    const stage1System = buildStage1System({
      photoCount: resolvedImageUrls.length, description, quantityNote: note, mealTypeHint: typeHint,
    });

    // 1段目: 写真（何枚でもまとめて）・文章から料理を特定する（主のモデルで読めなければ予備で聞き直す）
    const stage1 = await askWithFallback(
      caller(LOVABLE_API_KEY, [
        { role: "system", content: stage1System },
        { role: "user", content: [
          ...resolvedImageUrls.map((url) => ({ type: "image_url", image_url: { url, detail: "high" } })),
          { type: "text", text: stage1UserText(resolvedImageUrls.length) },
        ]},
      ]),
      (text) => {
        let parsed;
        try { parsed = parseJson(text); } catch { parsed = null; }
        return acceptStage1(parsed, textOnly) ? parsed : null;
      },
      MEAL_STAGE_TIMEOUTS.dishes,
      logFallback("stage1"),
    );
    const stage1Result = stage1.result;

    if (!stage1Result) {
      console.error("Stage 1 failed:", stage1.raw);
      return new Response(JSON.stringify({ error: "料理の特定に失敗しました。もう一度お試しください。" }), {
        status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // 文章だけの記録で「何も食べていない」（朝食抜き など）: 0kcal で記録する（2段目は呼ばない）
    if (stage1Result.dishes.length === 0) {
      const zero = { calories: 0, protein: 0, fat: 0, carbs: 0, fiber: 0 };
      const { error: zeroErr } = await supabase.from("meals").update({
        ...zero, meal_type: typeHint || "食事", feedback: NOTHING_EATEN_FEEDBACK, dishes: [], analyzed: true,
      }).eq("id", mealId).eq("user_id", userId);
      if (zeroErr) throw new Error("Database update failed");
      console.log(`[analyze-meal] models stage1=${stage1.model} nothing eaten`);
      return new Response(JSON.stringify({
        success: true, analysis: { ...zero, meal_type: typeHint || "食事", dishes: [], feedback: NOTHING_EATEN_FEEDBACK, questions: [] },
        models: { dishes: stage1.model, nutrition: null },
      }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    const stage2System = buildStage2System({
      dishList: dishListText(stage1Result.dishes),
      mealTypeHint: typeHint,
      unsure: cleanUnsure(stage1Result.unsure),
      textOnly,
    });

    // 2段目: 栄養の計算・アドバイス・お客様への質問（同じく、読めなければ予備で聞き直す）
    const stage2 = await askWithFallback(
      caller(LOVABLE_API_KEY, [
        { role: "system", content: stage2System },
        { role: "user", content: "上記の食事内容の栄養素を計算してください。" },
      ]),
      (text) => {
        try { return parseJson(text); } catch { return null; }
      },
      MEAL_STAGE_TIMEOUTS.nutrition,
      logFallback("stage2"),
    );
    const analysis = stage2.result;
    console.log(`[analyze-meal] models stage1=${stage1.model} stage2=${stage2.model} photos=${resolvedImageUrls.length}`);

    if (!analysis) {
      console.error("Stage 2 failed:", stage2.raw);
      return new Response(JSON.stringify({ error: "栄養素の計算に失敗しました。もう一度お試しください。" }), {
        status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const total = analysis.total || analysis;
    const dishes = analysis.dishes || null;
    const questions = cleanQuestions(analysis.questions);

    // Update meal — scoped to verified owner
    const { error: updateError } = await supabase
      .from("meals")
      .update({
        meal_type: total.meal_type || typeHint || "食事",
        calories: total.calories || 0,
        protein: total.protein || 0,
        fat: total.fat || 0,
        carbs: total.carbs || 0,
        fiber: total.fiber || 0,
        feedback: analysis.feedback || "",
        dishes: dishes,
        analyzed: true,
      })
      .eq("id", mealId)
      .eq("user_id", userId);

    if (updateError) {
      console.error("DB update error:", updateError);
      throw new Error("Database update failed");
    }

    // 記録を正確にするための AI からの質問を、会話（meal_ai_messages）の最初の発言として残す。
    // 失敗しても分析の結果は返す（会話は無くても記録は使える）。もう会話がある食事には足さない（呼び直しで重ねない）
    const ask = askQuestions === true ? questionsMessage(questions) : null;
    if (ask && mealRow.tenant_id) {
      const { count } = await supabase
        .from("meal_ai_messages").select("id", { count: "exact", head: true }).eq("meal_id", mealId);
      if (!count) {
        const { error: askError } = await supabase.from("meal_ai_messages").insert({
          meal_id: mealId, user_id: userId, tenant_id: mealRow.tenant_id, role: "assistant", content: ask,
        });
        if (askError) console.error("[analyze-meal] could not save questions:", askError.message);
      }
    }

    // models: どちらのモデルが答えたか（画面は使わない。確かめ用）
    return new Response(JSON.stringify({ success: true, analysis: { ...total, dishes, feedback: analysis.feedback, questions }, models: { dishes: stage1.model, nutrition: stage2.model } }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (e: unknown) {
    console.error("analyze-meal error:", e);
    const err = e as { status?: number; message?: string };
    if (err.status === 429) {
      return new Response(JSON.stringify({ error: "レート制限に達しました。しばらく待ってから再試行してください。" }), {
        status: 429, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    if (err.status === 402) {
      return new Response(JSON.stringify({ error: "クレジットが不足しています。" }), {
        status: 402, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ error: err.message || "Unknown error" }), {
      status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
