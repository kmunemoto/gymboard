/**
 * 利用期間の最終日の見せ方（2026-12-25）。
 *
 * 宗本さん（予約画面のスクリーンショット）「これ見たら、お客様やる気失せるかな」。
 * 最終日のカードが「利用期間：11/25〜12/25（残り0日）・予約済み 1/4」、カレンダーの下が
 * 「あと3回予約できます」で、「4回のうち1回しか使えないまま今日で終わり」「残りの3回ももう使えない」に見えていた。
 * お客様の画面（予約・ホーム）では最終日だけ、次の期間の話に切り替える。
 *
 * 🔴 猶予（期限後も前回分として数える日）は案内しない（店から勧めるものではない。calendarPeriod.ts）。
 * 🔴 トレーナーのお客様詳細は今まで通り（使い残しを把握するための数字）。
 */
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import i18n from "@/lib/i18n";
import PlanUsageCard from "@/components/customer/PlanUsageCard";
import { CalendarPeriodLegend } from "@/components/booking/CalendarPeriod";
import { computePlanUsage, isFinalDayOfPeriod, type PlanUsageInput } from "@/lib/planUsage";
import { calendarPeriods } from "@/lib/calendarPeriod";
import { toJSTDate } from "@/lib/timezone";

const input: PlanUsageInput = { planType: "subscription", maxSessions: 4, cycleMonths: 1, startDate: "2026-11-25" };
/** 11/25 に1回目（＝起算日）。今回の期間は 11/25〜12/25 */
const oneBooking = [{ booking_date: "2026-11-25T19:00:00+09:00", status: "予約済み" }];
const at = (iso: string) => toJSTDate(new Date(iso));

const PLAN = {
  id: "p1", tenant_id: "t1", plan_name: "月4回", plan_type: "subscription", max_sessions: 4, price: 0,
  validity_days: null, cycle_months: 1, cycle_unit: null, grace_days: 0, slot_duration_minutes: null,
} as never;

describe("最終日の判定（isFinalDayOfPeriod）", () => {
  it("今回の期間の最後の日（12/25）だけ true", () => {
    expect(isFinalDayOfPeriod(computePlanUsage(input, oneBooking, at("2026-12-25T19:15:00+09:00")))).toBe(true);
    expect(isFinalDayOfPeriod(computePlanUsage(input, oneBooking, at("2026-12-25T00:05:00+09:00")))).toBe(true);
    expect(isFinalDayOfPeriod(computePlanUsage(input, oneBooking, at("2026-12-24T23:55:00+09:00")))).toBe(false);
  });

  it("回数を使い切った・期限未確定・回数券は対象外（それぞれ別の案内がある）", () => {
    const four = ["2026-11-25", "2026-12-02", "2026-12-09", "2026-12-16"].map((d) => ({ booking_date: `${d}T19:00:00+09:00`, status: "予約済み" }));
    expect(isFinalDayOfPeriod(computePlanUsage(input, four, at("2026-12-25T19:15:00+09:00")))).toBe(false);
    expect(isFinalDayOfPeriod(computePlanUsage(input, [], at("2026-12-25T19:15:00+09:00")))).toBe(false);
    const ticket: PlanUsageInput = { planType: "ticket", maxSessions: 4, validityDays: 30, startDate: "2026-11-26" };
    expect(isFinalDayOfPeriod(computePlanUsage(ticket, oneBooking, at("2026-12-25T19:15:00+09:00")))).toBe(false);
  });
});

describe("カード（PlanUsageCard）", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-25T10:15:00Z")); // 12/25 19:15 JST（スクリーンショットの時刻）
  });
  afterEach(() => {
    vi.useRealTimers();
    cleanup();
  });

  const card = (over: Partial<Parameters<typeof PlanUsageCard>[0]> = {}) =>
    render(<PlanUsageCard planName="月4回" cycleStartDate="2026-11-25" tenantPlans={[PLAN]} bookings={oneBooking} {...over} />);

  it("🔴 お客様の画面の最終日: 「本日まで」と次の期間を出し、「残り0日」「予約済み 1/4」・残り回数は出さない", () => {
    card({ forwardOnFinalDay: true });
    const box = screen.getByTestId("plan-final-day");
    expect(box).toHaveTextContent(i18n.t("booking.finalDayToday", { end: "12/25" }));
    expect(box).toHaveTextContent(i18n.t("booking.nextPeriodFromNextBooking") + i18n.t("booking.nextPeriodCount", { count: 4 }));
    expect(screen.queryByText(i18n.t("booking.usedOfTotal", { used: 1, total: 4 }))).toBeNull();
    expect(screen.queryByText(i18n.t("booking.daysLeft", { count: 0 }))).toBeNull();
    expect(screen.queryByText(i18n.t("booking.bookableUnit"))).toBeNull();
  });

  it("起算日を固定しているお客様は、次の期間の日付を出す（カレンダーの「次の期間」と同じ計算）", () => {
    card({ forwardOnFinalDay: true, cycleStartPinned: true });
    // 月単位の期間は応当日を含む（11/25〜12/25 の次は 12/26〜1/26。getCycleWindow）
    expect(screen.getByTestId("plan-final-day")).toHaveTextContent(
      i18n.t("booking.periodLegendNext", { start: "12/26", end: "1/26" }) + i18n.t("booking.nextPeriodCount", { count: 4 }),
    );
    const view = calendarPeriods({ ...input, cycleStartPinned: true }, oneBooking, at("2026-12-25T19:15:00+09:00"));
    expect(view?.next && [view.next.start.getDate(), view.next.end.getDate()]).toEqual([26, 27]);
  });

  it("トレーナーのお客様詳細（forwardOnFinalDay なし）は今まで通り", () => {
    card();
    expect(screen.queryByTestId("plan-final-day")).toBeNull();
    expect(screen.getByText(i18n.t("booking.usedOfTotal", { used: 1, total: 4 }))).toBeInTheDocument();
  });

  it("最終日の前の日は今まで通り（「残り1日」・予約済み 1/4）", () => {
    vi.setSystemTime(new Date("2026-12-24T10:15:00Z"));
    card({ forwardOnFinalDay: true });
    expect(screen.queryByTestId("plan-final-day")).toBeNull();
    expect(screen.getByText(i18n.t("booking.usedOfTotal", { used: 1, total: 4 }))).toBeInTheDocument();
  });

  it("「利用期間の表示」を切っているお客様には、最終日の案内も出さない", () => {
    card({ forwardOnFinalDay: true, showUsagePeriod: false });
    expect(screen.queryByTestId("plan-final-day")).toBeNull();
  });
});

describe("カレンダーの下の説明（CalendarPeriodLegend）", () => {
  it("最終日は「あと3回予約できます」ではなく「（本日まで）」と、次の期間の始まり方", () => {
    const view = calendarPeriods(input, oneBooking, at("2026-12-25T19:15:00+09:00"));
    expect(view?.finalDay).toBe(true);
    render(<CalendarPeriodLegend view={view} />);
    const legend = screen.getByTestId("calendar-period-legend");
    expect(legend).toHaveTextContent(i18n.t("booking.periodLegendFinalDay"));
    expect(legend).not.toHaveTextContent(i18n.t("booking.periodLegendRemaining", { count: 3 }));
    expect(screen.getByTestId("calendar-period-next-from-booking")).toHaveTextContent(i18n.t("booking.nextPeriodFromNextBooking"));
    cleanup();
  });

  it("前の日は今まで通り「あと3回予約できます」", () => {
    const view = calendarPeriods(input, oneBooking, at("2026-12-24T19:15:00+09:00"));
    expect(view?.finalDay).toBe(false);
    render(<CalendarPeriodLegend view={view} />);
    expect(screen.getByTestId("calendar-period-legend")).toHaveTextContent(i18n.t("booking.periodLegendRemaining", { count: 3 }));
    expect(screen.queryByTestId("calendar-period-next-from-booking")).toBeNull();
    cleanup();
  });

  it("新しい文言が5言語ともある", () => {
    for (const key of ["booking.finalDayToday", "booking.nextPeriodFromNextBooking", "booking.nextPeriodCount", "booking.periodLegendFinalDay"]) {
      for (const lng of ["ja", "en", "ko", "zh-CN", "zh-TW"]) {
        expect(i18n.t(key, { lng, end: "1/1", count: 4 }), `${lng} ${key}`).not.toBe(key);
      }
    }
  });
});
