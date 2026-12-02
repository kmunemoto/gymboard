import { Apple, Moon, Sun, Sunrise, Utensils } from "lucide-react";

/** 食事の種類のアイコン（朝食・昼食・夕食・間食。それ以外は食器） */
export const MealTypeIcon = ({ type, className }: { type: string; className?: string }) => {
  const Cmp = type === "朝食" ? Sunrise : type === "昼食" ? Sun : type === "夕食" ? Moon : type === "間食" ? Apple : Utensils;
  return <Cmp className={className || "w-3.5 h-3.5"} />;
};
