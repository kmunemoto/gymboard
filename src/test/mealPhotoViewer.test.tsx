/**
 * 食事の写真を、切り取らずに全体で見る（2026-12-09 宗本さん「画像をタップしたら、画像全体の画像が見れるようにして欲しい」）。
 * `src/components/meals/MealPhotoStrip.tsx`（カードの写真）・`MealPhotoViewer.tsx`（全体表示）
 *
 * 🔴 壊しやすいもの:
 *   1. 押しても全体が出ない／出ても切れている（カードと同じ object-cover のまま）
 *   2. 何枚かの食事で、押した写真ではなく1枚目から始まる
 *   3. 閉じられない（×・背景・Escape のどれか）／写真そのものを押して閉じてしまう
 *   4. 閉じたあと、背後の一覧がスクロールできないまま（body の overflow を戻し忘れ）
 *   5. カードの見た目（高さ・切り取り）が変わる、既存の「n/N」が消える
 *   6. 5言語のどれかで文言が欠ける
 */
import { describe, it, expect, afterEach, beforeAll } from "vitest";
import { render, screen, cleanup, fireEvent, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import i18n from "@/lib/i18n";
import { MealPhotoStrip } from "@/components/meals/MealPhotoStrip";

const alt = (n: number, count: number) => (count > 1 ? `photo ${n}/${count}` : "photo");
// 🔴 画面の文言は i18n から引く（リテラルで断言しない。src/test/forkHostileTests.test.ts）
const tr = (k: string) => i18n.t(k);
/** 「写真を全体で見る」の押せる写真（何枚かあるときは末尾に（n/N）が付くので、前方一致で探す） */
const openButtons = () => screen.getAllByRole("button", { name: (name) => name.startsWith(tr("meals.photoViewer.open")) });

beforeAll(async () => {
  await i18n.changeLanguage("ja");
});
afterEach(() => {
  cleanup();
  document.body.style.overflow = "";
});

const ONE = ["signed:a"];
const THREE = ["signed:a", "signed:b", "signed:c"];
const open = (i = 0) => fireEvent.click(openButtons()[i]);
const viewer = () => screen.getByTestId("meal-photo-viewer");
const shown = () => within(viewer()).getAllByRole("img").map((el) => el.getAttribute("src"));

describe("カードの写真（見た目は今まで通り）", () => {
  it("1枚: 高さの枠いっぱいに敷く（object-cover）。押せる印が出る", () => {
    render(<MealPhotoStrip urls={ONE} heightClass="h-48" alt={alt} />);
    const img = screen.getByAltText("photo");
    expect(img.className).toContain("object-cover");
    expect(img.className).toContain("h-48");
    expect(screen.getByTestId("meal-photo-expand-hint")).toHaveAttribute("aria-hidden", "true");
    expect(screen.queryByTestId("meal-photo-viewer")).toBeNull();
  });

  it("何枚か: 横にめくれる・「n/N」は今まで通り・どの写真も押せる", () => {
    render(<MealPhotoStrip urls={THREE} heightClass="h-40" alt={alt} />);
    const strip = screen.getByTestId("meal-photo-strip");
    expect(strip.className).toContain("snap-x");
    expect(strip.className).toContain("h-40");
    expect(within(strip).getAllByRole("img").map((i) => i.getAttribute("src"))).toEqual(THREE);
    expect(screen.getByText("1/3")).toBeInTheDocument();
    expect(openButtons()).toHaveLength(3);
  });
});

describe("押すと、切り取らずに全体を見られる", () => {
  it("1枚: 押すと全画面で出て、全体（object-contain）を見せる。カードのほうは変わらない", () => {
    render(<MealPhotoStrip urls={ONE} heightClass="h-48" alt={alt} />);
    open();
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveAttribute("aria-modal", "true");
    const full = within(dialog).getByAltText("photo");
    expect(full).toHaveAttribute("src", "signed:a");
    expect(full.className).toContain("object-contain");
    expect(full.className).not.toContain("object-cover");
    // 1枚のときは、枚数も前後の矢印も出さない
    expect(screen.getByTestId("meal-photo-viewer-counter")).toHaveTextContent("");
    expect(screen.queryByRole("button", { name: tr("meals.photoViewer.prev") })).toBeNull();
    expect(screen.queryByRole("button", { name: tr("meals.photoViewer.next") })).toBeNull();
    // カードの写真は切り取りのまま
    expect(screen.getAllByAltText("photo").some((i) => i.className.includes("object-cover"))).toBe(true);
  });

  it("🔴 カードの外（document.body）に出す。カードの transform の中だと、画面ではなくカードに対して置かれてしまう", () => {
    const { container } = render(<MealPhotoStrip urls={ONE} heightClass="h-48" alt={alt} />);
    open();
    expect(container.contains(viewer())).toBe(false);
    expect(document.body.contains(viewer())).toBe(true);
    expect(viewer().className).toContain("fixed");
    expect(viewer().className).toContain("inset-0");
    // 下から出る板・ダイアログ（z-50）より上
    expect(viewer().className).toContain("z-[70]");
  });

  it("🔴 何枚か: 押した写真から始まる（1枚目ではない）。全部の写真が並び、全体で見せる", () => {
    render(<MealPhotoStrip urls={THREE} heightClass="h-48" alt={alt} />);
    open(2);
    expect(shown()).toEqual(THREE);
    expect(within(viewer()).getAllByRole("img").every((i) => i.className.includes("object-contain"))).toBe(true);
    expect(screen.getByTestId("meal-photo-viewer-counter")).toHaveTextContent("3/3");
  });

  it("何枚か: 1枚目から始めたときは「前へ」が無く、最後では「次へ」が無い。前後に送れる", () => {
    render(<MealPhotoStrip urls={THREE} heightClass="h-48" alt={alt} />);
    open(0);
    expect(screen.getByTestId("meal-photo-viewer-counter")).toHaveTextContent("1/3");
    expect(screen.queryByRole("button", { name: tr("meals.photoViewer.prev") })).toBeNull();
    expect(screen.getByRole("button", { name: tr("meals.photoViewer.next") })).toBeInTheDocument();

    // 横にめくった（スクロール位置から今何枚目かを読む）
    const scroller = screen.getByTestId("meal-photo-viewer-scroller");
    Object.defineProperty(scroller, "clientWidth", { configurable: true, value: 300 });
    scroller.scrollLeft = 300;
    fireEvent.scroll(scroller);
    expect(screen.getByTestId("meal-photo-viewer-counter")).toHaveTextContent("2/3");
    expect(screen.getByRole("button", { name: tr("meals.photoViewer.prev") })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: tr("meals.photoViewer.next") })).toBeInTheDocument();

    scroller.scrollLeft = 600;
    fireEvent.scroll(scroller);
    expect(screen.getByTestId("meal-photo-viewer-counter")).toHaveTextContent("3/3");
    expect(screen.queryByRole("button", { name: tr("meals.photoViewer.next") })).toBeNull();
  });

  it("矢印・キーボードの左右で、その枚数ぶん動く（スクロール位置が変わる）", () => {
    render(<MealPhotoStrip urls={THREE} heightClass="h-48" alt={alt} />);
    open(0);
    const scroller = screen.getByTestId("meal-photo-viewer-scroller");
    Object.defineProperty(scroller, "clientWidth", { configurable: true, value: 300 });
    // jsdom は scrollTo を持たないので、部品は scrollLeft に直接入れる
    fireEvent.click(screen.getByRole("button", { name: tr("meals.photoViewer.next") }));
    expect(scroller.scrollLeft).toBe(300);
    // スクロールが追いつく前にもう一度押しても、取りこぼさない
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(scroller.scrollLeft).toBe(600);
    fireEvent.keyDown(window, { key: "ArrowRight" }); // 最後より先へは行かない
    expect(scroller.scrollLeft).toBe(600);
    fireEvent.keyDown(window, { key: "ArrowLeft" });
    expect(scroller.scrollLeft).toBe(300);
  });
});

describe("閉じ方（3つ）と、閉じたあと", () => {
  it("× で閉じる", () => {
    render(<MealPhotoStrip urls={ONE} heightClass="h-48" alt={alt} />);
    open();
    fireEvent.click(screen.getByRole("button", { name: tr("common.close") }));
    expect(screen.queryByTestId("meal-photo-viewer")).toBeNull();
  });

  it("背景を押すと閉じる。🔴 写真そのものを押しても閉じない（拡大して見たいので誤爆させない）", () => {
    render(<MealPhotoStrip urls={ONE} heightClass="h-48" alt={alt} />);
    open();
    fireEvent.click(within(viewer()).getByAltText("photo"));
    expect(screen.getByTestId("meal-photo-viewer")).toBeInTheDocument();
    fireEvent.click(viewer());
    expect(screen.queryByTestId("meal-photo-viewer")).toBeNull();
  });

  it("Escape で閉じる", () => {
    render(<MealPhotoStrip urls={THREE} heightClass="h-48" alt={alt} />);
    open(1);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("meal-photo-viewer")).toBeNull();
  });

  it("🔴 開いている間は背後をスクロールさせない。閉じたら元に戻す（戻し忘れると一覧が動かなくなる）", () => {
    document.body.style.overflow = "auto";
    render(<MealPhotoStrip urls={ONE} heightClass="h-48" alt={alt} />);
    open();
    expect(document.body.style.overflow).toBe("hidden");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(document.body.style.overflow).toBe("auto");
  });

  it("🔴 閉じたあと、また開ける（別の写真でも）。カードの「n/N」は開閉で変わらない", () => {
    render(<MealPhotoStrip urls={THREE} heightClass="h-48" alt={alt} />);
    open(0);
    fireEvent.keyDown(window, { key: "Escape" });
    open(1);
    expect(screen.getByTestId("meal-photo-viewer-counter")).toHaveTextContent("2/3");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.getByText("1/3")).toBeInTheDocument();
  });

  it("開閉の click がカードの外へ伝わらない（カード側の操作を巻き込まない）", () => {
    let outer = 0;
    render(
      <div onClick={() => { outer += 1; }}>
        <MealPhotoStrip urls={ONE} heightClass="h-48" alt={alt} />
      </div>,
    );
    open();
    const afterOpen = outer;
    fireEvent.click(screen.getByRole("button", { name: tr("common.close") }));
    fireEvent.click(openButtons()[0]);
    fireEvent.click(viewer());
    // 開く click は外へ伝わる（今まで通り）が、全体表示の中の click は外へ出ない
    expect(afterOpen).toBe(1);
    expect(outer).toBe(2);
  });
});

describe("つなぎ方・文言", () => {
  const strip = readFileSync("src/components/meals/MealPhotoStrip.tsx", "utf8");
  // コメント（説明に object-cover と書いてある）は除いて、コードだけを見る
  const viewerSrc = readFileSync("src/components/meals/MealPhotoViewer.tsx", "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/.*$/gm, "");

  it("お客様の食事の画面もトレーナーのカードも、この部品で出している（高さは今まで通り）", () => {
    expect(readFileSync("src/components/customer/CustomerMeals.tsx", "utf8")).toContain('heightClass="h-48"');
    expect(readFileSync("src/components/trainer/clientDetail/ClientMealCard.tsx", "utf8")).toContain('heightClass="h-40"');
    for (const f of ["src/components/customer/CustomerMeals.tsx", "src/components/trainer/clientDetail/ClientMealCard.tsx"]) {
      expect(readFileSync(f, "utf8")).toContain("<MealPhotoStrip");
    }
  });

  it("全体表示は portal・object-contain・安全領域・3つの閉じ方・アイコンは Lucide", () => {
    expect(viewerSrc).toContain("createPortal(");
    expect(viewerSrc).toContain("document.body");
    expect(viewerSrc).toContain("object-contain");
    expect(viewerSrc).not.toContain("object-cover");
    expect(viewerSrc).toContain("env(safe-area-inset-top");
    expect(viewerSrc).toContain("env(safe-area-inset-bottom");
    expect(viewerSrc).toContain('e.key === "Escape"');
    expect(viewerSrc).toContain('from "lucide-react"');
    expect(strip).toContain("Maximize2");
  });

  it("文言（5言語）が全部ある", () => {
    for (const lang of ["ja", "en", "ko", "zh-CN", "zh-TW"]) {
      const j = JSON.parse(readFileSync(`src/locales/${lang}.json`, "utf8"));
      const v = j.meals.photoViewer;
      for (const k of ["open", "openNumbered", "title", "prev", "next"]) expect(v[k], `${lang} ${k}`).toBeTruthy();
      expect(v.openNumbered, lang).toContain("{{n}}");
      expect(v.openNumbered, lang).toContain("{{count}}");
      expect(j.common.close, lang).toBeTruthy();
    }
  });
});
