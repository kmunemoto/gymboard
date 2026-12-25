import { useState, useEffect, useCallback, useMemo } from "react";
import { supabase } from "@/integrations/supabase/client";
import { CalendarDays, Clock, Trash2, CalendarPlus, Info, CalendarClock, X, ClipboardList, Sparkles } from "lucide-react";
import { sendLineMessage } from "@/lib/lineNotify";
import { buildGoogleCalendarUrl } from "@/lib/googleCalendar";
import { Card, CardContent } from "@/components/ui/card";
import { Calendar } from "@/components/ui/calendar";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { useMyBookings, createBooking, createRecurringBookings, cancelBooking, rescheduleBooking, BookingWithTime, SAME_DAY_FORFEIT_STATUS } from "@/hooks/useBookings";
import { useProfile } from "@/hooks/useProfile";
import { useAuth } from "@/contexts/AuthContext";
import { format, startOfDay } from "date-fns";
import { ja } from "date-fns/locale";
import { toast } from "sonner";
import { trialLabel } from "@/lib/dummyData";
import BookingCompleteDialog from "./BookingCompleteDialog";
import BookingCancelledDialog from "./BookingCancelledDialog";
import { getJSTNow, getJSTToday, toJSTDate, formatJST } from "@/lib/timezone";
import { maxRepeatWeeksFor } from "@/lib/repeatBookingWindow";
import { getBookingProgressIndex, resolveCycleMonths, resolveCycleUnit, resolveGraceDays, type BookingForProgress } from "@/lib/courseProgress";
import PlanUsageCard from "./PlanUsageCard";
import { formatDate } from "@/lib/dateFormat";
import { useWaitlist } from "@/hooks/useWaitlist";
import { WAITLIST_ENABLED } from "@/lib/featureFlags";
import CourseProgressBadge from "@/components/trainer/CourseProgressBadge";
import { useTenant } from "@/hooks/useTenant";
import { useTranslation } from "react-i18next";
import { DumbbellLoader } from "@/components/ui/dumbbell-loader";
import { resolvePlanSlotMinutes } from "@/lib/planSlotDuration";
import { minutesToTime, parseTimeToMinutes, resolveDayBusinessMinutes, weekdayOfDateKey } from "@/lib/businessHours";
import { isSlotPastCutoff, isDayPastCutoff } from "@/lib/bookingCutoff";
import { bookingWindowEnd, LEGACY_MEMBER_WINDOW_MONTHS } from "@/lib/bookingWindow";
import { useTenantStaff } from "@/hooks/useTenantStaff";
import { useStaffSchedules } from "@/hooks/useStaffSchedules";
import { useBookingFrequencyLimits } from "@/hooks/useBookingFrequencyLimits";
import { useBookingCapacityWindows } from "@/hooks/useBookingCapacityWindows";
import { useBookingBlockedWindows } from "@/hooks/useBookingBlockedWindows";
import { computePlanUsage, resolvePlanUsageInput } from "@/lib/planUsage";
import { isPlanLimitError, isPlanSessionLimitReached } from "@/lib/planSessionLimit";
import { isLaterTodayError, laterTodayFloor, sameDayRescheduleRule } from "@/lib/sameDayReschedule";
import { showCancelPolicyAt, type CancelPolicyPlace } from "@/lib/cancelPolicyDisplay";
import { moveBookingLaterToday } from "@/hooks/bookingLaterToday";
import SameDayNotice from "@/components/booking/SameDayNotice";
import BookingPageNote from "@/components/booking/BookingPageNote";
import { bookingErrorKey, bookingErrorKeyForAll, isAppOutdatedError } from "@/lib/bookingErrors";
import { exceededFrequencyLimit, isBookingLimitError, isExemptFromFrequencyLimits } from "@/lib/bookingLimits";
import { isBlockedStart, isBlockedWindowError } from "@/lib/bookingBlockedWindows";
import { useBookingClosedDays } from "@/hooks/useBookingClosedDays";
import { closedDayReason, isDayHardClosed, isDayViewOnly, isDayClosedError } from "@/lib/bookingClosedDays";
import { dayUnselectableReason, isDayUnselectable } from "@/lib/bookingCalendarDay";
import { countRemainingSlots, dayRemainingBadge, earliestOpenDays, remainingCountLength } from "@/lib/dayRemainingSlots";
import EarliestOpenDays from "@/components/booking/EarliestOpenDays";
import { useLiveRefresh } from "@/hooks/useLiveRefresh";
import { useDailyLimitLeft } from "@/hooks/useDailyLimitLeft";
import { bookingDayContent, RemainingSlotsLegend, TALL_CALENDAR_CLASS } from "@/components/booking/BookingCalendarDay";
import { CalendarPeriodHint, CalendarPeriodLegend, useCalendarPeriod } from "@/components/booking/CalendarPeriod";
import { useNextCyclePaymentGate } from "@/hooks/useNextCyclePaymentGate";
import NextCyclePaymentNotice from "@/components/booking/NextCyclePaymentNotice";
import { isDayFullyBooked } from "@/lib/bookingDayFull";
import { useBookingQuestions } from "@/hooks/useBookingQuestions";
import { useBookingOptionSelection } from "@/hooks/useBookingOptionSelection";
import BookingOptionConfirm from "@/components/booking/BookingOptionConfirm";
import BookingRepeatPicker from "@/components/booking/BookingRepeatPicker";
import BookingSlotGrid from "@/components/booking/BookingSlotGrid";
import { sessionFootprintMinutes, sessionMinutes, summarizeOptions } from "@/lib/bookingOptions";
import { bookedSlotsOnDate, groupBookedSlotsByDate, toBookedSlots, type BookedSlot, type BookedSlotRow } from "@/lib/bookedSlots";
import { isFootprintBlocked, optionFitReason, suggestSlotForOption, type OptionFitReason } from "@/lib/bookingOptionFit";
import BookingQuestionFields from "@/components/booking/BookingQuestionFields";
import {
  buildAnswerSnapshot,
  missingRequiredQuestions,
  questionsForSurface,
} from "@/lib/bookingQuestions";
import {
  staffBookingSlotMinutes,
  staffWorksOnWeekday,
} from "@/lib/staffSchedule";
import { canSelectStaff } from "@/lib/tenantStaff";
import { useBookingMenus } from "@/hooks/useBookingMenus";
import { defaultMenu, isMenuOpenOn, menuNameOf, overlapsReservedBlock, selectableMenus } from "@/lib/bookingMenus";
import BookingStaffMenuPicker from "@/components/booking/BookingStaffMenuPicker";
import { BRAND_FALLBACK_GYM_NAME } from "@/lib/brand";

// セッション長・バッファはどちらもジムごとに変更可能（tenants.slot_duration_minutes /
// tenants.booking_buffer_minutes）。未設定/未ロード時のみこの既定値を使う。
const DEFAULT_BOOKING_BUFFER_MINUTES = 15;

const CustomerBooking = ({ onOpenChat }: { onOpenChat?: () => void }) => {
  const { t } = useTranslation();
  const { user } = useAuth();
  const { profile, loading: profileLoading, refetch: refetchProfile } = useProfile();
  const { bookings: myBookings, loading: bookingsLoading, refetch } = useMyBookings();
  // 🔴 allPlans（非公開も含む）を使う。プランを非公開にしても既存会員の契約は
  // その行のまま生きていて、DB 側は is_active を見ずに plan_name で引く。
  // 有効行だけで解決すると、その会員だけ回数・サイクル・上限設定を見失い、
  // 「カードは残りありなのに GB004 で拒否され続ける」になる。
  // お客様の画面にプランの選択肢は無いので、この画面は全部 allPlans でよい。
  const { tenant, allPlans: tenantPlans } = useTenant();
  // 担当スタッフ。2人以上いるジムでだけ選択UIを出す（一人ジムには無用な一手になる）。
  const { staff } = useTenantStaff();
  const staffSelectable = canSelectStaff(staff);
  const { menus: allMenus } = useBookingMenus(); // 予約メニュー（src/lib/bookingMenus.ts）。無い店は今まで通り
  // スタッフのシフト。読めなければ空＝「全員シフト未設定」＝営業時間どおり（従来の挙動）。
  const { schedules: staffSchedules } = useStaffSchedules();
  // 予約時のカスタム質問（事前アンケート）。
  const { questions: allQuestions } = useBookingQuestions();
  // 予約回数の制限（例: 平日18-19時は週1回まで）。読めなければ空＝制限なし。
  const { limits: frequencyLimits } = useBookingFrequencyLimits();
  // 時間帯別の同時受け入れ数。読めなければ空＝店の既定値（従来どおり）。
  const { windows: capacityWindows } = useBookingCapacityWindows();
  const { windows: blockedWindows } = useBookingBlockedWindows();

  // ご契約プランの回数上限（例: 月8回）。**カードが出しているのと同じ数**で判定する
  // （別に数え直すと「残1回と出ているのに拒否される」が起きうる）。
  // allow_overflow が既定(true)のプランでは常に false ＝ 従来どおり超過できる。
  const currentTenantPlan = tenantPlans?.find((p) => p.plan_name === profile?.plan) ?? null;
  const planUsageInput = useMemo(() => {
    const input = resolvePlanUsageInput(profile?.plan, currentTenantPlan, profile?.cycle_start_date, profile?.cycle_start_pinned);
    if (input && profile?.grace_enabled === false) input.graceDays = 0;
    return input;
  }, [profile?.plan, profile?.cycle_start_date, profile?.cycle_start_pinned, profile?.grace_enabled, currentTenantPlan]);
  const planBookingsForUsage = useMemo(
    () => myBookings.map((b) => ({ booking_date: `${b.date}T${b.startTime}:00+09:00`, status: b.status })),
    [myBookings],
  );
  // カード表示用は「今日」基準（今の期間の消化状況を出す。従来どおり）
  const planUsage = useMemo(
    () => (planUsageInput ? computePlanUsage(planUsageInput, planBookingsForUsage, getJSTNow()) : null),
    [planUsageInput, planBookingsForUsage],
  );
  // 🔴 判定は「**予約しようとしている日**」の属するサイクルで行う。
  // DB（guard_booking_plan_limit）は予約日の窓で数えるので、「今日」基準にすると
  // 今サイクルを使い切ったお客様が、DB なら通る**次サイクルの日付**まで
  // 画面で塞がれてしまう（応当日が来るまで一切予約できなくなる）。
  // allow_overflow=false ではロールが止まっているので、予約日を渡せば
  // plan_cycle_window と同じ暦窓・同じ数になる。
  const isPlanLimitReachedOn = useCallback(
    (targetDateKey: string | null | undefined): boolean => {
      if (!planUsageInput || !targetDateKey) return false;
      const usage = computePlanUsage(
        planUsageInput,
        planBookingsForUsage,
        toJSTDate(`${targetDateKey}T00:00:00+09:00`),
      );
      return isPlanSessionLimitReached(usage, currentTenantPlan?.allow_overflow, currentTenantPlan?.plan_type);
    },
    [planUsageInput, planBookingsForUsage, currentTenantPlan?.allow_overflow, currentTenantPlan?.plan_type],
  );

  // Build plan name → label / max sessions maps from tenant_plans
  const planLabelMap = useMemo(() => {
    // キー（予約種別の内部値）は "初回無料体験" のまま、表示ラベルだけ "体験予約" にする
    const m: Record<string, string> = { "初回無料体験": "体験予約" };
    tenantPlans?.forEach((p) => { m[p.plan_name] = p.plan_name; });
    return m;
  }, [tenantPlans]);

  // 営業時間は src/lib/businessHours.ts が唯一の解釈者。
  // 以前はここで `"22:30".split(":")[0]` として**分を捨てていた**（22:00 扱いになる）。
  const businessHours = tenant?.operating_hours;
  // お客様ごとに契約プラン（profile.plan）は1つだけなので、この画面全体を通じて
  // 「このお客様の予約が占有する時間」はプランごとの設定を解決した1つの値でよい
  // （プランに未設定ならジムの既定値を継承。resolvePlanSlotMinutes 参照）。
  const slotMinutes = resolvePlanSlotMinutes(profile?.plan, tenantPlans, tenant?.slot_duration_minutes ?? 60);
  // 何日先まで受け付けるか。null=未設定なら従来どおり「1ヶ月先まで」。
  const bookingWindowDays = tenant?.booking_window_days ?? null;
  const maxBookableDate = bookingWindowEnd(bookingWindowDays, { months: LEGACY_MEMBER_WINDOW_MONTHS });
  // 予約できる最後の日（yyyy-MM-dd）。Date は描画のたびに別物になるので、
  // useCallback / useEffect の依存に入れるのは**この文字列のほう**。
  const maxBookableKey = format(maxBookableDate, "yyyy-MM-dd");

  // 受付を終了した日（手で閉めた日＋1日の上限に達した日）。最終判定は DB（GB007）。
  // 読めなければ空配列＝「閉まっている日は無い」に倒れるので、予約が取れなくなることはない。
  const { closedDays, refetch: refetchClosedDays } = useBookingClosedDays(getJSTToday(), maxBookableKey);
  // 「この日以降は次回分の入金が要る」日付。null＝止めるものが無い（既定）。判定は DB（GB009）
  const { gate: nextCyclePaymentGate } = useNextCyclePaymentGate(tenant?.id ?? null);
  // 会員の予約で聞く質問だけ（体験専用の質問は出さない）。
  const memberQuestions = useMemo(() => questionsForSurface(allQuestions, "member"), [allQuestions]);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [missingAnswerIds, setMissingAnswerIds] = useState<string[]>([]);

  const [selectedDate, setSelectedDate] = useState<Date | undefined>();
  const [calMonth, setCalMonth] = useState<Date | undefined>(); // 開いている月（「いちばん早い空き」を押したら、その日の月にする）
  const [selectedSlot, setSelectedSlot] = useState<string | null>(null);
  // 担当スタッフの指名。null＝指名なし（誰でもよい）。既定は指名なし。
  // 🔴 予約メニューを使っている店では、担当はメニューで決まる（担当のいるメニュー＝その担当を指名したのと同じ）
  const [pickedStaffId, setPickedStaffId] = useState<string | null>(null);
  const [selectedMenuId, setSelectedMenuId] = useState<string | null>(null);
  const menus = selectableMenus(allMenus, staff.map((s) => s.user_id));
  const activeMenu = menus.find((m) => m.id === selectedMenuId) ?? defaultMenu(menus);
  const selectedStaffId = menus.length > 0 ? (activeMenu?.staff_user_id ?? null) : pickedStaffId;
  const [cancelTarget, setCancelTarget] = useState<BookingWithTime | null>(null);
  const [cancelling, setCancelling] = useState(false);
  // 同日キャンセルのペナルティが有効な対象を「キャンセルする」で即キャンセルせず、
  // 一度警告表示に留めるための2段階確認フラグ（handleCancel参照）
  const [forfeitPending, setForfeitPending] = useState(false);
  const [lastBooked, setLastBooked] = useState<BookingWithTime | null>(null);
  const [lastCancelled, setLastCancelled] = useState<BookingWithTime | null>(null);
  const [submitting, setSubmitting] = useState(false);
  // 定期予約: 毎週同じ曜日・時間で何回分まとめて予約するか（1=この回のみ）
  const [repeatWeeks, setRepeatWeeks] = useState(1);
  // 予約の日時変更（リスケジュール）モード: 対象の既存予約（null=通常の新規予約モード）
  const [rescheduleTarget, setRescheduleTarget] = useState<BookingWithTime | null>(null);
  // 予約に付けるオプション（例: トレーニング後の30分ストレッチ）。
  //
  // 🔴 第4段（2026-09-03）で「時間を選ぶ前に選ばせる」のをやめ、**枠を選んだあとの
  //    確認カードで聞く**形にした（宗本さん「下にスクロールしてオプションの存在に
  //    お客さんが予約する時に気づかない。確認の時にオプションを付けるか聞くように
  //    してください」）。そのため選び直しても選択中の枠は外さない——外すと、毎回
  //    付ける人が枠を選び直すたびに付け直すことになる。代わりに、その枠にオプションが
  //    入るかを optionFitReason で枠ごとに見る（判定式は DB と同じ1本）。
  const bookingOpts = useBookingOptionSelection();
  // 🔴 枠グリッドは**素の枠**（オプション無し）で作る。オプションの ON/OFF でグリッドが
  //    指の下で組み替わらず、「満枠」の意味も変わらない（オプションのせいで満枠に見えた
  //    枠にキャンセル待ちが付く、という歪みが構造的に起きない）。
  //    ただし予約変更中だけは引き継ぐ分数で作る。0 にすると 75分ぶんの枠を「空き」と
  //    見せて DB に 105分 で拒否される（変更モードではオプションを選び直せないため）。
  const gridOptionMinutes = rescheduleTarget ? (rescheduleTarget.optionMinutes ?? 0) : 0;
  // 枠グリッド・閉店の打ち切りに使う長さ（1枠＋オプション）。間（buffer）は含めない。
  const totalMinutes = sessionMinutes(slotMinutes, gridOptionMinutes);
  // 当日予約の変更を「変更する」で即実行せず、一度警告表示に留めるための2段階確認フラグ
  const [rescheduleForfeitPending, setRescheduleForfeitPending] = useState(false);
  // キャンセル待ちの登録/解除も、タップで即実行せず一度確認を挟む
  // （満枠グリッドの見た目は通常の「満枠」のままにして見づらさを避けつつ、誤操作も防ぐ）
  const [waitlistTarget, setWaitlistTarget] = useState<{ time: string; alreadyOn: boolean } | null>(null);
  const [waitlistSaving, setWaitlistSaving] = useState(false);

  // Booked slots fetched via SECURITY DEFINER RPC — sees ALL bookings regardless of RLS
  const [bookedSlots, setBookedSlots] = useState<BookedSlot[]>([]);

  // Set of dates (yyyy-MM-dd) where this customer has future bookings — for calendar dots
  const { futureDateSet, pastDateSet } = useMemo(() => {
    const today = getJSTToday();
    const future = new Set<string>();
    const past = new Set<string>();
    myBookings.forEach((b) => {
      // 同日キャンセル消化は「来ない予約」なのでカレンダーの丸印には出さない
      if (b.status === "キャンセル済み" || b.status === SAME_DAY_FORFEIT_STATUS) return;
      if (b.date >= today) future.add(b.date);
      else past.add(b.date);
    });
    return { futureDateSet: future, pastDateSet: past };
  }, [myBookings]);

  // 🔴 「その日に予約している人だけ」に当日の空き状況を見せるための判定。
  //    カレンダーの丸印（futureDateSet）と**同じ集合**を使う。つまり
  //    「丸が付いている日だけ開く」で見た目と規則が一致する。
  //    読み込み前は空集合＝閉じたまま。開くほうへ倒れない（安全側）。
  const hasOwnBookingOn = (key: string): boolean => futureDateSet.has(key);

  // selectedDate comes from <Calendar>, where the user's tap maps to a JST
  // calendar day; format() reads its local fields, which match.
  const dateKey = selectedDate ? format(selectedDate, "yyyy-MM-dd") : "";

  // 🔴 埋まり枠は「選んだ日」ではなく**予約できる範囲まるごと**を読む（2026-09-21）。
  //    カレンダーの isDayFull は選んでいない日も見るので、1日ぶんだと他の日は
  //    埋まり枠ゼロ＝「空きがある」になり、全枠ブロックの日まで押せたままだった。
  //    経緯は mem/features/booking-calendar-day-full.md。公開の体験予約ページも同じ読み方。
  //    テナント絞り込みの get_tenant_booked_slots を使う（旧 get_booked_slots は全ジム
  //    横断で、混雑日は他ジムの予約まで数えて自ジムの空き枠が「満枠」に見えた）。
  const fetchBookedSlots = useCallback(async () => {
    if (!tenant?.id) { setBookedSlots([]); return; }
    const { data } = await supabase.rpc("get_tenant_booked_slots" as any, {
      p_tenant_id: tenant.id,
      from_date: getJSTToday(),
      to_date: maxBookableKey,
    });
    // 整形は src/lib/bookedSlots.ts（同日キャンセル消化を残す規則もあちらに書いてある）
    setBookedSlots(toBookedSlots(data as BookedSlotRow[]));
  }, [tenant?.id, maxBookableKey]);

  // dateKey は範囲を変えないが、日付を押し直したら読み直すために依存へ入れる（鮮度）。
  useEffect(() => { void fetchBookedSlots(); }, [dateKey, fetchBookedSlots]);
  const showRemaining = tenant?.show_remaining_slots === true; // 残り枠を出す店か（ON の店だけ下の2つが動く）
  useLiveRefresh(fetchBookedSlots, showRemaining); // 開いている間1分ごと＋アプリに戻ったときに読み直す
  const limitLeftOn = useDailyLimitLeft(showRemaining, maxBookableKey, bookedSlots, refetchClosedDays); // 1日の上限人数まで、あと何件

  // 日付ごとに束ねる。カレンダーは1回の描画で数十日ぶん引くので、毎回の全走査を避ける。
  const bookedSlotsByDate = useMemo(() => groupBookedSlotsByDate(bookedSlots), [bookedSlots]);

  // Logged-in customers always use their contract plan from profiles.
  const customerPlan = profile?.plan || null;
  const selectedPlan = customerPlan;

  const bookingBufferMinutes = tenant?.booking_buffer_minutes ?? DEFAULT_BOOKING_BUFFER_MINUTES;
  // 同時に受けられる予約数（ベッド数・施術者数）。未ロード時は安全側の1。
  // 店の既定の同時受入数。時間帯の帯がある枠では、下の isSlotBlocked が帯の値で上書きする。
  const bookingCapacity = Math.max(tenant?.booking_capacity ?? 1, 1);

  // 予約変更中に「元の枠」を占有から外すための指定（旧枠は削除して作り直すため）。
  const excludeSlot = rescheduleTarget
    ? { date: rescheduleTarget.date, startTime: rescheduleTarget.startTime }
    : null;
  // 当日の予約を同じ日の後ろへ動かせるなら、その下限＝元の開始時刻（ジムの設定・2026-11-07。src/lib/sameDayReschedule.ts）。
  // laterFloor は「今開いている日が今日」のときだけ。後ろの枠は締切の例外になり、「見るだけ」の日にもしない
  const laterTodayFromFor = (b: BookingWithTime | null) => laterTodayFloor({ enabled: tenant?.same_day_later_reschedule_enabled === true, target: b, today: getJSTToday(), nowTime: formatJST(new Date(), "HH:mm") });
  const laterTodayFrom = laterTodayFromFor(rescheduleTarget);
  const laterFloor = dateKey === getJSTToday() ? laterTodayFrom : null;
  // カレンダーの「今回の利用期間」（帯・下の説明・日を選んだときの一言。src/components/booking/CalendarPeriod.tsx）
  const period = useCalendarPeriod(planUsageInput, planBookingsForUsage, profile?.show_usage_period, excludeSlot);

  // 🔴 判定の本体は src/lib/bookingOptionFit.ts に**移してある**（写しではない）。
  //    確認カードの「この枠にオプションを付けられるか」と同じ式でなければ、画面が
  //    「空き」と見せた枠を DB が断る＝何度押しても取れない画面になる。
  //    get_tenant_booked_slots の endTime は既に「開始+1枠+オプション+間」で計算済み
  //    なので、既存側に足し直さない（公開の体験予約ページと同一ロジック）。
  const isSlotBlocked = (date: string, time: string): boolean =>
    isFootprintBlocked({
      bookedSlots: bookedSlotsOnDate(bookedSlotsByDate, date), date, weekday: weekdayOfDateKey(date),
      startMinutes: parseTimeToMinutes(time) ?? 0,
      footprintMinutes: sessionFootprintMinutes(slotMinutes, gridOptionMinutes, bookingBufferMinutes),
      capacityWindows, defaultCapacity: bookingCapacity,
      staffUserId: selectedStaffId, exclude: excludeSlot,
    });

  // 締切はジム設定（tenants.booking_cutoff_*）に従う。読めなければ prev_day（従来の挙動）。
  const cutoff = { type: tenant?.booking_cutoff_type, hours: tenant?.booking_cutoff_hours };

  // その日にまだ取れる枠があるかの判定に使う「最後に予約できる開始時刻」。
  // 曜日別の営業時間があるので**日付ごとに変わる**（定休日は取れる枠が無い＝0扱い）。
  const lastBookableStartOn = (date: string): number => {
    const day = resolveDayBusinessMinutes(businessHours, weekdayOfDateKey(date));
    if (!day) return 0;
    return day.close - totalMinutes;
  };

  // 今日(JST)で、かつ締切を過ぎていて1枠も取れない日か。「空き状況の閲覧のみ」の案内を出す対象。
  // hours_before の店では当日でも取れる枠が残るので、その場合は案内を出さない。
  const isViewOnlyDay = (date: string): boolean =>
    !!date && date === getJSTToday() && laterTodayFrom === null && isDayPastCutoff(date, cutoff, Date.now(), lastBookableStartOn(date));

  // このテナントで同日キャンセル消化が有効、かつ「変更対象の予約」が今日(JST)の分か。
  // 当日の枠を手放す変更なので、当日キャンセルと同じく消化扱いにする。
  // ⚠️ isSlotOverLimit（下）が参照するので、必ずこの位置（generateSlots より前）に置くこと。
  const rescheduleTargetForfeits = !!rescheduleTarget
    && !!tenant?.same_day_cancel_penalty_enabled
    && rescheduleTarget.date === getJSTToday();

  // 予約回数の制限（例: 平日18-19時は週1回まで）に、この枠を取ると達するか。
  // 数える元は自分の予約一覧（myBookings）。最終判定は DB（GB003）。
  //
  // リスケ中の除外は経路で変える（DB と同じ答えになるように）:
  //   非消化リスケ … 旧行は物理削除されてから新枠が INSERT される → 旧枠は数えない（除外）
  //   消化リスケ   … 旧行は「同日キャンセル済み」で残り、DB はそれを数える → 除外しない。
  //                  除外すると UI が「空き」と見せた枠が必ず GB003 で拒否される
  const isSlotOverLimit = (date: string, time: string): boolean => {
    if (!user || frequencyLimits.length === 0) return false;
    const startMinutes = parseTimeToMinutes(time);
    if (startMinutes === null) return false;
    return !!exceededFrequencyLimit(
      frequencyLimits,
      { dateKey: date, startMinutes, userId: user.id },
      myBookings,
      // 当日の後ろへの変更（laterFloor より後ろ）は旧行を消してから作る → 消化リスケでも除外する
      rescheduleTargetForfeits && !(laterFloor !== null && time > laterFloor) ? null : (rescheduleTarget?.id ?? null),
    );
  };

  // 受付しない時間帯（booking_blocked_windows）。帯は**両端を含まない**
  // （両端＝残したい2枠そのもの）。免除（制限の exempt 行）はこの帯より強い。
  // 最終判定は DB のトリガー（GB006）。
  const isSlotNotAccepting = (date: string, time: string): boolean => {
    if (!user || blockedWindows.length === 0) return false;
    const weekday = weekdayOfDateKey(date);
    const startMinutes = parseTimeToMinutes(time);
    if (weekday === null || startMinutes === null) return false;
    if (isExemptFromFrequencyLimits(frequencyLimits, weekday, startMinutes, user.id)) return false;
    return isBlockedStart(blockedWindows, weekday, startMinutes);
  };

  // その日ぜんぶが受付終了か。日付を選んだあとに店が閉めた場合の受け皿でもある
  // （カレンダー側でも選べなくしているが、選択済みの状態は残るため）。
  const selectedDayClosed = isDayHardClosed(closedDays, dateKey, hasOwnBookingOn(dateKey));

  // 🔴 当日が上限（4/4）で埋まっていて、**その日に自分の予約がある人**のときだけ、
  //    枠を出すが1つも押せない状態にする。実店舗の要望:
  //    「その日に予約している人だけには分かるようにしてほしい。当日の日付を押したときに
  //     その日の状況が見えるように。アプリから当日の予約の変更はできない」。
  //    当日はそもそも締切済みで予約も変更もできないので、押せても見るだけで済む。
  //    当日の後ろへ動かすときは除く（元の予約を消してから作るので、その日の件数は増えない。DB も通す）
  const selectedDayViewOnly = isDayViewOnly(closedDays, dateKey, hasOwnBookingOn(dateKey)) && laterFloor === null;

  // 🔴 1枠も取れない日はカレンダーで選べなくする（2026-09-20 宗本さんの要望）。
  //    状態は持たず毎回数え直すので、キャンセルで枠が空けば自動で押せる日に戻る。
  //    当日は除く（締切済みでも空き状況を見せる。2026-09-05 の決定）。
  const isDayFull = (d: string): boolean =>
    d !== getJSTToday() && isDayFullyBooked(
      staffBookingSlotMinutes(businessHours, totalMinutes, weekdayOfDateKey(d), staffSchedules, selectedStaffId),
      (m) => isSlotBlocked(d, minutesToTime(m)) || isSlotNotAccepting(d, minutesToTime(m)),
    );

  // カレンダーの「その日を選べるか」に渡す材料。判定そのものは bookingCalendarDay.ts。
  const calendarDayRules = {
    today: getJSTToday(), businessHours, closedDays, hasOwnBookingOn, isDayFull,
    staffSchedules, staffUserId: selectedStaffId, bookingWindowDays,
    nextCyclePaymentGate, menuStartsOn: activeMenu?.starts_on ?? null,
  };

  // 日付の下の「残N」「満」（店が ON のときだけ）。数え方と、枠一覧と食い違わない理由は src/lib/dayRemainingSlots.ts
  // 🔴 1回の長さはジムの基本（プランの長さで数えない。30分のプランでも60分＋間で数える。remainingCountLength）
  const remainingUnit = remainingCountLength(tenant?.slot_duration_minutes, bookingBufferMinutes);
  const remainingBadgeFor = (key: string) => !showRemaining ? null : dayRemainingBadge(
    dayUnselectableReason(key, calendarDayRules),
    () => Math.min(limitLeftOn(key), countRemainingSlots({
      starts: staffBookingSlotMinutes(businessHours, remainingUnit.slotMinutes, weekdayOfDateKey(key), staffSchedules, selectedStaffId),
      bookedSlots: bookedSlotsOnDate(bookedSlotsByDate, key), date: key, weekday: weekdayOfDateKey(key),
      footprintMinutes: remainingUnit.footprintMinutes,
      capacityWindows, defaultCapacity: bookingCapacity, staffUserId: selectedStaffId, exclude: excludeSlot,
      isClosedAt: (m) => isSlotNotAccepting(key, minutesToTime(m)) || isSlotPastCutoff(key, minutesToTime(m), cutoff),
    })),
  );

  // 担当のいるメニューの時間（専用）に重なる枠か。担当のいないメニューの枠からは外す
  // （「満枠」と見せると、空くことの無い枠にキャンセル待ちが付く。src/lib/bookingMenus.ts）
  const isReservedForMenu = (date: string, startMin: number): boolean =>
    !selectedStaffId && overlapsReservedBlock(bookedSlotsOnDate(bookedSlotsByDate, date), startMin,
      sessionFootprintMinutes(slotMinutes, gridOptionMinutes, bookingBufferMinutes));

  const generateSlots = () => {
    const slots: { id: string; time: string; available: boolean; blocked: boolean; tooSoon: boolean; overLimit: boolean; notAccepting: boolean; dayFull: boolean }[] = [];
    // 🔴 受付終了の日は1枠も出さない。定休日（営業時間が0枠）と同じ見た目になる。
    //    半端に「押せない枠」を並べると、キャンセル待ちに登録できてしまう
    //    （空きを待っても店が受けないので、待つだけ無駄になる）。
    //    ⚠️ 当日が上限で埋まっている場合（selectedDayViewOnly）はここで止めない。
    //       枠は出すが、下で全部「押せない」に倒す。
    if (selectedDayClosed) return slots;
    // 選んでいるメニューの開始日より前は1枠も出さない（カレンダーでも選べない。最終判定は DB の GB012）
    if (!isMenuOpenOn(activeMenu, dateKey)) return slots;
    // 曜日別の営業時間・定休日、さらに指名した担当のシフトまで反映する。
    // 指名なし／シフト未設定なら、結果は店の営業時間そのもの（従来どおり）。
    const weekday = weekdayOfDateKey(dateKey);
    for (const totalMin of staffBookingSlotMinutes(
      businessHours, totalMinutes, weekday, staffSchedules, selectedStaffId,
    )) {
      if (isReservedForMenu(dateKey, totalMin)) continue; // 担当のいるメニューの時間（専用）は出さない
      const time = minutesToTime(totalMin);
      const blocked = isSlotBlocked(dateKey, time);
      const tooSoon = isSlotPastCutoff(dateKey, time, cutoff);
      const late = tooSoon && !(laterFloor !== null && time > laterFloor); // 当日の後ろへの変更は締切の例外
      const overLimit = isSlotOverLimit(dateKey, time);
      const notAccepting = isSlotNotAccepting(dateKey, time);
      slots.push({
        id: `${dateKey}-${time}`, time,
        // 🔴 上限で埋まった当日は1枠も押せない。DB も GB007 で断るので、
        //    押せる見た目にすると「押したのに断られる」になる。見せるだけにする。
        available: !selectedDayViewOnly && !blocked && !late && !overLimit && !notAccepting,
        blocked, tooSoon: late, overLimit, notAccepting,
        dayFull: selectedDayViewOnly,
      });
    }
    return slots;
  };

  const slots = dateKey ? generateSlots() : [];

  // ── 確認カードの「この枠にオプションを付けられるか」────────────────────
  // 🔴 useMemo にしないこと。この下には読み込み中の早期 return があり、hooks は
  //    すべてそれより前に置く決まりになっている（Rules of Hooks）。素の const でよい。
  const selectedTime = slots.find((s) => s.id === selectedSlot)?.time ?? "";
  const optionFitAt = (time: string): OptionFitReason | null =>
    optionFitReason({
      bookedSlots: bookedSlotsOnDate(bookedSlotsByDate, dateKey), date: dateKey, weekday: weekdayOfDateKey(dateKey), time,
      slotMinutes, optionMinutes: bookingOpts.minutes, bufferMinutes: bookingBufferMinutes,
      capacityWindows, defaultCapacity: bookingCapacity,
      staffUserId: selectedStaffId, exclude: excludeSlot,
      businessHours, staffSchedules,
    });
  // 予約変更中はオプションを選び直せない（元の予約のぶんを引き継ぐ）ので判定しない。
  const optionNotFit: OptionFitReason | null =
    !rescheduleTarget && selectedTime !== "" && bookingOpts.minutes > 0
      ? optionFitAt(selectedTime)
      : null;
  // 「オプションの時間分、予約を早める」の相手。素の枠として取れるものだけから探す
  // （締切・回数上限・受付しない帯で押せない枠を提案すると、押した先で断られる）。
  const optionSuggestTime = optionNotFit
    ? suggestSlotForOption(slots, selectedTime, (time) => optionFitAt(time) === null)
    : null;
  // 🔴 実際に予約へ載る分数。ON でも入らない枠なら 0 に倒す。
  //    「画面に見えている内容 ＝ 送信する内容 ＝ 入ることを確かめた内容」を1本にする。
  const effectiveOptionMinutes = rescheduleTarget
    ? (rescheduleTarget.optionMinutes ?? 0)
    : (optionNotFit ? 0 : bookingOpts.minutes);
  const effectiveOptionSnapshot = optionNotFit ? [] : bookingOpts.snapshot;
  // 確認カードに出す長さ（1枠＋実際に載るオプション）。間（buffer）は含めない。
  const confirmMinutes = sessionMinutes(slotMinutes, effectiveOptionMinutes);

  // 枠を選ぶ動作は1本にする。グリッドのタップも、カードの「◯◯ に変更して付ける」も
  // 同じ経路を通す——カードを画面の頭に出し直すことで、変わった時刻（21:00〜22:30）を
  // 必ず目に入れる。差し替えで案内の高さが縮んだぶん、下の欄が指の位置に来るのも防ぐ。
  const selectSlot = (slotId: string) => {
    setSelectedSlot(slotId);
    setTimeout(() => {
      // 🔴 block:"center" にしない。確認カードにオプション欄が乗って画面より高くなると、
      //    カードの上端（＝オプション欄）が画面の外に切れる。「気づかない」が再発する。
      document.getElementById("booking-confirm-section")?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 100);
  };
  const { isOnWaitlist, toggle: toggleWaitlist, refresh: refreshWaitlist } = useWaitlist(dateKey || null);

  const handleWaitlistConfirm = async () => {
    if (!waitlistTarget || !dateKey) return;
    setWaitlistSaving(true);
    const result = await toggleWaitlist(dateKey, waitlistTarget.time);
    setWaitlistSaving(false);
    if (result === true) toast.success(t("booking.waitlistAdded"));
    else if (result === false) toast.success(t("booking.waitlistRemoved"));
    else toast.error(t("common.errorGeneric"));
    setWaitlistTarget(null);
  };

  const handleBook = async () => {
    if (submitting) return; // 二重送信ガード（ボタンのdisabledに加えた多重防御）
    if (!selectedDate || !selectedSlot || !user || !selectedPlan) return;
    const slot = slots.find((s) => s.id === selectedSlot);
    if (!slot) return;

    if (isSlotPastCutoff(dateKey, slot.time, cutoff)) {
      toast.error(t("booking.errorAdvance"));
      setSelectedSlot(null);
      return;
    }

    if (isSlotBlocked(dateKey, slot.time)) {
      toast.error(t("booking.errorSlotTaken"));
      setSelectedSlot(null);
      return;
    }

    // 予約回数の制限。枠は押せない表示にしてあるが、他の端末で予約した直後などの
    // ずれに備えて送信直前にも見る（最終判定は DB のトリガー = GB003）。
    if (isSlotOverLimit(dateKey, slot.time)) {
      toast.error(t("bookingLimits.errorOverLimit"));
      setSelectedSlot(null);
      return;
    }

    // 受付しない時間帯（最終判定は DB = GB006）
    if (isSlotNotAccepting(dateKey, slot.time)) {
      toast.error(t("blockedWindows.errorNotAccepting"));
      setSelectedSlot(null);
      return;
    }

    // ご契約プランの回数上限（超過を許さないプランのみ）。最終判定は DB（GB004）。
    // 予約日の属するサイクルで判定する（次サイクルの日付は DB 同様に通す）。
    if (isPlanLimitReachedOn(dateKey)) {
      toast.error(t("planSessions.errorReached"));
      return;
    }

    // 事前アンケートの必須項目。空のまま送らせない（DB は必須を強制しないので、
    // ここが唯一の関門。店が「必須」にした意味を守る）。
    const missing = missingRequiredQuestions(memberQuestions, answers);
    if (missing.length > 0) {
      setMissingAnswerIds(missing.map((q) => q.id));
      toast.error(t("bookingQuestions.errorRequired", { label: missing[0].label }));
      return;
    }
    setMissingAnswerIds([]);
    const answerSnapshot = buildAnswerSnapshot(memberQuestions, answers);
    // 🔴 画面が「入る」と確かめたぶんだけを送る（optionNotFit なら 0 と空配列）。
    const optionSnapshot = effectiveOptionSnapshot;
    const optionMinutes = effectiveOptionMinutes;

    setSubmitting(true);

    // 定期予約: repeatWeeks > 1 なら毎週同じ曜日・時間でまとめて作成。
    // 満枠の週はスキップされる（結果はトーストで通知）。
    // 念のため、予約可能期間（1ヶ月先まで）を超える回数が紛れ込んでいないか送信直前にも
    // 絞り込む（UI側の自動絞り込みと合わせた二重防御。日付選択後に日をまたいだ等のケース向け）。
    const effectiveRepeatWeeks = Math.min(repeatWeeks, maxRepeatWeeksFor(selectedDate, maxBookableDate));
    // 作成できた予約は全件保持する。メールは1件ずつ送るため、ここで取りこぼすと
    // 定期予約の2回目以降に受付メールが届かなくなる（実際にそうなっていた）。
    let createdBookings: { id: string; date: string }[];
    if (effectiveRepeatWeeks > 1) {
      const { booked, skipped } = await createRecurringBookings(
        user.id, dateKey, slot.time, selectedPlan, effectiveRepeatWeeks, false, selectedStaffId, answerSnapshot,
        optionMinutes, optionSnapshot, false, activeMenu?.id ?? null,
      );
      if (booked.length === 0) {
        // 全週スキップ。全部が同じ理由なら、その理由を出す（回数上限やプラン上限は
        // 満枠と違って「空き待ちしても取れない」ので、案内を分ける意味がある）。
        // 判定は src/lib/bookingErrors.ts に1本化してある。
        toast.error(t(bookingErrorKeyForAll(skipped.map((sk) => ({ code: sk.code })))));
        setSubmitting(false);
        return;
      }
      createdBookings = booked;
      toast.success(t("booking.repeatResult", { count: booked.length }));
      // スキップ理由で案内を分ける: 満枠（空き待ちすれば取れる）・時間帯の回数上限
      // （待っても自分は取れない）・プランの回数上限（今サイクルはもう取れない）は
      // それぞれ別の話。GB004 を「満枠」と案内すると、空き待ちに登録して待ち続けて
      // しまう（絶対に取れないのに）。
      const fmtDates = (list: { date: string }[]) =>
        list.map((sk) => formatJST(`${sk.date}T00:00:00+09:00`, "M/d", { locale: ja })).join("、");
      const planSkipped = skipped.filter((sk) => isPlanLimitError({ code: sk.code }));
      const limitSkipped = skipped.filter((sk) => isBookingLimitError({ code: sk.code }));
      // 帯（GB006）でスキップした週も「満枠のためスキップ」に合流させる（2026-08-23）。
      // 別の文言で出すと帯の存在がお客様に見えるため、満枠スキップと区別しない。
      const otherSkipped = skipped.filter(
        (sk) => !isBookingLimitError({ code: sk.code }) && !isPlanLimitError({ code: sk.code }),
      );
      if (otherSkipped.length > 0) {
        // 🔴 DB の拒否は「素の枠が満枠」も「オプション分だけ入らない」も同じ経路
        //    （SQLSTATE 無し）で返るため、画面では区別できない。オプションを付けている
        //    ときだけ、原因を断定しない文言に差し替える（「ストレッチが入らないため」と
        //    言い切ると、単に満枠だった週にも嘘の説明をすることになる）。
        toast.info(
          optionMinutes > 0
            ? t("bookingOptions.repeatSkippedWithOption", { count: otherSkipped.length, dates: fmtDates(otherSkipped) })
            : t("booking.repeatSkipped", { count: otherSkipped.length, dates: fmtDates(otherSkipped) }),
        );
      }
      if (limitSkipped.length > 0) {
        toast.info(t("bookingLimits.repeatSkippedLimit", { count: limitSkipped.length, dates: fmtDates(limitSkipped) }));
      }
      if (planSkipped.length > 0) {
        toast.info(t("planSessions.repeatSkippedPlan", { count: planSkipped.length, dates: fmtDates(planSkipped) }));
      }
    } else {
      const { data, error } = await createBooking(
        user.id, dateKey, slot.time, selectedPlan, false,
        {
          staffUserId: selectedStaffId, customAnswers: answerSnapshot,
          optionMinutes, bookingOptions: optionSnapshot, menuId: activeMenu?.id ?? null,
        },
      );
      if (error) {
        // 🔴 他の端末が直前に後ろの枠を取っていた場合、画面の埋まり枠は古いままなので
        //    「押しても取れない」が繰り返される。取り直しておけば、次の描画で確認カードが
        //    「◯◯:◯◯ に変更して付ける」に切り替わる（枠は外さない）。
        void fetchBookedSlots();
        // 断られた理由ごとに案内を変える（担当だけ埋まっている・シフト外・受付終了…）。
        // 🔴 このアプリが知らない GB0xx なら「アプリが古い」と言い当てる。
        //    2026-09-03 に、古いアプリのお客様が「1日の上限」（GB007）で断られ、
        //    「予約に失敗しました」としか出ずに店へ問い合わせる、が実際に起きた。
        toast.error(t(bookingErrorKey(error)));
        setSubmitting(false);
        return;
      }
      createdBookings = [{ id: data.id, date: dateKey }];
    }
    const firstBooking = createdBookings[0];

    const [h, m] = slot.time.split(":").map(Number);
    const endMin = h * 60 + m + totalMinutes;
    const endTime = `${String(Math.floor(endMin / 60)).padStart(2, "0")}:${String(endMin % 60).padStart(2, "0")}`;

    const newBooking: BookingWithTime = {
      id: firstBooking.id,
      user_id: user.id,
      date: firstBooking.date,
      startTime: slot.time,
      endTime,
      clientName: profile?.display_name || t("common.me"),
      status: "予約済み",
      booking_type: selectedPlan,
      menuId: activeMenu?.id ?? null,
    };

    setLastBooked(newBooking);
    setSelectedSlot(null);
    setSelectedDate(undefined);
    setRepeatWeeks(1);
    // 事前アンケートの回答は**必ず消す**。「本日の体調」のような質問は予約ごとに
    // 聞き直す前提なので、残すと2件目に前回の回答が黙って付いてくる。
    setAnswers({});
    setMissingAnswerIds([]);
    bookingOpts.reset(); // オプションも消す（回答と同じ理由。残すと次の予約に黙って引き継がれる）
    // plan is auto-assigned, no need to reset
    setSubmitting(false);
    refetch();
    refetchProfile(); // 1回目の予約で起算日が自動設定された場合に利用期間カードを更新
    void fetchBookedSlots();

    // この枠のキャンセル待ちに入っていたら解除する（予約できたため不要）
    if (WAITLIST_ENABLED) {
      supabase
        .from("booking_waitlist")
        .delete()
        .eq("user_id", user.id)
        .eq("booking_date", dateKey)
        .eq("start_time", slot.time)
        .then(() => refreshWaitlist());
    }

    // 予約の通知（店宛メール・受付確認メール・プッシュ）はサーバー側が送る
    // （bookings の AFTER INSERT トリガー → notify-new-booking Edge Function）。
    // 以前はここから端末発で送っていたが、回線の瞬断で**店宛だけが黙って消える**
    // 沈黙故障が実際に起きた（2026-08-21。mem/features/booking-notify-server-side.md）。
    // 端末発に戻さないこと。サーバー側はDBの INSERT を起点にするので、この画面が
    // 直後に閉じられても必ず届く。

    // Fire-and-forget LINE message to customer
    // Gated by feature flag — customer LINE booking notifications are currently disabled
    // (only the trainer reminder/notification flows remain). Set to true to revive.
    const NOTIFY_CUSTOMER_LINE_ON_BOOKING = false;
    if (NOTIFY_CUSTOMER_LINE_ON_BOOKING) {
      void sendLineMessage({
        user_id: user.id,
        message: `✅ 予約確定\n\n${format(selectedDate!, "M/d", { locale: ja })}（${format(selectedDate!, "E", { locale: ja })}）${slot.time}\n\n${profile?.display_name || "お客"}様、トレーニングのご予約が完了しました。\n\nプラン：${selectedPlan}\n\n${tenant?.gym_name || BRAND_FALLBACK_GYM_NAME}`,
      }, "顧客へ予約確定通知");
    }

  };

  // 担当（またはメニュー）を選び直す。その担当が選択中の日に出勤していない、またはメニューの開始日より前なら、
  // 日付ごと外す。残しておくと「日付は選ばれているのに枠が0件」になり、空きが無いのか担当が休みなのか区別できない。
  const pickStaff = (staffId: string | null, menuId: string | null) => {
    setPickedStaffId(staffId);
    setSelectedMenuId(menuId);
    setSelectedSlot(null);
    if (staffId && dateKey && !staffWorksOnWeekday(businessHours, weekdayOfDateKey(dateKey), staffSchedules, staffId)) {
      setSelectedDate(undefined);
    }
    if (dateKey && !isMenuOpenOn(menus.find((m) => m.id === menuId), dateKey)) {
      setSelectedDate(undefined);
    }
  };

  // 予約変更モードに入る: 対象を記録し、日付・スロット選択をリセットしてカレンダーへ誘導
  const startReschedule = (b: BookingWithTime) => {
    if (b.outsideHours) { toast.info(t("booking.outsideHoursRescheduleNote")); return; } // 店が営業時間外に入れた予約は店に連絡（変更の巻き戻しで元に戻せないため）
    setRescheduleTarget(b);
    // 当日の後ろへ動かせる予約なら、今日を開いておく（後ろの空き時間がすぐ見える。別の日はカレンダーで選べる）
    setSelectedDate(laterTodayFromFor(b) !== null ? startOfDay(getJSTNow()) : undefined);
    setSelectedSlot(null);
    // 変更しても担当は引き継がれる（rescheduleBooking が元の担当を渡す）。
    // 空き枠の表示もその担当基準にしないと、実際には取れない枠を「空き」と見せてしまう。
    setPickedStaffId(b.staff_user_id ?? null);
    // メニューも元の予約のもの（メニューの無い古い予約は、その担当のメニュー。無ければ既定のメニュー）
    setSelectedMenuId(b.menuId ?? menus.find((m) => m.staff_user_id && m.staff_user_id === b.staff_user_id)?.id ?? null);
    setRepeatWeeks(1);
    setTimeout(() => document.getElementById("calendar-section")?.scrollIntoView({ behavior: "smooth" }), 50);
  };

  const cancelReschedule = () => {
    setRescheduleTarget(null);
    setRescheduleForfeitPending(false);
    setSelectedDate(undefined);
    setSelectedSlot(null);
  };

  // 選択した新しい日時へ予約を変更する（旧枠削除→新枠作成、失敗時は旧枠復元）。
  // 当日の変更でジム設定ONのときは、旧枠を消化扱いにして残す（forfeitOld）。
  const handleReschedule = async () => {
    if (!rescheduleTarget || submitting) return;
    if (!selectedDate || !selectedSlot) return;
    const slot = slots.find((s) => s.id === selectedSlot);
    if (!slot) return;
    // 当日の決まり（2026-11-07。理由は src/lib/sameDayReschedule.ts）: 明日以降へ＝消化（forfeit）／
    // 同じ日の後ろ＝ジムの設定が ON なら消化なしでアプリから動かせる（laterToday）／それ以外の同じ日の中＝店に頼む（contactGym）
    const rule = sameDayRescheduleRule({ penaltyEnabled: !!tenant?.same_day_cancel_penalty_enabled, laterFrom: laterTodayFrom, targetDate: rescheduleTarget.date, newDate: dateKey, newStart: slot.time, today: getJSTToday() });
    const later = rule === "laterToday"; // 締切の例外・消化しない・DB の move_booking_later_today で動かす
    if (isSlotPastCutoff(dateKey, slot.time, cutoff) && !later) {
      toast.error(t("booking.errorAdvance"));
      setSelectedSlot(null);
      return;
    }
    if (isSlotBlocked(dateKey, slot.time)) {
      toast.error(t("booking.errorSlotTaken"));
      setSelectedSlot(null);
      return;
    }
    // 予約回数の制限。空いている時間で取ってからピーク帯へ動かす抜け道を塞ぐ
    // （動かしている予約自体は isSlotOverLimit が除外して数える）。
    if (isSlotOverLimit(dateKey, slot.time)) {
      toast.error(t("bookingLimits.errorOverLimit"));
      setSelectedSlot(null);
      return;
    }
    // 受付しない時間帯への移動も塞ぐ（最終判定は DB = GB006）
    if (isSlotNotAccepting(dateKey, slot.time)) {
      toast.error(t("blockedWindows.errorNotAccepting"));
      setSelectedSlot(null);
      return;
    }
    // 🔴 同じ日の中の時間変更は消化しない決まり（2026-11-07）。後ろへ動かせない変更は、アプリでは動かさず店に頼んでもらう
    if (rule === "contactGym") { toast.error(t("booking.sameDayTimeChangeContactGym")); setSelectedSlot(null); return; }
    // 消化リスケは旧行が「同日キャンセル済み」で残って回数に数えられ続けるため、
    // 上限ちょうどのお客様は**構造的に必ず GB004 で失敗する**。押させてから
    // 消化→拒否→復元の往復をさせるより、先に理由を言って止める。
    // 非消化リスケ（当日の後ろへの変更も）は旧行が消える（純増ゼロ）ので、ここで止めてはいけない。
    if (!later && rescheduleTargetForfeits && isPlanLimitReachedOn(dateKey)) {
      toast.error(t("planSessions.errorRescheduleForfeitReached"));
      return;
    }
    // 当日の予約変更（消化対象）は、最初の押下では警告表示に切り替えるだけに留める。
    if (!later && rescheduleTargetForfeits && !rescheduleForfeitPending) {
      setRescheduleForfeitPending(true);
      return;
    }
    setSubmitting(true);
    try {
      const { error, restoreFailed } = later
        ? await moveBookingLaterToday(rescheduleTarget.id, dateKey, slot.time)
        : await rescheduleBooking(rescheduleTarget.id, dateKey, slot.time, { forfeitOld: rescheduleTargetForfeits });
      if (error) {
        // 復元まで失敗した場合は「変更に失敗」では足りない（元の予約が消えている）。
        // GB004 は消化リスケ（旧行が数えられ続ける）で他端末とのずれ等から到達しうる。
        toast.error(
          restoreFailed ? t("bookingLimits.errorRestoreFailed")
            : isPlanLimitError(error)
              ? (rescheduleTargetForfeits && !later ? t("planSessions.errorRescheduleForfeitReached") : t("planSessions.errorReached"))
            : isLaterTodayError(error) ? t("booking.laterTodayNotAllowed")
            : isDayClosedError(error) ? t("closedDays.errorClosed")
            : isBlockedWindowError(error) ? t("blockedWindows.errorNotAccepting")
            : isBookingLimitError(error) ? t("bookingLimits.errorOverLimit")
            // 🔴 このアプリが知らない GB0xx ＝ サーバーの規則のほうが新しい＝アプリが古い
            : isAppOutdatedError(error) ? t("booking.errorAppOutdated")
            : t("booking.errorRescheduleFailed"),
        );
        if (restoreFailed) refetch();
        return;
      }
      toast.success(t("booking.rescheduleDone"));
      setRescheduleTarget(null);
      setRescheduleForfeitPending(false);
      setSelectedDate(undefined);
      setSelectedSlot(null);
      refetch();
      refetchProfile();
      // 範囲ぜんぶを読み直すので、動かす前の日も一緒に最新になる。
      void fetchBookedSlots();
    } finally {
      setSubmitting(false);
    }
  };

  // このテナントで同日キャンセルのペナルティが有効、かつ対象予約が今日(JST)の分か
  const cancelTargetForfeits = !!cancelTarget
    && !!tenant?.same_day_cancel_penalty_enabled
    && cancelTarget.date === getJSTToday();

  const handleCancel = async () => {
    if (!cancelTarget || cancelling) return;
    // 同日キャンセルのペナルティ対象は、最初の押下では警告表示に切り替えるだけに
    // 留め、実際のキャンセルは警告を見た上でのもう一度の確定操作で行う。
    if (cancelTargetForfeits && !forfeitPending) {
      setForfeitPending(true);
      return;
    }
    setCancelling(true);
    try {
      const { error } = await cancelBooking(cancelTarget.id, false, { forfeit: cancelTargetForfeits });
      if (error) {
        toast.error(t("booking.errorCancelFailed"));
        return;
      }
      const cancelled = cancelTarget;
      setCancelTarget(null);
      setForfeitPending(false);
      setLastCancelled(cancelled);
      refetch();
      void fetchBookedSlots();
    } finally {
      setCancelling(false);
    }
  };

  const activeBookings = myBookings.filter((b) => {
    if (b.status === "キャンセル済み" || b.status === SAME_DAY_FORFEIT_STATUS) return false;
    const bookingDateTime = new Date(`${b.date}T${b.endTime}:00+09:00`);
    return bookingDateTime > new Date();
  });

  // 各予約の「今回 n/m 回目」算出用に BookingForProgress 形式へ変換
  // NOTE: hooks must run before any early return below to satisfy Rules of Hooks
  const bookingsForProgress: BookingForProgress[] = useMemo(
    () =>
      myBookings.map((b) => ({
        id: b.id,
        booking_date: `${b.date}T${b.startTime}:00+09:00`,
        status: b.status,
      })),
    [myBookings],
  );

  // ジムが設定したキャンセルについての案内。空欄なら何も出さない（既定文は持たない）。
  const cancelPolicy = tenant?.cancel_policy_body?.trim() || "";
  // どこに出すかはジムの設定で決まる（当日のキャンセル・変更のときだけ、も選べる。src/lib/cancelPolicyDisplay.ts）
  const policyShownAt = (place: CancelPolicyPlace, targetDate?: string) =>
    showCancelPolicyAt(place, { sameDayOnly: tenant?.cancel_policy_same_day_only === true, targetDate, today: getJSTToday() });

  const cancelDescription = cancelTarget
    ? t("booking.cancelDescWithTime", { date: formatJST(`${cancelTarget.date}T00:00:00+09:00`, "M月d日（E）", { locale: ja }), startTime: cancelTarget.startTime, endTime: cancelTarget.endTime })
    : t("booking.cancelDescDefault");

  if (profileLoading || bookingsLoading) {
    return (
      <div className="flex items-center justify-center py-20">
        <DumbbellLoader className="w-6 h-6 text-accent" />
      </div>
    );
  }

  const planLabel = (type: string) => planLabelMap[type] || type;

  // 日を選ぶ（カレンダーのタップと「いちばん早い空き」の両方から）
  const selectDay = (d: Date | undefined) => {
    if (d) {
      const key = format(d, "yyyy-MM-dd");
      const existing = myBookings.filter(
        (b) => b.date === key && b.status !== "キャンセル済み" && b.status !== SAME_DAY_FORFEIT_STATUS
      );
      if (existing.length > 0) {
        toast.info(t("booking.alreadyBookedThisDay", { times: existing.map((b) => `${b.startTime}〜${b.endTime}`).join("、") }));
      }
      // 定期予約の回数が、新しく選んだ日の予約可能期間（店の設定。
      // 未設定なら従来どおり1ヶ月先まで）に収まらなくなった場合は、
      // 選べる上限まで自動的に絞り込む。
      const cap = maxRepeatWeeksFor(d, maxBookableDate);
      if (repeatWeeks > cap) setRepeatWeeks(cap);
    }
    setSelectedDate(d);
    setSelectedSlot(null);
    if (d) {
      setTimeout(() => {
        document.getElementById("time-slots-section")?.scrollIntoView({ behavior: "smooth", block: "start" });
      }, 100);
    }
  };

  return (
    <>
      <div className="px-4 py-4 space-y-5 slide-up">
        <div>
          <h1 className="text-lg font-bold flex items-center gap-2">
            <CalendarDays className="w-5 h-5 text-accent" />
            {t("booking.title")}
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            {t("booking.selectDateTimePrompt")}
          </p>
          <p className="text-xs text-muted-foreground/70 mt-1">{t("booking.advanceNotice")}</p>
          {/* ジムが書いた「予約画面のご案内」（2026-11-14）。設定していないジムには何も出さない（src/lib/bookingPageNote.ts） */}
          <BookingPageNote note={tenant?.booking_page_note} />
          {/* ジムが書いたキャンセルについての案内。設定していないジムには何も出さない。
              予約する前に読めるよう、キャンセル確認だけでなくここにも出す（「当日のときだけ」のジムでは出さない）。 */}
          {cancelPolicy && policyShownAt("bookingTop") && (
            <div className="mt-3 rounded-lg border border-border bg-muted/40 p-3">
              <p className="text-[11px] font-bold flex items-center gap-1.5">
                <Info className="w-3.5 h-3.5 shrink-0 text-muted-foreground" />
                {t("booking.cancelPolicyTitle")}
              </p>
              <p className="text-[11px] text-muted-foreground mt-1 whitespace-pre-line">{cancelPolicy}</p>
            </div>
          )}
        </div>

        <PlanUsageCard
          planName={profile?.plan}
          cycleStartDate={profile?.cycle_start_date}
          tenantPlans={tenantPlans}
          bookings={myBookings.map((b) => ({ booking_date: `${b.date}T${b.startTime}:00+09:00`, status: b.status }))}
          cycleStartPinned={profile?.cycle_start_pinned}
          graceEnabled={profile?.grace_enabled}
          showUsagePeriod={profile?.show_usage_period}
          forwardOnFinalDay
        />

        <Button
          type="button"
          onClick={() => document.getElementById("calendar-section")?.scrollIntoView({ behavior: "smooth" })}
          className="w-full bg-accent text-accent-foreground hover:bg-accent/90 py-6 text-base rounded-xl shadow-md"
        >
          <CalendarPlus className="w-5 h-5" />
          {t("booking.newBooking")}
        </Button>

        {/* Existing bookings */}
        {activeBookings.length > 0 && (
          <section>
            <h2 className="text-xs font-bold text-muted-foreground uppercase tracking-wider mb-2.5">
              {t("booking.bookedCount", { count: activeBookings.length })}
            </h2>
            <div className="space-y-2">
              {[...activeBookings]
                .sort((a, b) => a.date.localeCompare(b.date) || a.startTime.localeCompare(b.startTime))
                .map((b) => (
                  <Card key={b.id} className="card-hover">
                    <CardContent className="p-3 flex items-center justify-between">
                      <div className="flex items-center gap-3">
                        <div className="w-10 h-10 rounded-xl accent-gradient flex items-center justify-center">
                          <CalendarDays className="w-4 h-4 text-accent-foreground" />
                        </div>
                        <div>
                          <p className="font-bold text-sm">
                            {formatJST(`${b.date}T00:00:00+09:00`, "M月d日（E）", { locale: ja })}
                          </p>
                          <p className="text-xs text-muted-foreground">
                            {b.startTime}〜{b.endTime}
                          </p>
                          <div className="flex flex-wrap items-center gap-1 mt-1">
                            {menuNameOf(allMenus, b.menuId) && <Badge className="text-[10px] px-1.5 py-0 h-4">{menuNameOf(allMenus, b.menuId)}</Badge>}
                            <Badge variant="outline" className="text-[10px] px-1.5 py-0 h-4">
                              {planLabel(b.booking_type)}
                            </Badge>
                            {/* 付けたオプション。終了時刻が延びている理由をここで示す。 */}
                            {(b.bookingOptions?.length ?? 0) > 0 && (
                              <Badge variant="outline" className="text-[10px] px-1.5 py-0 h-4 border-accent/50 text-accent">
                                <Sparkles className="w-2.5 h-2.5 mr-0.5" />
                                {summarizeOptions(b.bookingOptions, (m) =>
                                  t("bookingOptions.pickerPlusMinutes", { count: m }))}
                              </Badge>
                            )}
                            {(() => {
                              try {
                                const progress = getBookingProgressIndex(
                                  b.id,
                                  profile?.cycle_start_date,
                                  profile?.plan,
                                  bookingsForProgress,
                                  resolveCycleMonths(profile?.plan, tenantPlans),
                                  resolveGraceDays(profile?.plan, tenantPlans, profile?.grace_enabled),
                                  resolveCycleUnit(profile?.plan, tenantPlans),
                                  profile?.cycle_start_pinned,
                                );
                                if (!progress || progress.isUnconfigured) return null;
                                return (
                                  <CourseProgressBadge
                                    index={progress.index}
                                    total={progress.total}
                                    isUnlimited={progress.isUnlimited}
                                    isUnconfigured={progress.isUnconfigured}
                                    isOverflow={progress.isOverflow}
                                    isGraceCarryover={progress.isGraceCarryover}
                                  />
                                );
                              } catch (e) {
                                console.warn("[CustomerBooking] progress badge failed", e);
                                return null;
                              }
                            })()}

                          </div>
                        </div>
                      </div>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => {
                            window.open(buildGoogleCalendarUrl(b.date, b.startTime, b.endTime, menuNameOf(allMenus, b.menuId) ?? planLabel(b.booking_type), tenant?.gym_name), "_blank");
                          }}
                          className="text-muted-foreground hover:text-accent transition-colors p-2"
                          title={t("booking.addToGoogleCalendar")}
                        >
                          <CalendarPlus className="w-4 h-4" />
                        </button>
                        {/* 日時変更（リスケジュール） */}
                        <button
                          type="button"
                          onClick={() => startReschedule(b)}
                          className="text-muted-foreground hover:text-accent transition-colors p-2"
                          title={t("booking.reschedule")}
                        >
                          <CalendarClock className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setCancelTarget(b)}
                          className="text-destructive hover:text-destructive/80 transition-colors p-2"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </CardContent>
                  </Card>
                ))}
            </div>
          </section>
        )}

        {/* No plan set → block booking */}
        {!selectedPlan && (
          <Card className="border-l-4 border-l-destructive bg-destructive/5 slide-up">
            <CardContent className="p-4 space-y-2">
              <p className="font-bold text-sm text-destructive">{t("booking.noPlanSet")}</p>
              <p className="text-xs text-muted-foreground">
                {t("booking.noPlanHelp")}
              </p>
            </CardContent>
          </Card>
        )}

        {/* Date & time selection (plan auto-assigned) */}
        {selectedPlan && (
          <section id="calendar-section" className="slide-up scroll-mt-4">
            {/* 予約変更モードのバナー: どの予約を変更中かを明示し、やめる導線も出す */}
            {rescheduleTarget && (
              <div className="mb-3 p-3 rounded-xl bg-accent/10 border border-accent/30 flex items-center gap-2">
                <CalendarClock className="w-4 h-4 text-accent shrink-0" />
                <div className="flex-1 min-w-0">
                  <p className="text-xs font-bold">{t("booking.rescheduleModeTitle")}</p>
                  <p className="text-[11px] text-muted-foreground truncate">
                    {formatJST(`${rescheduleTarget.date}T00:00:00+09:00`, "M月d日（E）", { locale: ja })} {rescheduleTarget.startTime}〜 → {t("booking.rescheduleModeHint")}
                  </p>
                </div>
                <button type="button" onClick={cancelReschedule} className="text-muted-foreground hover:text-foreground shrink-0 p-1" title={t("common.cancel")}>
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}
            <div className="flex items-center gap-2 mb-3">
              <div className="flex-1">
                <h2 className="text-xs font-bold text-muted-foreground uppercase tracking-wider flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5" />
                  {rescheduleTarget ? t("booking.selectNewDateTime") : t("booking.selectDateTime")}
                </h2>
              </div>
              <Badge variant="outline" className="text-xs shrink-0">
                {planLabel(selectedPlan)}
              </Badge>
            </div>

            {/* メニュー（予約メニューを使っている店）または担当の指名（BookingStaffMenuPicker）。
                選び直すと空き枠の見え方が変わるので、選択中の枠は外す。予約の変更中は出さない
                （変更は元の予約のメニュー・担当のまま。rescheduleBooking が引き継ぐ） */}
            {!rescheduleTarget && (
              <BookingStaffMenuPicker
                menus={menus} selectedMenuId={activeMenu?.id ?? null}
                onPickMenu={(m) => pickStaff(m.staff_user_id, m.id)}
                staff={staff} staffSelectable={staffSelectable} selectedStaffId={selectedStaffId}
                onPickStaff={(id) => pickStaff(id, null)}
              />
            )}
            {/* いちばん早い空き（残り枠を出している店だけ。自分の予約がある日・回数の上限で取れない日は飛ばす） */}
            {showRemaining && !rescheduleTarget && (
              <EarliestOpenDays
                days={earliestOpenDays(getJSTToday(), maxBookableKey, remainingBadgeFor, (k) => hasOwnBookingOn(k) || isPlanLimitReachedOn(k))}
                onPick={(key) => { const d = new Date(`${key}T00:00:00`); setCalMonth(d); selectDay(d); }} />
            )}

            <Card>
              <CardContent className="p-3 flex justify-center">
                <Calendar
                  mode="single"
                  selected={selectedDate}
                  onSelect={selectDay}
                  month={calMonth}
                  onMonthChange={setCalMonth}
                  locale={ja}
                  fromDate={startOfDay(getJSTNow())}
                  toDate={maxBookableDate}
                  // 🔴 「その日を選べるか」の規則は src/lib/bookingCalendarDay.ts に集めてある。
                  //    ここに書き足さないこと（理由が散り、規則としてのテストが書けなくなる）。
                  disabled={(date) => isDayUnselectable(format(date, "yyyy-MM-dd"), calendarDayRules)}
                  className={`pointer-events-auto ${showRemaining ? TALL_CALENDAR_CLASS : ""} ${period.calendarClass}`}
                  {...period.dayPicker}
                  components={{ DayContent: bookingDayContent({ futureDateSet, pastDateSet, remainingBadgeFor }) }}
                />
                {/* 🔴 押す前に理由が分かるようにする（薄いだけだと店へ問い合わせになる） */}
                <NextCyclePaymentNotice gate={nextCyclePaymentGate} />
              </CardContent>
            </Card>
            {showRemaining && <RemainingSlotsLegend />}
            <CalendarPeriodLegend view={period.view} />

            {selectedDate && (
              <div id="time-slots-section" className="mt-4 slide-up scroll-mt-4">
                <h3 className="text-xs font-bold text-muted-foreground uppercase tracking-wider mb-2.5 flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5" />
                  {t("booking.availableSlots", { date: formatDate(selectedDate, "monthDayDow") })}
                </h3>
                {!isViewOnlyDay(dateKey) && <CalendarPeriodHint hint={period.hintFor(dateKey)} />}
                {/* 今日の案内（当日の後ろへ動かせる／締切を過ぎて見るだけ）。部品は src/components/booking/SameDayNotice.tsx */}
                <SameDayNotice laterToday={laterFloor !== null} viewOnly={isViewOnlyDay(dateKey)} phone={tenant?.phone} lineUrl={tenant?.line_url} onOpenChat={onOpenChat} />
                {selectedDayViewOnly && (
                  <div className="rounded-lg border border-dashed border-muted-foreground/30 bg-muted/40 p-4 text-center space-y-1">
                    <p className="text-sm font-bold">{t("closedDays.customerFullToday")}</p>
                    <p className="text-xs text-muted-foreground">{t("closedDays.customerFullTodayHelp")}</p>
                  </div>
                )}
                {selectedDayClosed && (
                  <div className="rounded-lg border border-dashed border-muted-foreground/30 bg-muted/40 p-4 text-center space-y-1">
                    <p className="text-sm font-bold">{t("closedDays.customerClosed")}</p>
                    <p className="text-xs text-muted-foreground">
                      {closedDayReason(closedDays, dateKey)?.reason || t("closedDays.customerClosedHelp")}
                    </p>
                  </div>
                )}
                <BookingSlotGrid
                  slots={slots}
                  selectedSlotId={selectedSlot}
                  onSelect={selectSlot}
                  onWaitlist={(time, alreadyOn) => setWaitlistTarget({ time, alreadyOn })}
                  waitlistEnabled={WAITLIST_ENABLED}
                  isOnWaitlist={(time) => isOnWaitlist(dateKey, time)}
                />
                {selectedSlot && (
                  <div id="booking-confirm-section" className="mt-3 scroll-mt-4 p-3 rounded-xl bg-accent/10 border border-accent/20">
                    <p className="text-sm text-center mb-3">
                      <Badge variant="outline" className="mb-1.5">{planLabel(selectedPlan)}</Badge>
                      <br />
                      <span className="font-bold">{selectedTime}</span>
                      〜
                      <span className="font-bold">
                        {(() => {
                          const start = parseTimeToMinutes(selectedTime);
                          if (start === null) return "";
                          return minutesToTime(start + confirmMinutes);
                        })()}
                      </span>
                      {/* 括弧は翻訳文字列側が持っている。ここで囲むと（（60分））になる */}
                      {t("booking.slotMinutes", { count: confirmMinutes })}
                    </p>
                    {/* 🔴 オプションは**ここ**で聞く（2026-09-03 第4段）。枠グリッドの手前に
                        置いていたときは、グリッドへ向かうスクロールの途中で素通りされていた。 */}
                    {!rescheduleTarget && (
                      <BookingOptionConfirm
                        options={bookingOpts.options}
                        selectedIds={bookingOpts.selectedIds}
                        onToggle={bookingOpts.toggle}
                        selectedTime={selectedTime}
                        notFitReason={optionNotFit}
                        suggestTime={optionSuggestTime}
                        onMoveTo={(time) => selectSlot(`${dateKey}-${time}`)}
                        onBookWithout={handleBook}
                        disabled={submitting}
                      />
                    )}
                    {/* 予約変更では選び直させない（元の予約のぶんを引き継ぐ）。ただし
                        「なぜ90分なのか」が分からないと、キャンセルして取り直されるので出す。 */}
                    {rescheduleTarget && (rescheduleTarget.bookingOptions?.length ?? 0) > 0 && (
                      <p className="mb-3 text-[11px] text-muted-foreground flex items-start gap-1">
                        <Sparkles className="w-3 h-3 mt-0.5 shrink-0" />
                        <span>
                          {t("bookingOptions.inheritedTitle", {
                            names: summarizeOptions(rescheduleTarget.bookingOptions, (m) =>
                              t("bookingOptions.pickerPlusMinutes", { count: m })),
                          })}
                          <br />
                          {t("bookingOptions.inheritedHelp")}
                        </span>
                      </p>
                    )}
                    {/* 事前アンケート（店が設定した質問）。1つも無ければ何も出ない。
                        予約変更モードでは聞かない（元の予約の回答を引き継ぐため）。 */}
                    {!rescheduleTarget && memberQuestions.length > 0 && (
                      <div className="mb-3 text-left rounded-xl bg-background/60 p-3">
                        <p className="text-[11px] font-bold text-muted-foreground mb-2 flex items-center gap-1">
                          <ClipboardList className="w-3 h-3" />
                          {t("bookingQuestions.sectionTitle")}
                        </p>
                        <BookingQuestionFields
                          questions={memberQuestions}
                          values={answers}
                          onChange={(id, value) => setAnswers((prev) => ({ ...prev, [id]: value }))}
                          missingIds={missingAnswerIds}
                          requiredLabel={t("bookingQuestions.required")}
                          checkedValue={t("bookingQuestions.checked")}
                          disabled={submitting || (!rescheduleTarget && !!selectedDate && isPlanLimitReachedOn(format(selectedDate, "yyyy-MM-dd")))}
                        />
                      </div>
                    )}
                    {/* 定期予約: 毎週同じ曜日・時間でまとめて予約（変更モードでは非表示） */}
                    {!rescheduleTarget && selectedDate && (
                      <BookingRepeatPicker
                        value={repeatWeeks}
                        onChange={setRepeatWeeks}
                        cap={maxRepeatWeeksFor(selectedDate, maxBookableDate)}
                        optionNote={effectiveOptionMinutes > 0}
                        periodNote={period.repeatNoteFor(dateKey, repeatWeeks)}
                      />
                    )}
                    {/* 何が予約されるかの最終確認。ボタンの文言は変えない
                        （くり返し予約の「毎週×3回」という、より重い情報が消えるため）。 */}
                    {effectiveOptionMinutes > 0 && !rescheduleTarget && (
                      <p className="mb-2 text-[11px] text-center text-muted-foreground" data-testid="booking-option-summary">
                        {t("bookingOptions.confirmSummary", {
                          names: summarizeOptions(effectiveOptionSnapshot, (m) =>
                            t("bookingOptions.pickerPlusMinutes", { count: m })),
                        })}
                      </p>
                    )}
                    <Button
                      variant="accent"
                      size="lg"
                      className="w-full"
                      onClick={rescheduleTarget ? handleReschedule : handleBook}
                      // 🔴 オプションが入らない枠では押させない。押せてしまうと、選んだはずの
                      //    オプションが黙って外れて予約される。上の2つのボタンで選ばせる。
                      disabled={submitting || !!optionNotFit}
                    >
                      {submitting ? (
                        <DumbbellLoader className="w-4 h-4 mr-2" />
                      ) : null}
                      {rescheduleTarget
                        ? t("booking.confirmReschedule")
                        : repeatWeeks > 1
                          ? t("booking.confirmRepeatBooking", { count: repeatWeeks })
                          : t("booking.confirmBooking")}
                    </Button>
                  </div>
                )}
              </div>
            )}
          </section>
        )}
      </div>

      {cancelTarget && (
        /* 暗幕は bg-foreground だと文字トーン反転(bg-tone-dark)で白幕に化けるため固定の黒系 */
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4">
          <div className="w-full max-w-md rounded-2xl border border-border bg-background glass p-6 shadow-lg">
            <div className="space-y-2 text-center sm:text-left">
              <h3 className="text-lg font-semibold">
                {forfeitPending ? t("booking.sameDayForfeitWarningTitle") : t("booking.cancelConfirmTitle")}
              </h3>
              <p className="text-sm text-muted-foreground">
                {/* 後ろへ動かせる予約なら「キャンセルせずに日時を変更から」と案内する（src/lib/sameDayReschedule.ts） */}
                {forfeitPending ? t(laterTodayFromFor(cancelTarget) !== null ? "booking.sameDayForfeitWarningDescLaterToday" : "booking.sameDayForfeitWarningDesc") : cancelDescription}
              </p>
              {/* ジムが書いたキャンセルについての案内。設定していないジムには何も出さない。
                  ペナルティの警告（forfeitPending）を出しているときは、そちらが優先。
                  「当日のときだけ」のジムでは、当日の予約のキャンセルにだけ出す（前日までのふだんのキャンセルには出さない）。 */}
              {!forfeitPending && cancelPolicy && policyShownAt("cancelConfirm", cancelTarget.date) && (
                <p className="text-xs text-muted-foreground whitespace-pre-line rounded-lg bg-muted/50 p-3 text-left">
                  {cancelPolicy}
                </p>
              )}
            </div>
            <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end sm:space-x-2">
              <Button
                variant="outline"
                onClick={() => { setCancelTarget(null); setForfeitPending(false); }}
                disabled={cancelling}
              >
                {t("booking.back")}
              </Button>
              <Button
                onClick={handleCancel}
                disabled={cancelling}
                className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              >
                {cancelling
                  ? t("booking.cancelling")
                  : forfeitPending
                    ? t("booking.sameDayForfeitConfirmBtn")
                    : t("booking.cancel")}
              </Button>
            </div>
          </div>
        </div>
      )}

      {rescheduleForfeitPending && (
        /* 当日の予約変更（消化扱い）の確認ダイアログ。暗幕は cancelTarget と同様に固定の黒系。 */
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4">
          <div className="w-full max-w-md rounded-2xl border border-border bg-background glass p-6 shadow-lg">
            <div className="space-y-2 text-center sm:text-left">
              <h3 className="text-lg font-semibold">{t("booking.rescheduleForfeitWarningTitle")}</h3>
              <p className="text-sm text-muted-foreground">{t(laterTodayFrom !== null ? "booking.rescheduleForfeitWarningDescLaterToday" : "booking.rescheduleForfeitWarningDesc")}</p>
              {/* 当日の予約を明日以降へ変える（消化）ときの、キャンセルについての案内。「当日のときだけ」のジムだけ出す */}
              {cancelPolicy && policyShownAt("rescheduleForfeit", rescheduleTarget?.date) && (
                <p className="text-xs text-muted-foreground whitespace-pre-line rounded-lg bg-muted/50 p-3 text-left">{cancelPolicy}</p>
              )}
            </div>
            <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end sm:space-x-2">
              <Button
                variant="outline"
                onClick={() => setRescheduleForfeitPending(false)}
                disabled={submitting}
              >
                {t("booking.back")}
              </Button>
              <Button
                variant="accent"
                onClick={handleReschedule}
                disabled={submitting}
              >
                {submitting ? t("booking.rescheduling") : t("booking.rescheduleForfeitConfirmBtn")}
              </Button>
            </div>
          </div>
        </div>
      )}

      {waitlistTarget && (
        /* キャンセル待ちの登録/解除の確認。暗幕は cancelTarget 等と同じ固定の黒系。 */
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4">
          <div className="w-full max-w-md rounded-2xl border border-border bg-background glass p-6 shadow-lg">
            <div className="space-y-2 text-center sm:text-left">
              <h3 className="text-lg font-semibold">
                {waitlistTarget.alreadyOn ? t("booking.waitlistLeaveTitle") : t("booking.waitlistJoinTitle")}
              </h3>
              <p className="text-sm text-muted-foreground">
                {waitlistTarget.alreadyOn
                  ? t("booking.waitlistLeaveDesc", { time: waitlistTarget.time })
                  : t("booking.waitlistJoinDesc", { time: waitlistTarget.time })}
              </p>
            </div>
            <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end sm:space-x-2">
              <Button
                variant="outline"
                onClick={() => setWaitlistTarget(null)}
                disabled={waitlistSaving}
              >
                {t("booking.back")}
              </Button>
              <Button
                onClick={handleWaitlistConfirm}
                disabled={waitlistSaving}
                variant={waitlistTarget.alreadyOn ? "outline" : "accent"}
                className={waitlistTarget.alreadyOn ? "text-destructive border-destructive/30 hover:bg-destructive/10" : undefined}
              >
                {waitlistSaving
                  ? t("common.saving")
                  : waitlistTarget.alreadyOn
                    ? t("booking.waitlistLeaveConfirmBtn")
                    : t("booking.waitlistJoinConfirmBtn")}
              </Button>
            </div>
          </div>
        </div>
      )}

      <BookingCompleteDialog
        open={!!lastBooked}
        onClose={() => setLastBooked(null)}
        date={lastBooked?.date || ""}
        startTime={lastBooked?.startTime || ""}
        endTime={lastBooked?.endTime || ""}
        planName={lastBooked ? [menuNameOf(allMenus, lastBooked.menuId), planLabel(lastBooked.booking_type)].filter(Boolean).join("・") : ""}
        gymName={tenant?.gym_name}
        optionsLabel={summarizeOptions(lastBooked?.bookingOptions, (m) =>
          t("bookingOptions.pickerPlusMinutes", { count: m }))}
      />

      <BookingCancelledDialog
        open={!!lastCancelled}
        onClose={() => setLastCancelled(null)}
        onNewBooking={() => {
          setLastCancelled(null);
          setTimeout(() => {
            document.getElementById("calendar-section")?.scrollIntoView({ behavior: "smooth" });
          }, 100);
        }}
        date={lastCancelled?.date || ""}
        startTime={lastCancelled?.startTime || ""}
        endTime={lastCancelled?.endTime || ""}
      />
    </>
  );
};

export default CustomerBooking;
