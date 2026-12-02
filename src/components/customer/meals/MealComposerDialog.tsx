import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ImagePlus, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { MAX_MEAL_DESCRIPTION, MAX_MEAL_PHOTOS, MEAL_TYPE_OPTIONS, capMealPhotos } from "@/lib/mealEntry";
import { MealTypeIcon } from "./MealTypeIcon";

/**
 * 食事を記録する前の入力（2026-12-02）。
 * - 「写真で記録」: 選んだ写真（何枚でも・最大10枚）を並べ、足したり外したりできる。全部で1回の食事として分析する
 * - 「文章で記録」: 写真を撮り忘れたとき用。食べたものを書く（あとから写真を足すこともできる）
 * 写真が1枚も無く、文章も空なら「分析開始」は押せない。
 */
export interface MealComposerInput {
  files: File[];
  mealType: string;
  description: string;
}

interface MealComposerDialogProps {
  open: boolean;
  /** 開いたときの写真（「写真で記録」で選んだもの）。「文章で記録」なら空 */
  initialFiles: File[];
  initialMealType: string;
  busy: boolean;
  onCancel: () => void;
  onSubmit: (input: MealComposerInput) => void;
}

export const MealComposerDialog = ({
  open, initialFiles, initialMealType, busy, onCancel, onSubmit,
}: MealComposerDialogProps) => {
  const { t } = useTranslation();
  const [files, setFiles] = useState<File[]>([]);
  const [mealType, setMealType] = useState("");
  const [text, setText] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);

  // 開くたびに、選んだ写真・食事の種類から始める
  useEffect(() => {
    if (!open) return;
    setFiles(initialFiles.slice(0, MAX_MEAL_PHOTOS));
    setMealType(initialMealType);
    setText("");
  }, [open, initialFiles, initialMealType]);

  const previews = useMemo(() => files.map((f) => URL.createObjectURL(f)), [files]);
  useEffect(() => () => previews.forEach((u) => URL.revokeObjectURL(u)), [previews]);

  const addFiles = (picked: File[]) => {
    const { files: next, dropped } = capMealPhotos(files, picked);
    setFiles(next);
    if (dropped > 0) toast.info(t("meals.composer.tooManyPhotos", { max: MAX_MEAL_PHOTOS, count: dropped }));
  };

  const hasPhotos = files.length > 0;
  const canSubmit = !busy && (hasPhotos || text.trim().length > 0);

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onCancel(); }}>
      <DialogContent
        className="max-w-[360px] rounded-xl max-h-[85vh] overflow-y-auto"
        onOpenAutoFocus={(e) => {
          // 写真のときは何も選ばない（最初の食事の種類に枠が付いて見えるだけ）。文章で記録するときは、書く欄から始める
          e.preventDefault();
          if (initialFiles.length === 0) textRef.current?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{hasPhotos ? t("meals.composer.titlePhotos") : t("meals.composer.titleText")}</DialogTitle>
        </DialogHeader>

        <input
          ref={inputRef}
          type="file"
          accept="image/*"
          multiple
          className="hidden"
          data-testid="meal-composer-file-input"
          onChange={(e) => {
            const picked = Array.from(e.target.files ?? []);
            e.target.value = "";
            if (picked.length) addFiles(picked);
          }}
        />

        <div className="space-y-4 py-1">
          {hasPhotos && (
            <div className="space-y-2">
              <Label>{t("meals.composer.photos", { count: files.length, max: MAX_MEAL_PHOTOS })}</Label>
              <div className="grid grid-cols-3 gap-2">
                {previews.map((url, i) => (
                  <div key={url} className="relative aspect-square rounded-lg overflow-hidden bg-muted">
                    <img
                      src={url}
                      alt={t("meals.mealPhotoNumberAlt", { n: i + 1, count: files.length })}
                      className="w-full h-full object-cover"
                    />
                    <button
                      type="button"
                      aria-label={t("meals.composer.removePhotoAria")}
                      onClick={() => setFiles((cur) => cur.filter((_, j) => j !== i))}
                      className="absolute top-1 right-1 w-6 h-6 rounded-full bg-foreground/70 text-primary-foreground flex items-center justify-center"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
                {files.length < MAX_MEAL_PHOTOS && (
                  <button
                    type="button"
                    onClick={() => inputRef.current?.click()}
                    className="aspect-square rounded-lg border-2 border-dashed border-muted-foreground/30 text-muted-foreground flex flex-col items-center justify-center gap-1 text-xs hover:bg-muted/50 transition-colors"
                  >
                    <ImagePlus className="w-5 h-5" />
                    {t("meals.composer.addMore")}
                  </button>
                )}
              </div>
              <p className="text-[11px] text-muted-foreground">{t("meals.composer.photosHint", { max: MAX_MEAL_PHOTOS })}</p>
            </div>
          )}

          <div className="space-y-2">
            <Label>{t("meals.uploadDialog.mealType")}</Label>
            <div className="flex gap-2 flex-wrap">
              {MEAL_TYPE_OPTIONS.map((opt) => (
                <button
                  key={opt}
                  type="button"
                  onClick={() => setMealType(opt)}
                  className={`px-3 py-1.5 rounded-full text-sm font-medium transition-colors inline-flex items-center gap-1 ${
                    mealType === opt
                      ? "bg-accent text-accent-foreground"
                      : "bg-muted text-muted-foreground hover:bg-muted/80"
                  }`}
                >
                  <MealTypeIcon type={opt} className="w-3 h-3" />{opt}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-2">
            <Label htmlFor="meal-composer-text">
              {hasPhotos ? t("meals.composer.noteLabel") : t("meals.composer.textLabel")}
            </Label>
            <Textarea
              id="meal-composer-text"
              ref={textRef}
              value={text}
              maxLength={MAX_MEAL_DESCRIPTION}
              rows={hasPhotos ? 2 : 4}
              className="min-h-0 resize-none"
              placeholder={hasPhotos ? t("meals.composer.notePlaceholder") : t("meals.composer.textPlaceholder")}
              onChange={(e) => setText(e.target.value)}
            />
            <p className="text-[11px] text-muted-foreground">{t("meals.composer.textHint")}</p>
            {!hasPhotos && (
              <Button type="button" variant="outline" size="sm" onClick={() => inputRef.current?.click()}>
                <ImagePlus className="w-4 h-4" />
                {t("meals.addPhoto")}
              </Button>
            )}
          </div>

          {!canSubmit && !busy && (
            <p className="text-[11px] text-muted-foreground" role="status">{t("meals.composer.needContent")}</p>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onCancel}>{t("common.cancel")}</Button>
          <Button
            onClick={() => onSubmit({ files, mealType, description: text })}
            disabled={!canSubmit}
          >
            {t("meals.uploadDialog.startAnalysis")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
