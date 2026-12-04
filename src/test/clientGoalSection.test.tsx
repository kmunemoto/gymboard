/**
 * カルテの「目標・トレーニング目的」の画面（2026-12-04〜 画像を付けられる）。
 * `src/components/trainer/clientDetail/ClientGoalSection.tsx`。置き場・DB の決まりは clientGoalImages.test.ts。
 *
 * 🔴 壊しやすいもの:
 *   1. 選んだだけ・やめたのに、画像を置き場に上げてしまう（どの目標にも付かないごみ）
 *   2. 行の保存に失敗したのに、上げた画像を残す
 *   3. 外した画像を、保存する前に消す（やめたのに画像が消える）
 *   4. 6枚を超えて付けられる
 *   5. 画像だけの目標（文章なし）が「未設定」に見える
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import i18n from "@/lib/i18n";

const T = "00000000-0000-4000-8000-00000000000a";
const C = "00000000-0000-4000-8000-0000000000c1";
const P = (n: number) => `${T}/${C}/00000000-0000-4000-8000-${String(n).padStart(12, "0")}.jpg`;

const m = vi.hoisted(() => ({
  upload: vi.fn(),
  remove: vi.fn(),
  sign: vi.fn(),
  update: vi.fn(),
  updatedWhere: [] as [string, string][],
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  toastInfo: vi.fn(),
  order: [] as string[],
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (table: string) => ({
      update: (patch: Record<string, unknown>) => ({
        eq: (col: string, val: string) => {
          m.order.push(`update:${table}`);
          m.updatedWhere.push([col, val]);
          return Promise.resolve(m.update(table, patch));
        },
      }),
    }),
  },
}));
vi.mock("sonner", () => ({
  toast: {
    success: (...a: unknown[]) => m.toastSuccess(...a),
    error: (...a: unknown[]) => m.toastError(...a),
    info: (...a: unknown[]) => m.toastInfo(...a),
  },
}));
vi.mock("@/lib/clientGoalImages", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/clientGoalImages")>()),
  uploadClientGoalImage: (...a: unknown[]) => m.upload(...a),
  removeClientGoalImages: (...a: unknown[]) => {
    m.order.push("remove");
    return m.remove(...a);
  },
  signClientGoalImageUrls: (...a: unknown[]) => m.sign(...a),
}));

import { ClientGoalSection } from "@/components/trainer/clientDetail/ClientGoalSection";

const t = (k: string, o?: Record<string, unknown>) => i18n.t(k, o);
const file = (name: string) => new File(["x"], name, { type: "image/jpeg" });
const onSaved = vi.fn();

const renderSection = (goal: string, imagePaths: string[], tenantId: string | null = T) =>
  render(<ClientGoalSection clientId={C} tenantId={tenantId} goal={goal} imagePaths={imagePaths} onSaved={onSaved} />);

const pick = (files: File[]) =>
  fireEvent.change(screen.getByTestId("client-goal-image-input"), { target: { files } });

let objectUrls = 0;
beforeAll(async () => {
  await i18n.changeLanguage("ja");
});
beforeEach(() => {
  for (const f of [m.upload, m.remove, m.sign, m.update, m.toastSuccess, m.toastError, m.toastInfo, onSaved]) f.mockReset();
  m.updatedWhere = [];
  m.order = [];
  objectUrls = 0;
  Object.assign(URL, {
    createObjectURL: vi.fn(() => `blob:new-${++objectUrls}`),
    revokeObjectURL: vi.fn(),
  });
  m.sign.mockImplementation((paths: string[]) => Promise.resolve(new Map(paths.map((p) => [p, `signed:${p}`]))));
  let n = 100;
  m.upload.mockImplementation(() => Promise.resolve(P(++n)));
  m.remove.mockResolvedValue(undefined);
  m.update.mockReturnValue({ error: null });
});
afterEach(cleanup);

describe("見え方", () => {
  it("目標が無ければ「未設定」。置き場には何も聞かない", () => {
    renderSection("", []);
    expect(screen.getByText(t("clientDetail.goalEmpty"))).toBeInTheDocument();
    expect(m.sign).not.toHaveBeenCalled();
  });

  it("文章と画像を出す（画像はまとめて1回で署名する）", async () => {
    renderSection("体脂肪率15%以下", [P(1), P(2)]);
    expect(screen.getByText("体脂肪率15%以下")).toBeInTheDocument();
    const grid = await screen.findByTestId("client-goal-images");
    await waitFor(() => expect(within(grid).getAllByRole("img")).toHaveLength(2));
    expect(within(grid).getAllByRole("img").map((i) => i.getAttribute("src"))).toEqual([`signed:${P(1)}`, `signed:${P(2)}`]);
    expect(m.sign).toHaveBeenCalledTimes(1);
    expect(m.sign).toHaveBeenCalledWith([P(1), P(2)]);
  });

  it("🔴 画像だけの目標（文章なし）も「未設定」にしない", async () => {
    renderSection("", [P(1)]);
    expect(screen.queryByText(t("clientDetail.goalEmpty"))).toBeNull();
    expect(await screen.findByTestId("client-goal-images")).toBeInTheDocument();
  });

  it("画像を押すと大きく見られる。前後に送れる", async () => {
    renderSection("目標", [P(1), P(2)]);
    const grid = await screen.findByTestId("client-goal-images");
    await waitFor(() => expect(within(grid).getAllByRole("img")).toHaveLength(2));
    fireEvent.click(screen.getByRole("button", { name: t("clientDetail.goalImageOpen", { n: 2, count: 2 }) }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("img")).toHaveAttribute("src", `signed:${P(2)}`);
    expect(within(dialog).getByText("2/2")).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: t("clientDetail.goalImageNext") }));
    expect(within(dialog).getByRole("img")).toHaveAttribute("src", `signed:${P(1)}`);
  });
});

describe("🔴 画像を付けて保存する", () => {
  it("選んだ画像は保存のときに上げる。文章と画像のパスを1回で保存する", async () => {
    renderSection("目標", [P(1)]);
    fireEvent.click(screen.getByText(t("clientDetail.goalTapEdit")));
    pick([file("a.jpg"), file("b.jpg")]);
    expect(m.upload).not.toHaveBeenCalled();
    expect(screen.getByText(t("clientDetail.goalImagesLabel", { count: 3, max: 6 }))).toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText(t("clientDetail.goalPlaceholder")), { target: { value: " 体脂肪率15%以下 " } });
    fireEvent.click(screen.getByRole("button", { name: t("common.save") }));

    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(m.upload).toHaveBeenCalledTimes(2);
    for (const call of m.upload.mock.calls) {
      expect(call[1]).toBe(T);
      expect(call[2]).toBe(C);
    }
    expect(m.update).toHaveBeenCalledWith("profiles", { training_goal: "体脂肪率15%以下", training_goal_images: [P(1), P(101), P(102)] });
    expect(m.updatedWhere).toEqual([["user_id", C]]);
    expect(onSaved).toHaveBeenCalledWith("体脂肪率15%以下", [P(1), P(101), P(102)]);
    expect(m.toastSuccess).toHaveBeenCalledWith(t("clientDetail.goalSavedToast"));
    // 何も外していないので、消さない
    expect(m.remove).toHaveBeenCalledWith([]);
  });

  it("🔴 外した画像は、保存できてから消す", async () => {
    renderSection("目標", [P(1), P(2)]);
    fireEvent.click(screen.getByText(t("clientDetail.goalTapEdit")));
    const draft = screen.getByTestId("client-goal-draft-images");
    fireEvent.click(within(draft).getAllByRole("button", { name: t("clientDetail.goalRemoveImageAria") })[0]);
    fireEvent.click(screen.getByRole("button", { name: t("common.save") }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith("目標", [P(2)]));
    expect(m.update).toHaveBeenCalledWith("profiles", { training_goal: "目標", training_goal_images: [P(2)] });
    expect(m.order).toEqual(["update:profiles", "remove"]);
    expect(m.remove).toHaveBeenCalledWith([P(1)]);
    expect(m.upload).not.toHaveBeenCalled();
  });

  it("🔴 やめたら、上げない・消さない・変えない", async () => {
    renderSection("目標", [P(1)]);
    fireEvent.click(screen.getByText(t("clientDetail.goalTapEdit")));
    pick([file("a.jpg")]);
    fireEvent.click(within(screen.getByTestId("client-goal-draft-images")).getAllByRole("button", { name: t("clientDetail.goalRemoveImageAria") })[0]);
    fireEvent.click(screen.getByRole("button", { name: t("common.cancelShort") }));
    expect(m.upload).not.toHaveBeenCalled();
    expect(m.remove).not.toHaveBeenCalled();
    expect(m.update).not.toHaveBeenCalled();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:new-1");
    // 元の表示に戻る
    expect(await screen.findByTestId("client-goal-images")).toBeInTheDocument();
  });

  it("🔴 6枚まで。溢れた分は入れず、知らせる。6枚あれば「追加」を出さない", () => {
    renderSection("目標", [P(1), P(2), P(3), P(4), P(5)]);
    fireEvent.click(screen.getByText(t("clientDetail.goalTapEdit")));
    pick([file("a.jpg"), file("b.jpg"), file("c.jpg")]);
    expect(m.toastInfo).toHaveBeenCalledWith(t("clientDetail.goalTooManyImages", { max: 6, count: 2 }));
    expect(screen.getByText(t("clientDetail.goalImagesLabel", { count: 6, max: 6 }))).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: t("clientDetail.goalAddImage") })).toBeNull();
  });

  it("🔴 画像を上げられなかったら、上げた分を片付けて、行は変えない", async () => {
    m.upload.mockReset();
    m.upload.mockResolvedValueOnce(P(101)).mockRejectedValueOnce(new Error("storage down"));
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    renderSection("目標", []);
    fireEvent.click(screen.getByText(t("clientDetail.goalTapEdit")));
    pick([file("a.jpg"), file("b.jpg")]);
    fireEvent.click(screen.getByRole("button", { name: t("common.save") }));
    await waitFor(() => expect(m.toastError).toHaveBeenCalledWith(t("clientDetail.goalImageUploadFailed")));
    expect(m.update).not.toHaveBeenCalled();
    expect(m.remove).toHaveBeenCalledWith([P(101)]);
    expect(onSaved).not.toHaveBeenCalled();
    // 編集は続けられる（選んだ画像も残っている）
    expect(screen.getByText(t("clientDetail.goalImagesLabel", { count: 2, max: 6 }))).toBeInTheDocument();
    errorLog.mockRestore();
  });

  it("🔴 行を保存できなかったら、上げた画像を片付ける。外した画像は消さない", async () => {
    m.update.mockReturnValue({ error: { message: "denied" } });
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    renderSection("目標", [P(1)]);
    fireEvent.click(screen.getByText(t("clientDetail.goalTapEdit")));
    fireEvent.click(within(screen.getByTestId("client-goal-draft-images")).getAllByRole("button", { name: t("clientDetail.goalRemoveImageAria") })[0]);
    pick([file("a.jpg")]);
    fireEvent.click(screen.getByRole("button", { name: t("common.save") }));
    await waitFor(() => expect(m.toastError).toHaveBeenCalledWith(t("clientDetail.goalSaveFailed")));
    expect(m.remove).toHaveBeenCalledTimes(1);
    expect(m.remove).toHaveBeenCalledWith([P(101)]);
    expect(onSaved).not.toHaveBeenCalled();
    errorLog.mockRestore();
  });

  it("どのジムを開いているか分からなければ、上げずに知らせる", async () => {
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    renderSection("", [], null);
    fireEvent.click(screen.getByRole("button", { name: t("clientDetail.goalSetBtn") }));
    pick([file("a.jpg")]);
    fireEvent.click(screen.getByRole("button", { name: t("common.save") }));
    await waitFor(() => expect(m.toastError).toHaveBeenCalledWith(t("clientDetail.goalImageUploadFailed")));
    expect(m.upload).not.toHaveBeenCalled();
    expect(m.update).not.toHaveBeenCalled();
    errorLog.mockRestore();
  });

  it("画像の無い保存は、置き場に何も聞かない（今まで通り文章だけ）", async () => {
    renderSection("", []);
    fireEvent.click(screen.getByRole("button", { name: t("clientDetail.goalSetBtn") }));
    fireEvent.change(screen.getByPlaceholderText(t("clientDetail.goalPlaceholder")), { target: { value: "姿勢改善" } });
    fireEvent.click(screen.getByRole("button", { name: t("common.save") }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith("姿勢改善", []));
    expect(m.upload).not.toHaveBeenCalled();
    expect(m.update).toHaveBeenCalledWith("profiles", { training_goal: "姿勢改善", training_goal_images: [] });
  });
});
