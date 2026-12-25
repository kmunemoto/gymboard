import { useTranslation } from "react-i18next";
import { format, subDays } from "date-fns";
import { ja } from "date-fns/locale";
import { CreditCard, Clock, CalendarCheck } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import PlanUsageBadge from "./PlanUsageBadge";
import { computePlanUsage, isFinalDayOfPeriod, PLAN_USAGE_EXCLUDED_PLAN_NAMES, resolvePlanUsageInput, type PlanUsageBooking } from "@/lib/planUsage";
import { calendarPeriods } from "@/lib/calendarPeriod";
import type { TenantPlan } from "@/hooks/useTenant";
import { getJSTNow } from "@/lib/timezone";

const md = (d: Date) => format(d, "M/d", { locale: ja });

// GymBoard 共通: お客様のプラン消化状況カード。
// 予約画面・ホーム・トレーナーのお客様詳細など、どこからでも同じ見た目で差し込める。
// 集計ロジックは src/lib/planUsage.ts に集約（月N回 / 回数券 / 期間プラン / 通い放題 対応）。
interface PlanUsageCardProps {
  planName?: string | null;
  cycleStartDate?: string | null;
  tenantPlans: TenantPlan[];
  /** お客様の予約一覧（booking_date は ISO 文字列） */
  bookings: PlanUsageBooking[];
  /** 店が起算日を固定しているお客様（profiles.cycle_start_pinned）。自動ロール・引き直しをしない */
  cycleStartPinned?: boolean | null;
  /** 猶予（大目に見る）をこのお客様に適用するか（profiles.grace_enabled）。false で無効、null/未指定は適用 */
  graceEnabled?: boolean | null;
  /**
   * 利用期間（期限・残り日数）をこのお客様に表示するか（profiles.show_usage_period）。
   * false のときだけ非表示。null/未指定（トレーナー自身の管理画面など）は表示する。
   * 残り回数・進捗バーは「期間」ではなく「回数」の情報なので、この設定に関わらず表示する。
   */
  showUsagePeriod?: boolean | null;
  /**
   * お客様の画面（予約・ホーム）だけ true。利用期間の最終日に、「残り0日」「予約済み 1/4」と
   * 残り回数のバッジを出さず、「今回の利用期間は本日までです」と次の期間の案内に切り替える（2026-12-25）。
   * トレーナーのお客様詳細では今まで通り（使い残しを把握するための数字なので消さない）。
   */
  forwardOnFinalDay?: boolean;
  className?: string;
}

const PlanUsageCard = ({ planName, cycleStartDate, tenantPlans, bookings, cycleStartPinned, graceEnabled, showUsagePeriod, forwardOnFinalDay, className }: PlanUsageCardProps) => {
  const { t } = useTranslation();

  // 予約種別ではないもの（体験・未設定）はカードを出さない
  if (!planName || PLAN_USAGE_EXCLUDED_PLAN_NAMES.has(planName)) return null;
  const tenantPlan = tenantPlans.find((p) => p.plan_name === planName) ?? null;
  const input = resolvePlanUsageInput(planName, tenantPlan, cycleStartDate, cycleStartPinned);
  if (!input) return null;
  // 猶予OFFのお客様には猶予を適用しない（期限どおり厳格に扱う）
  if (graceEnabled === false) input.graceDays = 0;

  const now = getJSTNow();
  const usage = computePlanUsage(input, bookings, now);
  if (usage.isUnconfigured) return null;

  // 期間非表示のお客様には、期限切れ・期限間近の警告色（枠線・アイコン）も出さない
  // （文言だけ隠して赤枠だけ残ると、かえって不安を煽ってしまうため）。
  const periodVisible = showUsagePeriod !== false;
  const daysLeft = usage.daysLeft;
  // 最終日は次の期間の話に切り替える（お客様の画面だけ。forwardOnFinalDay の説明）。
  // 次の期間は、カレンダーの帯・説明と同じ計算（calendarPeriods）から出す。決まっていなければ
  // 「次回のご予約日から」（起算日を固定していないお客様は、次の1回目の日から期間が始まる）。
  // 猶予（期限後も前回分として数える日）はお客様に案内しない（店から勧めるものではない。calendarPeriod.ts）。
  const finalDayForward = forwardOnFinalDay === true && periodVisible && isFinalDayOfPeriod(usage);
  const nextPeriod = finalDayForward ? calendarPeriods(input, bookings, now)?.next ?? null : null;
  // 期限未確定（1回目の予約待ち）・回数消化済みの間は期限切れ・期限間近の警告を出さない
  const isExpired = periodVisible && usage.isExpired && !usage.periodPending && !usage.consumed;
  const isExpiringSoon = periodVisible && !finalDayForward && !usage.periodPending && !usage.consumed && daysLeft !== null && daysLeft >= 0 && daysLeft <= 3;

  return (
    <Card className={`border-l-4 ${isExpired ? "border-l-destructive bg-destructive/5" : isExpiringSoon ? "border-l-warning bg-warning/5" : "border-l-accent bg-accent/5"} ${className ?? ""}`}>
      <CardContent className="p-3 space-y-2">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <CreditCard className="w-4 h-4 text-accent shrink-0" />
            <span className="text-sm font-bold truncate">{t("booking.currentPlan", { plan: planName })}</span>
          </div>
          {!finalDayForward && <PlanUsageBadge usage={usage} />}
        </div>

        {finalDayForward && usage.windowEnd ? (
          <div className="space-y-1.5" data-testid="plan-final-day">
            <div className="flex items-center gap-2">
              <Clock className="w-4 h-4 shrink-0 text-muted-foreground" />
              <span className="text-xs text-muted-foreground">{t("booking.finalDayToday", { end: md(subDays(usage.windowEnd, 1)) })}</span>
            </div>
            <div className="flex items-center gap-2">
              <CalendarCheck className="w-4 h-4 shrink-0 text-accent" />
              <span className="text-xs font-bold text-foreground">
                {nextPeriod
                  ? t("booking.periodLegendNext", { start: md(nextPeriod.start), end: md(subDays(nextPeriod.end, 1)) })
                  : t("booking.nextPeriodFromNextBooking")}
                {usage.total != null && t("booking.nextPeriodCount", { count: usage.total })}
              </span>
            </div>
          </div>
        ) : periodVisible && (usage.periodPending ? (
          /* 期限未確定: 1回目の予約が入るまで期限は決まっていない（予約時に起算日へ自動設定） */
          <div className="flex items-center gap-2">
            <Clock className="w-4 h-4 shrink-0 text-muted-foreground" />
            <span className="text-xs text-muted-foreground">{t("booking.periodPending")}</span>
          </div>
        ) : usage.consumed ? (
          /* 回数消化済み: 期限が残っていても「残り◯日」は出さない。
             サブスクは次回分の予約を先に取れる旨を案内する（次のサイクルで回復するため）。
             回数券は回復しないので「使い切りました」のみ。 */
          <div className="flex items-center gap-2">
            <CalendarCheck className="w-4 h-4 shrink-0 text-muted-foreground" />
            <span className="text-xs text-muted-foreground">
              {usage.kind === "subscription" ? t("booking.periodConsumed") : t("booking.ticketUsedUp")}
            </span>
          </div>
        ) : usage.windowStart && usage.windowEnd && (
          <div className="flex items-center gap-2">
            <Clock className={`w-4 h-4 shrink-0 ${isExpired ? "text-destructive" : isExpiringSoon ? "text-warning" : "text-accent"}`} />
            <span className="text-xs text-muted-foreground">
              {/* windowEnd は排他的上限（[start, end)）。表示は最終利用日 = end - 1日 にする
                  （例: 6/20起算の月次なら 6/20〜7/20。トレーナー側の満了日判定と同じ規則）。 */}
              {t("booking.usagePeriod", { start: format(usage.windowStart, "M/d", { locale: ja }), end: format(subDays(usage.windowEnd, 1), "M/d", { locale: ja }) })}
              {isExpired ? (
                <span className="font-bold text-destructive ml-1">{t("booking.expired")}</span>
              ) : usage.notStarted ? (
                /* 期間開始前は「残り◯日」を出さない（未開始の期間を今日から数えると混乱するため） */
                <span className="font-bold ml-1 text-accent">{t("booking.startsOn", { date: format(usage.windowStart, "M/d", { locale: ja }) })}</span>
              ) : daysLeft !== null ? (
                <span className={`font-bold ml-1 ${isExpiringSoon ? "text-warning" : "text-foreground"}`}>{t("booking.daysLeft", { count: daysLeft })}</span>
              ) : null}
            </span>
          </div>
        ))}

        {!isExpired && !finalDayForward && !usage.isUnlimited && usage.total != null && (
          <div className="space-y-1">
            <div className="h-1.5 w-full rounded-full bg-muted overflow-hidden">
              <div
                /* 残り0のバー色もバッジと同じ理屈で分ける: サブスクは次のサイクルで回復する
                   （先の日付の予約も取れる）ので満了＝完了としてアクセント、回数券は恒久なので赤 */
                className={`h-full rounded-full transition-all ${usage.remaining === 0 ? (usage.kind === "subscription" ? "bg-accent" : "bg-destructive") : usage.remaining === 1 ? "bg-warning" : "bg-accent"}`}
                style={{ width: `${Math.min(100, Math.round((usage.used / usage.total) * 100))}%` }}
              />
            </div>
            <p className="text-[11px] text-muted-foreground">{t("booking.usedOfTotal", { used: usage.used, total: usage.total })}</p>
          </div>
        )}

        {!isExpired && !finalDayForward && usage.isUnlimited && (
          <p className="text-[11px] text-muted-foreground flex items-center gap-1">
            <CalendarCheck className="w-3.5 h-3.5 text-accent shrink-0" />
            {t("booking.usedUnlimited", { used: usage.used })}
          </p>
        )}
      </CardContent>
    </Card>
  );
};

export default PlanUsageCard;
