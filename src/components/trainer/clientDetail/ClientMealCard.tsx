import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertCircle, Beef, ChevronDown, Droplets, Flame, Leaf, NotebookPen, Wheat } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { DumbbellLoader } from "@/components/ui/dumbbell-loader";
import { MealPhotoStrip } from "@/components/meals/MealPhotoStrip";
import { MealChatLog } from "@/components/meals/MealChatLog";
import { mealPhotoPaths } from "@/lib/mealEntry";
import { fetchMealChat, type MealChatMessage } from "@/lib/mealChat";
import { mealAnalysisState, mealServerWillRetry } from "@/lib/mealAnalysisState";
import type { MealRecord } from "./types";

/**
 * お客様詳細の食事タブの1件（トレーナーの画面）。
 * 2026-12-02〜: 写真が何枚か（横にめくれる）・文章だけの記録・お客様のメモ・AI とのやりとり（読むだけ）。
 * やりとりは開いたときに読む（一覧を開くたびに全部の食事の会話を読まない）。
 * 2026-12-04〜: 分析に失敗した食事（古いアプリが書いた仮の数字の行も）は数字を出さず「分析できませんでした」。
 */
export const ClientMealCard = ({ meal }: { meal: MealRecord }) => {
  const { t } = useTranslation();
  const hasPhotos = mealPhotoPaths(meal).length > 0;
  const state = mealAnalysisState(meal);
  const dateLabel = new Date(meal.created_at).toLocaleDateString("ja-JP", {
    month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Tokyo",
  });

  return (
    <Card className="overflow-hidden">
      <CardContent className="p-0">
        <div className={hasPhotos ? "relative" : "relative bg-accent/5 px-3 pt-10 pb-3"}>
          {hasPhotos ? (
            <MealPhotoStrip
              urls={meal.resolved_image_urls?.length ? meal.resolved_image_urls : [meal.resolved_image_url || meal.image_url]}
              heightClass="h-40"
              alt={(n, count) => (count > 1 ? t("meals.mealPhotoNumberAlt", { n, count }) : t("clientDetail.mealPhotoAlt"))}
            />
          ) : (
            <p className="text-sm text-foreground leading-relaxed whitespace-pre-wrap break-words flex gap-2">
              <NotebookPen className="w-4 h-4 text-accent shrink-0 mt-0.5" aria-label={t("clientDetail.mealTextOnly")} />
              <span>{meal.description}</span>
            </p>
          )}
          <div className="absolute top-2 left-2 bg-foreground/70 text-primary-foreground px-2 py-0.5 rounded-lg text-xs font-bold backdrop-blur-sm">
            {meal.meal_type}
          </div>
          <div className="absolute top-2 right-2 bg-foreground/70 text-primary-foreground px-2 py-0.5 rounded-lg text-xs backdrop-blur-sm">
            {dateLabel}
          </div>
        </div>

        {hasPhotos && meal.description && (
          <div className="px-3 pt-2.5">
            <p className="text-[10px] font-bold text-muted-foreground">{t("clientDetail.mealMemo")}</p>
            <p className="text-xs text-foreground leading-relaxed whitespace-pre-wrap break-words">{meal.description}</p>
          </div>
        )}

        {state === "ok" ? (
          <div className="p-3 space-y-2">
            <div className="grid grid-cols-5 gap-1 text-center">
              <div><Flame className="w-3.5 h-3.5 mx-auto text-destructive" /><p className="text-[10px] text-muted-foreground">{t("clientDetail.nutCalories")}</p><p className="text-xs font-bold">{meal.calories ?? 0}</p></div>
              <div><Beef className="w-3.5 h-3.5 mx-auto text-accent" /><p className="text-[10px] text-muted-foreground">{t("clientDetail.nutProtein")}</p><p className="text-xs font-bold">{meal.protein ?? 0}g</p></div>
              <div><Droplets className="w-3.5 h-3.5 mx-auto text-warning" /><p className="text-[10px] text-muted-foreground">{t("clientDetail.nutFat")}</p><p className="text-xs font-bold">{meal.fat ?? 0}g</p></div>
              <div><Wheat className="w-3.5 h-3.5 mx-auto text-info" /><p className="text-[10px] text-muted-foreground">{t("clientDetail.nutCarbs")}</p><p className="text-xs font-bold">{meal.carbs ?? 0}g</p></div>
              <div><Leaf className="w-3.5 h-3.5 mx-auto text-success" /><p className="text-[10px] text-muted-foreground">{t("clientDetail.nutFiber")}</p><p className="text-xs font-bold">{meal.fiber ?? 0}g</p></div>
            </div>
            {meal.feedback && (
              <div className="bg-accent/10 rounded-lg p-2">
                <p className="text-[10px] font-bold text-accent mb-0.5">{t("clientDetail.aiAdvice")}</p>
                <p className="text-xs text-foreground leading-relaxed">{meal.feedback}</p>
              </div>
            )}
            <MealChatHistory mealId={meal.id} />
          </div>
        ) : state === "failed" ? (
          <div className="p-3 space-y-1" data-testid="client-meal-analysis-failed">
            <p className="text-xs font-bold text-foreground flex items-center gap-1.5">
              <AlertCircle className="w-3.5 h-3.5 text-warning shrink-0" />
              {t("clientDetail.mealAnalysisFailed")}
            </p>
            <p className="text-[11px] text-muted-foreground leading-relaxed">
              {mealServerWillRetry(meal) ? t("clientDetail.mealAnalysisFailedNote") : t("clientDetail.mealAnalysisFailedNoteManual")}
            </p>
          </div>
        ) : (
          <div className="p-3 flex items-center gap-2 text-muted-foreground">
            <DumbbellLoader className="w-4 h-4" />
            <span className="text-xs">{t("clientDetail.aiAnalyzing")}</span>
          </div>
        )}
      </CardContent>
    </Card>
  );
};

/** お客様と AI のやりとり（読むだけ。開いたときに読む） */
const MealChatHistory = ({ mealId }: { mealId: string }) => {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<MealChatMessage[] | null>(null);

  const toggle = (next: boolean) => {
    setOpen(next);
    if (next && messages === null) fetchMealChat(mealId).then(setMessages);
  };

  return (
    <Collapsible open={open} onOpenChange={toggle}>
      <CollapsibleTrigger className="flex items-center gap-1 text-xs text-accent font-medium hover:text-accent/80 transition-colors w-full">
        <ChevronDown className={`w-3.5 h-3.5 transition-transform ${open ? "rotate-180" : ""}`} />
        {t("clientDetail.mealChatShow")}
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="mt-2">
          {messages === null ? (
            <div className="flex justify-center py-3"><DumbbellLoader className="w-4 h-4 text-muted-foreground" /></div>
          ) : messages.length === 0 ? (
            <p className="text-xs text-muted-foreground">{t("clientDetail.mealChatEmpty")}</p>
          ) : (
            <MealChatLog messages={messages} viewer="staff" />
          )}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
};
