import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import {
  PLAN_CARDS,
  RETIRED_PLAN_CARDS,
  getPlanCard,
  lookupKeyFor,
  detectStripeEnvironment,
  formatLimit,
} from "@/lib/gymboardPlans";
import { STRIPE_LIVE_HOSTS } from "@/lib/brand";
import { upstreamOnly } from "./helpers/upstream";
import { PLAN_MAP, FREE_PLAN, SELLABLE_LOOKUP_KEYS, isSellableLookupKey, isValidLookupKey } from "../../supabase/functions/_shared/gymboard-plans";

// 各プランの上限は「請求と実際に使える人数」を決める値なので、取り違えると
// お客様を不当にブロックする / 課金より多く使えてしまう、のどちらかが起きる。
// 4プランぶんを明示的に固定する（以前は free と premium しか検証しておらず、
// Starter/Standard の人数を変えてもテストが素通りしていた）。
// 2026-12-26 から申し込めるのは Free と Pro だけ（宗本さん「つまり無料とプロだけ」）。
// Starter・Standard は販売終了（RETIRED_PLAN_CARDS。表示と Webhook のためだけに残す）。
const EXPECTED_LIMITS: Record<string, { customers: number | null; trainers: number | null }> = {
  free: { customers: 5, trainers: 1 },
  premium: { customers: null, trainers: null },
};
const RETIRED_LIMITS: Record<string, { customers: number | null; trainers: number | null }> = {
  light: { customers: 20, trainers: 3 },
  standard: { customers: 30, trainers: 5 },
};

// Stripe の lookup_key と人数上限は**ジムボードの商品設定そのもの**。
// 兄弟アプリは自前の Stripe 商品を持つので値が変わる。ここは弱めずに上流限定で固定する
// （弱めると「Standard を 30名に変えたのに片方だけ直し忘れた」を検出できなくなる）。
upstreamOnly("gymboardPlans（ジムボードの商品設定）", () => {
  it("maps plan + period to lookup_key（販売をやめた Starter・Standard は申し込みに使えない＝null）", () => {
    expect(lookupKeyFor("light", "monthly")).toBeNull();
    expect(lookupKeyFor("light", "yearly")).toBeNull();
    expect(lookupKeyFor("standard", "monthly")).toBeNull();
    expect(lookupKeyFor("standard", "yearly")).toBeNull();
    expect(lookupKeyFor("premium", "monthly")).toBe("gymboard_pro_monthly");
    expect(lookupKeyFor("premium", "yearly")).toBe("gymboard_pro_yearly");
    expect(lookupKeyFor("free", "monthly")).toBeNull();
    expect(lookupKeyFor("free", "yearly")).toBeNull();
  });

  it("🔴 申し込めるのは Free と Pro の2つだけ（上限も固定）", () => {
    expect(PLAN_CARDS.map((p) => p.plan)).toEqual(["free", "premium"]);
    for (const [plan, expected] of Object.entries(EXPECTED_LIMITS)) {
      const card = PLAN_CARDS.find((p) => p.plan === plan);
      expect(card, `PLAN_CARDS に ${plan} が無い`).toBeTruthy();
      expect(card!.maxCustomers, `${plan} の maxCustomers`).toBe(expected.customers);
      expect(card!.maxTrainers, `${plan} の maxTrainers`).toBe(expected.trainers);
    }
  });

  it("販売をやめた Starter・Standard は、現在のプランの表示にだけ使う（選択肢には出ない）", () => {
    expect(RETIRED_PLAN_CARDS.map((p) => p.plan)).toEqual(["light", "standard"]);
    for (const [plan, expected] of Object.entries(RETIRED_LIMITS)) {
      const card = getPlanCard(plan as "light" | "standard");
      expect(card, `getPlanCard(${plan})`).toBeTruthy();
      expect(card!.maxCustomers).toBe(expected.customers);
      expect(card!.maxTrainers).toBe(expected.trainers);
      expect(PLAN_CARDS.some((p) => p.plan === plan), `${plan} が選択肢に残っている`).toBe(false);
    }
  });

  it("🔴 サーバーも新しい申し込みは Pro だけ受け付ける（Webhook は6つとも受け止める）", () => {
    expect([...SELLABLE_LOOKUP_KEYS]).toEqual(["gymboard_pro_monthly", "gymboard_pro_yearly"]);
    for (const key of ["gymboard_starter_monthly", "gymboard_starter_yearly", "gymboard_standard_monthly", "gymboard_standard_yearly"]) {
      expect(isSellableLookupKey(key), key).toBe(false);
      expect(isValidLookupKey(key), `${key} は Webhook で受け止める`).toBe(true);
    }
    // 申し込み（gymboard-create-checkout）は、Stripe に価格を問い合わせる前に Pro 以外を断る。
    // 古いアプリ（2.0.7 まで）には Starter・Standard のボタンが残っていて、この文言がそのまま画面に出る
    const checkout = readFileSync("supabase/functions/gymboard-create-checkout/index.ts", "utf8");
    const refuse = checkout.indexOf('if (!isSellableLookupKey(lookup_key)) return bad("このプランの受付は終了しました。Pro プランをお選びください"');
    expect(refuse, "Pro 以外を断る行が無い").toBeGreaterThan(0);
    expect(refuse, "Stripe に問い合わせる前に断る").toBeLessThan(checkout.indexOf("stripe.prices.list("));
  });

  // クライアント(src/lib/gymboardPlans.ts)とエッジ関数(_shared/gymboard-plans.ts)は
  // 同じプラン定義を2箇所に持っている（前者のコメントも "Mirrors ..." と書いてある）。
  // 画面では新しい上限、Stripe Webhook が tenants.max_customers に書くのは古い上限、
  // という食い違いが起きても今までどのテストも気付けなかったため、突き合わせる。
  it("エッジ関数側のプラン定義と上限が一致する（片方だけ直す事故を防ぐ。販売をやめたプランも）", () => {
    for (const card of [...PLAN_CARDS, ...RETIRED_PLAN_CARDS]) {
      if (card.plan === "free") {
        expect(FREE_PLAN.max_customers, "free の max_customers").toBe(card.maxCustomers);
        expect(FREE_PLAN.max_trainers, "free の max_trainers").toBe(card.maxTrainers);
        continue;
      }
      for (const period of ["monthly", "yearly"] as const) {
        const key = period === "yearly" ? card.yearlyLookupKey : card.monthlyLookupKey;
        expect(key, `${card.plan}/${period} の lookup_key`).toBeTruthy();
        const def = PLAN_MAP[key as keyof typeof PLAN_MAP];
        expect(def, `PLAN_MAP に ${key} が無い`).toBeTruthy();
        expect(def.plan, `${key} の plan`).toBe(card.plan);
        expect(def.period, `${key} の period`).toBe(period);
        expect(def.max_customers, `${key} の max_customers`).toBe(card.maxCustomers);
        expect(def.max_trainers, `${key} の max_trainers`).toBe(card.maxTrainers);
      }
    }
  });

});

describe("gymboardPlans（どの構成でも成り立つ規則）", () => {
  it("uses live environment only for production hosts", () => {
    // ホスト名は brand.ts の STRIPE_LIVE_HOSTS から引く。直書きすると、兄弟アプリ
    // （業種特化フォーク）が自分のドメインに差し替えた瞬間にこのテストが落ちる。
    // 本番カスタムドメインが live になることも含めて、ここで一括して担保する
    // （以前 app.kyoto-salute.com が sandbox に落ちて実課金が通らなかった回帰）。
    // 未公開の兄弟アプリは STRIPE_LIVE_HOSTS を空にして「どこでも sandbox」に
    // しておくことがある。その場合このループは空回りするが、それは意図どおり
    // （空 = 実課金しない安全側。ドメイン確定後に埋める）。
    for (const host of STRIPE_LIVE_HOSTS) {
      expect(detectStripeEnvironment(host), `${host} は live のはず`).toBe("live");
    }

    expect(detectStripeEnvironment("id-preview--69ac2641-45d8-44e0-b60d-4e002a4f9c1c.lovable.app")).toBe("sandbox");
    expect(detectStripeEnvironment("localhost")).toBe("sandbox");
  });

  it("formats limit correctly", () => {
    expect(formatLimit(null)).toBe("無制限");
    expect(formatLimit(20)).toBe("20名まで");
  });
});
