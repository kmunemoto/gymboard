// GymBoard SaaS subscription plan definitions (client-side).
// Mirrors supabase/functions/_shared/gymboard-plans.ts.

import { STRIPE_LIVE_HOSTS as BRAND_STRIPE_LIVE_HOSTS, PRODUCTION_WEB_ORIGIN } from "@/lib/brand";

export type GymboardPlan = "free" | "light" | "standard" | "premium";
export type GymboardPeriod = "monthly" | "yearly";

export interface PlanCardDef {
  plan: GymboardPlan;
  name: string;
  monthlyPrice: number;
  yearlyPrice: number;
  maxCustomers: number | null; // null = unlimited
  maxTrainers: number | null;
  monthlyLookupKey: string | null;
  yearlyLookupKey: string | null;
  description: string;
}

/**
 * 申し込める料金プラン（2026-12-26 から Free と Pro の2つだけ）。
 *
 * 宗本さん「プランをプロの一つだけにして」「つまり無料とプロだけ」（2026-12-26）。
 * Starter（light）・Standard（standard）は販売をやめた（下の RETIRED_PLAN_CARDS）。
 * やめた時点で、この2つに入っているジムは本番に無かった（移し替えは不要だった）。
 * 🔴 サーバー側（supabase/functions/_shared/gymboard-plans.ts の SELLABLE_LOOKUP_KEYS）も Pro だけ受け付ける。
 *    画面だけ消すと、古い画面や API から Starter・Standard を申し込めてしまう。
 */
export const PLAN_CARDS: PlanCardDef[] = [
  {
    plan: "free",
    name: "Free",
    monthlyPrice: 0,
    yearlyPrice: 0,
    maxCustomers: 5,
    maxTrainers: 1,
    monthlyLookupKey: null,
    yearlyLookupKey: null,
    description: "個人で試しに使い始めるためのプラン",
  },
  {
    plan: "premium",
    name: "Pro",
    monthlyPrice: 9800,
    yearlyPrice: 98000,
    maxCustomers: null,
    maxTrainers: null,
    monthlyLookupKey: "gymboard_pro_monthly",
    yearlyLookupKey: "gymboard_pro_yearly",
    description: "大規模ジム・無制限プラン",
  },
];

/**
 * 販売をやめたプラン（2026-12-26）。申し込みの選択肢には出さない。
 * 万一このプランのジムがいたときに「現在のプラン」を表示するためだけに残す（getPlanCard が探す）。
 * 上限は Stripe Webhook 側の PLAN_MAP と同じ（契約が残っていた場合のイベントを同じ値で処理するため）。
 */
export const RETIRED_PLAN_CARDS: PlanCardDef[] = [
  {
    plan: "light",
    name: "Starter",
    monthlyPrice: 4980,
    yearlyPrice: 49800,
    maxCustomers: 20,
    maxTrainers: 3,
    monthlyLookupKey: "gymboard_starter_monthly",
    yearlyLookupKey: "gymboard_starter_yearly",
    description: "小規模ジム向け（販売終了）",
  },
  {
    plan: "standard",
    name: "Standard",
    monthlyPrice: 6980,
    yearlyPrice: 69800,
    maxCustomers: 30,
    maxTrainers: 5,
    monthlyLookupKey: "gymboard_standard_monthly",
    yearlyLookupKey: "gymboard_standard_yearly",
    description: "中規模ジム向け（販売終了）",
  },
];

export function lookupKeyFor(plan: GymboardPlan, period: GymboardPeriod): string | null {
  const card = PLAN_CARDS.find((p) => p.plan === plan);
  if (!card) return null;
  return period === "yearly" ? card.yearlyLookupKey : card.monthlyLookupKey;
}

/** 現在のプランの表示用。販売をやめたプランも探す（申し込みの選択肢は PLAN_CARDS だけ） */
export function getPlanCard(plan: GymboardPlan): PlanCardDef | undefined {
  return PLAN_CARDS.find((p) => p.plan === plan) ?? RETIRED_PLAN_CARDS.find((p) => p.plan === plan);
}

/** ネイティブから決済へ行って戻ってくる中継ページのパス */
export const BILLING_RETURN_PATH = "/billing/return";

/**
 * Checkout の `success_url` / `cancel_url` と **Stripe 環境判定**に使うオリジン。
 *
 * ## 🔴 ここを間違えると「決済成功に見えて課金されない」
 *
 * ネイティブアプリの `window.location` は **`capacitor://localhost`**（Android は
 * `https://localhost`）で、**hostname は `localhost`**。
 * これをそのまま `detectStripeEnvironment()` に渡すと `LIVE_HOSTS` に無いので
 * **`sandbox` が返る。**
 *
 * sandbox の Checkout はテスト用のカード番号しか通らない…のではなく、
 * **本物のカードを入れても「成功」して、実際には課金されない**。
 * ジムオーナーからは契約できたように見え、こちらの売上は立たない。
 * **エラーは一切出ない。**
 *
 * 同じ種類の事故は 2026-07 に一度起きている（`app.kyoto-salute.com` が
 * `LIVE_HOSTS` に無く sandbox に落ちていた）。
 *
 * そのためネイティブでは**本番Webのオリジンに読み替える。**
 * 戻り先URLも同じオリジンにする（Edge Function 側のホワイトリストが
 * `.kyoto-salute.com` などのドメインしか許さず、カスタムスキームは通らないため。
 * これは緩めるべきではない — 任意アプリへ飛ばせる穴になる）。
 */
export function checkoutWebOrigin(isNative: boolean, windowOrigin: string): string {
  return isNative ? PRODUCTION_WEB_ORIGIN : windowOrigin;
}

/** `checkoutWebOrigin()` の結果から、Stripe 環境判定に渡す hostname を取り出す */
export function checkoutHostname(webOrigin: string): string {
  try {
    return new URL(webOrigin).hostname;
  } catch {
    return "";
  }
}

const STRIPE_ENV_STORAGE_KEY = "gymboard_stripe_env_override";

/**
 * Determine Stripe environment.
 * Priority:
 *   1. ?stripe_env=sandbox|live URL query (also persisted to localStorage)
 *   2. localStorage override (set via the query param above)
 *   3. Hostname: 本番ドメイン(gymboard.lovable.app / app.kyoto-salute.com) -> live、
 *      それ以外(プレビュー/localhost) -> sandbox
 *
 * app.kyoto-salute.com はこのアプリの本番カスタムドメイン。ここから課金導線に入ると
 * 以前は sandbox 扱いになり実課金が通らなかったため、live ホストに追加した(2026-07)。
 *
 * To force sandbox on the production domain for testing, visit:
 *   https://app.kyoto-salute.com/?stripe_env=sandbox
 * To clear the override:
 *   https://app.kyoto-salute.com/?stripe_env=auto
 */
// 本番として live 課金を使うホスト。プレビュー(id-preview--*.lovable.app)や localhost は含めない。
// 値は製品ごとに違うため src/lib/brand.ts に集約している（mem/ops/vertical-fork.md）。
const LIVE_HOSTS = new Set<string>(BRAND_STRIPE_LIVE_HOSTS);
export function detectStripeEnvironment(hostname: string): "sandbox" | "live" {
  if (typeof window !== "undefined") {
    try {
      const params = new URLSearchParams(window.location.search);
      const q = params.get("stripe_env");
      if (q === "sandbox" || q === "live") {
        window.localStorage.setItem(STRIPE_ENV_STORAGE_KEY, q);
        return q;
      }
      if (q === "auto" || q === "clear") {
        window.localStorage.removeItem(STRIPE_ENV_STORAGE_KEY);
      }
      const stored = window.localStorage.getItem(STRIPE_ENV_STORAGE_KEY);
      if (stored === "sandbox" || stored === "live") return stored;
    } catch { /* ignore storage errors */ }
  }
  if (LIVE_HOSTS.has(hostname)) return "live";
  return "sandbox";
}

export function formatLimit(n: number | null): string {
  return n === null ? "無制限" : `${n}名まで`;
}
