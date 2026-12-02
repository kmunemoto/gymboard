/**
 * 食事: 写真を何枚かまとめて・文章でも記録・AI と会話（2026-12-02）の DB。
 * `supabase/migrations/20261202010000_meal_photos_text_chat.sql`
 *
 * 🔴 壊しやすいもの:
 *   1. お客様が「AI の発言」を作れる（meal_ai_messages に authenticated の INSERT/UPDATE/DELETE を渡す）
 *   2. 別のジムから会話が読める（RESTRICTIVE のテナント絞りを外す）
 *   3. 食事を消しても会話が残る（meal_id の ON DELETE CASCADE を外す）
 *   4. ジムを閉じても会話が残る（delete_my_gym の消し込み漏れ）
 *   5. 写真の上限（10枚）・文章の上限（1000文字）が DB とアプリと Edge Function で食い違う
 *   6. 古いアプリが読む image_url を NULL にできるようにする（古いアプリの一覧が落ちる）
 *   7. AI の回数を成功した会話で数える・同時に送るとすり抜ける・食事を消すと数が戻る（予約の仕組み）
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { MAX_MEAL_DESCRIPTION, MAX_MEAL_PHOTOS } from "@/lib/mealEntry";
import {
  MAX_MEAL_DESCRIPTION as SERVER_MAX_DESCRIPTION,
  MAX_MEAL_PHOTOS as SERVER_MAX_PHOTOS,
} from "../../supabase/functions/_shared/mealInput";

const MIGRATION = "20261202010000_meal_photos_text_chat.sql";
const stripSql = (src: string) => src.split("\n").map((l) => l.replace(/--.*$/, "")).join("\n");
const SQL = stripSql(readFileSync(`supabase/migrations/${MIGRATION}`, "utf8"));
const later = () =>
  readdirSync("supabase/migrations").filter((f) => f.endsWith(".sql") && f > MIGRATION).sort()
    .map((f) => ({ f, sql: stripSql(readFileSync(`supabase/migrations/${f}`, "utf8")) }));

describe("meals: 写真の一覧と、お客様が書いた内容", () => {
  it("image_urls（text[]）と description（text）を足す", () => {
    expect(SQL).toMatch(/ALTER TABLE public\.meals ADD COLUMN IF NOT EXISTS image_urls text\[\];/);
    expect(SQL).toMatch(/ALTER TABLE public\.meals ADD COLUMN IF NOT EXISTS description text;/);
  });

  it("上限は DB・アプリ・Edge Function で同じ（写真10枚・文章1000文字）", () => {
    expect(SQL).toMatch(/CHECK \(image_urls IS NULL OR cardinality\(image_urls\) <= 10\)/);
    expect(SQL).toMatch(/CHECK \(description IS NULL OR char_length\(description\) <= 1000\)/);
    expect(MAX_MEAL_PHOTOS).toBe(10);
    expect(SERVER_MAX_PHOTOS).toBe(MAX_MEAL_PHOTOS);
    expect(MAX_MEAL_DESCRIPTION).toBe(1000);
    expect(SERVER_MAX_DESCRIPTION).toBe(MAX_MEAL_DESCRIPTION);
  });

  it("🔴 image_url の NOT NULL は外さない（古いアプリが image_url.startsWith で落ちる。文章だけの記録は ''）", () => {
    for (const { f, sql } of [{ f: MIGRATION, sql: SQL }, ...later()]) {
      expect(sql, f).not.toMatch(/ALTER COLUMN image_url DROP NOT NULL/i);
    }
  });
});

describe("meal_ai_messages: 食事ごとの AI との会話", () => {
  it("食事を消すと会話も消える（meal_id ON DELETE CASCADE）。ジムの id は必須", () => {
    expect(SQL).toMatch(/meal_id\s+uuid NOT NULL REFERENCES public\.meals\(id\) ON DELETE CASCADE/);
    expect(SQL).toMatch(/user_id\s+uuid NOT NULL REFERENCES auth\.users\(id\) ON DELETE CASCADE/);
    expect(SQL).toMatch(/tenant_id\s+uuid NOT NULL REFERENCES public\.tenants\(id\)/);
    expect(SQL).toMatch(/role\s+text NOT NULL CHECK \(role IN \('user', 'assistant'\)\)/);
    expect(SQL).toMatch(/CHECK \(char_length\(content\) BETWEEN 1 AND 2000\)/);
    // AI が記録を直したときの、直す前の記録
    expect(SQL).toMatch(/before_update jsonb,/);
  });

  it("RLS を有効にし、別のジムからは RESTRICTIVE で塞ぐ", () => {
    expect(SQL).toMatch(/ALTER TABLE public\.meal_ai_messages ENABLE ROW LEVEL SECURITY;/);
    expect(SQL).toMatch(
      /CREATE POLICY tenant_isolation ON public\.meal_ai_messages AS RESTRICTIVE\s+FOR ALL TO authenticated\s+USING \(tenant_id IS NOT NULL AND tenant_id = public\.get_my_tenant_id\(\)\)/,
    );
  });

  it("読めるのは本人と、そのジムのオーナー・トレーナー（食事の記録と同じ）", () => {
    expect(SQL).toMatch(/FOR SELECT TO authenticated\s+USING \(auth\.uid\(\) = user_id\);/);
    expect(SQL).toMatch(
      /FOR SELECT TO authenticated\s+USING \(public\.has_tenant_role\(tenant_id, auth\.uid\(\), ARRAY\['owner', 'trainer'\]\)\);/,
    );
  });

  it("🔴 お客様は会話を書けない（AI の発言を作らせない）: 書き込みのポリシーも権限も渡さない", () => {
    const policies = [...SQL.matchAll(/CREATE POLICY \w+ ON public\.meal_ai_messages([\s\S]*?);/g)].map((m) => m[1]);
    expect(policies.length).toBe(3);
    for (const p of policies) {
      expect(p).not.toMatch(/FOR (INSERT|UPDATE|DELETE)/);
    }
    // FOR ALL は RESTRICTIVE（絞るだけ）の1つだけ
    expect(policies.filter((p) => /FOR ALL/.test(p)).every((p) => /AS RESTRICTIVE/.test(p))).toBe(true);
    expect(SQL).toMatch(/REVOKE ALL ON public\.meal_ai_messages FROM anon;/);
    expect(SQL).toMatch(/REVOKE ALL ON public\.meal_ai_messages FROM authenticated;/);
    expect(SQL).toMatch(/GRANT SELECT ON public\.meal_ai_messages TO authenticated;/);
    expect(SQL).not.toMatch(/GRANT (INSERT|UPDATE|DELETE|ALL)[^;]*ON public\.meal_ai_messages TO authenticated/);
  });

  it("🔴 後のマイグレーションが、お客様に会話の書き込みを渡していない", () => {
    for (const { f, sql } of later()) {
      expect(sql, f).not.toMatch(/ON public\.meal_ai_messages[\s\S]{0,80}FOR (INSERT|UPDATE|DELETE|ALL)(?![\s\S]{0,40}RESTRICTIVE)/);
      expect(sql, f).not.toMatch(/GRANT (INSERT|UPDATE|DELETE|ALL)[^;]*ON public\.meal_ai_messages TO (authenticated|anon)/);
    }
  });
});

describe("🔴 AI を呼ぶ回数の予約（meal_ai_usage / reserve_meal_ai_call）", () => {
  const fn = SQL.slice(
    SQL.indexOf("CREATE OR REPLACE FUNCTION public.reserve_meal_ai_call"),
    SQL.indexOf("$function$;", SQL.indexOf("CREATE OR REPLACE FUNCTION public.reserve_meal_ai_call")),
  );

  it("表は service_role 専用（RLS 有効・ポリシー無し・anon/authenticated から REVOKE）", () => {
    expect(SQL).toMatch(/ALTER TABLE public\.meal_ai_usage ENABLE ROW LEVEL SECURITY;/);
    expect(SQL).toMatch(/REVOKE ALL ON public\.meal_ai_usage FROM anon;/);
    expect(SQL).toMatch(/REVOKE ALL ON public\.meal_ai_usage FROM authenticated;/);
    expect(SQL).not.toMatch(/CREATE POLICY[^;]*ON public\.meal_ai_usage/);
  });

  it("🔴 食事への外部キーにしない（食事を消しても数が戻らない）", () => {
    const table = SQL.slice(SQL.indexOf("CREATE TABLE IF NOT EXISTS public.meal_ai_usage"), SQL.indexOf("CREATE INDEX IF NOT EXISTS meal_ai_usage_user_idx"));
    expect(table).toMatch(/meal_id\s+uuid NOT NULL,/);
    expect(table).not.toMatch(/REFERENCES public\.meals/);
  });

  it("🔴 同じお客様の予約は1本ずつ（advisory lock）。数えてから記録する", () => {
    expect(fn).toContain("PERFORM pg_advisory_xact_lock(hashtextextended('meal_ai:' || _user_id::text, 0));");
    const lock = fn.indexOf("pg_advisory_xact_lock");
    expect(lock).toBeLessThan(fn.indexOf("SELECT count(*) INTO v_n"));
    expect(fn.indexOf("RETURN 'limit_meal';")).toBeLessThan(fn.indexOf("INSERT INTO public.meal_ai_usage"));
    expect(fn.indexOf("RETURN 'limit_day';")).toBeLessThan(fn.indexOf("INSERT INTO public.meal_ai_usage"));
  });

  it("呼べるのはサーバー（service_role）だけ", () => {
    expect(fn).toMatch(/SECURITY DEFINER\s+SET search_path TO 'public'/);
    expect(SQL).toContain("REVOKE ALL ON FUNCTION public.reserve_meal_ai_call(uuid, uuid, text) FROM PUBLIC, anon, authenticated;");
    expect(SQL).toContain("GRANT EXECUTE ON FUNCTION public.reserve_meal_ai_call(uuid, uuid, text) TO service_role;");
    expect(SQL).not.toMatch(/GRANT EXECUTE ON FUNCTION public\.reserve_meal_ai_call[^;]*TO[^;]*authenticated/);
  });

  it("上限: 会話 20回/食事・40回/24時間、分析 3回/食事・30回/24時間", () => {
    expect(fn).toContain("v_limit_meal int := CASE _kind WHEN 'chat' THEN 20 WHEN 'analyze' THEN 3 END;");
    expect(fn).toContain("v_limit_day  int := CASE _kind WHEN 'chat' THEN 40 WHEN 'analyze' THEN 30 END;");
    expect(fn).toContain("created_at > now() - interval '24 hours'");
  });
});

describe("delete_my_gym: ジムを閉じたら会話も消す", () => {
  const fn = SQL.slice(SQL.indexOf("CREATE OR REPLACE FUNCTION public.delete_my_gym"));

  it("meal_ai_messages を meals より先に消す", () => {
    const iChat = fn.indexOf("DELETE FROM public.meal_ai_messages    WHERE tenant_id = v_tenant_id;");
    const iMeals = fn.indexOf("DELETE FROM public.meals               WHERE tenant_id = v_tenant_id;");
    expect(iChat).toBeGreaterThan(-1);
    expect(iMeals).toBeGreaterThan(iChat);
  });

  it("ひとつ前の定義（20261031090000）から足したのは1行だけ", () => {
    const prevSrc = stripSql(readFileSync("supabase/migrations/20261031090000_billing_flags_and_tenant_billing_guard.sql", "utf8"));
    const prevFn = prevSrc.slice(prevSrc.indexOf("CREATE OR REPLACE FUNCTION public.delete_my_gym"));
    const body = (s: string) => s.slice(0, s.indexOf("$function$;", s.indexOf("AS $function$") + 13) + 11)
      .split("\n").map((l) => l.trim()).filter(Boolean);
    const prev = body(prevFn);
    const next = body(fn);
    expect(next.length).toBe(prev.length + 1);
    expect(next.filter((l) => !prev.includes(l))).toEqual([
      "DELETE FROM public.meal_ai_messages    WHERE tenant_id = v_tenant_id;",
    ]);
  });
});
