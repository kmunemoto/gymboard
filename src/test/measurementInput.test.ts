/**
 * 計測データの筋肉量・基礎代謝（2026-12-14・他のジムの要望）と、保存の「入力があった値だけ」。
 * src/lib/measurementInput.ts・src/hooks/useMeasurements.ts。
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor, act } from "@testing-library/react";
import { readFileSync, readdirSync } from "node:fs";
import i18n from "@/lib/i18n";
import {
  BASAL_METABOLISM_MAX_KCAL, MUSCLE_MASS_MAX_KG, measurementColumns, parseMeasurementInput,
  type MeasurementInputText,
} from "@/lib/measurementInput";

const h = vi.hoisted(() => ({
  rows: [] as Record<string, unknown>[],
  calls: [] as unknown[][],
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: { error: (...a: unknown[]) => h.toastError(...a), success: (...a: unknown[]) => h.toastSuccess(...a) },
}));

vi.mock("@/lib/tenantHelper", () => ({
  fetchMyTenantId: async () => "t1",
  withTenant: (row: Record<string, unknown>, tenantId: string) => ({ ...row, tenant_id: tenantId }),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (table: string) => {
      const q: Record<string, unknown> = {};
      q.select = () => q;
      q.update = (v: unknown) => { h.calls.push([table, "update", v]); return q; };
      q.insert = (v: unknown) => { h.calls.push([table, "insert", v]); return Promise.resolve({ error: null }); };
      q.delete = () => q;
      q.eq = (k: string, v: unknown) => { h.calls.push([table, "eq", k, v]); return q; };
      q.order = () => Promise.resolve({ data: h.rows, error: null });
      // update(...).eq(...) を await したとき
      q.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve({ error: null }).then(res, rej);
      return q;
    },
  },
}));

import { useMeasurements } from "@/hooks/useMeasurements";

const text = (over: Partial<MeasurementInputText>): MeasurementInputText => ({
  weight: "", bodyFat: "", muscleMass: "", basalMetabolism: "", ...over,
});

describe("入力の読み取り（parseMeasurementInput）", () => {
  it("4つとも読める。空欄は null", () => {
    expect(parseMeasurementInput(text({ weight: "70.2", muscleMass: " 31.4 ", basalMetabolism: "1520" }))).toEqual({
      ok: true, values: { weight: 70.2, bodyFat: null, muscleMass: 31.4, basalMetabolism: 1520 },
    });
  });

  it("基礎代謝は整数の列なので四捨五入する", () => {
    const r = parseMeasurementInput(text({ basalMetabolism: "1520.6" }));
    expect(r).toEqual({ ok: true, values: { weight: null, bodyFat: null, muscleMass: null, basalMetabolism: 1521 } });
  });

  it.each([
    [{ muscleMass: "0" }, "clientDetail.muscleMassInvalid"],
    [{ muscleMass: String(MUSCLE_MASS_MAX_KG) }, "clientDetail.muscleMassInvalid"],
    [{ muscleMass: "-1" }, "clientDetail.muscleMassInvalid"],
    [{ basalMetabolism: "0.4" }, "clientDetail.basalMetabolismInvalid"],
    [{ basalMetabolism: String(BASAL_METABOLISM_MAX_KCAL) }, "clientDetail.basalMetabolismInvalid"],
    [{}, "hooks.enterWeightOrFat"],
  ])("範囲の外・入力なしは、送る前に理由を出す: %o", (over, key) => {
    expect(parseMeasurementInput(text(over))).toEqual({ ok: false, errorKey: key });
  });

  it("理由の文言が5言語ともある", () => {
    for (const key of ["clientDetail.muscleMassInvalid", "clientDetail.basalMetabolismInvalid"]) {
      for (const lng of ["ja", "en", "ko", "zh-CN", "zh-TW"]) {
        expect(i18n.t(key, { lng }), `${lng} ${key}`).not.toBe(key);
      }
    }
  });
});

describe("🔴 保存する列は「入力があった値だけ」（同じ日の他の値を消さない）", () => {
  it("measurementColumns は null / undefined の列を入れない", () => {
    expect(measurementColumns({ weight: 70, bodyFat: null, muscleMass: undefined, basalMetabolism: 1500 }))
      .toEqual({ weight: 70, basal_metabolism: 1500 });
    expect(measurementColumns({})).toEqual({});
  });

  beforeEach(() => {
    h.rows = [{ id: "m1", user_id: "u1", measured_date: "2026-12-10", weight: 70, body_fat: 18, muscle_mass: null, basal_metabolism: null }];
    h.calls.length = 0;
    h.toastError.mockReset();
    h.toastSuccess.mockReset();
  });

  const setup = async () => {
    const hook = renderHook(() => useMeasurements("u1"));
    await waitFor(() => expect(hook.result.current.loading).toBe(false));
    h.calls.length = 0;
    return hook;
  };

  it("同じ日の行があるとき: 入れた列だけを UPDATE する（体重・体脂肪率を null で上書きしない）", async () => {
    const { result } = await setup();
    let ok = false;
    await act(async () => { ok = await result.current.saveMeasurement("2026-12-10", { muscleMass: 31.4, basalMetabolism: 1520 }); });
    expect(ok).toBe(true);
    expect(h.calls).toContainEqual(["user_measurements", "update", { muscle_mass: 31.4, basal_metabolism: 1520 }]);
    expect(h.calls).toContainEqual(["user_measurements", "eq", "id", "m1"]);
    expect(h.calls.some((c) => c[1] === "insert")).toBe(false);
  });

  it("体重だけ入れ直しても、その日の体脂肪率を送らない（以前は null で消えていた）", async () => {
    const { result } = await setup();
    await act(async () => { await result.current.saveMeasurement("2026-12-10", { weight: 69.8, bodyFat: null }); });
    expect(h.calls).toContainEqual(["user_measurements", "update", { weight: 69.8 }]);
  });

  it("新しい日: 入れた列だけで INSERT（テナントを付ける）", async () => {
    const { result } = await setup();
    await act(async () => { await result.current.saveMeasurement("2026-12-14", { weight: 70, basalMetabolism: 1500 }); });
    expect(h.calls).toContainEqual(["user_measurements", "insert", {
      user_id: "u1", measured_date: "2026-12-14", weight: 70, basal_metabolism: 1500, tenant_id: "t1",
    }]);
  });

  it("何も入れていなければ送らない", async () => {
    const { result } = await setup();
    let ok = true;
    await act(async () => { ok = await result.current.saveMeasurement("2026-12-14", {}); });
    expect(ok).toBe(false);
    expect(h.toastError).toHaveBeenCalledWith(i18n.t("hooks.enterWeightOrFat"));
    expect(h.calls.some((c) => c[1] === "insert" || c[1] === "update")).toBe(false);
  });
});

describe("DB の CHECK と範囲がそろっている", () => {
  it("drizzle のマイグレーションに、同じ範囲の CHECK がある", () => {
    const dir = "drizzle/migrations";
    const file = readdirSync(dir).find((f) => f.endsWith(".sql") && readFileSync(`${dir}/${f}`, "utf8").includes("user_measurements_muscle_mass_range"));
    expect(file, "計測データの列のマイグレーションが無い").toBeTruthy();
    const sql = readFileSync(`${dir}/${file}`, "utf8").replace(/\s+/g, " ");
    expect(sql).toContain("ADD COLUMN muscle_mass numeric");
    expect(sql).toContain("ADD COLUMN basal_metabolism integer");
    expect(sql).toContain(`muscle_mass > 0 AND muscle_mass < ${MUSCLE_MASS_MAX_KG}`);
    expect(sql).toContain(`basal_metabolism > 0 AND basal_metabolism < ${BASAL_METABOLISM_MAX_KCAL}`);
  });
});
