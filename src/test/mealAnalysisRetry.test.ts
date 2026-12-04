/**
 * 食事の AI の分析: 失敗したらサーバーが自動で分析し直す・仮の数字を記録に入れない・
 * AI の残高切れを運営に知らせる（2026-12-04）。
 *
 * 起きたこと: Lovable のクレジットが 0 になり、AI Gateway が全部 402 で断った。アプリは失敗すると
 * 仮の数字（500kcal）を記録に書く作りだったので、お客様の食事と1日の合計が全部 500kcal になった。
 * 402 は AI Gateway の記録に残らず、お客様に言われるまで誰も気づけなかった。
 *
 * DB:   supabase/migrations/20261204010000_meal_analysis_retry.sql
 * 関数: supabase/functions/analyze-meal（やり直しの入口・失敗の印）・meal-chat・_shared/{mealRetry,mealDummy,opsAlert,opsPush}.ts
 * 画面: src/lib/mealAnalysisState.ts（画面の表示は customerMealsMulti.test.tsx・clientMealCard.test.tsx）
 *
 * 🔴 壊しやすいもの:
 *   1. 仮の数字の説明文（5言語）が、アプリ・サーバー・DB でずれる（見分けられない行が残る）
 *   2. お客様のアプリが失敗の印を付けられる（回数の上限を通らずにサーバーへ分析させられる）
 *   3. やり直しの入口（x-cron-secret）が、予約されていない食事も分析する
 *   4. 残高切れ・混雑をやり直しの回数に数える（止まっている間に使い切って、AI が戻っても直らない）
 *   5. 失敗の返し方のどれかで印を付け忘れる（その食事はやり直されない）
 *   6. 残高切れを知らせない／何度も知らせる
 */
import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import {
  MEAL_ANALYSIS_STALE_MS, MEAL_DUMMY_FEEDBACKS as APP_DUMMY, countsTowardMealTotals, isMealDummyFeedback, mealAnalysisState,
} from "@/lib/mealAnalysisState";
import { MEAL_DUMMY_FEEDBACKS as SERVER_DUMMY, isMealDummyFeedback as serverIsDummy } from "../../supabase/functions/_shared/mealDummy";
import {
  ANALYSIS_CLEARED, RETRY_CLAIM_WINDOW_MS, analysisErrorCode, countsAsRetryFailure, isClaimedRetry, isCronRequest,
  retryMealTypeHint,
} from "../../supabase/functions/_shared/mealRetry";
import {
  AI_CREDIT_PUSH, reportAiCreditOutage, reportAiRecovered, type OpsAlertDb, type OpsPushSender,
} from "../../supabase/functions/_shared/opsAlert";
import { MEAL_TYPE_OPTIONS } from "@/lib/mealEntry";

const read = (path: string) => readFileSync(path, "utf8");
/** コメントを落とす（コメントの中の語に引っかからないように） */
const code = (path: string) =>
  read(path).replace(/\/\*[\s\S]*?\*\//g, "").split("\n").map((l) => l.replace(/^\s*\/\/.*$/, "")).join("\n");
const stripSql = (src: string) => src.split("\n").map((l) => l.replace(/--.*$/, "")).join("\n");

const MIGRATION = "supabase/migrations/20261204010000_meal_analysis_retry.sql";
const sql = stripSql(read(MIGRATION));
const LOCALES = ["ja", "en", "ko", "zh-CN", "zh-TW"];

/** SQL の関数の本体（$function$ … $function$） */
const fnBody = (name: string): string => {
  const at = sql.indexOf(`FUNCTION public.${name}(`);
  expect(at, name).toBeGreaterThan(-1);
  const start = sql.indexOf("$function$", at);
  const end = sql.indexOf("$function$", start + 10);
  return sql.slice(at, end + 10);
};

describe("🔴 仮の数字の説明文（5言語）は、アプリ・サーバー・DB で同じ", () => {
  const fromLocales = LOCALES.map((l) => JSON.parse(read(`src/locales/${l}.json`)).meals.dummyFeedback as string);

  it("アプリの一覧・サーバーの一覧が、5言語の meals.dummyFeedback と同じ", () => {
    expect([...APP_DUMMY].sort()).toEqual([...fromLocales].sort());
    expect([...SERVER_DUMMY].sort()).toEqual([...fromLocales].sort());
  });

  it("DB の is_meal_dummy_feedback も同じ5つを見分ける（' は '' で書く）", () => {
    const body = fnBody("is_meal_dummy_feedback");
    for (const text of fromLocales) expect(body, text).toContain(`'${text.replace(/'/g, "''")}'`);
    expect(body.match(/^\s*'.*',?$/gm)).toHaveLength(5);
  });

  it("見分け方: 説明文が完全に同じときだけ", () => {
    for (const f of [isMealDummyFeedback, serverIsDummy]) {
      expect(f(fromLocales[0])).toBe(true);
      expect(f(`${fromLocales[0]} `)).toBe(false);
      expect(f("野菜を足しましょう")).toBe(false);
      expect(f(null)).toBe(false);
      expect(f(undefined)).toBe(false);
    }
  });
});

describe("画面での分析の状態（src/lib/mealAnalysisState.ts）", () => {
  const dummy = APP_DUMMY[0];

  it("分析済み → ok。古いアプリの仮の数字 → failed。印がある → failed。どちらでもない → analyzing", () => {
    expect(mealAnalysisState({ analyzed: true, feedback: "野菜を足しましょう" })).toBe("ok");
    expect(mealAnalysisState({ analyzed: true, feedback: null })).toBe("ok");
    expect(mealAnalysisState({ analyzed: true, feedback: dummy })).toBe("failed");
    expect(mealAnalysisState({ analyzed: false, feedback: null, analysis_failed_at: "2026-12-04T00:00:00Z" })).toBe("failed");
    expect(mealAnalysisState({ analyzed: false, feedback: null, analysis_failed_at: null })).toBe("analyzing");
    expect(mealAnalysisState({ analyzed: false, feedback: null })).toBe("analyzing");
  });

  it("記録から10分たっても結果も印も無い → failed（分析がサーバーに届かなかった。ずっと「分析中」にしない）", () => {
    const now = Date.parse("2026-12-04T05:00:00Z");
    const ago = (ms: number) => new Date(now - ms).toISOString();
    expect(mealAnalysisState({ analyzed: false, created_at: ago(MEAL_ANALYSIS_STALE_MS + 1) }, now)).toBe("failed");
    expect(mealAnalysisState({ analyzed: false, created_at: ago(MEAL_ANALYSIS_STALE_MS - 1) }, now)).toBe("analyzing");
    expect(mealAnalysisState({ analyzed: false, created_at: ago(-60_000) }, now)).toBe("analyzing");
    expect(mealAnalysisState({ analyzed: false, created_at: "not a date" }, now)).toBe("analyzing");
    expect(mealAnalysisState({ analyzed: false, created_at: null }, now)).toBe("analyzing");
    // 分析済み（本物）は古くても ok
    expect(mealAnalysisState({ analyzed: true, feedback: "fb", created_at: ago(30 * 86_400_000) }, now)).toBe("ok");
  });

  it("🔴 合計・月のまとめに入れるのは ok だけ（仮の数字 500kcal を入れない）", () => {
    expect(countsTowardMealTotals({ analyzed: true, feedback: "fb" })).toBe(true);
    expect(countsTowardMealTotals({ analyzed: true, feedback: dummy })).toBe(false);
    expect(countsTowardMealTotals({ analyzed: false, analysis_failed_at: "x" })).toBe(false);
    expect(countsTowardMealTotals({ analyzed: false })).toBe(false);
    // 🔴 filter にそのまま渡しても（2つ目に番号が来ても）同じ
    expect([{ analyzed: true, feedback: "fb" }, { analyzed: true, feedback: dummy }].filter(countsTowardMealTotals)).toHaveLength(1);
  });

  it("月のまとめ（CustomerMonthlyReport）も同じ決まりで平均を出す", () => {
    const src = code("src/components/customer/CustomerMonthlyReport.tsx");
    expect(src).toContain("const analyzedMeals = meals.filter((m) => countsTowardMealTotals(m));");
    expect(src).not.toContain("meals.filter(m => m.analyzed)");
  });

  it("🔴 アプリは仮の数字を書かない（500kcal・dummyFeedback を書く処理が無い）", () => {
    const src = code("src/components/customer/CustomerMeals.tsx");
    expect(src).not.toMatch(/calories:\s*500/);
    expect(src).not.toContain('t("meals.dummyFeedback")');
    expect(src).not.toContain("dummyAnalysis");
  });
});

describe("やり直しの決まり（_shared/mealRetry.ts）", () => {
  const req = (secret?: string) =>
    ({ headers: { get: (k: string) => (k === "x-cron-secret" ? secret ?? null : null) } }) as unknown as Request;

  it("cron の呼び出し: x-cron-secret が CRON_SECRET と同じときだけ。秘密が設定されていなければ常に違う", () => {
    expect(isCronRequest(req("s3cret-value"), "s3cret-value")).toBe(true);
    expect(isCronRequest(req("s3cret-valuX"), "s3cret-value")).toBe(false);
    expect(isCronRequest(req("s3cret"), "s3cret-value")).toBe(false);
    expect(isCronRequest(req(undefined), "s3cret-value")).toBe(false);
    expect(isCronRequest(req(""), "")).toBe(false);
    expect(isCronRequest(req("x"), undefined)).toBe(false);
    expect(isCronRequest(req("x"), null)).toBe(false);
  });

  it("🔴 やり直すのは、cron がいま予約した食事だけ（失敗の印があり、予約から5分以内）", () => {
    const now = Date.parse("2026-12-04T05:00:00Z");
    const at = (ms: number) => new Date(now - ms).toISOString();
    const failed = "2026-12-04T00:00:00Z";
    expect(isClaimedRetry({ analysis_failed_at: failed, analysis_retry_at: at(5_000) }, now)).toBe(true);
    expect(isClaimedRetry({ analysis_failed_at: failed, analysis_retry_at: at(RETRY_CLAIM_WINDOW_MS - 1) }, now)).toBe(true);
    expect(isClaimedRetry({ analysis_failed_at: failed, analysis_retry_at: at(RETRY_CLAIM_WINDOW_MS) }, now)).toBe(false);
    // 時計のずれ（DB が少し進んでいる）は1分まで
    expect(isClaimedRetry({ analysis_failed_at: failed, analysis_retry_at: at(-30_000) }, now)).toBe(true);
    expect(isClaimedRetry({ analysis_failed_at: failed, analysis_retry_at: at(-120_000) }, now)).toBe(false);
    // 予約が無い・失敗の印が無い（お客様がやり直して直った）・壊れた値
    expect(isClaimedRetry({ analysis_failed_at: failed, analysis_retry_at: null }, now)).toBe(false);
    expect(isClaimedRetry({ analysis_failed_at: null, analysis_retry_at: at(5_000) }, now)).toBe(false);
    expect(isClaimedRetry({ analysis_failed_at: failed, analysis_retry_at: "not a date" }, now)).toBe(false);
    expect(isClaimedRetry({}, now)).toBe(false);
  });

  it("🔴 残高切れ（402）・混雑（429）はやり直しの回数に数えない。それ以外は数える", () => {
    expect(analysisErrorCode(402)).toBe("ai_credit");
    expect(analysisErrorCode(429)).toBe("ai_busy");
    expect(analysisErrorCode(500)).toBe("error");
    expect(analysisErrorCode(undefined)).toBe("error");
    expect(countsAsRetryFailure("ai_credit")).toBe(false);
    expect(countsAsRetryFailure("ai_busy")).toBe(false);
    for (const c of ["error", "ai_failed", "invalid"]) expect(countsAsRetryFailure(c)).toBe(true);
  });

  it("やり直しの食事の種類の手がかりは、お客様が選べる種類だけ（既定の「食事」は使わない）", () => {
    for (const t of MEAL_TYPE_OPTIONS) expect(retryMealTypeHint(t)).toBe(t);
    expect(retryMealTypeHint("食事")).toBe("");
    expect(retryMealTypeHint(null)).toBe("");
    expect(retryMealTypeHint("昼食です")).toBe("");
  });

  it("成功したら消す印は、DB の4列と同じ", () => {
    expect(Object.keys(ANALYSIS_CLEARED).sort()).toEqual(
      ["analysis_error", "analysis_failed_at", "analysis_retries", "analysis_retry_at"],
    );
    for (const col of Object.keys(ANALYSIS_CLEARED)) {
      expect(sql).toMatch(new RegExp(`ALTER TABLE public\\.meals ADD COLUMN IF NOT EXISTS ${col}\\b`));
    }
  });
});

describe("DB（20261204010000_meal_analysis_retry.sql）", () => {
  it("リポジトリは public: 誰の ID も書かない（運営の宛先は本番で入れる）", () => {
    expect(read(MIGRATION)).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
    expect(sql).not.toMatch(/INSERT INTO public\.ops_alert_recipients/);
  });

  it("🔴 失敗の印はアプリから書かせない（INSERT は空・UPDATE は前のまま）。サーバー・DB の管理は通す", () => {
    const body = fnBody("meals_guard_analysis");
    expect(body).toContain("IF current_user NOT IN ('authenticated', 'anon') THEN\n    RETURN NEW;");
    const insert = body.slice(body.indexOf("IF TG_OP = 'INSERT' THEN"), body.indexOf("RETURN NEW;", body.indexOf("IF TG_OP = 'INSERT' THEN")));
    for (const line of [
      "NEW.analysis_failed_at := NULL;", "NEW.analysis_error := NULL;", "NEW.analysis_retries := 0;", "NEW.analysis_retry_at := NULL;",
    ]) expect(insert).toContain(line);
    for (const col of ["analysis_failed_at", "analysis_error", "analysis_retries", "analysis_retry_at"]) {
      expect(body).toContain(`NEW.${col} := OLD.${col};`);
    }
    expect(sql).toMatch(/CREATE TRIGGER meals_guard_analysis\s+BEFORE INSERT OR UPDATE ON public\.meals\s+FOR EACH ROW EXECUTE FUNCTION public\.meals_guard_analysis\(\);/);
  });

  it("🔴 古いアプリの仮の数字: サーバーが分析済み・失敗を記録済みなら捨てる。それ以外は今まで通り", () => {
    const body = fnBody("meals_guard_analysis");
    const dummy = body.slice(body.indexOf("IF public.is_meal_dummy_feedback(NEW.feedback) AND NOT public.is_meal_dummy_feedback(OLD.feedback) THEN"));
    expect(dummy.length).toBeLessThan(body.length);
    const analyzed = dummy.slice(dummy.indexOf("IF OLD.analyzed THEN"), dummy.indexOf("ELSIF OLD.analysis_failed_at IS NOT NULL THEN"));
    const marked = dummy.slice(dummy.indexOf("ELSIF OLD.analysis_failed_at IS NOT NULL THEN"), dummy.indexOf("END IF;"));
    const results = ["calories", "protein", "fat", "carbs", "fiber", "feedback", "dishes", "analyzed"];
    for (const col of results) {
      expect(analyzed, col).toContain(`NEW.${col} := OLD.${col};`);
      expect(marked, col).toContain(`NEW.${col} := OLD.${col};`);
    }
    // サーバーが分析済み: 種類も分析の結果を残す。失敗を記録済み: お客様が選んだ種類は受け取る
    expect(analyzed).toContain("NEW.meal_type := OLD.meal_type;");
    expect(marked).not.toContain("NEW.meal_type");
    // それ以外（ELSE）は書かない＝今まで通り
    expect(dummy.slice(0, dummy.indexOf("END IF;"))).not.toMatch(/\bELSE\b(?!IF)/);
  });

  it("失敗の印を付ける関数: 分析済みの本物の記録には付けない。やり直しの失敗だけ数える", () => {
    const body = fnBody("mark_meal_analysis_failed");
    expect(body).toContain("analysis_failed_at = coalesce(analysis_failed_at, now())");
    expect(body).toContain("analysis_retries = analysis_retries + CASE WHEN _count_retry THEN 1 ELSE 0 END");
    expect(body).toContain("AND (NOT analyzed OR public.is_meal_dummy_feedback(feedback))");
  });

  it("やり直す食事の選び方: 14日以内・失敗2回未満・9分あける・持ち主あり・直しようのない失敗は除く・同時に選ばない・最大10件", () => {
    const body = fnBody("claim_meal_analysis_retries");
    for (const s of [
      "x.analysis_error IS DISTINCT FROM 'invalid'",
      "x.analysis_failed_at IS NOT NULL",
      "x.analysis_failed_at > now() - interval '14 days'",
      "x.analysis_retries < 2",
      "x.user_id IS NOT NULL",
      "(x.analysis_retry_at IS NULL OR x.analysis_retry_at < now() - interval '9 minutes')",
      // 🔴 まだやり直していない食事 → やり直しが古い順（止まっている間、同じ4件ばかり選ばない）
      "ORDER BY x.analysis_retry_at NULLS FIRST, x.analysis_failed_at, x.id",
      "LIMIT least(greatest(coalesce(_limit, 4), 1), 10)",
      "FOR UPDATE SKIP LOCKED",
      "SET analysis_retry_at = now()",
    ]) expect(body, s).toContain(s);
  });

  it("止まったままの分析（予約から10分たっても結果も印も無い）にも印を付けてから選ぶ", () => {
    const body = fnBody("claim_meal_analysis_retries");
    const stalled = body.indexOf("analysis_error = 'stalled'");
    expect(stalled).toBeGreaterThan(-1);
    expect(stalled).toBeLessThan(body.indexOf("RETURN QUERY"));
    expect(body).toContain("u.created_at < now() - interval '10 minutes'");
    expect(body).toContain("u.created_at >= now() - interval '10 minutes'");
    expect(body).toContain("(NOT m.analyzed OR public.is_meal_dummy_feedback(m.feedback))");
  });

  it("🔴 サーバー専用の関数は service_role だけが呼べる（お客様・未ログインは呼べない）", () => {
    for (const [name, args] of [
      ["mark_meal_analysis_failed", "uuid, text, boolean"],
      ["claim_meal_analysis_retries", "integer"],
      ["note_ops_outage", "text"],
      ["resolve_ops_outage", "text"],
    ]) {
      const body = fnBody(name);
      expect(body, name).toContain("SECURITY DEFINER");
      expect(body, name).toContain("SET search_path TO 'public'");
      expect(sql, name).toContain(`REVOKE ALL ON FUNCTION public.${name}(${args}) FROM PUBLIC, anon, authenticated;`);
      expect(sql, name).toContain(`GRANT EXECUTE ON FUNCTION public.${name}(${args}) TO service_role;`);
    }
  });

  it("運用の知らせの表は service_role だけ（RLS 有効・ポリシー無し・anon/authenticated の権限を外す）", () => {
    for (const table of ["ops_alert_recipients", "ops_alert_state"]) {
      expect(sql).toContain(`ALTER TABLE public.${table} ENABLE ROW LEVEL SECURITY;`);
      expect(sql).toContain(`REVOKE ALL ON public.${table} FROM anon;`);
      expect(sql).toContain(`REVOKE ALL ON public.${table} FROM authenticated;`);
      expect(sql).not.toMatch(new RegExp(`CREATE POLICY[^;]*ON public\\.${table}`));
    }
  });

  it("知らせは始まったとき（alert）・6時間ごと（remind）だけ。同時に何本来ても1本（FOR UPDATE）", () => {
    const body = fnBody("note_ops_outage");
    expect(body).toContain("FOR UPDATE");
    expect(body).toContain("RETURN 'alert';");
    expect(body).toContain("v.last_alerted_at < now() - interval '6 hours'");
    expect(body).toContain("RETURN 'remind';");
    expect(body).toContain("RETURN 'quiet';");
    expect(fnBody("resolve_ops_outage")).toContain("WHERE kind = _kind AND active");
  });

  it("今ある仮の数字の行に印を付ける（やり直しで分析し直される）", () => {
    expect(sql).toMatch(/UPDATE public\.meals\s+SET analysis_failed_at = now\(\),\s+analysis_error = 'app_fallback'\s+WHERE public\.is_meal_dummy_feedback\(feedback\)\s+AND analysis_failed_at IS NULL;/);
  });

  it("🔴 cron は JWT なしで analyze-meal を呼ぶので、関数は verify_jwt = false（認証は関数の中）", () => {
    const toml = read("supabase/config.toml");
    expect(toml).toMatch(/\[functions\.analyze-meal\]\n\s+verify_jwt = false/);
  });

  it("10分ごとの cron: 予約した食事ごとに analyze-meal を x-cron-secret で呼ぶ（project ref を焼き込まない）", () => {
    const job = sql.slice(sql.indexOf("'retry-meal-analysis',"));
    expect(job).toContain("'*/10 * * * *'");
    expect(job).toContain("WHERE name = 'project_functions_url' LIMIT 1) || '/analyze-meal'");
    expect(job).toContain("'x-cron-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'cron_secret' LIMIT 1)");
    expect(job).toContain("body := jsonb_build_object('mealId', c.meal_id)");
    expect(job).toContain("FROM public.claim_meal_analysis_retries(4) AS c");
    expect(job).not.toMatch(/https:\/\/[a-z0-9]+\.supabase\.co/);
  });
});

describe("analyze-meal（やり直しの入口・失敗の印・知らせ）", () => {
  const src = code("supabase/functions/analyze-meal/index.ts");
  const at = (s: string) => {
    const i = src.indexOf(s);
    expect(i, s).toBeGreaterThan(-1);
    return i;
  };

  it("やり直しは cron の秘密で見分け、cron がいま予約した食事だけ・持ち主として分析する", () => {
    expect(src).toContain('const retry = isCronRequest(req, Deno.env.get("CRON_SECRET"));');
    expect(at("if (retry && !isClaimedRetry(mealRow, Date.now())) {")).toBeLessThan(at("const photoRefs = mealPhotoRefs(mealRow);"));
    expect(src).toContain("const userId: string | null = retry ? mealRow.user_id : callerId;");
    // お客様のアプリからは今まで通り JWT（やり直しでないときだけ）
    expect(at("if (!retry) {\n      const anonKey")).toBeLessThan(at("await authClient.auth.getUser()"));
  });

  it("やり直しはお客様の回数の上限に数えない（予約はアプリからの呼び出しだけ）", () => {
    const reserve = at('supabase.rpc("reserve_meal_ai_call", {');
    const guard = src.lastIndexOf("if (!retry) {", reserve);
    expect(guard).toBeGreaterThan(-1);
    // ガードと予約の間で、ガードのブロックが閉じていない（予約がガードの中にある）
    expect(src.slice(guard, reserve)).not.toMatch(/\n    \}/);
  });

  it("やり直しではリクエストの量の補足・種類を使わず、行の種類を手がかりにする（質問は残さない）", () => {
    expect(src).toContain('const note = retry ? "" : cleanMealText(quantityNote, MAX_QUANTITY_NOTE);');
    expect(src).toContain("const typeHint = cleanMealText(retry ? retryMealTypeHint(mealRow.meal_type) : mealTypeHint, 10);");
    expect(src).toContain("const ask = askQuestions === true ? questionsMessage(questions) : null;");
  });

  it("🔴 失敗の印は回数の予約の後に用意し、AI を呼ぶ段のすべての失敗で付ける", () => {
    const ready = at("markFailed = async (code: string) => {");
    expect(at('supabase.rpc("reserve_meal_ai_call", {')).toBeLessThan(ready);
    expect(ready).toBeLessThan(at("const photoRefs = mealPhotoRefs(mealRow);"));
    expect(src).toContain('_meal_id: mealId, _error: code, _count_retry: retry && countsAsRetryFailure(code),');
    // 失敗の返し方（400・500）の直前に印
    for (const [marker, code] of [
      ['if (photoRefs === null) {', '"invalid"'],
      ["if (!isSafeOwnStoragePath(imagePath, userId)) {", '"invalid"'],
      ["if (resolvedImageUrls.length === 0 && !description) {", '"invalid"'],
      ["if (!stage1Result) {", '"ai_failed"'],
      ["if (!analysis) {", '"ai_failed"'],
    ] as const) {
      const block = src.slice(at(marker), src.indexOf("return new Response", at(marker)));
      expect(block, marker).toContain(`await markFailed(${code});`);
    }
    // 投げられた失敗（署名・AI の 402/429/5xx・DB）は catch で
    const handler = src.slice(at("} catch (e: unknown) {"));
    expect(handler).toContain("if (markFailed) await markFailed(analysisErrorCode(err.status));");
  });

  it("成功したら印を消す（何も食べていない記録も）", () => {
    expect(src.match(/\.\.\.ANALYSIS_CLEARED,/g)).toHaveLength(2);
  });

  it("🔴 残高切れ（402）は運営に知らせる。通ったら「戻りました」（止まっていたときだけ）", () => {
    const handler = src.slice(at("} catch (e: unknown) {"));
    const credit = handler.slice(handler.indexOf("if (err.status === 402) {"));
    expect(credit).toContain("if (opsDb) await reportAiCreditOutage(opsDb, sendOpsPush);");
    expect(src.match(/await reportAiRecovered\(ops, sendOpsPush\);/g)).toHaveLength(2);
  });
});

describe("meal-chat（仮の数字の行とは話さない・残高切れを知らせる）", () => {
  const src = code("supabase/functions/meal-chat/index.ts");

  it("古いアプリの仮の数字の行は「分析が終わっていない」扱い", () => {
    expect(src).toContain("if (!meal.analyzed || isMealDummyFeedback(meal.feedback)) {");
  });

  it("402 は運営に知らせる・通ったら「戻りました」・版の印を新しく", () => {
    expect(src).toContain("if (opsDb) await reportAiCreditOutage(opsDb, sendOpsPush);");
    expect(src).toContain("await reportAiRecovered(ops, sendOpsPush);");
    expect(src).toContain('const BUILD = "2026-12-04-meal-chat";');
  });
});

describe("🔴 運用の知らせ（_shared/opsAlert.ts）", () => {
  const db = (opts: { state?: unknown; since?: unknown; rpcError?: string; recipients?: unknown[]; recipientsError?: string }) => {
    const calls: { fn: string; args: Record<string, unknown> }[] = [];
    const fake: OpsAlertDb = {
      rpc: (fn, args) => {
        calls.push({ fn, args });
        if (opts.rpcError) return Promise.resolve({ data: null, error: { message: opts.rpcError } });
        return Promise.resolve({ data: fn === "note_ops_outage" ? opts.state ?? null : opts.since ?? null, error: null });
      },
      from: (table) => {
        expect(table).toBe("ops_alert_recipients");
        return {
          select: (cols) => {
            expect(cols).toBe("user_id");
            return Promise.resolve(opts.recipientsError
              ? { data: null, error: { message: opts.recipientsError } }
              : { data: opts.recipients ?? [], error: null });
          },
        };
      },
    };
    return { fake, calls };
  };
  const sender = () => vi.fn<OpsPushSender>(() => Promise.resolve(null));

  it("始まったとき: 宛先全員に「止まっています」", async () => {
    const { fake, calls } = db({ state: "alert", recipients: [{ user_id: "u1" }, { user_id: "u2" }] });
    const send = sender();
    await reportAiCreditOutage(fake, send);
    expect(calls).toEqual([{ fn: "note_ops_outage", args: { _kind: "ai_credit" } }]);
    expect(send).toHaveBeenCalledWith(["u1", "u2"], { ...AI_CREDIT_PUSH.alert, tag: "ops-ai_credit" });
  });

  it("6時間たってもまだ: 「まだ止まっています」。それ以外（quiet）は送らない", async () => {
    const remind = db({ state: "remind", recipients: [{ user_id: "u1" }] });
    const send = sender();
    await reportAiCreditOutage(remind.fake, send);
    expect(send).toHaveBeenCalledWith(["u1"], { ...AI_CREDIT_PUSH.remind, tag: "ops-ai_credit" });

    const quiet = db({ state: "quiet", recipients: [{ user_id: "u1" }] });
    const send2 = sender();
    await reportAiCreditOutage(quiet.fake, send2);
    expect(send2).not.toHaveBeenCalled();
  });

  it("戻ったとき: 止まっていた（始まった時刻が返る）ときだけ「戻りました」", async () => {
    const was = db({ since: "2026-12-03T21:37:00Z", recipients: [{ user_id: "u1" }] });
    const send = sender();
    await reportAiRecovered(was.fake, send);
    expect(was.calls).toEqual([{ fn: "resolve_ops_outage", args: { _kind: "ai_credit" } }]);
    expect(send).toHaveBeenCalledWith(["u1"], { ...AI_CREDIT_PUSH.recovered, tag: "ops-ai_credit" });

    const notWas = db({ since: null, recipients: [{ user_id: "u1" }] });
    const send2 = sender();
    await reportAiRecovered(notWas.fake, send2);
    expect(send2).not.toHaveBeenCalled();
  });

  it("宛先が無い・読めない・DB の関数が失敗しても、投げない（分析・会話を止めない）", async () => {
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    const send = sender();
    await expect(reportAiCreditOutage(db({ state: "alert", recipients: [] }).fake, send)).resolves.toBeUndefined();
    await expect(reportAiCreditOutage(db({ state: "alert", recipientsError: "boom" }).fake, send)).resolves.toBeUndefined();
    await expect(reportAiCreditOutage(db({ rpcError: "boom" }).fake, send)).resolves.toBeUndefined();
    await expect(reportAiRecovered(db({ rpcError: "boom" }).fake, send)).resolves.toBeUndefined();
    const throwing: OpsAlertDb = { rpc: () => { throw new Error("network"); }, from: () => { throw new Error("network"); } };
    await expect(reportAiCreditOutage(throwing, send)).resolves.toBeUndefined();
    await expect(reportAiRecovered(throwing, send)).resolves.toBeUndefined();
    const failing = vi.fn<OpsPushSender>(() => Promise.resolve("http_500"));
    await expect(reportAiCreditOutage(db({ state: "alert", recipients: [{ user_id: "u1" }] }).fake, failing)).resolves.toBeUndefined();
    expect(send).not.toHaveBeenCalled();
    errorLog.mockRestore();
  });

  it("知らせの文はスマホの通知に収まる長さ（send-push-notification の上限: 題 120・本文 500）", () => {
    for (const p of Object.values(AI_CREDIT_PUSH)) {
      expect(p.title.length).toBeLessThanOrEqual(120);
      expect(p.body.length).toBeLessThanOrEqual(500);
    }
  });

  it("opsAlert.ts は import なし（Deno を使う部品は opsPush.ts だけ）", () => {
    expect(read("supabase/functions/_shared/opsAlert.ts")).not.toMatch(/^import /m);
    expect(read("supabase/functions/_shared/opsPush.ts")).toContain('invokeAsService(\n    "send-push-notification",');
  });
});
