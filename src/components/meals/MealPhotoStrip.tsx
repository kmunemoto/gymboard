import { useState } from "react";

/**
 * 食事の写真（2026-12-02〜 1回の食事に最大10枚）。お客様の食事の画面・トレーナーのお客様詳細で共通。
 * 1枚なら今まで通り1枚、何枚かあれば横にめくれる（今何枚目かを右下に出す）。
 */
interface MealPhotoStripProps {
  urls: string[];
  /** 写真の高さ（今までの見た目に合わせる。お客様 h-48・トレーナー h-40） */
  heightClass: string;
  /** 写真の説明（読み上げ）。n 枚目 / 全部で count 枚 */
  alt: (n: number, count: number) => string;
}

export const MealPhotoStrip = ({ urls, heightClass, alt }: MealPhotoStripProps) => {
  const [index, setIndex] = useState(0);

  if (urls.length <= 1) {
    return <img src={urls[0]} alt={alt(1, 1)} className={`w-full ${heightClass} object-cover`} />;
  }

  return (
    <div className="relative">
      <div
        data-testid="meal-photo-strip"
        className={`flex w-full overflow-x-auto snap-x snap-mandatory ${heightClass}`}
        onScroll={(e) => {
          const el = e.currentTarget;
          setIndex(Math.min(urls.length - 1, Math.round(el.scrollLeft / Math.max(1, el.clientWidth))));
        }}
      >
        {urls.map((url, i) => (
          <img
            key={`${i}-${url}`}
            src={url}
            alt={alt(i + 1, urls.length)}
            className="w-full h-full shrink-0 snap-center object-cover"
          />
        ))}
      </div>
      <div className="absolute bottom-2 right-2 bg-foreground/70 text-primary-foreground text-[11px] font-medium px-2 py-0.5 rounded-full tabular-nums pointer-events-none">
        {index + 1}/{urls.length}
      </div>
    </div>
  );
};
