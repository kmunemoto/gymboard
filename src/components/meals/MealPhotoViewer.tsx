import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { ChevronLeft, ChevronRight, X } from "lucide-react";

/**
 * 食事の写真を、切り取らずに全体で見る（2026-12-09）。
 *
 * 宗本さん（食事の画面のスクリーンショット。カードの写真が高さの決まった枠で上下を切られている）:
 * 「画像をタップしたら、画像全体の画像が見れるようにして欲しい」
 *
 * カードの写真（`MealPhotoStrip`）は枠いっぱいに敷く（object-cover）ので、縦長・横長の写真は端が切れる。
 * 押すと、この全画面で**全体**（object-contain）を見せる。何枚かあれば横にめくれる（カードと同じ scroll-snap）。
 *
 * - お客様の食事の画面・トレーナーのお客様詳細で共通（`MealPhotoStrip` から開く）
 * - 🔴 既定は `document.body` に出す（createPortal）。Radix の板の中から開くときは `container` で板の要素を渡す（下）。カードの `.card-hover` は押している間 transform が付くことがあり、
 *   transform の中の `position: fixed` は画面ではなくカードに対して置かれてしまう
 * - 閉じ方は、×・背景を押す・Escape の3つ（Android で詰まらないように。`ImageLightbox` と同じ考え方）。
 *   写真そのものを押しても閉じない（拡大して見たいので誤爆させない）
 * - 重なりは z-[70]（下から出る板・ダイアログの z-50 より上）
 * - ノッチ・ホームバーを避ける（env(safe-area-inset-*)）
 */
interface MealPhotoViewerProps {
  /** 見せる写真（署名つき URL）。カードに出していたものと同じ並び */
  urls: string[];
  /** 最初に出す写真（押した写真） */
  startIndex: number;
  onClose: () => void;
  /** 写真の説明（読み上げ）。n 枚目 / 全部で count 枚 */
  alt: (n: number, count: number) => string;
  /**
   * 出す先。既定は document.body。
   * 🔴 Radix の板（Sheet・Dialog）の**中から**開くときは、その板の要素を渡す。板の外（body）に出すと、Radix が「外」と見なして
   *    押せなくなり（body は pointer-events: none）、押すと板が閉じてしまう（2026-12-09 会話の板）
   */
  container?: Element | null;
}

export const MealPhotoViewer = ({ urls, startIndex, onClose, alt, container }: MealPhotoViewerProps) => {
  const { t } = useTranslation();
  const count = urls.length;
  const first = Math.min(Math.max(0, startIndex), Math.max(0, count - 1));
  const [index, setIndex] = useState(first);
  const scroller = useRef<HTMLDivElement>(null);
  // めくる先の基準。ボタン・矢印キーを続けて押しても、スクロールが追いつく前に取りこぼさないため
  const current = useRef(first);

  // 押した写真から始める（アニメーション無し）
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el) el.scrollLeft = el.clientWidth * first;
  }, [first]);

  const goTo = useCallback(
    (i: number) => {
      const el = scroller.current;
      if (!el) return;
      const next = Math.min(count - 1, Math.max(0, i));
      current.current = next;
      const left = el.clientWidth * next;
      if (typeof el.scrollTo === "function") el.scrollTo({ left, behavior: "smooth" });
      else el.scrollLeft = left;
    },
    [count],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowLeft") goTo(current.current - 1);
      else if (e.key === "ArrowRight") goTo(current.current + 1);
    };
    window.addEventListener("keydown", onKey);
    // 背後の食事の一覧がスクロールしてしまうのを止める
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [onClose, goTo]);

  if (count === 0) return null;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t("meals.photoViewer.title")}
      data-testid="meal-photo-viewer"
      // 🔴 React の木では、ここからの click はカードにも伝わる。カード側の操作に触らせない
      onClick={(e) => {
        e.stopPropagation();
        onClose();
      }}
      className="fixed inset-0 z-[70] bg-black flex flex-col"
    >
      <div
        className="shrink-0 flex items-center justify-between px-4 pb-2"
        style={{ paddingTop: "max(env(safe-area-inset-top, 0px), 0.75rem)" }}
      >
        <span className="text-sm font-medium text-white/80 tabular-nums" data-testid="meal-photo-viewer-counter">
          {count > 1 ? `${index + 1}/${count}` : ""}
        </span>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onClose();
          }}
          data-testid="meal-photo-viewer-close"
          aria-label={t("common.close")}
          className="w-10 h-10 rounded-full bg-white/15 text-white flex items-center justify-center"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      <div className="relative flex-1 min-h-0">
        <div
          ref={scroller}
          data-testid="meal-photo-viewer-scroller"
          className="flex h-full w-full overflow-x-auto snap-x snap-mandatory"
          onScroll={(e) => {
            const el = e.currentTarget;
            const i = Math.min(count - 1, Math.max(0, Math.round(el.scrollLeft / Math.max(1, el.clientWidth))));
            current.current = i;
            setIndex(i);
          }}
        >
          {urls.map((url, i) => (
            <div key={`${i}-${url}`} className="w-full h-full shrink-0 snap-center flex items-center justify-center p-2">
              <img
                src={url}
                alt={alt(i + 1, count)}
                // 写真そのものを押しても閉じない
                onClick={(e) => e.stopPropagation()}
                draggable={false}
                className="max-w-full max-h-full object-contain select-none"
              />
            </div>
          ))}
        </div>

        {count > 1 && index > 0 && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              goTo(current.current - 1);
            }}
            aria-label={t("meals.photoViewer.prev")}
            className="absolute left-2 top-1/2 -translate-y-1/2 w-10 h-10 rounded-full bg-white/15 text-white flex items-center justify-center"
          >
            <ChevronLeft className="w-5 h-5" />
          </button>
        )}
        {count > 1 && index < count - 1 && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              goTo(current.current + 1);
            }}
            aria-label={t("meals.photoViewer.next")}
            className="absolute right-2 top-1/2 -translate-y-1/2 w-10 h-10 rounded-full bg-white/15 text-white flex items-center justify-center"
          >
            <ChevronRight className="w-5 h-5" />
          </button>
        )}
      </div>

      <div className="shrink-0" style={{ height: "max(env(safe-area-inset-bottom, 0px), 0.5rem)" }} />
    </div>,
    container ?? document.body,
  );
};
