import { test, expect, type Page } from "@playwright/test";

// 主要導線のスモーク（第1段）。
//
// 目的は「画面が開くか」ではなく、**壊れたことに気づけない類の壊れ方**を捕まえること:
//   ・真っ白（描画されない）
//   ・JS の例外でその画面だけ機能しない
//   ・メニューを押しても切り替わらない
// 既存のユニットテストの多くはソースを文字列で検査する「配線の番人」なので、
// 実際にブラウザで動くかは今までどこも見ていなかった。
//
// ## 🔴 画面の文言で判定しない
//
// このアプリは5言語 i18n で、兄弟アプリは語彙をオーバーレイする
// （src/test/forkHostileTests.test.ts が「リテラルで断言するな」を強制している）。
// E2E も同じ方針にする。判定はロール・構造・アイコンで行い、
// 「見出しの文字が Clients か 顧客か」には依存させない。
//
// 実際、最初は英語ラベルを直書きして5本落とした。画面は正しく動いていて、
// メニューが "Customers" なのに見出しは "Clients" だっただけ。
// **文言で判定すると、動いているものを落とすテストになる。**
//
// ⚠️ fixtures モードなので RLS・DB制約・Edge Function は検証範囲外
//    （playwright.config.ts の冒頭コメント参照）。

/**
 * 言語を ja に固定する。
 *
 * i18n の検出順は localStorage → navigator（src/lib/i18n.ts）。固定しないと
 * ブラウザのロケール次第で表示言語が変わり、CI と手元で条件が揃わない。
 * ja は init の resources に同梱されているので、遅延読込の一瞬のちらつきも起きない。
 */
const pinLocale = (page: Page) =>
  page.addInitScript(() => localStorage.setItem("i18nextLng", "ja"));

/**
 * アプリが描画し終えるまで待ってから開く。
 *
 * ⚠️ `goto` の直後に body を読むと**必ず空**になる。React の起動＋認証状態の解決＋
 *    lazy チャンクの取得が終わるまで中身が無いため。実際にこれで2本落として気づいた。
 */
const gotoApp = async (page: Page, path = "/") => {
  await page.goto(path, { waitUntil: "networkidle" });
  await expect
    .poll(async () => (await page.locator("body").innerText()).trim().length, {
      timeout: 20_000,
      message: "アプリが描画されませんでした（真っ白のまま）",
    })
    .toBeGreaterThan(50);
};

/** 画面遷移で例外が出たら落とすための共通配線。 */
const watchErrors = (page: Page): string[] => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error") {
      const text = m.text();
      // 画像の404など、機能に影響しないものは拾わない
      if (!/favicon|Failed to load resource/i.test(text)) errors.push(text);
    }
  });
  return errors;
};

/** いま表示されている主見出し（h1）。ホームの描画確認に使う。 */
const mainHeading = (page: Page) => page.getByRole("heading", { level: 1 }).first();

/**
 * いま表示されている中身の指紋。どの画面を見ているかの判定に使う。
 *
 * ⚠️ h1 では判定しない。**h1 が無い画面が実在する**（カウンセリング画面）。
 *    「全画面に h1 を付けろ」はテストの都合でアプリを変えることになるので採らない。
 *    見たい不変条件は「押した先に中身がある・画面ごとに違う」なので、本文で見る。
 */
const contentSignature = async (page: Page) => {
  const main = page.getByRole("main");
  const text =
    (await main.count()) > 0
      ? await main.innerText()
      : await page.locator("body").innerText();
  return text.replace(/\s+/g, " ").trim().slice(0, 400);
};

/**
 * 描画が落ち着くまで待って指紋を返す（2回続けて同じになったら確定とみなす）。
 *
 * ⚠️ `minLength` を渡すこと。読み込み中の骨組みは**それ自体が安定している**ので、
 *    2回続けて同じ＝確定、だけで抜けると短い指紋をつかんで「中身が空です」で落ちる
 *    （2026-09-03 に実際に踏んだ。記録タブで長さ 20 ちょうど）。短いうちは待ち続け、
 *    それでも伸びなければ最後の値を返す＝本当に空なら呼び出し側の断言で落ちる。
 */
const settledSignature = async (page: Page, minLength = 0) => {
  let prev = "";
  for (let i = 0; i < 12; i++) {
    const now = await contentSignature(page);
    if (now && now === prev && now.length > minLength) return now;
    prev = now;
    await page.waitForTimeout(150);
  }
  return prev;
};

/**
 * ナビ項目を全部押して、画面ごとの指紋を集める。
 *
 * ⚠️ 「押したら前と変わる」では判定できない。**最初の1回はすでに開いている画面**
 *    （ホーム）なので、正しく動いていても中身は変わらない。これで3本落とした。
 *    見るべきは「項目の数だけ違う画面がある」＝どれも固有の画面を開いている、のほう。
 */
const walkNav = async (page: Page, items: ReturnType<Page["getByRole"]>) => {
  const count = await items.count();
  const seen: string[] = [];
  for (let i = 0; i < count; i++) {
    const item = items.nth(i);
    const label = (await item.innerText()).trim() || `#${i}`;
    await item.click();
    const sig = await settledSignature(page, 20);
    expect(sig.length, `「${label}」の中身が空です`).toBeGreaterThan(20);
    seen.push(sig);
  }
  return { count, seen };
};

test.describe("ジム側の主要導線", () => {
  test.beforeEach(({ page }) => pinLocale(page));

  test("ホームが描画され、当日の予定と数字が並ぶ", async ({ page }) => {
    const errors = watchErrors(page);
    await gotoApp(page);

    // 主見出しがある＝ダッシュボードが描けている
    await expect(mainHeading(page)).toBeVisible();
    // サイドメニューが並んでいる（fixtures のオーナーとして入れている）
    const menu = page.getByRole("complementary").getByRole("button");
    expect(await menu.count(), "サイドメニューが出ていません").toBeGreaterThanOrEqual(5);

    expect(errors, `ホームで例外が出ている:\n${errors.join("\n")}`).toEqual([]);
  });

  test("サイドメニューの各画面が、例外なく開いて切り替わる", async ({ page }) => {
    // 10画面を1つずつ開いて描画を待つので、既定の枠には収まらない
    test.setTimeout(120_000);
    const errors = watchErrors(page);
    await gotoApp(page);

    const menu = page.getByRole("complementary").getByRole("button");
    const { count, seen } = await walkNav(page, menu);
    expect(count, "メニュー項目がありません").toBeGreaterThanOrEqual(5);

    // 押しても切り替わっていなければ、指紋が重複して数が足りなくなる
    expect(
      new Set(seen).size,
      `メニュー${count}個に対して、開いた画面は${new Set(seen).size}種類しかありません`,
    ).toBe(count);
    expect(errors, `メニュー巡回で例外が出ている:\n${errors.join("\n")}`).toEqual([]);
  });

  test("顧客一覧からカルテを開ける", async ({ page }) => {
    const errors = watchErrors(page);
    await gotoApp(page);

    // 顧客の画面へ。
    // ⚠️ ラベルの文字では探さない（言語で変わる）。Lucide は svg に
    //    `lucide-<アイコン名>` を付けるので、TrainerSidebar が clients に割り当てている
    //    Users アイコンで引く。タブ定義（id と icon）と同じだけ安定している。
    const clientsTab = page
      .getByRole("complementary")
      .getByRole("button")
      .filter({ has: page.locator("svg.lucide-users") });
    await expect(clientsTab, "顧客タブが見つかりません").toHaveCount(1);
    await clientsTab.click();

    const listSignature = await settledSignature(page);

    // 一覧のカードは card-hover + cursor-pointer（TrainerClientList の renderRow）
    const rows = page.getByRole("main").locator(".card-hover.cursor-pointer");
    expect(await rows.count(), "顧客カードが1件も出ていません").toBeGreaterThan(0);

    await rows.first().click();
    await expect
      .poll(async () => await contentSignature(page), {
        timeout: 10_000,
        message: "顧客を押してもカルテが開きません",
      })
      .not.toBe(listSignature);

    expect(errors, `カルテで例外が出ている:\n${errors.join("\n")}`).toEqual([]);
  });

  /**
   * 顧客一覧の男女タブ。
   *
   * 性別の保存先は 2026-09-05 に `user_avatars.gender` → `profiles.gender` へ移した。
   * アバター（ゲーム要素）のテーブルを落とすのが目的だが、**性別は実機能**で、
   * ここと、カルテの性別設定と、お客様の記録画面の筋肉図の3つがぶら下がっている。
   *
   * 🔴 引っ越しに失敗しても**画面は落ちない。全員が「その他」に寄って
   *    男女とも0人になるだけ**なので、開くだけのスモークでは気づけない。
   *    だから「押したら実際に件数が減る」ところまで見る。
   *
   * fixtures は男2・女2（src/dev/fixtures.ts の CUSTOMERS）。
   */
  test("顧客一覧の男女タブが、押すと実際に絞り込む", async ({ page }) => {
    const errors = watchErrors(page);
    await gotoApp(page);

    const clientsTab = page
      .getByRole("complementary")
      .getByRole("button")
      .filter({ has: page.locator("svg.lucide-users") });
    await clientsTab.click();

    const rows = page.getByRole("main").locator(".card-hover.cursor-pointer");
    await expect.poll(async () => await rows.count(), { timeout: 10_000 }).toBeGreaterThan(0);
    const all = await rows.count();

    // タブは3つとも出ている（文言では引かない。testid で引く）
    for (const key of ["all", "male", "female"]) {
      await expect(
        page.getByTestId(`gender-tab-${key}`),
        `男女タブ（${key}）が出ていません`,
      ).toBeVisible();
    }

    // 男性で絞る → 件数が減る（減らなければ gender が誰にも入っていない）
    await page.getByTestId("gender-tab-male").click();
    await expect
      .poll(async () => await rows.count(), {
        timeout: 10_000,
        message: "男性タブを押しても件数が変わりません（性別が読めていない可能性）",
      })
      .toBeLessThan(all);
    const male = await rows.count();
    expect(male, "男性が0人になっています（性別の引っ越しに失敗している）").toBeGreaterThan(0);

    // 女性で絞る → こちらも1人以上
    await page.getByTestId("gender-tab-female").click();
    await expect.poll(async () => await rows.count(), { timeout: 10_000 }).toBeGreaterThan(0);
    const female = await rows.count();

    // 男＋女が全体を超えない＝同じ人が両方に出ていない
    expect(male + female, "男女の合計が全体を超えています").toBeLessThanOrEqual(all);

    // 「すべて」に戻ると元の件数
    await page.getByTestId("gender-tab-all").click();
    await expect.poll(async () => await rows.count(), { timeout: 10_000 }).toBe(all);

    expect(errors, `男女タブで例外が出ている:\n${errors.join("\n")}`).toEqual([]);
  });
});

test.describe("お客様側の主要導線", () => {
  // fixtures は localStorage の devFixtureRole で会員/店を切り替える
  test.beforeEach(async ({ page }) => {
    await pinLocale(page);
    await page.addInitScript(() => localStorage.setItem("devFixtureRole", "customer"));
  });

  test("ホームが描画される", async ({ page }) => {
    const errors = watchErrors(page);
    await gotoApp(page); // 中身が出るまで待つ＝真っ白の検出はここで済んでいる
    expect(errors, `お客様ホームで例外が出ている:\n${errors.join("\n")}`).toEqual([]);
  });

  test("下部ナビの各タブが、例外なく開いて切り替わる", async ({ page }) => {
    const errors = watchErrors(page);
    await gotoApp(page);

    // 下部ナビ。ホーム/記録/予約/食事/設定 のような並び
    const nav = page.getByRole("navigation").getByRole("button");
    const { count, seen } = await walkNav(page, nav);
    expect(count, "下部ナビが出ていません").toBeGreaterThanOrEqual(3);

    expect(
      new Set(seen).size,
      `タブ${count}個に対して、開いた画面は${new Set(seen).size}種類しかありません`,
    ).toBe(count);
    expect(errors, `タブ巡回で例外が出ている:\n${errors.join("\n")}`).toEqual([]);
  });

  // 食事の写真を押すと、切り取らずに全体が全画面で開く（2026-12-09）。
  // ユニットテスト（jsdom）では CSS の重なりが見えない。下部ナビ（固定）の上に出ているか、押せる状態かは、ここで見る。
  test("食事の写真を押すと、全体が全画面で開き、Escape で閉じる", async ({ page }) => {
    const errors = watchErrors(page);
    await gotoApp(page);

    // 文言で判定しない: ナビを順に押して、写真の並び（data-testid）が出るタブを探す
    const nav = page.getByRole("navigation").getByRole("button");
    const strip = page.getByTestId("meal-photo-strip").first();
    let found = false;
    for (let i = 0; i < (await nav.count()) && !found; i++) {
      await nav.nth(i).click();
      found = await strip.waitFor({ timeout: 2_000 }).then(() => true, () => false);
    }
    expect(found, "どのタブにも、食事の写真（meal-photo-strip）が出ませんでした").toBe(true);

    // カードの写真は枠いっぱいに敷く（切れる）。押すと、全体を見せる（contain）
    await expect(strip.locator("img").first()).toHaveCSS("object-fit", "cover");
    await strip.locator("button").nth(1).click();
    const viewer = page.getByTestId("meal-photo-viewer");
    await expect(viewer).toBeVisible();
    await expect(viewer.locator("img").nth(1)).toHaveCSS("object-fit", "contain");

    // 押した写真（2枚目）から始まる
    await expect(page.getByTestId("meal-photo-viewer-counter")).toHaveText(/^2\//);

    // 🔴 画面全体を覆い、下部ナビ（固定）より上にある。画面の下の端を押しても、全体表示の中に当たる
    const vp = page.viewportSize()!;
    const box = (await viewer.boundingBox())!;
    expect(Math.round(box.width)).toBe(vp.width);
    expect(Math.round(box.height)).toBe(vp.height);
    const onTop = await page.evaluate(
      ([x, y]) => !!document.elementFromPoint(x, y)?.closest('[data-testid="meal-photo-viewer"]'),
      [vp.width / 2, vp.height - 24],
    );
    expect(onTop, "下部ナビが全体表示の上に出ています").toBe(true);

    // 写真は画面の中に収まる（はみ出さない）
    const img = (await viewer.locator("img").nth(1).boundingBox())!;
    expect(img.x).toBeGreaterThanOrEqual(0);
    expect(img.x + img.width).toBeLessThanOrEqual(vp.width + 1);
    expect(img.y).toBeGreaterThanOrEqual(0);
    expect(img.y + img.height).toBeLessThanOrEqual(vp.height + 1);

    // 開いている間は背後をスクロールさせない。Escape で閉じると元に戻る
    expect(await page.evaluate(() => document.body.style.overflow)).toBe("hidden");
    await page.keyboard.press("Escape");
    await expect(viewer).toHaveCount(0);
    expect(await page.evaluate(() => document.body.style.overflow)).not.toBe("hidden");

    expect(errors, `食事の写真の全体表示で例外が出ている:\n${errors.join("\n")}`).toEqual([]);
  });

  // AI との会話の板（Radix の Sheet）に出した食事の写真から、全体表示を開く（2026-12-09）。
  // 🔴 jsdom では見えない Radix との相性をここで見る: 板の「外」（body）に出すと、body が pointer-events: none で押せず、
  //    押せたとしても板が閉じる。Escape も、全体表示だけ閉じて板は残る必要がある。
  test("会話の板の写真を押すと、全体が板の上に開く。押せて、Escape・×では全体表示だけが閉じる", async ({ page }) => {
    const errors = watchErrors(page);
    await gotoApp(page);

    // 文言で判定しない: ナビを順に押して、「AI の質問」（data-testid）が出るタブを探す
    const nav = page.getByRole("navigation").getByRole("button");
    const question = page.getByTestId("meal-ai-question").first();
    let found = false;
    for (let i = 0; i < (await nav.count()) && !found; i++) {
      await nav.nth(i).click();
      found = await question.waitFor({ timeout: 2_000 }).then(() => true, () => false);
    }
    expect(found, "どのタブにも、AI の質問（meal-ai-question）が出ませんでした").toBe(true);
    await question.click();

    const photo = page.getByTestId("meal-chat-photo");
    const viewer = page.getByTestId("meal-photo-viewer");
    await expect(photo).toBeVisible();

    // 押せる（板の外に出していると、ここで押せずに止まる）。全体表示は板の中にあり、画面の下の端も覆う
    await photo.click();
    await expect(viewer).toBeVisible();
    const vp = page.viewportSize()!;
    const layering = await page.evaluate(([x, y]) => {
      const v = document.querySelector('[data-testid="meal-photo-viewer"]');
      const top = document.elementFromPoint(x, y);
      return {
        insideSheet: !!v?.parentElement?.closest('[role="dialog"]'),
        onTop: !!top?.closest('[data-testid="meal-photo-viewer"]'),
      };
    }, [vp.width / 2, vp.height - 24]);
    expect(layering.insideSheet, "全体表示が板の外に出ています").toBe(true);
    expect(layering.onTop, "板・下部ナビが全体表示の上に出ています").toBe(true);

    // めくれる（全体表示の中のボタンが押せる）
    await page.getByTestId("meal-photo-viewer-scroller").evaluate((el) => (el.scrollLeft = 0));
    await expect(page.getByTestId("meal-photo-viewer-counter")).toHaveText(/^1\//);

    // Escape: 全体表示だけが閉じ、板は残る
    await page.keyboard.press("Escape");
    await expect(viewer).toHaveCount(0);
    await expect(photo).toBeVisible();

    // × でも、全体表示だけが閉じる（押せる）。板の入力欄はそのまま使える
    await photo.click();
    await expect(viewer).toBeVisible();
    await page.getByTestId("meal-photo-viewer-close").click();
    await expect(viewer).toHaveCount(0);
    await expect(photo).toBeVisible();
    await page.locator('[role="dialog"] textarea').fill("x");

    // 全体表示が無ければ、Escape は今まで通り板を閉じる
    await page.keyboard.press("Escape");
    await expect(photo).toHaveCount(0);

    expect(errors, `会話の板の写真で例外が出ている:\n${errors.join("\n")}`).toEqual([]);
  });
});
