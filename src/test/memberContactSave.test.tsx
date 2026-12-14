/**
 * カルテの「会員情報」の連絡先（ふりがな・電話番号）の保存（2026-12-13）。
 *
 * ── 何が起きていたか ──────────────────────────────────────────────
 * 店（オーナー・トレーナー）が保存すると、画面は profiles に upsert を送っていた。
 * upsert は INSERT としても権限を見られ、profiles の INSERT のポリシーは本人だけだったので、
 * **行があっても全部「保存できませんでした」になっていた**（他のジムのオーナーからの要望で発覚。
 * その時点で、本番の profiles に電話番号・ふりがなの入った行は1件も無かった）。
 *
 * ── 直し方 ────────────────────────────────────────────────────────
 * - 画面: スタッフに許されている UPDATE で保存し、返ってきた行の数で確かめる（0行なら失敗と出す）
 * - DB: 古いアプリの upsert のために、既にある行への upsert だけを通すポリシー
 *   profiles_staff_upsert_existing を足した（Lovable の drizzle のマイグレーション）
 * 経緯は mem/features/member-lifecycle.md の「連絡先（ふりがな・電話番号）が店から保存できなかった」。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { readFileSync, readdirSync } from "node:fs";
import i18n from "@/lib/i18n";
import MemberInfoCard from "@/components/trainer/clientDetail/MemberInfoCard";

const h = vi.hoisted(() => ({
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
  /** update(...).eq(...).select(...) が返すもの */
  result: { data: [{ user_id: "c1" }] as unknown, error: null as unknown },
  calls: [] as { table: string; op: string; args: unknown[] }[],
}));

vi.mock("sonner", () => ({
  toast: { error: (...a: unknown[]) => h.toastError(...a), success: (...a: unknown[]) => h.toastSuccess(...a) },
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (table: string) => {
      const q: Record<string, unknown> = {};
      const record = (op: string) => (...args: unknown[]) => {
        h.calls.push({ table, op, args });
        return q;
      };
      q.update = record("update");
      q.upsert = record("upsert");
      q.insert = record("insert");
      q.eq = record("eq");
      q.select = (...args: unknown[]) => {
        h.calls.push({ table, op: "select", args });
        return Promise.resolve(h.result);
      };
      return q;
    },
  },
}));

const base = {
  clientId: "c1", phone: null, nameKana: null, status: "active",
  suspendedFrom: null, suspendedUntil: null,
};

const fill = (kana: string, phone: string) => {
  fireEvent.change(screen.getByLabelText(i18n.t("member.kanaLabel")), { target: { value: kana } });
  fireEvent.change(screen.getByLabelText(i18n.t("member.phoneLabel")), { target: { value: phone } });
  fireEvent.click(screen.getByText(i18n.t("member.saveContact")));
};

beforeEach(() => {
  h.toastError.mockReset();
  h.toastSuccess.mockReset();
  h.calls.length = 0;
  h.result = { data: [{ user_id: "c1" }], error: null };
});
afterEach(cleanup);

describe("カルテの連絡先の保存", () => {
  it("🔴 UPDATE で保存する（upsert・insert は送らない）。前後の空白は落とす", async () => {
    const onChanged = vi.fn();
    render(<MemberInfoCard {...base} onChanged={onChanged} />);
    fill("  やまだ たろう ", " 090-1234-5678 ");

    await waitFor(() => expect(h.toastSuccess).toHaveBeenCalledWith(i18n.t("member.saved")));
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(h.toastError).not.toHaveBeenCalled();
    expect(h.calls).toEqual([
      {
        table: "profiles", op: "update",
        args: [{
          phone: "090-1234-5678", name_kana: "やまだ たろう",
          contact_email: null, address: null, birth_date: null, height_cm: null,
        }],
      },
      { table: "profiles", op: "eq", args: ["user_id", "c1"] },
      { table: "profiles", op: "select", args: ["user_id"] },
    ]);
  });

  it("身長・生年月日・住所・メールアドレスも同じ UPDATE で保存する（2026-12-14）", async () => {
    const onChanged = vi.fn();
    render(<MemberInfoCard {...base} onChanged={onChanged} />);
    fireEvent.change(screen.getByLabelText(i18n.t("member.emailLabel")), { target: { value: " taro@example.com " } });
    fireEvent.change(screen.getByLabelText(i18n.t("member.addressLabel")), { target: { value: "京都府京都市中京区" } });
    fireEvent.change(screen.getByLabelText(i18n.t("member.birthDateLabel")), { target: { value: "1990-04-01" } });
    fireEvent.change(screen.getByLabelText(i18n.t("member.heightLabel")), { target: { value: "170.5" } });
    fireEvent.click(screen.getByText(i18n.t("member.saveContact")));

    await waitFor(() => expect(h.toastSuccess).toHaveBeenCalledWith(i18n.t("member.saved")));
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(h.calls[0]).toEqual({
      table: "profiles", op: "update",
      args: [{
        phone: null, name_kana: null, contact_email: "taro@example.com",
        address: "京都府京都市中京区", birth_date: "1990-04-01", height_cm: 170.5,
      }],
    });
  });

  it.each([
    ["member.emailLabel", "taro@", "member.emailInvalid"],
    ["member.heightLabel", "300", "member.heightInvalid"],
    ["member.birthDateLabel", "2999-01-01", "member.birthDateInvalid"],
  ])("%s が正しくないときは送らず、理由を出す", (label, value, errorKey) => {
    render(<MemberInfoCard {...base} onChanged={vi.fn()} />);
    fireEvent.change(screen.getByLabelText(i18n.t(label)), { target: { value } });
    fireEvent.click(screen.getByText(i18n.t("member.saveContact")));

    expect(h.toastError).toHaveBeenCalledWith(i18n.t(errorKey));
    expect(h.calls).toEqual([]);
  });

  it("今の値を欄に出し、生年月日から年齢を出す", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-14T03:00:00Z"));
    try {
      render(
        <MemberInfoCard
          {...base}
          heightCm={170.5} birthDate="1990-04-01" address="京都府京都市中京区" contactEmail="taro@example.com"
          onChanged={vi.fn()}
        />,
      );
      expect(screen.getByLabelText(i18n.t("member.heightLabel"))).toHaveValue(170.5);
      expect(screen.getByLabelText(i18n.t("member.birthDateLabel"))).toHaveValue("1990-04-01");
      expect(screen.getByLabelText(i18n.t("member.addressLabel"))).toHaveValue("京都府京都市中京区");
      expect(screen.getByLabelText(i18n.t("member.emailLabel"))).toHaveValue("taro@example.com");
      expect(screen.getByText(i18n.t("member.ageValue", { age: 36 }))).toBeInTheDocument();
      // 変えていなければ保存ボタンは押せない
      expect(screen.getByText(i18n.t("member.saveContact")).closest("button")).toBeDisabled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("🔴 0行の更新（profiles の行が無い・権限で見えない）は「保存しました」にしない", async () => {
    h.result = { data: [], error: null };
    const onChanged = vi.fn();
    render(<MemberInfoCard {...base} onChanged={onChanged} />);
    fill("やまだ", "090");

    await waitFor(() => expect(h.toastError).toHaveBeenCalledWith(i18n.t("member.saveFailed")));
    expect(h.toastSuccess).not.toHaveBeenCalled();
    expect(onChanged).not.toHaveBeenCalled();
  });

  it("DB のエラーは失敗と出す", async () => {
    h.result = { data: null, error: { code: "42501", message: "new row violates row-level security policy" } };
    const onChanged = vi.fn();
    render(<MemberInfoCard {...base} onChanged={onChanged} />);
    fill("やまだ", "090");

    await waitFor(() => expect(h.toastError).toHaveBeenCalledWith(i18n.t("member.saveFailed")));
    expect(h.toastSuccess).not.toHaveBeenCalled();
    expect(onChanged).not.toHaveBeenCalled();
  });

  it("空にして保存すると NULL で消す", async () => {
    render(<MemberInfoCard {...base} phone="090-1234-5678" nameKana="やまだ" onChanged={vi.fn()} />);
    fill("   ", "");

    await waitFor(() => expect(h.toastSuccess).toHaveBeenCalled());
    expect(h.calls[0]).toEqual({
      table: "profiles", op: "update",
      args: [{ phone: null, name_kana: null, contact_email: null, address: null, birth_date: null, height_cm: null }],
    });
  });

  it("長すぎる入力は送らない", () => {
    render(<MemberInfoCard {...base} onChanged={vi.fn()} />);
    fill("やまだ", "0".repeat(31));

    expect(h.toastError).toHaveBeenCalledWith(i18n.t("member.phoneTooLong"));
    expect(h.calls).toEqual([]);
  });
});

describe("古いアプリの upsert を通す DB のポリシー（記録）", () => {
  it("drizzle のマイグレーションに、既にある行だけを通す INSERT のポリシーがある", () => {
    const dir = "drizzle/migrations";
    const file = readdirSync(dir).find((f) => f.endsWith(".sql") && readFileSync(`${dir}/${f}`, "utf8").includes("profiles_staff_upsert_existing"));
    expect(file, "profiles_staff_upsert_existing のマイグレーションが無い").toBeTruthy();
    const sql = readFileSync(`${dir}/${file}`, "utf8").replace(/\s+/g, " ");
    expect(sql).toContain("FOR INSERT TO authenticated");
    expect(sql).toContain("public.is_staff_of_user(user_id)");
    expect(sql).toContain("public.shares_tenant_with_me(user_id)");
    // 🔴 これが無いと、スタッフが行の無いお客様の profiles を好きな列の値で作れてしまう
    //    （契約・取り込みの記録の守りは UPDATE のトリガーなので、INSERT では効かない）
    expect(sql).toContain("EXISTS (SELECT 1 FROM public.profiles existing WHERE existing.user_id = profiles.user_id)");
  });
});
