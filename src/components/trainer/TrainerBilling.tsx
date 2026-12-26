import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Capacitor } from "@capacitor/core";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useTenant } from "@/hooks/useTenant";
import { openExternalUrl } from "@/lib/nativeBridge";
import {
  PLAN_CARDS,
  getPlanCard,
  lookupKeyFor,
  detectStripeEnvironment,
  checkoutWebOrigin,
  checkoutHostname,
  BILLING_RETURN_PATH,
  formatLimit,
  type GymboardPeriod,
  type GymboardPlan,
} from "@/lib/gymboardPlans";
import { PRODUCTION_WEB_ORIGIN } from "@/lib/brand";
import { NATIVE_DIRECT_CHECKOUT } from "@/lib/featureFlags";
import { showsAppBillingGuidance } from "@/lib/appBillingGuidance";
import { Check, CreditCard, ExternalLink, Users, Info } from "lucide-react";
import { DumbbellLoader } from "@/components/ui/dumbbell-loader";
import { useTranslation } from "react-i18next";

const isEmbeddedPreview = () => {
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
};

const navigateTopLevel = (url: string) => {
  if (isEmbeddedPreview()) {
    try {
      window.top!.location.href = url;
      return;
    } catch {
      window.open(url, "_blank", "noopener,noreferrer");
      return;
    }
  }
  window.location.href = url;
};

const TrainerBilling = () => {
  const { t } = useTranslation();
  const { tenant, role, refetch } = useTenant();
  const [period, setPeriod] = useState<GymboardPeriod>("monthly");
  const [loadingPlan, setLoadingPlan] = useState<GymboardPlan | null>(null);
  const [portalLoading, setPortalLoading] = useState(false);

  const isNative = Capacitor.isNativePlatform();
  const isOwner = role === "owner";
  const currentPlan: GymboardPlan = (tenant?.gymboard_plan as GymboardPlan) || "free";
  const hasPaidPlan = currentPlan !== "free";

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("billing") === "success") {
      toast.success(t("settings.billing.paymentSuccess"));
      const t1 = setTimeout(() => refetch(), 1500);
      const t2 = setTimeout(() => refetch(), 5000);
      window.history.replaceState({}, "", window.location.pathname);
      return () => { clearTimeout(t1); clearTimeout(t2); };
    }
    if (params.get("billing") === "cancel") {
      window.history.replaceState({}, "", window.location.pathname);
    }
  }, [refetch, t]);

  const handleCheckout = async (plan: GymboardPlan) => {
    if (!tenant || !isOwner) return;
    const lookup_key = lookupKeyFor(plan, period);
    if (!lookup_key) return;
    setLoadingPlan(plan);
    try {
      // ⚠️ ネイティブでは window.location.hostname が "localhost" になり、
      //    そのまま渡すと sandbox の Checkout が作られて**課金されない**。
      //    checkoutWebOrigin() が本番Webのオリジンに読み替える（理由はそちらのコメント）。
      const webOrigin = checkoutWebOrigin(isNative, window.location.origin);
      const environment = detectStripeEnvironment(checkoutHostname(webOrigin));
      // 戻り先: Web はいまの画面へ、ネイティブは中継ページ経由でアプリへ戻す
      const returnBase = isNative
        ? `${webOrigin}${BILLING_RETURN_PATH}`
        : `${webOrigin}${window.location.pathname}`;
      const [successKey, cancelKey] = isNative
        ? ["status=success", "status=cancel"]
        : ["billing=success", "billing=cancel"];
      const { data, error } = await supabase.functions.invoke("gymboard-create-checkout", {
        body: {
          tenant_id: tenant.id,
          lookup_key,
          environment,
          success_url: `${returnBase}?${successKey}`,
          cancel_url: `${returnBase}?${cancelKey}`,
        },
      });
      let serverError: string | undefined = (data as any)?.error;
      if (!serverError && error && (error as any).context?.json) {
        try {
          const body = await (error as any).context.json();
          serverError = body?.error;
        } catch { /* ignore */ }
      }
      if (error || serverError || !data?.url) {
        throw new Error(serverError || error?.message || t("settings.billing.checkoutFailed"));
      }
      // ネイティブはシステムブラウザで開く。Stripe Checkout は自前のログイン状態を
      // 必要としない（状態は URL の cs_... に入っている）ので、**プライベートブラウズでも動く**。
      if (isNative) {
        await openExternalUrl(data.url);
      } else {
        navigateTopLevel(data.url);
      }
    } catch (e) {
      console.error("gymboard-create-checkout failed:", e);
      toast.error(e?.message || t("settings.billing.genericError"));
    } finally {
      setLoadingPlan(null);
    }
  };

  const handlePortal = async () => {
    if (!tenant || !isOwner) return;
    setPortalLoading(true);
    try {
      const environment = detectStripeEnvironment(window.location.hostname);
      const { data, error } = await supabase.functions.invoke("gymboard-customer-portal", {
        body: {
          tenant_id: tenant.id,
          return_url: window.location.href,
          environment,
        },
      });
      let serverError: string | undefined = (data as any)?.error;
      if (!serverError && error && (error as any).context?.json) {
        try {
          const body = await (error as any).context.json();
          serverError = body?.error;
        } catch { /* ignore */ }
      }
      if (error || serverError || !data?.url) {
        throw new Error(serverError || error?.message || t("settings.billing.portalFailed"));
      }
      navigateTopLevel(data.url);
    } catch (e) {
      console.error("gymboard-customer-portal failed:", e);
      toast.error(e?.message || t("settings.billing.genericError"));
    } finally {
      setPortalLoading(false);
    }
  };

  if (!tenant) return null;

  // ===== Native (iOS/Android) view =====
  if (isNative) {
    // 販売をやめたプラン（Starter・Standard）のジムでも落ちないよう getPlanCard で探す（2026-12-26）
    const currentCard = getPlanCard(currentPlan) ?? PLAN_CARDS[0];
    // ⚠️ 直書きしないこと。兄弟アプリが上流の課金画面に飛ぶ（2026-08-06 に実際にそうなっていた）
    const webPlansUrl = `${PRODUCTION_WEB_ORIGIN}/?tab=billing`;
    const currentPlanCard = (
      <Card>
        <CardContent className="p-4 space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-xs text-muted-foreground">{t("settings.billing.currentPlan")}</p>
              <p className="text-lg font-bold">{currentCard.name}</p>
            </div>
            <CreditCard className="w-5 h-5 text-accent" />
          </div>
          <div className="flex items-center gap-1.5 text-sm">
            <Users className="w-4 h-4 text-muted-foreground" />
            <span>{t("settings.billing.customers", { limit: formatLimit(currentCard.maxCustomers) })}</span>
          </div>
        </CardContent>
      </Card>
    );
    // 🔴 購入の導線を止めている端末（App Store 3.1.1 対策）では、いまのプランを見せるだけ。
    //    料金・プランの一覧・Web での契約の案内も出さない（featureFlags.ts の *_BILLING_GUIDANCE_ENABLED）
    if (!showsAppBillingGuidance()) return currentPlanCard;
    return (
      <div className="space-y-4">
        {currentPlanCard}

        <div className="flex items-center justify-center gap-2">
          <div className="inline-flex rounded-xl border border-border bg-muted/40 p-1">
            <button
              type="button"
              onClick={() => setPeriod("monthly")}
              className={`px-4 py-1.5 rounded-lg text-sm font-semibold transition-colors ${
                period === "monthly" ? "bg-background shadow-sm" : "text-muted-foreground"
              }`}
            >
              {t("settings.billing.monthly")}
            </button>
            <button
              type="button"
              onClick={() => setPeriod("yearly")}
              className={`px-4 py-1.5 rounded-lg text-sm font-semibold transition-colors ${
                period === "yearly" ? "bg-background shadow-sm" : "text-muted-foreground"
              }`}
            >
              {t("settings.billing.yearly")}
              <span className="ml-1.5 text-[10px] font-bold text-accent">{t("settings.billing.yearlyBadge")}</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3">
          {PLAN_CARDS.map((card) => {
            const isCurrent = card.plan === currentPlan;
            const isFree = card.plan === "free";
            const price = period === "yearly" ? card.yearlyPrice : card.monthlyPrice;
            const priceSuffix = isFree ? "" : period === "yearly" ? t("settings.billing.perYear") : t("settings.billing.perMonth");
            return (
              <Card key={card.plan} className={isCurrent ? "border-accent ring-2 ring-accent/30" : ""}>
                <CardContent className="p-4 space-y-2">
                  <div className="flex items-center justify-between">
                    <div>
                      <p className="text-sm font-bold">{card.name}</p>
                      <p className="text-[11px] text-muted-foreground">{card.description}</p>
                    </div>
                    {isCurrent && (
                      <span className="text-[10px] font-bold text-accent bg-accent/10 px-2 py-0.5 rounded-full">
                        {t("settings.billing.currentBadge")}
                      </span>
                    )}
                  </div>
                  <div className="text-xl font-black">
                    ¥{price.toLocaleString()}
                    <span className="text-xs font-normal text-muted-foreground">{priceSuffix}</span>
                  </div>
                  <div className="flex items-center gap-1.5 text-xs">
                    <Check className="w-3.5 h-3.5 text-accent" />
                    {t("settings.billing.customers", { limit: formatLimit(card.maxCustomers) })}
                  </div>
                  {NATIVE_DIRECT_CHECKOUT && isOwner && !isCurrent && !isFree && (
                    <Button
                      size="sm"
                      variant="accent"
                      className="w-full mt-1"
                      disabled={loadingPlan !== null}
                      onClick={() => handleCheckout(card.plan)}
                    >
                      {loadingPlan === card.plan
                        ? t("settings.billing.opening")
                        : t("settings.billing.selectPlan")}
                    </Button>
                  )}
                </CardContent>
              </Card>
            );
          })}
        </div>

        {NATIVE_DIRECT_CHECKOUT && isOwner && (
          <div className="flex items-start gap-2 rounded-lg border border-border bg-muted/40 p-3 text-[11px] text-muted-foreground">
            <Info className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            <p>{t("settings.billing.nativeCheckoutNote")}</p>
          </div>
        )}

        {isOwner && (
          <Card>
            <CardContent className="p-4 space-y-2">
              <p className="text-sm font-bold">{t("settings.billing.applyTitle")}</p>
              <p className="text-xs text-muted-foreground">
                {t("settings.billing.applyDesc")}
              </p>
              <Button
                size="sm"
                variant={NATIVE_DIRECT_CHECKOUT ? "outline" : "default"}
                className="w-full"
                onClick={() => openExternalUrl(webPlansUrl)}
              >
                <ExternalLink className="w-4 h-4 mr-1" />
                {t("settings.billing.applyWeb")}
              </Button>
            </CardContent>
          </Card>
        )}

        <div className="flex items-start gap-2 rounded-lg border border-border bg-muted/40 p-3 text-[11px] text-muted-foreground">
          <Info className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          <p>{t("settings.billing.portalInfo")}</p>
        </div>
      </div>
    );
  }

  // ===== Web view =====
  if (!isOwner) {
    const card = getPlanCard(currentPlan) ?? PLAN_CARDS[0];
    return (
      <Card>
        <CardContent className="p-4">
          <p className="text-xs text-muted-foreground">{t("settings.billing.currentPlan")}</p>
          <p className="text-lg font-bold">{card.name}</p>
          <p className="text-xs text-muted-foreground mt-2">{t("settings.billing.notOwner")}</p>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      {/* Period toggle */}
      <div className="flex items-center justify-center gap-2">
        <div className="inline-flex rounded-xl border border-border bg-muted/40 p-1">
          <button
            type="button"
            onClick={() => setPeriod("monthly")}
            className={`px-4 py-1.5 rounded-lg text-sm font-semibold transition-colors ${
              period === "monthly" ? "bg-background shadow-sm" : "text-muted-foreground"
            }`}
          >
            {t("settings.billing.monthly")}
          </button>
          <button
            type="button"
            onClick={() => setPeriod("yearly")}
            className={`px-4 py-1.5 rounded-lg text-sm font-semibold transition-colors ${
              period === "yearly" ? "bg-background shadow-sm" : "text-muted-foreground"
            }`}
          >
            {t("settings.billing.yearly")}
            <span className="ml-1.5 text-[10px] font-bold text-accent">{t("settings.billing.yearlyBadge")}</span>
          </button>
        </div>
      </div>

      {/* Plan cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {PLAN_CARDS.map((card) => {
          const isCurrent = card.plan === currentPlan;
          const isFree = card.plan === "free";
          const price = period === "yearly" ? card.yearlyPrice : card.monthlyPrice;
          const priceSuffix = isFree ? "" : period === "yearly" ? t("settings.billing.perYear") : t("settings.billing.perMonth");
          return (
            <Card
              key={card.plan}
              className={isCurrent ? "border-accent ring-2 ring-accent/30" : ""}
            >
              <CardContent className="p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-sm font-bold">{card.name}</p>
                    <p className="text-[11px] text-muted-foreground">{card.description}</p>
                  </div>
                  {isCurrent && (
                    <span className="text-[10px] font-bold text-accent bg-accent/10 px-2 py-0.5 rounded-full">
                      {t("settings.billing.currentBadge")}
                    </span>
                  )}
                </div>
                <div className="text-2xl font-black">
                  ¥{price.toLocaleString()}
                  <span className="text-xs font-normal text-muted-foreground">{priceSuffix}</span>
                </div>
                <ul className="space-y-1 text-xs">
                  <li className="flex items-center gap-1.5">
                    <Check className="w-3.5 h-3.5 text-accent" />
                    {t("settings.billing.customers", { limit: formatLimit(card.maxCustomers) })}
                  </li>
                </ul>
                {isFree ? (
                  <Button disabled variant="outline" size="sm" className="w-full">
                    {isCurrent ? t("settings.billing.currentBadge") : "—"}
                  </Button>
                ) : isCurrent ? (
                  <Button disabled variant="outline" size="sm" className="w-full">
                    {t("settings.billing.currentBadge")}
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    className="w-full"
                    onClick={() => handleCheckout(card.plan)}
                    disabled={loadingPlan !== null}
                  >
                    {loadingPlan === card.plan ? (
                      <><DumbbellLoader className="w-4 h-4 mr-1" />{t("common.processing")}</>
                    ) : (
                      <>{t("settings.billing.selectThis")}</>
                    )}
                  </Button>
                )}
              </CardContent>
            </Card>
          );
        })}
      </div>

      {/* 法定リンク */}
      <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
        <Link to="/tokushoho" className="hover:text-accent underline transition-colors">
          {t("settings.tokushoho")}
        </Link>
        <span aria-hidden="true">·</span>
        <Link to="/terms" className="hover:text-accent underline transition-colors">
          {t("settings.terms")}
        </Link>
      </div>


      {/* Portal */}
      {hasPaidPlan && (
        <Card>
          <CardContent className="p-4 space-y-2">
            <div className="flex items-center gap-2">
              <CreditCard className="w-4 h-4 text-accent" />
              <p className="text-sm font-bold">{t("settings.billing.portalManage")}</p>
            </div>
            <p className="text-xs text-muted-foreground">
              {t("settings.billing.portalDesc")}
            </p>
            <Button
              size="sm"
              variant="outline"
              className="w-full"
              onClick={handlePortal}
              disabled={portalLoading}
            >
              {portalLoading ? (
                <><DumbbellLoader className="w-4 h-4 mr-1" />{t("common.processing")}</>
              ) : (
                <><ExternalLink className="w-4 h-4 mr-1" />{t("settings.billing.openPortal")}</>
              )}
            </Button>
          </CardContent>
        </Card>
      )}

      <div className="flex items-start gap-2 rounded-lg border border-border bg-muted/30 p-3 text-[11px] text-muted-foreground">
        <Info className="w-3.5 h-3.5 shrink-0 mt-0.5" />
        <p>{t("settings.billing.freeNote")}</p>
      </div>
    </div>
  );
};

export default TrainerBilling;
