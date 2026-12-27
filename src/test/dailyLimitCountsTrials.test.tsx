/**
 * 会員の1日の上限に体験も数える（tenants.daily_limit_counts_trials・2026-12-27）。
 *
 * 宗本さん（予定表のスクリーンショットを見ながら）:
 *   「お客さん側から見た予約カレンダーは、満にしてほしい。体験の人から見たら1残ってるようにしてほしい」
 *   「要は、体験も合わせたらもう5枠埋まってるのよ。だから、お客さん側の予約カレンダーは
 *    もう埋まってるようにしたい」
 * → 会員5・合計6 なら、会員4＋体験1 の日は会員には満・体験には残1（6人目は体験だけの枠）。
 *
 * 判定は DB（tenant_member_day_limits）。お客様のカレンダーの「満」「残N」はサーバーの答えを
 * そのまま出すので、今のアプリのままで効く。画面の側は予定表の「n/◯人」と設定のスイッチだけ。
 *
 * 🔴 壊しやすいもの:
 *   1. 使っていない店の答えが変わる（false なら今まで通り。本番で全店×91日が一致したのを確かめてある）
 *   2. 残り枠の「合計」の側で体験を2回引く（booked に体験が入ったため）
 *   3. 予定表の「n/◯人」と DB の数え方がずれる（体験の足し忘れ・週の多い日を会員だけで数える）
 *   4. 使っていない店の保存で列に書く（今まで通りの書き込みでなくなる）
 *   5. 体験予約ページ・体験のガードまで会員の上限で止まる（体験は合計の上限だけ）
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, renderHook, screen, cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { readFileSync, readdirSync } from "node:fs";
import i18n from "@/lib/i18n";
import { TENANT_DEFAULT_FALSE_COLS, normalizeTenantRow, tenantOptionalColumnNames } from "@/lib/tenantColumns";

const updates: unknown[] = [];
const tenantRef = { current: null as Record<string, unknown> | null };
const toastError = vi.fn();

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: () => Promise.resolve({ data: [], error: null }),
    from: () => ({
      update: (v: unknown) => {
        updates.push(v);
        return { eq: () => Promise.resolve({ error: null }) };
      },
    }),
  },
}));
vi.mock("@/hooks/useTenant", () => ({
  useTenant: () => ({ tenant: tenantRef.current, refetch: vi.fn() }),
}));
vi.mock("sonner", () => ({ toast: { error: (...a: unknown[]) => toastError(...a), success: vi.fn() } }));
vi.mock("@/hooks/useBookingClosedDays", () => ({
  useBookingClosedDays: () => ({ closedDays: [], refetch: vi.fn() }),
  useCloseDay: () => ({ close: vi.fn(), reopen: vi.fn(), saving: false }),
  useUncappedDays: () => ({ uncappedDays: [], refetch: vi.fn() }),
  useUncapDay: () => ({ uncap: vi.fn(), recap: vi.fn(), saving: false }),
}));

// 会員5・合計6・体験も数える（依頼のあった形。値はテスト用）
const ON = {
  id: "t1", daily_booking_limit: 5, daily_total_limit: 6, weekly_peak_days: null, weekly_peak_limit: null,
  daily_booking_limit_weekdays: null, daily_limit_counts_trials: true,
};

beforeEach(() => {
  updates.length = 0;
  toastError.mockClear();
  tenantRef.current = { ...ON };
});
afterEach(cleanup);

// ── 予定表の n/◯人（useDayReception） ────────────────────────────────────
const TRIAL = "trial-guest"; // useBookings が体験・ドロップインの行に入れる user_id
const member = (date: string, i: number, status = "予約済み") => ({ date, status, user_id: `m${i}` });
const trial = (date: string, status = "予約済み") => ({ date, status, user_id: TRIAL });
const DAY = "2027-01-09";
// 会員4人＋体験1人（依頼の形）。キャンセル済みの体験・ブロック枠は数えない
const BOOKINGS = [
  member(DAY, 1), member(DAY, 2), member(DAY, 3), member(DAY, 4),
  trial(DAY), trial(DAY, "キャンセル済み"),
  { date: DAY, status: "予約済み", user_id: "staff", isBlocked: true },
];

describe("予定表の n/◯人（useDayReception）", () => {
  const hook = async (countsTrials: boolean, total: number | null = 6, peak = { limit: null as number | null, days: null as number | null }, bookings = BOOKINGS) => {
    const { useDayReception } = await import("@/hooks/useDayReception");
    return renderHook(() => useDayReception("2027-01-04", "2027-01-10", bookings, 5, peak, total, null, countsTrials)).result;
  };

  it("🔴 体験も数える店: 会員4＋体験1 は「5/5人」（会員の上限と並べる）", async () => {
    const r = await hook(true);
    expect(r.current.chipCountOn(DAY)).toEqual({ bookedCount: 5, dailyLimit: 5 });
  });

  it("体験を数えない店は今まで通り会員だけ「4/5人」", async () => {
    const r = await hook(false);
    expect(r.current.chipCountOn(DAY)).toEqual({ bookedCount: 4, dailyLimit: 5 });
    // 引数を渡していない呼び出し（古い形）も今まで通り
    const { useDayReception } = await import("@/hooks/useDayReception");
    const old = renderHook(() => useDayReception("2027-01-04", "2027-01-10", BOOKINGS, 5, { limit: null, days: null }, 6, null)).result;
    expect(old.current.chipCountOn(DAY)).toEqual({ bookedCount: 4, dailyLimit: 5 });
  });

  it("合計の上限のほうが先に効く店（合計 ≦ 会員の上限）は、今まで通り合計と並べる", async () => {
    const r = await hook(true, 5);
    expect(r.current.chipCountOn(DAY)).toEqual({ bookedCount: 5, dailyLimit: 5 });
    const off = await hook(false, 5);
    expect(off.current.chipCountOn(DAY)).toEqual({ bookedCount: 5, dailyLimit: 5 });
  });

  it("🔴 週の「多い日」も体験込みで数える（DB の raised と同じ）", async () => {
    // 2027-03-01（月）: 会員5＋体験1＝6。上限5・週に1日だけ6人
    const MON = "2027-03-01", TUE = "2027-03-02";
    const week = [1, 2, 3, 4, 5].map((i) => member(MON, i)).concat([trial(MON)]);
    const peak = { limit: 6, days: 1 };
    const on = await hook(true, null, peak, week);
    expect(on.current.dailyLimitOn(TUE)).toBe(5); // 月曜が体験込みで6人＝増やした日 → 火曜は5人まで
    const off = await hook(false, null, peak, week);
    expect(off.current.dailyLimitOn(TUE)).toBe(6); // 会員だけなら月曜は5人＝増やしていない
  });

  it("予定表は店の設定を渡している", () => {
    const schedule = readFileSync("src/components/trainer/TrainerSchedule.tsx", "utf8");
    expect(schedule).toContain("tenant?.daily_limit_counts_trials === true,");
  });
});

// ── 設定画面 ─────────────────────────────────────────────────────────────
describe("設定（予約のルール → 1日の上限人数 → 会員の上限に体験も数える）", () => {
  const renderCard = async () => {
    const { default: TrainerDailyBookingLimit } = await import("@/components/trainer/TrainerDailyBookingLimit");
    return render(<TrainerDailyBookingLimit />);
  };
  const toggle = () => within(screen.getByTestId("count-trials")).getByRole("switch");
  const save = () => fireEvent.click(screen.getByRole("button", { name: i18n.t("common.save") }));
  const BASE = { daily_booking_limit: 5, daily_total_limit: 6, weekly_peak_days: null, weekly_peak_limit: null };

  it("保存済みの ON が出る。説明も出す", async () => {
    await renderCard();
    expect(toggle().getAttribute("aria-checked")).toBe("true");
    expect(screen.getByText(i18n.t("closedDays.countTrialsDesc"))).toBeTruthy();
  });

  it("ON の店はそのまま true を書く", async () => {
    await renderCard();
    save();
    await waitFor(() => expect(updates).toEqual([{ ...BASE, daily_limit_counts_trials: true }]));
    expect(toastError).not.toHaveBeenCalled();
  });

  it("OFF にして保存すると false を書く（今まで通りの数え方に戻す）", async () => {
    await renderCard();
    fireEvent.click(toggle());
    save();
    await waitFor(() => expect(updates).toEqual([{ ...BASE, daily_limit_counts_trials: false }]));
  });

  it("🔴 使っていない店は今まで通り（列に触らない）", async () => {
    tenantRef.current = { ...ON, daily_limit_counts_trials: false };
    await renderCard();
    expect(toggle().getAttribute("aria-checked")).toBe("false");
    save();
    await waitFor(() => expect(updates).toEqual([BASE]));
    // 列そのものが無い（読めない）店も同じ
    updates.length = 0;
    cleanup();
    const { daily_limit_counts_trials: _omit, ...noColumn } = ON;
    tenantRef.current = noColumn;
    await renderCard();
    save();
    await waitFor(() => expect(updates).toEqual([BASE]));
  });

  it("OFF の店が ON にすると true を書く", async () => {
    tenantRef.current = { ...ON, daily_limit_counts_trials: false };
    await renderCard();
    fireEvent.click(toggle());
    save();
    await waitFor(() => expect(updates).toEqual([{ ...BASE, daily_limit_counts_trials: true }]));
  });

  it("会員の上限が無い店では押せない（効かないので）", async () => {
    tenantRef.current = { ...ON, daily_booking_limit: null, daily_limit_counts_trials: false };
    await renderCard();
    expect(toggle().hasAttribute("disabled")).toBe(true);
  });
});

describe("店の設定の読み込み（tenantColumns）", () => {
  it("取得する列に入っている。列が読めない環境では OFF（今まで通り）", () => {
    expect(tenantOptionalColumnNames()).toContain("daily_limit_counts_trials");
    expect(TENANT_DEFAULT_FALSE_COLS).toContain("daily_limit_counts_trials");
    expect(normalizeTenantRow({ id: "t1" }).daily_limit_counts_trials).toBe(false);
    expect(normalizeTenantRow({ id: "t1", daily_limit_counts_trials: true }).daily_limit_counts_trials).toBe(true);
  });
});

// ── DB ──────────────────────────────────────────────────────────────────
const noComments = (s: string) => s.replace(/--[^\n]*/g, "");
const FILE = "20261227010000_daily_limit_counts_trials.sql";
const MIG = `supabase/migrations/${FILE}`;
const RAW = readFileSync(MIG, "utf8");
const SQL = noComments(RAW);
const fnBody = (sql: string, name: string): string => {
  const start = sql.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
  if (start < 0) return "";
  const end = sql.indexOf("$fn$;", start);
  return sql.slice(start, end > 0 ? end : undefined);
};
const latestDefinition = (name: string): { file: string; body: string } => {
  const files = readdirSync("supabase/migrations").filter((f) => f.endsWith(".sql")).sort();
  let hit = { file: "", body: "" };
  for (const f of files) {
    const body = fnBody(noComments(readFileSync(`supabase/migrations/${f}`, "utf8")), name);
    if (body) hit = { file: f, body };
  }
  return hit;
};

describe("DB: 設定の列", () => {
  it("boolean・既定 false（false＝今まで通り）", () => {
    expect(SQL).toMatch(/ADD COLUMN IF NOT EXISTS daily_limit_counts_trials boolean NOT NULL DEFAULT false;/);
  });

  it("特定のジムの値を migration に書かない（リポジトリは public。ON にするのは画面か本番で直接）", () => {
    expect(SQL).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/);
    expect(SQL).not.toMatch(/UPDATE\s+public\.tenants/i);
  });

  it("🔴 本番に流したもの（Lovable の記録）と同じ SQL", () => {
    const applied = readFileSync("drizzle/migrations/0003_daily_limit_counts_trials.sql", "utf8");
    expect(applied.trimEnd()).toBe(RAW.trimEnd());
  });
});

describe("DB: その日の人数（tenant_member_day_limits）", () => {
  const { file, body } = latestDefinition("tenant_member_day_limits");

  it("最後の定義がこの migration", () => {
    expect(file).toBe(FILE);
  });

  it("🔴 設定 ON の店だけ体験・ドロップインを足す（tenant_day_trial_count と同じ数え方）", () => {
    expect(body).toContain("x.daily_limit_counts_trials AS with_trials");
    expect(body).toContain("WHERE t.with_trials");
    expect(body).toContain("FROM t, span, public.trial_bookings x");
    expect(body).toContain("x.status <> 'キャンセル済み'");
    expect(body).toContain("(x.booking_date AT TIME ZONE 'Asia/Tokyo')::date");
    expect(body).toContain("x.booking_date >= (span.w0::timestamp AT TIME ZONE 'Asia/Tokyo')");
    expect(body).toContain("x.booking_date <  ((span.w1 + 1)::timestamp AT TIME ZONE 'Asia/Tokyo')");
    // 体験もドロップインも数える（合計の上限と同じ。booking_kind で分けない）
    expect(body).not.toContain("booking_kind");
  });

  it("会員は今まで通り（予約の変更では動かす予約を数えない）。人数＝会員＋体験の合計", () => {
    expect(body).toContain("public.tenant_member_day_counts(p_tenant_id, span.w0, span.w1, p_exclude_booking_id) c");
    expect(body).toContain("UNION ALL");
    expect(body).toContain("SELECT u.day, sum(u.n)::integer AS n");
    expect(body).toContain("COALESCE((SELECT c.n FROM counts c WHERE c.day = d.day), 0)");
  });

  it("内部用の関数は外から呼ばせない（今まで通り）", () => {
    expect(SQL).toMatch(/REVOKE ALL ON FUNCTION public\.tenant_member_day_limits\(uuid, date, date, uuid\) FROM PUBLIC, anon, authenticated;/);
  });
});

describe("DB: 残り枠（get_tenant_daily_limit_left）", () => {
  const { file, body } = latestDefinition("get_tenant_daily_limit_left");

  it("最後の定義がこの migration", () => {
    expect(file).toBe(FILE);
  });

  it("🔴 合計の残りは「合計 − 会員 − 体験」（booked から引くと、体験を2回引く）", () => {
    expect(body).toContain("ELSE v_total - public.tenant_day_booking_count(p_tenant_id, l.day)");
    expect(body).toContain("- public.tenant_day_trial_count(p_tenant_id, l.day) END");
    expect(body).not.toMatch(/v_total\s*-\s*l\.booked/);
  });

  it("会員の上限の残りは member_limit − booked（体験も数える店は体験込み）", () => {
    expect(body).toContain("ELSE l.member_limit - l.booked END");
    expect(body).toContain("public.tenant_member_day_limits(p_tenant_id, from_date, to_date, NULL) l");
  });

  it("今まで通り: 自分のジムの会員だけ。未ログインは呼べない", () => {
    expect(body).toMatch(/IF v_uid IS NULL OR NOT public\.is_tenant_member\(p_tenant_id, v_uid\) THEN\s+RETURN;/);
    expect(SQL).toMatch(/REVOKE ALL ON FUNCTION public\.get_tenant_daily_limit_left\(uuid, date, date\) FROM PUBLIC, anon;/);
    expect(SQL).toMatch(/GRANT EXECUTE ON FUNCTION public\.get_tenant_daily_limit_left\(uuid, date, date\) TO authenticated;/);
  });
});

describe("DB: 体験の側は変えない", () => {
  it("🔴 体験予約ページ・体験のガード・合計の判定・会員の判定の入口には触らない", () => {
    for (const name of [
      "tenant_day_total_reached", "guard_trial_booking_day_full", "get_tenant_trial_closed_days",
      "tenant_day_trial_count", "tenant_day_closed", "get_tenant_closed_days", "guard_booking_day_closed",
    ]) {
      expect(fnBody(SQL, name), name).toBe("");
    }
  });
});

describe("文言（5言語）", () => {
  const LANGS = ["ja", "en", "ko", "zh-CN", "zh-TW"] as const;
  it("スイッチの名前と説明がある。上の説明・週の説明もスイッチの名前で案内する", () => {
    for (const l of LANGS) {
      const c = JSON.parse(readFileSync(`src/locales/${l}.json`, "utf8")).closedDays;
      expect(c.countTrialsLabel, l).toBeTruthy();
      expect(c.countTrialsDesc, l).toBeTruthy();
      expect(c.limitDesc, `${l} limitDesc`).toContain(c.countTrialsLabel);
      expect(c.peakDesc, `${l} peakDesc`).toContain(c.countTrialsLabel);
    }
  });

  it("🔴「体験はここでは数えません」と言い切らない（ON の店では数える）", () => {
    const c = JSON.parse(readFileSync("src/locales/ja.json", "utf8")).closedDays;
    expect(c.limitDesc).not.toContain("体験・ドロップインの予約はここでは数えません");
  });
});
