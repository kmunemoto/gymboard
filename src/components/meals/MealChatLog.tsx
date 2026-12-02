import { Bot, RefreshCw, User } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { MealChatMessage } from "@/lib/mealChat";

/**
 * 食事ごとの AI との会話の吹き出し（2026-12-02）。
 * - お客様本人の画面（viewer="customer"）: 自分の発言は右、AI は左
 * - トレーナーの画面（viewer="staff"）: どちらも左に並べ、「お客様」「AI」と名前を出す（読むだけ）
 */
interface MealChatLogProps {
  messages: Pick<MealChatMessage, "id" | "role" | "content" | "updated_meal">[];
  viewer: "customer" | "staff";
}

export const MealChatLog = ({ messages, viewer }: MealChatLogProps) => {
  const { t } = useTranslation();
  return (
    <ul className="space-y-3" data-testid="meal-chat-log">
      {messages.map((m) => {
        const fromCustomer = m.role === "user";
        const name = fromCustomer
          ? viewer === "customer" ? t("mealChat.you") : t("mealChat.customer")
          : t("mealChat.ai");
        const right = viewer === "customer" && fromCustomer;
        const Icon = fromCustomer ? User : Bot;
        return (
          <li key={m.id} className={`flex gap-2 ${right ? "justify-end" : "justify-start"}`}>
            {!right && (
              <div
                aria-hidden="true"
                className={`w-7 h-7 rounded-full flex items-center justify-center shrink-0 ${
                  fromCustomer ? "bg-muted text-muted-foreground" : "bg-accent/15 text-accent"
                }`}
              >
                <Icon className="w-4 h-4" />
              </div>
            )}
            <div className="max-w-[80%] min-w-0">
              {viewer === "staff" ? (
                <p className="text-[10px] text-muted-foreground mb-0.5">{name}</p>
              ) : (
                <span className="sr-only">{name}: </span>
              )}
              <div
                className={`rounded-2xl px-3 py-2 text-sm leading-relaxed whitespace-pre-wrap break-words ${
                  right ? "bg-accent text-accent-foreground rounded-br-md" : "bg-muted text-foreground rounded-bl-md"
                }`}
              >
                {m.content}
              </div>
              {m.updated_meal && (
                <p className="mt-1 text-[11px] font-medium text-accent flex items-center gap-1">
                  <RefreshCw className="w-3 h-3" />
                  {t("mealChat.updated")}
                </p>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
};
