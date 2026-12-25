import { useTranslation } from "react-i18next";
import { CalendarCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/lib/dateFormat";

/**
 * 予約カレンダーの上の「いちばん早い空き」（2026-12-25）。押すとその日を選ぶ（カレンダーの月も合わせる）。
 *
 * どの日を出すかは src/lib/dayRemainingSlots.ts の earliestOpenDays（カレンダーの「残N」と同じ判定）。
 * 1日も無ければ何も出さない（「空きがありません」と書くと、それこそやる気を削ぐ）。
 * CustomerBooking は行数の上限（`qualityRatchet.test.ts`）に近いので、ここに出した。
 */
const EarliestOpenDays = ({ days, onPick }: { days: string[]; onPick: (key: string) => void }) => {
  const { t } = useTranslation();
  if (days.length === 0) return null;
  return (
    <div className="mb-3" data-testid="earliest-open-days">
      <p className="text-xs font-semibold text-muted-foreground mb-1.5 flex items-center gap-1.5">
        <CalendarCheck className="w-3.5 h-3.5 text-success" aria-hidden />
        {t("booking.earliestOpenTitle")}
      </p>
      <div className="flex flex-wrap gap-2">
        {days.map((key) => (
          <Button
            key={key}
            type="button"
            variant="outline"
            size="sm"
            className="h-9 rounded-full border-success/50 px-3 text-sm font-semibold"
            onClick={() => onPick(key)}
          >
            {formatDate(new Date(`${key}T00:00:00`), "slashMonthDayDow")}
          </Button>
        ))}
      </div>
    </div>
  );
};

export default EarliestOpenDays;
