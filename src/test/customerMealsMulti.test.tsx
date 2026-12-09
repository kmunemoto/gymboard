/**
 * お客様の食事の画面（2026-12-02）: 写真を何枚かまとめて・文章で記録・AI と会話。
 * `src/components/customer/CustomerMeals.tsx` と `src/components/customer/meals/*`。
 *
 * 宗本さん「コース料理とか…複数の画像を同時に送って、すべての画像を一度に判断できるような機能」
 * 「写真を撮り忘れた時用に、文章でも食事の内容を送れるように」「AI でお客さん会話できるように。詳細に食事の内容を聞けるように」。
 *
 * 🔴 壊しやすいもの:
 *   1. 何枚選んでも1枚しか送らない／写真ごとに別の食事の行を作る（1回の食事として分析されない）
 *   2. 11枚目以降も送る（DB の上限で記録ごと失敗する）
 *   3. 文章だけの記録で image_url を NULL にする（古いアプリの一覧が落ちる）
 *   4. 写真・文章を analyze-meal に送る（関数は行から読む。リクエストの値は信じない）
 *   5. 記録を消すとき1枚目しか Storage から消さない
 *   6. AI が記録を直したのに画面の数字が古いまま
 *   7. 送れなかった発言が消えて、書いた文も失われる
 *   8. 🔴 別の食事の会話を開いたとき、前の食事の「考えています」・返事・入力が入り込む
 *   9. 🔴 AI の分析に失敗したとき、仮の数字（500kcal）を記録に書く（2026-12-04 にクレジット切れで全部 500kcal になった）
 *  10. 分析に失敗した食事・古いアプリの仮の数字の食事を、1日の合計に入れる／やり直せない
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import i18n from "@/lib/i18n";
import { readFileSync } from "node:fs";

const UID = "941a39ea-0000-4000-8000-000000000001";
const path = (n: number) => `${UID}/1793460000000-${n}-photo.jpg`;

type Row = Record<string, unknown>;
const db = {
  meals: [] as Row[],
  chat: [] as Row[],
  uploads: [] as string[],
  removed: [] as string[][],
  inserted: [] as Row[],
  updated: [] as { id: string; patch: Row }[],
  deleted: [] as string[],
};
const invoke = vi.fn();
const toastSuccess = vi.fn();
const toastError = vi.fn();
const toastInfo = vi.fn();

vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: UID } }) }));
vi.mock("@/lib/mealImage", () => ({ prepareMealPhoto: (f: File) => Promise.resolve(f) }));
vi.mock("@/lib/tenantHelper", () => ({
  fetchMyTenantId: () => Promise.resolve("t1"),
  withTenant: (d: Row, tenantId: string) => ({ ...d, tenant_id: tenantId }),
}));
vi.mock("sonner", () => ({
  toast: {
    success: (...a: unknown[]) => toastSuccess(...a),
    error: (...a: unknown[]) => toastError(...a),
    info: (...a: unknown[]) => toastInfo(...a),
  },
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (table: string) => {
      if (table === "meals") {
        return {
          select: () => ({ order: () => Promise.resolve({ data: db.meals, error: null }) }),
          insert: (row: Row) => {
            db.inserted.push(row);
            return {
              select: () => ({
                single: () => Promise.resolve({
                  data: {
                    id: "new-meal", meal_type: "食事", analyzed: false, created_at: "2026-12-02T03:00:00Z",
                    calories: null, protein: null, fat: null, carbs: null, fiber: null, feedback: null, dishes: null, ...row,
                  },
                  error: null,
                }),
              }),
            };
          },
          update: (patch: Row) => ({
            eq: (_c: string, id: string) => {
              db.updated.push({ id, patch });
              return Promise.resolve({ error: null });
            },
          }),
          delete: () => ({
            eq: (_c: string, id: string) => {
              db.deleted.push(id);
              return Promise.resolve({ error: null });
            },
          }),
        };
      }
      if (table === "meal_ai_messages") {
        return {
          select: () => ({
            eq: (col: string, val: string) =>
              col === "user_id"
                ? { gte: () => ({ order: () => ({ limit: () => Promise.resolve({ data: db.chat, error: null }) }) }) }
                : { order: () => ({ limit: () => Promise.resolve({ data: db.chat.filter((r) => r.meal_id === val), error: null }) }) },
          }),
        };
      }
      throw new Error(`unexpected table ${table}`);
    },
    storage: {
      from: () => ({
        upload: (p: string) => {
          db.uploads.push(p);
          return Promise.resolve({ error: null });
        },
        createSignedUrls: (paths: string[]) =>
          Promise.resolve({ data: paths.map((p) => ({ path: p, signedUrl: `signed:${p}`, error: null })), error: null }),
        remove: (paths: string[]) => {
          db.removed.push(paths);
          return Promise.resolve({ error: null });
        },
      }),
    },
    functions: { invoke: (...a: unknown[]) => invoke(...a) },
  },
}));

import CustomerMeals from "@/components/customer/CustomerMeals";

const meal = (over: Row): Row => ({
  id: "m", image_url: path(0), image_urls: null, description: null, meal_type: "昼食", analyzed: true,
  created_at: "2026-12-02T03:00:00Z", calories: 700, protein: 30, fat: 20, carbs: 90, fiber: 5,
  feedback: "fb", dishes: null, ...over,
});

const file = (name: string) => new File(["x"], name, { type: "image/jpeg" });
const t = (k: string, o?: Record<string, unknown>) => i18n.t(k, o);

beforeAll(async () => {
  await i18n.changeLanguage("ja");
  Object.assign(URL, {
    createObjectURL: (f: File) => `blob:${f.name}`,
    revokeObjectURL: () => {},
  });
});
beforeEach(() => {
  db.meals = [];
  db.chat = [];
  db.uploads = [];
  db.removed = [];
  db.inserted = [];
  db.updated = [];
  db.deleted = [];
  invoke.mockReset();
  invoke.mockResolvedValue({ data: { success: true }, error: null });
  toastSuccess.mockClear();
  toastError.mockClear();
  toastInfo.mockClear();
});
afterEach(cleanup);

const renderMeals = async () => {
  render(<CustomerMeals />);
  await waitFor(() => expect(screen.queryByText(t("meals.empty"))).not.toBeNull(), { timeout: 2000 }).catch(() => undefined);
};

const pickPhotos = (files: File[]) =>
  fireEvent.change(screen.getByTestId("meal-photo-input"), { target: { files } });

const startButton = () => screen.getByRole("button", { name: t("meals.uploadDialog.startAnalysis") });

describe("🔴 写真を何枚かまとめて（1回の食事として）", () => {
  it("選んだ写真が全部並び、外せる。送ると1つの食事の行（1枚目は image_url にも）になる", async () => {
    await renderMeals();
    expect(screen.getByTestId("meal-photo-input")).toHaveAttribute("multiple");
    pickPhotos([file("a.jpg"), file("b.jpg"), file("c.jpg")]);

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(t("meals.composer.photos", { count: 3, max: 10 }))).toBeInTheDocument();
    expect(within(dialog).getAllByRole("img")).toHaveLength(3);

    // 2枚目を外す
    fireEvent.click(within(dialog).getAllByRole("button", { name: t("meals.composer.removePhotoAria") })[1]);
    expect(within(dialog).getAllByRole("img")).toHaveLength(2);

    fireEvent.click(startButton());
    await waitFor(() => expect(invoke).toHaveBeenCalled());

    expect(db.uploads).toHaveLength(2);
    expect(db.uploads[0]).toMatch(new RegExp(`^${UID}/\\d+-0-a\\.jpg$`));
    expect(db.uploads[1]).toMatch(new RegExp(`^${UID}/\\d+-1-c\\.jpg$`));
    // 🔴 写真・文章は送らない（analyze-meal は行から読む）
    const [name, opts] = invoke.mock.calls[0] as [string, { body: Row }];
    // 選んだ食事の種類も行に入れる（分析に失敗しても「昼食」などと出し、サーバーのやり直しの手がかりにする）
    expect(["朝食", "昼食", "夕食", "間食"]).toContain(opts.body.mealTypeHint);
    expect(db.inserted).toEqual([
      { user_id: UID, image_url: db.uploads[0], image_urls: db.uploads, description: null, meal_type: opts.body.mealTypeHint, tenant_id: "t1" },
    ]);
    expect(name).toBe("analyze-meal");
    expect(Object.keys(opts.body).sort()).toEqual(["askQuestions", "mealId", "mealTypeHint"]);
    expect(opts.body.mealId).toBe("new-meal");
    // AI の質問を会話に残してもらう（会話を見られる新しいアプリだけが送る）
    expect(opts.body.askQuestions).toBe(true);
  });

  it("🔴 10枚まで。溢れた分は入れず、知らせる", async () => {
    await renderMeals();
    pickPhotos(Array.from({ length: 12 }, (_, i) => file(`p${i}.jpg`)));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getAllByRole("img")).toHaveLength(10);
    expect(toastInfo).toHaveBeenCalledWith(t("meals.composer.tooManyPhotos", { max: 10, count: 2 }));
    // 10枚あれば「追加」は出さない
    expect(within(dialog).queryByRole("button", { name: t("meals.composer.addMore") })).toBeNull();
  });

  it("写真への補足（メモ）は行の description に入る", async () => {
    await renderMeals();
    pickPhotos([file("a.jpg")]);
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText(t("meals.composer.noteLabel")), { target: { value: " ご飯は大盛り " } });
    fireEvent.click(startButton());
    await waitFor(() => expect(db.inserted).toHaveLength(1));
    expect(db.inserted[0].description).toBe("ご飯は大盛り");
  });
});

describe("🔴 文章で記録（写真を撮り忘れたとき）", () => {
  it("食べたものを書くまで送れない。送ると写真なしの行（image_url は ''）になり、分析する", async () => {
    await renderMeals();
    fireEvent.click(screen.getByRole("button", { name: t("meals.recordText") }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(t("meals.composer.titleText"))).toBeInTheDocument();
    expect(startButton()).toBeDisabled();

    fireEvent.change(within(dialog).getByLabelText(t("meals.composer.textLabel")), { target: { value: "醤油ラーメンと餃子6個" } });
    expect(startButton()).toBeEnabled();
    fireEvent.click(startButton());

    await waitFor(() => expect(invoke).toHaveBeenCalled());
    expect(db.uploads).toEqual([]);
    const [, opts] = invoke.mock.calls[0] as [string, { body: Row }];
    expect(db.inserted).toEqual([
      { user_id: UID, image_url: "", image_urls: null, description: "醤油ラーメンと餃子6個", meal_type: opts.body.mealTypeHint, tenant_id: "t1" },
    ]);
    expect(toastSuccess).toHaveBeenCalledWith(t("meals.toast.textAnalyzing"));
  });
});

describe("一覧の見え方", () => {
  it("何枚かある食事は横にめくれる。文章だけの食事は文を出す。写真のメモも出す", async () => {
    db.meals = [
      meal({ id: "multi", image_urls: [path(0), path(1), path(2)] }),
      meal({ id: "text", image_url: "", description: "カレーライス大盛り" }),
      meal({ id: "memo", image_url: path(5), description: "ドレッシング半分" }),
    ];
    render(<CustomerMeals />);
    const strip = await screen.findByTestId("meal-photo-strip");
    expect(within(strip).getAllByRole("img").map((i) => i.getAttribute("src"))).toEqual([
      `signed:${path(0)}`, `signed:${path(1)}`, `signed:${path(2)}`,
    ]);
    expect(screen.getByText("1/3")).toBeInTheDocument();
    expect(screen.getByTestId("meal-text-entry")).toHaveTextContent("カレーライス大盛り");
    expect(screen.getByText("ドレッシング半分")).toBeInTheDocument();
  });

  it("🔴 消すと、写真を全部 Storage から消す", async () => {
    db.meals = [meal({ id: "multi", image_urls: [path(0), path(1), path(2)] })];
    render(<CustomerMeals />);
    await screen.findByTestId("meal-photo-strip");
    fireEvent.click(screen.getByRole("button", { name: t("common.delete") }));
    fireEvent.click(await screen.findByRole("button", { name: t("meals.deleteDialog.confirm") }));
    await waitFor(() => expect(db.deleted).toEqual(["multi"]));
    expect(db.removed).toEqual([[path(0), path(1), path(2)]]);
  });
});

describe("🔴 AI と話す（詳しく伝える・質問に答える）", () => {
  const question = "より正確に記録するために、よければ教えてください。\n・ご飯は普通盛りでしたか？";

  it("AI の質問にまだ答えていなければ、カードに質問を出す", async () => {
    db.meals = [meal({ id: "m1" })];
    db.chat = [{ meal_id: "m1", role: "assistant", content: question }];
    render(<CustomerMeals />);
    const q = await screen.findByTestId("meal-ai-question");
    expect(q).toHaveTextContent("ご飯は普通盛りでしたか？");
    expect(screen.getByRole("button", { name: t("meals.chat.answer") })).toBeInTheDocument();
  });

  it("答えると AI に送り、記録が直ったらカードの数字も直る。質問の表示は消える", async () => {
    db.meals = [meal({ id: "m1", calories: 700 })];
    db.chat = [{ id: "c1", meal_id: "m1", role: "assistant", content: question, updated_meal: false, created_at: "2026-12-02T03:01:00Z" }];
    invoke.mockResolvedValue({
      data: {
        reply: "大盛りに直しました", updated: true,
        meal: { calories: 860, protein: 32, fat: 20, carbs: 125, fiber: 5, dishes: [] },
      },
      error: null,
    });
    render(<CustomerMeals />);
    fireEvent.click(await screen.findByTestId("meal-ai-question"));

    const sheet = await screen.findByRole("dialog");
    // 2026-12-09: 板の見出しの「このやりとりは担当トレーナーも見られます」は消した（宗本さん）。文言のキーごと無い
    expect(i18n.exists("meals.chat.staffNote")).toBe(false);
    await within(sheet).findByText(/ご飯は普通盛りでしたか？/);

    fireEvent.change(within(sheet).getByLabelText(t("meals.chat.placeholder")), { target: { value: "大盛りでした" } });
    fireEvent.click(within(sheet).getByRole("button", { name: t("meals.chat.sendAria") }));

    await within(sheet).findByText("大盛りに直しました");
    expect(invoke).toHaveBeenCalledWith("meal-chat", { body: { mealId: "m1", message: "大盛りでした" } });
    expect(toastSuccess).toHaveBeenCalledWith(t("meals.chat.updatedToast"));
    expect(within(sheet).getByText(t("mealChat.updated"))).toBeInTheDocument();

    fireEvent.keyDown(sheet, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getAllByText("860").length).toBeGreaterThan(0);
    expect(screen.queryByTestId("meal-ai-question")).toBeNull();
  });

  it("🔴 送れなかったら、発言を消して書いた文を入力欄に戻し、理由を出す", async () => {
    db.meals = [meal({ id: "m1" })];
    invoke.mockResolvedValue({ data: null, error: { context: { json: () => Promise.resolve({ code: "chat_limit_day" }) } } });
    render(<CustomerMeals />);
    fireEvent.click(await screen.findByRole("button", { name: t("meals.chat.open") }));
    const sheet = await screen.findByRole("dialog");
    const box = within(sheet).getByLabelText(t("meals.chat.placeholder"));
    fireEvent.change(box, { target: { value: "これは何kcal？" } });
    fireEvent.click(within(sheet).getByRole("button", { name: t("meals.chat.sendAria") }));

    await waitFor(() => expect(toastError).toHaveBeenCalledWith(t("meals.chat.limitDay")));
    expect(box).toHaveValue("これは何kcal？");
    expect(within(sheet).queryByText("これは何kcal？", { selector: "div" })).toBeNull();
  });

  it("🔴 別の食事を開いたら、前の食事の送信中・返事・入力を持ち込まない", async () => {
    db.meals = [meal({ id: "A", meal_type: "昼食" }), meal({ id: "B", meal_type: "夕食", created_at: "2026-12-02T10:00:00Z" })];
    let finishA: (v: unknown) => void = () => {};
    invoke.mockImplementationOnce(() => new Promise((r) => { finishA = r; }));
    render(<CustomerMeals />);
    const openButtons = await screen.findAllByRole("button", { name: t("meals.chat.open") });
    // 並びは新しい順（B が先）。A を開いて送る
    fireEvent.click(openButtons[1]);
    let sheet = await screen.findByRole("dialog");
    fireEvent.change(within(sheet).getByLabelText(t("meals.chat.placeholder")), { target: { value: "Aの話" } });
    await waitFor(() => expect(within(sheet).getByRole("button", { name: t("meals.chat.sendAria") })).toBeEnabled());
    fireEvent.click(within(sheet).getByRole("button", { name: t("meals.chat.sendAria") }));
    await within(sheet).findByText(t("meals.chat.thinking"));

    // 閉じて B を開く
    fireEvent.keyDown(sheet, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(screen.getAllByRole("button", { name: t("meals.chat.open") })[0]);
    sheet = await screen.findByRole("dialog");
    expect(within(sheet).queryByText(t("meals.chat.thinking"))).toBeNull();
    expect(within(sheet).queryByText("Aの話")).toBeNull();

    // A の返事が後から届いても、B の会話には入らない
    finishA({ data: { reply: "Aへの返事", updated: false, meal: null }, error: null });
    await waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 50));
    expect(within(sheet).queryByText("Aへの返事")).toBeNull();
    expect(within(sheet).getByLabelText(t("meals.chat.placeholder"))).toHaveValue("");
  });
});

describe("分析の回数の上限", () => {
  it("🔴 上限に達したら、ダミーの数字を入れずに記録ごと取り消す（写真も片付ける）", async () => {
    invoke.mockResolvedValue({ data: null, error: { context: { json: () => Promise.resolve({ code: "analyze_limit" }) } } });
    render(<CustomerMeals />);
    await screen.findByText(t("meals.empty"));
    pickPhotos([file("a.jpg")]);
    await screen.findByRole("dialog");
    fireEvent.click(startButton());
    await waitFor(() => expect(toastError).toHaveBeenCalledWith(t("meals.toast.analyzeLimit")));
    expect(db.deleted).toEqual(["new-meal"]);
    expect(db.removed).toEqual([db.uploads]);
    expect(db.updated).toEqual([]);
  });
});

describe("🔴 AI の分析に失敗したとき（2026-12-04: クレジット切れで全部 500kcal になった）", () => {
  const DUMMY = "AI分析に一時的に接続できませんでした。ダミーデータを表示しています。";
  const failedRow = (over: Row = {}): Row =>
    meal({
      id: "failed", analyzed: false, calories: null, protein: null, fat: null, carbs: null, fiber: null, feedback: null,
      analysis_failed_at: new Date(Date.now() - 3_600_000).toISOString(), analysis_error: "ai_credit", analysis_retries: 0, ...over,
    });

  it("🔴 仮の数字を書かない。その食事は「分析できませんでした」になり、もう一度分析できる", async () => {
    invoke.mockResolvedValue({ data: null, error: { context: { json: () => Promise.resolve({ error: "クレジットが不足しています。" }) } } });
    // サーバーに届かず失敗の印も付かなかった場合（読み直しても分析中のまま）でも、この画面では失敗として出す
    db.meals = [meal({ id: "new-meal", analyzed: false, calories: null, feedback: null, created_at: new Date().toISOString() })];
    render(<CustomerMeals />);
    pickPhotos([file("a.jpg")]);
    await screen.findByRole("dialog");
    fireEvent.click(startButton());
    await waitFor(() => expect(toastError).toHaveBeenCalledWith(t("meals.toast.analysisFailed")));
    expect(db.updated).toEqual([]);
    expect(toastInfo).not.toHaveBeenCalledWith(t("meals.toast.dummyResult"));
    expect(db.deleted).toEqual([]);
    expect(await screen.findByTestId("meal-analysis-failed")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: t("meals.analysisFailed.retry") })).toBeEnabled();
  });

  it("サーバーが失敗の印を付けた食事・古いアプリの仮の数字の食事は「分析できませんでした」。数字を出さず、1日の合計に入れない", async () => {
    db.meals = [
      meal({ id: "ok", calories: 700, protein: 30, fat: 20, carbs: 90 }),
      failedRow(),
      meal({ id: "dummy", calories: 500, protein: 20, fat: 15, carbs: 60, fiber: 5, feedback: DUMMY }),
    ];
    render(<CustomerMeals />);
    expect(await screen.findAllByTestId("meal-analysis-failed")).toHaveLength(2);
    expect(screen.getAllByText("700").length).toBeGreaterThan(0);
    expect(screen.queryByText("1,200")).toBeNull();
    expect(screen.queryByText("500")).toBeNull();
    expect(screen.queryByText(DUMMY)).toBeNull();
    // 失敗した食事では AI との会話を出さない（数字が無い・偽の数字を直させない）
    expect(screen.getAllByText(t("meals.aiAdvice"))).toHaveLength(1);
  });

  it("「もう一度分析する」で analyze-meal を呼び直す（写真・文章は送らない）。通ったら知らせて読み直す", async () => {
    db.meals = [failedRow({ meal_type: "昼食" })];
    render(<CustomerMeals />);
    fireEvent.click(await screen.findByRole("button", { name: t("meals.analysisFailed.retry") }));
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith(t("meals.toast.analysisComplete")));
    expect(invoke).toHaveBeenCalledTimes(1);
    const [name, opts] = invoke.mock.calls[0] as [string, { body: Row }];
    expect(name).toBe("analyze-meal");
    expect(opts.body).toEqual({ mealId: "failed", mealTypeHint: "昼食", askQuestions: true });
    expect(db.updated).toEqual([]);
  });

  it("やり直しで回数の上限に達しても、記録は消さない（AI が使えるようになればサーバーが分析し直す）", async () => {
    invoke.mockResolvedValue({ data: null, error: { context: { json: () => Promise.resolve({ code: "analyze_limit" }) } } });
    db.meals = [failedRow()];
    render(<CustomerMeals />);
    fireEvent.click(await screen.findByRole("button", { name: t("meals.analysisFailed.retry") }));
    await waitFor(() => expect(toastError).toHaveBeenCalledWith(t("meals.toast.retryLimit")));
    expect(db.deleted).toEqual([]);
    expect(db.removed).toEqual([]);
    expect(db.updated).toEqual([]);
  });

  it("やり直しでもまた失敗したら、そう知らせる（仮の数字は書かない）", async () => {
    invoke.mockResolvedValue({ data: null, error: { context: { json: () => Promise.resolve({ error: "クレジットが不足しています。" }) } } });
    db.meals = [failedRow()];
    render(<CustomerMeals />);
    fireEvent.click(await screen.findByRole("button", { name: t("meals.analysisFailed.retry") }));
    await waitFor(() => expect(toastError).toHaveBeenCalledWith(t("meals.toast.analysisFailed")));
    expect(db.updated).toEqual([]);
  });

  it("記録から10分たっても結果も印も無い食事（分析がサーバーに届かなかった）も、もう一度分析できる。直後なら分析中のまま", async () => {
    db.meals = [
      meal({ id: "stale", analyzed: false, calories: null, feedback: null, created_at: new Date(Date.now() - 11 * 60_000).toISOString() }),
      meal({ id: "fresh", analyzed: false, calories: null, feedback: null, created_at: new Date().toISOString() }),
    ];
    render(<CustomerMeals />);
    expect(await screen.findAllByTestId("meal-analysis-failed")).toHaveLength(1);
    expect(screen.getByText(t("meals.aiAnalyzing"))).toBeInTheDocument();
  });

  it("🔴 サーバーが自動で分析し直すときだけ、そう約束する（それ以外は「もう一度分析する」を押してもらう）", async () => {
    db.meals = [
      failedRow({ id: "auto" }),
      failedRow({ id: "invalid", analysis_error: "invalid" }),
      meal({ id: "stale", analyzed: false, calories: null, feedback: null, created_at: new Date(Date.now() - 11 * 60_000).toISOString() }),
    ];
    render(<CustomerMeals />);
    expect(await screen.findAllByTestId("meal-analysis-failed")).toHaveLength(3);
    expect(screen.getAllByText(t("meals.analysisFailed.description"))).toHaveLength(1);
    expect(screen.getAllByText(t("meals.analysisFailed.descriptionManual"))).toHaveLength(2);
  });
});

describe("🔴 会話の板に食事の写真を出す（2026-12-09 宗本さん「質問に答えるときに全体を見られるように。それお願いします」）", () => {
  const question = "より正確に記録するために、よければ教えてください。\n・ご飯は普通盛りでしたか？";
  const chatRow = (mealId: string) => ({
    id: `c-${mealId}`, meal_id: mealId, role: "assistant", content: question, updated_meal: false, created_at: "2026-12-02T03:01:00Z",
  });
  const openChat = async () => {
    render(<CustomerMeals />);
    fireEvent.click(await screen.findByTestId("meal-ai-question"));
    return screen.findByRole("dialog"); // 板（Radix）。全体表示を開くと dialog が2つになるので、先に取っておく
  };

  it("見出しに、食事の写真が小さく出る（何枚かあれば枚数つき）", async () => {
    db.meals = [meal({ id: "m1", image_urls: [path(0), path(1), path(2)] })];
    db.chat = [chatRow("m1")];
    const sheet = await openChat();
    const thumb = within(sheet).getByTestId("meal-chat-photo");
    expect(thumb.querySelector("img")).toHaveAttribute("src", `signed:${path(0)}`);
    expect(thumb).toHaveTextContent("3");
    expect(thumb).toHaveAccessibleName(t("meals.photoViewer.open"));
  });

  it("1枚なら枚数は出さない。文章だけの記録（写真なし）には出さない", async () => {
    db.meals = [meal({ id: "m1", image_url: path(0), image_urls: null })];
    db.chat = [chatRow("m1")];
    const sheet = await openChat();
    expect(within(sheet).getByTestId("meal-chat-photo")).toHaveTextContent("");
    cleanup();

    db.meals = [meal({ id: "t1", image_url: "", image_urls: null, description: "醤油ラーメンと餃子6個" })];
    db.chat = [chatRow("t1")];
    const sheet2 = await openChat();
    expect(within(sheet2).queryByTestId("meal-chat-photo")).toBeNull();
  });

  it("🔴 押すと、全体表示が**板の中**に開く（板の外だと Radix が「外」と見なして押せない）。全部の写真が並ぶ", async () => {
    db.meals = [meal({ id: "m1", image_urls: [path(0), path(1), path(2)] })];
    db.chat = [chatRow("m1")];
    const sheet = await openChat();
    fireEvent.click(within(sheet).getByTestId("meal-chat-photo"));
    const viewer = screen.getByTestId("meal-photo-viewer");
    expect(sheet.contains(viewer)).toBe(true);
    expect(within(viewer).getAllByRole("img").map((i) => i.getAttribute("src"))).toEqual([
      `signed:${path(0)}`, `signed:${path(1)}`, `signed:${path(2)}`,
    ]);
    expect(screen.getByTestId("meal-photo-viewer-counter")).toHaveTextContent("1/3");
  });

  it("🔴 Escape は、全体表示だけを閉じる（板は残る）。もう一度押すと板が閉じる", async () => {
    db.meals = [meal({ id: "m1", image_urls: [path(0), path(1)] })];
    db.chat = [chatRow("m1")];
    const sheet = await openChat();
    fireEvent.click(within(sheet).getByTestId("meal-chat-photo"));
    expect(screen.getByTestId("meal-photo-viewer")).toBeInTheDocument();

    // Radix は document で Escape を見る。全体表示は window で見る（document のあとに届く）
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByTestId("meal-photo-viewer")).toBeNull();
    expect(screen.getByTestId("meal-chat-photo")).toBeInTheDocument(); // 板は残っている

    fireEvent.keyDown(document.body, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("meal-chat-photo")).toBeNull());
  });

  it("全体表示の × で閉じても、板は残る（入力欄はそのまま）", async () => {
    db.meals = [meal({ id: "m1", image_urls: [path(0), path(1)] })];
    db.chat = [chatRow("m1")];
    const sheet = await openChat();
    fireEvent.click(within(sheet).getByTestId("meal-chat-photo"));
    fireEvent.click(screen.getByTestId("meal-photo-viewer-close"));
    expect(screen.queryByTestId("meal-photo-viewer")).toBeNull();
    expect(within(sheet).getByLabelText(t("meals.chat.placeholder"))).toBeInTheDocument();
  });

  it("つなぎ方: 板の中に出す（ref・container）・Escape を板に渡さない・写真は共通の関数で作る", () => {
    const strip = (f: string) =>
      readFileSync(f, "utf8").replace(/\{\/\*[\s\S]*?\*\/\}/g, "").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    const sheet = strip("src/components/customer/meals/MealChatSheet.tsx");
    expect(sheet).toContain("ref={setContentEl}");
    expect(sheet).toContain("container={contentEl}");
    expect(sheet).toContain("onEscapeKeyDown");
    expect(sheet).toContain("if (viewerAt !== null) e.preventDefault();");
    const meals = strip("src/components/customer/CustomerMeals.tsx");
    expect(meals).toContain("photos: mealPhotoDisplayUrls(meal)");
    expect(meals).toContain("urls={mealPhotoDisplayUrls(meal)}");
    expect(strip("src/components/trainer/clientDetail/ClientMealCard.tsx")).toContain("urls={mealPhotoDisplayUrls(meal)}");
  });
});

describe("会話の板の見出し（2026-12-09）", () => {
  it("食事の名前（種類・日時）だけ。「このやりとりはトレーナーも見られます」の注意書きは出さない（宗本さん）", () => {
    const code = readFileSync("src/components/customer/meals/MealChatSheet.tsx", "utf8")
      .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\/\/.*$/gm, "");
    expect(code).not.toContain("staffNote");
    expect(code).toContain('<SheetDescription className="text-xs">{meal?.label}</SheetDescription>');
  });
});
