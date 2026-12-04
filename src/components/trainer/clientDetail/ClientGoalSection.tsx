import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronLeft, ChevronRight, ImagePlus, Pencil, Plus, Save, Target, X } from "lucide-react";
import { toast } from "sonner";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { supabase } from "@/integrations/supabase/client";
import {
  CLIENT_GOAL_IMAGE_ACCEPT, MAX_CLIENT_GOAL_IMAGES, capClientGoalImages, removeClientGoalImages,
  signClientGoalImageUrls, uploadClientGoalImage,
} from "@/lib/clientGoalImages";

/**
 * カルテの「目標・トレーニング目的」（文章＋画像。2026-12-04〜 画像を6枚まで付けられる）。
 * 宗本さん「お客様のカルテの部分の目標、トレーニング目的の欄を画像添付できるようにして」。
 *
 * - 文章は今まで通り profiles.training_goal。画像は profiles.training_goal_images（パスの一覧）
 * - 画像は「保存」を押したときに上げる（選んだだけ・やめたときに、使われない画像を残さない）。
 *   行の更新に失敗したら、上げた画像を片付ける。外した画像は、保存できてから消す
 * - お客様の画面には出ない（目標はスタッフだけが見る）
 */

interface DraftImage {
  /** 一覧の key（保存済みはパス、新しいものは選んだ順の番号） */
  key: string;
  /** 保存済みの画像のパス（新しく選んだものは null） */
  path: string | null;
  /** 新しく選んだ画像（保存済みは null） */
  file: File | null;
  /** 新しく選んだ画像のその場の表示（URL.createObjectURL。使い終わったら revoke する） */
  objectUrl: string | null;
}

interface Props {
  clientId: string;
  /** いま開いているジム（画像はこのジムのフォルダに置く。useTenant の tenant.id） */
  tenantId: string | null;
  goal: string;
  imagePaths: string[];
  /** 保存できたら、親の表示を新しい値にする */
  onSaved: (goal: string, imagePaths: string[]) => void;
}

const revokeAll = (images: DraftImage[]) => {
  for (const img of images) if (img.objectUrl) URL.revokeObjectURL(img.objectUrl);
};

export const ClientGoalSection = ({ clientId, tenantId, goal, imagePaths, onSaved }: Props) => {
  const { t } = useTranslation();
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [draftText, setDraftText] = useState("");
  const [draftImages, setDraftImages] = useState<DraftImage[]>([]);
  const [signedUrls, setSignedUrls] = useState<Map<string, string>>(new Map());
  const [viewer, setViewer] = useState<{ urls: string[]; index: number } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const newKeyRef = useRef(0);
  const draftImagesRef = useRef<DraftImage[]>([]);
  draftImagesRef.current = draftImages;

  // 保存済みの画像の署名つき URL（まとめて作る）
  const pathsKey = imagePaths.join("|");
  useEffect(() => {
    let cancelled = false;
    if (imagePaths.length === 0) {
      setSignedUrls(new Map());
      return;
    }
    signClientGoalImageUrls(imagePaths).then((map) => {
      if (!cancelled) setSignedUrls(map);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathsKey]);

  // 画面を離れるとき、選んだまま保存しなかった画像の表示を片付ける
  useEffect(() => () => revokeAll(draftImagesRef.current), []);

  const savedImages = imagePaths
    .map((p) => signedUrls.get(p))
    .filter((u): u is string => !!u);

  const startEdit = () => {
    setDraftText(goal);
    setDraftImages(imagePaths.map((p) => ({ key: p, path: p, file: null, objectUrl: null })));
    setEditing(true);
  };

  const cancelEdit = () => {
    revokeAll(draftImages);
    setDraftImages([]);
    setDraftText(goal);
    setEditing(false);
  };

  const imageUrlOf = (img: DraftImage): string | undefined =>
    img.objectUrl ?? (img.path ? signedUrls.get(img.path) : undefined);

  const handlePick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = Array.from(e.target.files ?? []).filter((f) => f.type.startsWith("image/"));
    e.target.value = "";
    if (picked.length === 0) return;
    const { accepted, dropped } = capClientGoalImages(draftImages.length, picked);
    if (dropped > 0) toast.info(t("clientDetail.goalTooManyImages", { max: MAX_CLIENT_GOAL_IMAGES, count: dropped }));
    if (accepted.length === 0) return;
    setDraftImages((prev) => [
      ...prev,
      ...accepted.map((file) => {
        newKeyRef.current += 1;
        return { key: `new-${newKeyRef.current}`, path: null, file, objectUrl: URL.createObjectURL(file) };
      }),
    ]);
  };

  const removeDraftImage = (key: string) => {
    setDraftImages((prev) => {
      const target = prev.find((img) => img.key === key);
      if (target?.objectUrl) URL.revokeObjectURL(target.objectUrl);
      return prev.filter((img) => img.key !== key);
    });
  };

  const handleSave = async () => {
    const trimmed = draftText.trim();
    setSaving(true);
    const uploaded: string[] = [];
    try {
      const newOnes = draftImages.filter((img) => img.file);
      // 画像を上げる（新しく選んだものだけ）。いま開いているジムのフォルダに置く
      if (newOnes.length > 0 && !tenantId) throw new Error("no_tenant");
      const pathOf = new Map<string, string>();
      for (const img of newOnes) {
        const path = await uploadClientGoalImage(img.file as File, tenantId as string, clientId);
        uploaded.push(path);
        pathOf.set(img.key, path);
      }
      const finalPaths = draftImages
        .map((img) => img.path ?? pathOf.get(img.key) ?? null)
        .filter((p): p is string => !!p);

      const { error } = await supabase
        .from("profiles")
        .update({ training_goal: trimmed || null, training_goal_images: finalPaths })
        .eq("user_id", clientId);
      if (error) throw error;

      // 保存できてから、外した画像を消す（失敗しても行からは外れているので、カルテには出ない）
      const removed = imagePaths.filter((p) => !finalPaths.includes(p));
      await removeClientGoalImages(removed);

      revokeAll(draftImages);
      setDraftImages([]);
      setEditing(false);
      onSaved(trimmed, finalPaths);
      toast.success(t("clientDetail.goalSavedToast"));
    } catch (err) {
      console.error(err);
      // 上げた画像は使われないので片付ける
      await removeClientGoalImages(uploaded);
      toast.error(uploaded.length < draftImages.filter((img) => img.file).length
        ? t("clientDetail.goalImageUploadFailed")
        : t("clientDetail.goalSaveFailed"));
    } finally {
      setSaving(false);
    }
  };

  const openViewer = (urls: string[], index: number) => {
    if (urls.length > 0) setViewer({ urls, index });
  };

  const hasGoal = !!goal || imagePaths.length > 0;

  return (
    <section className="mb-4 sm:mb-6">
      <h2 className="text-xs font-bold text-muted-foreground uppercase tracking-wider mb-2.5 flex items-center gap-1.5">
        <Target className="w-3.5 h-3.5" />
        {t("clientDetail.sectionGoal")}
      </h2>

      {editing ? (
        <Card>
          <CardContent className="p-3 sm:p-4 space-y-3">
            <Textarea
              value={draftText}
              onChange={(e) => setDraftText(e.target.value)}
              placeholder={t("clientDetail.goalPlaceholder")}
              rows={4}
              className="text-sm resize-none break-all"
              autoFocus
            />

            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-bold text-muted-foreground">
                  {t("clientDetail.goalImagesLabel", { count: draftImages.length, max: MAX_CLIENT_GOAL_IMAGES })}
                </p>
                {draftImages.length < MAX_CLIENT_GOAL_IMAGES && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 text-xs gap-1"
                    disabled={saving}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <ImagePlus className="w-3.5 h-3.5" />
                    {t("clientDetail.goalAddImage")}
                  </Button>
                )}
                <input
                  ref={fileInputRef}
                  type="file"
                  accept={CLIENT_GOAL_IMAGE_ACCEPT}
                  multiple
                  className="hidden"
                  data-testid="client-goal-image-input"
                  onChange={handlePick}
                />
              </div>
              {draftImages.length > 0 && (
                <div className="grid grid-cols-3 gap-2" data-testid="client-goal-draft-images">
                  {draftImages.map((img, i) => (
                    <div key={img.key} className="relative aspect-square rounded-lg overflow-hidden bg-muted">
                      {imageUrlOf(img) && (
                        <img
                          src={imageUrlOf(img)}
                          alt={t("clientDetail.goalImageAlt", { n: i + 1, count: draftImages.length })}
                          className="w-full h-full object-cover"
                        />
                      )}
                      <button
                        type="button"
                        onClick={() => removeDraftImage(img.key)}
                        disabled={saving}
                        aria-label={t("clientDetail.goalRemoveImageAria")}
                        className="absolute top-1 right-1 bg-foreground/70 text-primary-foreground rounded-full p-1 hover:bg-foreground/90 transition-colors"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
              <p className="text-[11px] text-muted-foreground leading-relaxed">{t("clientDetail.goalImagesHint")}</p>
            </div>

            <div className="flex justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={cancelEdit} disabled={saving} className="h-8 text-xs">
                {t("common.cancelShort")}
              </Button>
              <Button size="sm" onClick={handleSave} disabled={saving} className="h-8 text-xs gap-1">
                <Save className="w-3 h-3" />
                {saving ? t("common.saving") : t("common.save")}
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : hasGoal ? (
        <Card className="bg-primary/5 border-primary/30">
          <CardContent className="p-3 sm:p-4 space-y-3">
            <button type="button" onClick={startEdit} className="w-full text-left flex items-start gap-3 group">
              <div className="w-9 h-9 rounded-lg bg-primary/15 flex items-center justify-center shrink-0">
                <Target className="w-4 h-4 text-primary" />
              </div>
              <div className="flex-1 min-w-0">
                {goal && <p className="text-sm font-medium whitespace-pre-wrap break-all leading-relaxed">{goal}</p>}
                <p className="text-[11px] text-muted-foreground mt-1.5 flex items-center gap-1 group-hover:text-foreground transition-colors">
                  <Pencil className="w-3 h-3" />
                  {t("clientDetail.goalTapEdit")}
                </p>
              </div>
            </button>
            {imagePaths.length > 0 && (
              <div className="grid grid-cols-3 gap-2" data-testid="client-goal-images">
                {imagePaths.map((p, i) => {
                  const url = signedUrls.get(p);
                  return (
                    <button
                      key={p}
                      type="button"
                      onClick={() => url && openViewer(savedImages, savedImages.indexOf(url))}
                      className="aspect-square rounded-lg overflow-hidden bg-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      aria-label={t("clientDetail.goalImageOpen", { n: i + 1, count: imagePaths.length })}
                    >
                      {url && (
                        <img
                          src={url}
                          alt={t("clientDetail.goalImageAlt", { n: i + 1, count: imagePaths.length })}
                          className="w-full h-full object-cover"
                          loading="lazy"
                        />
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </CardContent>
        </Card>
      ) : (
        <Card className="border-dashed">
          <CardContent className="p-3 sm:p-4 flex items-center justify-between gap-3">
            <span className="text-sm text-muted-foreground">{t("clientDetail.goalEmpty")}</span>
            <Button size="sm" variant="outline" onClick={startEdit} className="h-8 text-xs gap-1 shrink-0">
              <Plus className="w-3 h-3" />
              {t("clientDetail.goalSetBtn")}
            </Button>
          </CardContent>
        </Card>
      )}

      <Dialog open={!!viewer} onOpenChange={(open) => !open && setViewer(null)}>
        <DialogContent className="max-w-3xl p-2 sm:p-3">
          <DialogTitle className="sr-only">{t("clientDetail.goalImageViewerTitle")}</DialogTitle>
          {viewer && (
            <div className="space-y-2">
              <img
                src={viewer.urls[viewer.index]}
                alt={t("clientDetail.goalImageAlt", { n: viewer.index + 1, count: viewer.urls.length })}
                className="w-full max-h-[75vh] object-contain rounded-md bg-muted"
              />
              {viewer.urls.length > 1 && (
                <div className="flex items-center justify-between">
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={t("clientDetail.goalImagePrev")}
                    onClick={() => setViewer((v) => v && { ...v, index: (v.index - 1 + v.urls.length) % v.urls.length })}
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </Button>
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {viewer.index + 1}/{viewer.urls.length}
                  </span>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={t("clientDetail.goalImageNext")}
                    onClick={() => setViewer((v) => v && { ...v, index: (v.index + 1) % v.urls.length })}
                  >
                    <ChevronRight className="w-4 h-4" />
                  </Button>
                </div>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </section>
  );
};

export default ClientGoalSection;
