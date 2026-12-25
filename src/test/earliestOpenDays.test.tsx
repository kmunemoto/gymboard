/**
 * 予約カレンダーの上の「いちばん早い空き」（2026-12-25）。
 *
 * 宗本さん（予約画面のスクリーンショット）「これ見たら、お客様やる気失せるかな」。
 * 年末で、開いた月に選べる日が2日しか無く、どちらも残1だった。翌月は空きが多いのに、
 * 最初の画面で「取れない」と思って閉じてしまう。先の空きを最初に見える所に出す。
 *
 * - 判定はカレンダーの「残N」と同じ関数（badgeFor）。別に数えると食い違う
 * - 自分の予約がもうある日・回数の上限で取れない日は飛ばす
 * - 残り枠を出している店だけ（店の設定 show_remaining_slots）
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { readFileSync } from "node:fs";
import i18n from "@/lib/i18n";
import { formatDate } from "@/lib/dateFormat";
import { earliestOpenDays, type DayRemainingBadge } from "@/lib/dayRemainingSlots";
import EarliestOpenDays from "@/components/booking/EarliestOpenDays";

afterEach(cleanup);

/** スクリーンショットの年末年始（御所南・トレーニング）と同じ並び */
const SCREEN: Record<string, DayRemainingBadge> = {
  "2026-12-26": { kind: "remaining", count: 1, few: true, last: true },
  "2026-12-27": { kind: "full" },
  "2026-12-28": { kind: "full" },
  "2026-12-29": { kind: "remaining", count: 1, few: true, last: true },
  "2026-12-30": { kind: "full" },
  "2026-12-31": { kind: "full" },
  "2027-01-01": { kind: "full" },
  "2027-01-02": { kind: "remaining", count: 1, few: true, last: true },
  "2027-01-03": { kind: "remaining", count: 1, few: true, last: true },
  "2027-01-05": { kind: "remaining", count: 2, few: true, last: false },
};
const badgeFor = (key: string): DayRemainingBadge => SCREEN[key] ?? null;
const none = () => false;

describe("いちばん早い空き（earliestOpenDays）", () => {
  it("空きのある日を早い順に3つ（満・何も出ない日は飛ばす。月をまたぐ）", () => {
    expect(earliestOpenDays("2026-12-25", "2027-01-25", badgeFor, none)).toEqual(["2026-12-26", "2026-12-29", "2027-01-02"]);
  });

  it("自分の予約がある日・回数の上限で取れない日（skip）は飛ばす", () => {
    const skip = (k: string) => k === "2026-12-26" || k === "2026-12-29";
    expect(earliestOpenDays("2026-12-25", "2027-01-25", badgeFor, skip)).toEqual(["2027-01-02", "2027-01-03", "2027-01-05"]);
  });

  it("予約できる範囲（to）の外は出さない。見つからなければ空", () => {
    expect(earliestOpenDays("2026-12-25", "2026-12-28", badgeFor, none)).toEqual(["2026-12-26"]);
    expect(earliestOpenDays("2026-12-27", "2026-12-28", badgeFor, none)).toEqual([]);
    expect(earliestOpenDays("2027-01-10", "2027-01-01", badgeFor, none)).toEqual([]);
  });

  it("件数を変えられる。見つかったら、それ以上は数えない", () => {
    const seen: string[] = [];
    const spy = (k: string) => { seen.push(k); return badgeFor(k); };
    expect(earliestOpenDays("2026-12-25", "2027-01-25", spy, none, 1)).toEqual(["2026-12-26"]);
    expect(seen).toEqual(["2026-12-25", "2026-12-26"]);
  });
});

describe("いちばん早い空きの表示（EarliestOpenDays）", () => {
  it("日付を並べ、押すとその日を返す", () => {
    const onPick = vi.fn();
    render(<EarliestOpenDays days={["2026-12-26", "2027-01-02"]} onPick={onPick} />);
    expect(screen.getByText(i18n.t("booking.earliestOpenTitle"))).toBeInTheDocument();
    fireEvent.click(screen.getByText(formatDate(new Date("2027-01-02T00:00:00"), "slashMonthDayDow")));
    expect(onPick).toHaveBeenCalledWith("2027-01-02");
  });

  it("1日も無ければ何も出さない（「空きがありません」とは書かない）", () => {
    const { container } = render(<EarliestOpenDays days={[]} onPick={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("見出しの文言が5言語ともある", () => {
    for (const lng of ["ja", "en", "ko", "zh-CN", "zh-TW"]) {
      expect(i18n.t("booking.earliestOpenTitle", { lng }), lng).not.toBe("booking.earliestOpenTitle");
    }
  });
});

describe("予約画面へのつなぎ込み（ソース）", () => {
  const src = readFileSync("src/components/customer/CustomerBooking.tsx", "utf8");

  it("残り枠を出している店だけ・予約の変更中は出さない。カレンダーと同じ判定・自分の事情で飛ばす", () => {
    expect(src).toMatch(/\{showRemaining && !rescheduleTarget && \(\s*<EarliestOpenDays/);
    expect(src).toContain(
      "earliestOpenDays(getJSTToday(), maxBookableKey, remainingBadgeFor, (k) => hasOwnBookingOn(k) || isPlanLimitReachedOn(k))",
    );
  });

  it("押したら、その日の月を開いて、カレンダーで選んだのと同じ処理で選ぶ", () => {
    expect(src).toContain("onPick={(key) => { const d = new Date(`${key}T00:00:00`); setCalMonth(d); selectDay(d); }}");
    expect(src).toMatch(/onSelect=\{selectDay\}\s*month=\{calMonth\}\s*onMonthChange=\{setCalMonth\}/);
  });
});
