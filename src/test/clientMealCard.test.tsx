/**
 * トレーナーのお客様詳細の食事（2026-12-02）: 写真が何枚か・文章だけの記録・お客様のメモ・AI とのやりとり（読むだけ）。
 * `src/components/trainer/clientDetail/ClientMealCard.tsx`
 *
 * 🔴 壊しやすいもの:
 *   1. 何枚あっても1枚目しか出ない／文章だけの記録が壊れた画像になる
 *   2. 一覧を開くたびに全部の食事の会話を読む（開いたときだけ読む）
 *   3. やりとりで、どちらがお客様でどちらが AI か分からない
 *   4. 🔴 分析に失敗した食事・古いアプリが書いた仮の数字（500kcal）を、本物の数字として出す（2026-12-04）
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, within } from "@testing-library/react";
import i18n from "@/lib/i18n";
import type { MealRecord } from "@/components/trainer/clientDetail/types";

const fetchMealChat = vi.fn();
vi.mock("@/lib/mealChat", () => ({ fetchMealChat: (...a: unknown[]) => fetchMealChat(...a) }));

import { ClientMealCard } from "@/components/trainer/clientDetail/ClientMealCard";

const base: MealRecord = {
  id: "m1", image_url: "u/1-0-a.jpg", image_urls: null, description: null, meal_type: "昼食",
  calories: 700, protein: 30, fat: 20, carbs: 90, fiber: 5, feedback: "fb", analyzed: true,
  created_at: "2026-12-02T03:00:00Z", resolved_image_url: "signed:a", resolved_image_urls: ["signed:a"],
};

beforeAll(async () => {
  await i18n.changeLanguage("ja");
});
beforeEach(() => {
  fetchMealChat.mockReset();
  fetchMealChat.mockResolvedValue([]);
});
afterEach(cleanup);

describe("写真・文章の見え方", () => {
  it("何枚かあれば全部（横にめくれる）", () => {
    render(<ClientMealCard meal={{
      ...base, image_urls: ["u/1-0-a.jpg", "u/1-1-b.jpg"], resolved_image_urls: ["signed:a", "signed:b"],
    }} />);
    const strip = screen.getByTestId("meal-photo-strip");
    expect(within(strip).getAllByRole("img").map((i) => i.getAttribute("src"))).toEqual(["signed:a", "signed:b"]);
    expect(screen.getByText("1/2")).toBeInTheDocument();
  });

  it("1枚なら今まで通り1枚", () => {
    render(<ClientMealCard meal={base} />);
    expect(screen.queryByTestId("meal-photo-strip")).toBeNull();
    expect(screen.getByRole("img", { name: i18n.t("clientDetail.mealPhotoAlt") })).toHaveAttribute("src", "signed:a");
  });

  it("🔴 文章だけの記録は、画像を出さずに文を出す", () => {
    render(<ClientMealCard meal={{ ...base, image_url: "", description: "ラーメンと餃子", resolved_image_url: "", resolved_image_urls: [] }} />);
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.getByText("ラーメンと餃子")).toBeInTheDocument();
  });

  it("写真にお客様のメモがあれば出す", () => {
    render(<ClientMealCard meal={{ ...base, description: "ご飯は大盛り" }} />);
    expect(screen.getByText(i18n.t("clientDetail.mealMemo"))).toBeInTheDocument();
    expect(screen.getByText("ご飯は大盛り")).toBeInTheDocument();
  });
});

describe("🔴 AI とのやりとり（読むだけ）", () => {
  it("開くまで読まない。開いたら読み、お客様と AI を名前で分けて出す", async () => {
    fetchMealChat.mockResolvedValue([
      { id: "1", meal_id: "m1", role: "assistant", content: "ご飯は普通盛り？", updated_meal: false, created_at: "x" },
      { id: "2", meal_id: "m1", role: "user", content: "大盛りでした", updated_meal: false, created_at: "y" },
      { id: "3", meal_id: "m1", role: "assistant", content: "直しました", updated_meal: true, created_at: "z" },
    ]);
    render(<ClientMealCard meal={base} />);
    expect(fetchMealChat).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: i18n.t("clientDetail.mealChatShow") }));
    const log = await screen.findByTestId("meal-chat-log");
    expect(fetchMealChat).toHaveBeenCalledWith("m1");
    expect(within(log).getAllByText(i18n.t("mealChat.customer"))).toHaveLength(1);
    expect(within(log).getAllByText(i18n.t("mealChat.ai"))).toHaveLength(2);
    expect(within(log).getByText("大盛りでした")).toBeInTheDocument();
    expect(within(log).getByText(i18n.t("mealChat.updated"))).toBeInTheDocument();
    // スタッフの画面では「あなた」とは書かない
    expect(within(log).queryByText(i18n.t("mealChat.you"))).toBeNull();
  });

  it("やりとりが無ければ、無いと出す", async () => {
    render(<ClientMealCard meal={base} />);
    fireEvent.click(screen.getByRole("button", { name: i18n.t("clientDetail.mealChatShow") }));
    expect(await screen.findByText(i18n.t("clientDetail.mealChatEmpty"))).toBeInTheDocument();
  });

  it("分析が終わっていない食事には、やりとりの欄を出さない", () => {
    render(<ClientMealCard meal={{ ...base, analyzed: false, created_at: new Date().toISOString() }} />);
    expect(screen.getByText(i18n.t("clientDetail.aiAnalyzing"))).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: i18n.t("clientDetail.mealChatShow") })).toBeNull();
  });
});

describe("🔴 分析に失敗した食事（2026-12-04）", () => {
  it("サーバーが失敗の印を付けた食事は「分析できませんでした」（分析中のぐるぐるにしない）", () => {
    render(<ClientMealCard meal={{
      ...base, analyzed: false, calories: null, feedback: null,
      analysis_failed_at: new Date(Date.now() - 3_600_000).toISOString(), analysis_error: "ai_credit", analysis_retries: 0,
    }} />);
    expect(screen.getByTestId("client-meal-analysis-failed")).toBeInTheDocument();
    expect(screen.getByText(i18n.t("clientDetail.mealAnalysisFailed"))).toBeInTheDocument();
    // サーバーが分析し直すので、そう書く
    expect(screen.getByText(i18n.t("clientDetail.mealAnalysisFailedNote"))).toBeInTheDocument();
    expect(screen.queryByText(i18n.t("clientDetail.aiAnalyzing"))).toBeNull();
  });

  it("古いアプリが書いた仮の数字（500kcal）は数字もアドバイスも出さない", () => {
    const dummy = "AI分析に一時的に接続できませんでした。ダミーデータを表示しています。";
    render(<ClientMealCard meal={{ ...base, calories: 500, protein: 20, fat: 15, carbs: 60, fiber: 5, feedback: dummy }} />);
    expect(screen.getByTestId("client-meal-analysis-failed")).toBeInTheDocument();
    expect(screen.queryByText("500")).toBeNull();
    expect(screen.queryByText(dummy)).toBeNull();
    expect(screen.queryByText(i18n.t("clientDetail.mealChatShow"))).toBeNull();
    // 印が無い（サーバーはやり直さない）ので、「自動で」とは書かない
    expect(screen.getByText(i18n.t("clientDetail.mealAnalysisFailedNoteManual"))).toBeInTheDocument();
    expect(screen.queryByText(i18n.t("clientDetail.mealAnalysisFailedNote"))).toBeNull();
  });
});
