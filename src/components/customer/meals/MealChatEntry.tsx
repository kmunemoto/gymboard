import { useTranslation } from "react-i18next";
import { MessageCircle, MessageCircleQuestion } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { MealChatSummary } from "@/lib/mealChat";

/**
 * 食事のカードの「AIと話す」（2026-12-02）。
 * 分析のあと AI が質問していて、お客様がまだ答えていなければ、その質問を見せて「AIの質問に答える」にする
 * （宗本さん「詳細に食事の内容を聞けるように」）。
 */
export const MealChatEntry = ({ summary, onOpen }: { summary: MealChatSummary | undefined; onOpen: () => void }) => {
  const { t } = useTranslation();
  const pending = summary?.pendingQuestion ?? null;
  const label = pending
    ? t("meals.chat.answer")
    : summary?.count
      ? t("meals.chat.openWithCount", { count: summary.count })
      : t("meals.chat.open");

  return (
    <div className="space-y-2">
      {pending && (
        <button
          type="button"
          onClick={onOpen}
          data-testid="meal-ai-question"
          className="w-full text-left bg-warning/10 border border-warning/30 rounded-xl p-3"
        >
          <p className="text-xs font-bold text-warning flex items-center gap-1">
            <MessageCircleQuestion className="w-3.5 h-3.5" />
            {t("meals.chat.questionFromAi")}
          </p>
          <p className="text-sm text-foreground mt-1 whitespace-pre-wrap break-words line-clamp-4">{pending}</p>
        </button>
      )}
      <Button variant="outline" size="sm" className="w-full" onClick={onOpen}>
        <MessageCircle className="w-4 h-4" />
        {label}
      </Button>
    </div>
  );
};
