import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Maximize2 } from "lucide-react";
import { MealPhotoViewer } from "@/components/meals/MealPhotoViewer";

/**
 * 食事の写真（2026-12-02〜 1回の食事に最大10枚）。お客様の食事の画面・トレーナーのお客様詳細で共通。
 * 1枚なら今まで通り1枚、何枚かあれば横にめくれる（今何枚目かを右下に出す）。
 *
 * 2026-12-09〜: **写真を押すと、切り取らずに全体を見られる**（`MealPhotoViewer`）。
 * カードの写真は枠いっぱいに敷く（object-cover）ので、端が切れる。宗本さん「画像をタップしたら、画像全体の画像が見れるようにして欲しい」。
 * 押せると分かるように、左下に小さな拡大の印を出す（押せるのは写真そのもの。印は飾り）。
 */
interface MealPhotoStripProps {
  urls: string[];
  /** 写真の高さ（今までの見た目に合わせる。お客様 h-48・トレーナー h-40） */
  heightClass: string;
  /** 写真の説明（読み上げ）。n 枚目 / 全部で count 枚 */
  alt: (n: number, count: number) => string;
}

export const MealPhotoStrip = ({ urls, heightClass, alt }: MealPhotoStripProps) => {
  const { t } = useTranslation();
  const [index, setIndex] = useState(0);
  // 全体表示で最初に出す写真（押した写真）。null なら閉じている
  const [viewerAt, setViewerAt] = useState<number | null>(null);

  const openLabel = (i: number) =>
    urls.length > 1
      ? t("meals.photoViewer.openNumbered", { n: i + 1, count: urls.length })
      : t("meals.photoViewer.open");

  const hint = (
    <span
      aria-hidden="true"
      data-testid="meal-photo-expand-hint"
      className="absolute bottom-2 left-2 bg-foreground/70 text-primary-foreground p-1.5 rounded-full pointer-events-none"
    >
      <Maximize2 className="w-3 h-3" />
    </span>
  );

  const viewer =
    viewerAt !== null ? <MealPhotoViewer urls={urls} startIndex={viewerAt} onClose={() => setViewerAt(null)} alt={alt} /> : null;

  if (urls.length <= 1) {
    return (
      <div className="relative">
        <button type="button" onClick={() => setViewerAt(0)} aria-label={openLabel(0)} className="block w-full">
          <img src={urls[0]} alt={alt(1, 1)} className={`w-full ${heightClass} object-cover`} />
        </button>
        {hint}
        {viewer}
      </div>
    );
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
          <button
            key={`${i}-${url}`}
            type="button"
            onClick={() => setViewerAt(i)}
            aria-label={openLabel(i)}
            className="block w-full h-full shrink-0 snap-center"
          >
            <img src={url} alt={alt(i + 1, urls.length)} className="w-full h-full object-cover" />
          </button>
        ))}
      </div>
      {hint}
      <div className="absolute bottom-2 right-2 bg-foreground/70 text-primary-foreground text-[11px] font-medium px-2 py-0.5 rounded-full tabular-nums pointer-events-none">
        {index + 1}/{urls.length}
      </div>
      {viewer}
    </div>
  );
};
