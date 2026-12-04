import { useState, useRef, useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { ImagePlus, Utensils, Flame, Beef, Droplets, Wheat, Leaf, Trash2, Pencil, ChevronDown, CalendarDays, Bot, NotebookPen, AlertCircle, RefreshCw } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { resolveMealPhotoUrls } from "@/lib/mealPhotoUrl";
import { autoMealType, buildMealInsert, capMealPhotos, isMealTypeOption, MAX_MEAL_PHOTOS, mealPhotoPaths, mealPhotoStoragePath } from "@/lib/mealEntry";
import { countsTowardMealTotals, mealAnalysisState, mealServerWillRetry, type MealAnalysisState } from "@/lib/mealAnalysisState";
import { prepareMealPhoto } from "@/lib/mealImage";
import { fetchMyMealChatSummaries, readFunctionErrorCode, summarizeMealChats, type MealChatSummary, type MealChatUpdate } from "@/lib/mealChat";
import { MealPhotoStrip } from "@/components/meals/MealPhotoStrip";
import { MealComposerDialog, type MealComposerInput } from "./meals/MealComposerDialog";
import { MealChatSheet } from "./meals/MealChatSheet";
import { MealChatEntry } from "./meals/MealChatEntry";
import { MealTypeIcon } from "./meals/MealTypeIcon";
import { getJSTNow, toJSTDate } from "@/lib/timezone";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { DumbbellLoader } from "@/components/ui/dumbbell-loader";

interface DishDetail {
  name: string;
  weight_g: number;
  calories: number;
  protein: number;
  fat: number;
  carbs: number;
  fiber: number;
}

interface Meal {
  id: string;
  image_url: string;
  /** 2026-12-02〜 1回の食事の写真の一覧（最大10枚）。今までの行は NULL（image_url の1枚） */
  image_urls?: string[] | null;
  /** お客様が書いた食事の内容（文章だけの記録・写真への補足） */
  description?: string | null;
  resolved_image_url?: string;
  resolved_image_urls?: string[];
  meal_type: string;
  calories: number | null;
  protein: number | null;
  fat: number | null;
  carbs: number | null;
  fiber: number | null;
  feedback: string | null;
  analyzed: boolean;
  created_at: string;
  dishes?: DishDetail[] | null;
  /** サーバーが付ける「分析に失敗した」印（2026-12-04〜。AI が使えるようになると自動で分析し直す） */
  analysis_failed_at?: string | null;
  analysis_error?: string | null;
  analysis_retries?: number | null;
}

const PFC_GOALS = { p: 30, f: 20, c: 50 };

const CustomerMeals = () => {
  const { t } = useTranslation();
  const { user } = useAuth();
  const [meals, setMeals] = useState<Meal[]>([]);
  const [uploading, setUploading] = useState(false);
  const [loading, setLoading] = useState(true);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // 記録の入力（2026-12-02〜 写真を何枚かまとめて・文章だけでも）
  const [composerOpen, setComposerOpen] = useState(false);
  const [composerFiles, setComposerFiles] = useState<File[]>([]);
  const [composerMealType, setComposerMealType] = useState("");

  // 食事ごとの AI との会話
  // 閉じても最後に開いた食事は持っておく（閉じる動きのあいだ中身を消さない）。別の食事を開いたら板ごと作り直す（key）
  const [chatMeal, setChatMeal] = useState<{ id: string; label: string } | null>(null);
  const [chatOpen, setChatOpen] = useState(false);
  const [chatSummaries, setChatSummaries] = useState<Map<string, MealChatSummary>>(new Map());

  // 分析のやり直し（2026-12-04〜）: 押した食事の id・この画面で分析の呼び出しに失敗した食事
  // （サーバーに届かず失敗の印が付かなかった食事も「分析できませんでした」と出して、やり直せるように）
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [sessionFailedIds, setSessionFailedIds] = useState<Set<string>>(new Set());

  // Delete state
  const [deleteTarget, setDeleteTarget] = useState<Meal | null>(null);
  const [deleting, setDeleting] = useState(false);

  // Edit time state
  const [editTarget, setEditTarget] = useState<Meal | null>(null);
  const [editDate, setEditDate] = useState("");
  const [editTime, setEditTime] = useState("");
  const [saving, setSaving] = useState(false);

  const fetchMeals = async () => {
    const { data, error } = await supabase
      .from("meals")
      .select("*")
      .order("created_at", { ascending: false });
    if (!error && data) {
      const resolved = await resolveMealPhotoUrls(data as unknown as Meal[]);
      setMeals(resolved);
    }
    setLoading(false);
    // 「AIから質問があります」（まだ答えていない AI の質問）を出すための会話のまとめ
    if (user) setChatSummaries(await fetchMyMealChatSummaries(user.id));
  };

  useEffect(() => {
    fetchMeals();
  }, []);

  /** 「写真で記録」: 選んだ写真（何枚でも・最大10枚）で入力を開く */
  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = Array.from(e.target.files ?? []);
    e.target.value = "";
    if (!picked.length) return;
    const { files, dropped } = capMealPhotos<File>([], picked);
    if (dropped > 0) toast.info(t("meals.composer.tooManyPhotos", { max: MAX_MEAL_PHOTOS, count: dropped }));
    setComposerMealType(autoMealType(getJSTNow().getHours()));
    setComposerFiles(files);
    setComposerOpen(true);
  };

  /** 「文章で記録」: 写真を撮り忘れたとき用 */
  const openTextComposer = () => {
    setComposerMealType(autoMealType(getJSTNow().getHours()));
    setComposerFiles([]);
    setComposerOpen(true);
  };

  const closeComposer = () => {
    setComposerOpen(false);
    setComposerFiles([]);
  };

  const handleComposerSubmit = async ({ files, mealType, description }: MealComposerInput) => {
    if (!user) return;
    closeComposer();
    setUploading(true);
    const uploaded: string[] = [];
    let inserted = false;
    try {
      // 写真は小さくしてから（長い辺 2048px の JPEG）、1回の食事の写真として全部送る
      const stamp = Date.now();
      for (const [i, file] of files.entries()) {
        const prepared = await prepareMealPhoto(file);
        const storagePath = mealPhotoStoragePath(user.id, stamp, i, prepared);
        const { error: uploadError } = await supabase.storage.from("meal-photos").upload(storagePath, prepared);
        if (uploadError) throw uploadError;
        uploaded.push(storagePath);
      }

      const { fetchMyTenantId, withTenant } = await import("@/lib/tenantHelper");
      const tenantId = await fetchMyTenantId();
      const row = buildMealInsert({ userId: user.id, paths: uploaded, description, mealType });
      const { data: mealData, error: insertError } = await supabase
        .from("meals")
        .insert(withTenant(row, tenantId))
        .select()
        .single();
      if (insertError) throw insertError;
      inserted = true;

      const [newMeal] = await resolveMealPhotoUrls([mealData as unknown as Meal]);
      setMeals((prev) => [newMeal, ...prev]);
      toast.success(uploaded.length ? t("meals.toast.uploadedAnalyzing") : t("meals.toast.textAnalyzing"));

      // 🔴 写真・文章は analyze-meal が食事の行から読む（ここでは送らない）
      const { data: fnData, error: fnError } = await supabase.functions.invoke("analyze-meal", {
        body: {
          mealId: newMeal.id,
          mealTypeHint: mealType || undefined,
          // AI の質問を会話に残してもらう（会話を見られるアプリだけが送る）
          askQuestions: true,
        },
      });

      // 分析の回数の上限（1日30回・1つの食事に3回）: ダミーの数字を入れず、記録ごと取り消す（合計を狂わせない）
      if (fnError && (await readFunctionErrorCode(fnError)) === "analyze_limit") {
        await supabase.from("meals").delete().eq("id", newMeal.id);
        if (uploaded.length) await supabase.storage.from("meal-photos").remove(uploaded);
        setMeals((prev) => prev.filter((m) => m.id !== newMeal.id));
        toast.error(t("meals.toast.analyzeLimit"));
        return;
      }

      const isFallback = fnError || fnData?.fallback || fnData?.error;

      if (isFallback) {
        // 🔴 仮の数字（500kcal）は書かない（2026-12-04。AI が止まっていた間、お客様の食事と1日の合計が全部 500kcal になった）。
        //    サーバーが失敗の印を付け、AI が使えるようになったら自動で分析し直す。画面は「分析できませんでした」＋もう一度分析
        console.warn("AI analysis failed:", fnError || fnData?.error);
        setSessionFailedIds((prev) => new Set(prev).add(newMeal.id));
        toast.error(t("meals.toast.analysisFailed"));
      } else {
        toast.success(t("meals.toast.analysisComplete"));
      }
      fetchMeals();
    } catch (err) {
      console.error(err);
      // 記録の行ができなかったときは、送った写真を片付ける（行が無い写真は誰にも見えない）
      if (!inserted && uploaded.length) await supabase.storage.from("meal-photos").remove(uploaded);
      toast.error(t("meals.toast.uploadFailed"));
    } finally {
      setUploading(false);
    }
  };

  /**
   * 分析に失敗した食事を、もう一度分析する（2026-12-04）。
   * 放っておいても、AI が使えるようになればサーバーが10分ごとに分析し直す。これは「今すぐ」用
   */
  const retryAnalysis = async (meal: Meal) => {
    if (retryingId) return;
    setRetryingId(meal.id);
    try {
      // 🔴 写真・文章は analyze-meal が食事の行から読む（ここでも送らない）
      const { data: fnData, error: fnError } = await supabase.functions.invoke("analyze-meal", {
        body: {
          mealId: meal.id,
          mealTypeHint: isMealTypeOption(meal.meal_type) ? meal.meal_type : undefined,
          askQuestions: true,
        },
      });
      if (fnError && (await readFunctionErrorCode(fnError)) === "analyze_limit") {
        toast.error(t("meals.toast.retryLimit"));
      } else if (fnError || fnData?.error) {
        toast.error(t("meals.toast.analysisFailed"));
      } else {
        setSessionFailedIds((prev) => {
          const next = new Set(prev);
          next.delete(meal.id);
          return next;
        });
        toast.success(t("meals.toast.analysisComplete"));
      }
    } catch (err) {
      console.error(err);
      toast.error(t("meals.toast.analysisFailed"));
    } finally {
      setRetryingId(null);
      fetchMeals();
    }
  };

  /** 分析の状態（この画面で呼び出しに失敗した食事も「失敗」に数える） */
  const analysisStateOf = (meal: Meal): MealAnalysisState => {
    const state = mealAnalysisState(meal);
    return state === "analyzing" && sessionFailedIds.has(meal.id) ? "failed" : state;
  };

  /** AI との会話で記録が直った */
  const handleMealUpdated = (mealId: string, update: MealChatUpdate) => {
    setMeals((prev) => prev.map((m) => (m.id === mealId
      ? {
        ...m,
        calories: update.calories,
        protein: update.protein,
        fat: update.fat,
        carbs: update.carbs,
        fiber: update.fiber,
        dishes: update.dishes,
        feedback: update.feedback ?? m.feedback,
      }
      : m)));
  };

  const handleChatChanged = (mealId: string, messages: { meal_id: string; role: string; content: string }[]) => {
    const summary = summarizeMealChats(messages).get(mealId);
    setChatSummaries((prev) => {
      const next = new Map(prev);
      if (summary) next.set(mealId, summary);
      return next;
    });
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      // 写真は全部（2026-12-02〜 最大10枚）。昔の行の公開 URL は Storage に無いので消さない
      const paths = mealPhotoPaths(deleteTarget).filter((p) => !p.startsWith("http://") && !p.startsWith("https://"));
      if (paths.length) {
        await supabase.storage.from("meal-photos").remove(paths);
      }
      const { error } = await supabase.from("meals").delete().eq("id", deleteTarget.id);
      if (error) throw error;
      setMeals((prev) => prev.filter((m) => m.id !== deleteTarget.id));
      toast.success(t("meals.toast.deleted"));
    } catch (err) {
      console.error(err);
      toast.error(t("meals.toast.deleteFailed"));
    } finally {
      setDeleting(false);
      setDeleteTarget(null);
    }
  };

  const openEditTime = (meal: Meal) => {
    const d = toJSTDate(meal.created_at);
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    setEditDate(`${year}-${month}-${day}`);
    setEditTime(`${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`);
    setEditTarget(meal);
  };

  const handleSaveTime = async () => {
    if (!editTarget || !editDate || !editTime) return;
    setSaving(true);
    try {
      // Treat user input as JST wall-clock time
      const newDateTime = new Date(`${editDate}T${editTime}:00+09:00`);
      const { error } = await supabase
        .from("meals")
        .update({ created_at: newDateTime.toISOString() })
        .eq("id", editTarget.id);
      if (error) throw error;
      toast.success(t("meals.toast.datetimeChanged"));
      fetchMeals();
    } catch (err) {
      console.error(err);
      toast.error(t("meals.toast.datetimeChangeFailed"));
    } finally {
      setSaving(false);
      setEditTarget(null);
    }
  };

  const formatDate = (dateStr: string) => {
    const d = toJSTDate(dateStr);
    return `${d.getMonth() + 1}月${d.getDate()}日 ${d.getHours().toString().padStart(2, "0")}:${d.getMinutes().toString().padStart(2, "0")}`;
  };

  const getDateKey = (dateStr: string) => {
    const d = toJSTDate(dateStr);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };

  const formatDateLabel = (key: string) => {
    const [, m, d] = key.split("-");
    const today = getDateKey(new Date().toISOString());
    const yesterday = getDateKey(new Date(Date.now() - 86400000).toISOString());
    const label = t("meals.dateLabel", { m: parseInt(m), d: parseInt(d) });
    if (key === today) return t("meals.today", { label });
    if (key === yesterday) return t("meals.yesterday", { label });
    return label;
  };

  const groupedMeals = useMemo(() => {
    const groups: { dateKey: string; meals: Meal[]; totals: { calories: number; protein: number; fat: number; carbs: number }; pfc: { pPct: number; fPct: number; cPct: number } }[] = [];
    const map = new Map<string, Meal[]>();
    for (const meal of meals) {
      const key = getDateKey(meal.created_at);
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(meal);
    }
    const sortedKeys = [...map.keys()].sort((a, b) => b.localeCompare(a));
    for (const dateKey of sortedKeys) {
      const dayMeals = map.get(dateKey)!;
      const totals = { calories: 0, protein: 0, fat: 0, carbs: 0 };
      for (const m of dayMeals) {
        // 分析済みの本物の数字だけ（分析中・分析に失敗した食事・古いアプリが書いた仮の数字は入れない）
        if (countsTowardMealTotals(m)) {
          totals.calories += m.calories ?? 0;
          totals.protein += m.protein ?? 0;
          totals.fat += m.fat ?? 0;
          totals.carbs += m.carbs ?? 0;
        }
      }
      const pKcal = totals.protein * 4;
      const fKcal = totals.fat * 9;
      const cKcal = totals.carbs * 4;
      const totalKcal = pKcal + fKcal + cKcal;
      const pfc = totalKcal > 0
        ? { pPct: Math.round((pKcal / totalKcal) * 100), fPct: Math.round((fKcal / totalKcal) * 100), cPct: Math.round((cKcal / totalKcal) * 100) }
        : { pPct: 0, fPct: 0, cPct: 0 };
      groups.push({ dateKey, meals: dayMeals, totals, pfc });
    }
    return groups;
  }, [meals]);

  return (
    <div className="px-4 py-4 space-y-5 slide-up">
      <div className="space-y-3">
        <div>
          <h1 className="text-lg font-bold flex items-center gap-2">
            <Utensils className="w-5 h-5 text-accent" />
            {t("meals.title")}
          </h1>
          <p className="text-sm text-muted-foreground mt-1">{t("meals.subtitle")}</p>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <Button
            variant="accent"
            size="sm"
            onClick={() => fileInputRef.current?.click()}
            disabled={uploading}
          >
            {uploading ? <DumbbellLoader className="w-4 h-4" /> : <ImagePlus className="w-4 h-4" />}
            {uploading ? t("meals.analyzing") : t("meals.recordPhoto")}
          </Button>
          <Button variant="outline" size="sm" onClick={openTextComposer} disabled={uploading}>
            <NotebookPen className="w-4 h-4" />
            {t("meals.recordText")}
          </Button>
        </div>
      </div>

      {/* 何枚でも選べる（コース料理など。最大10枚で、全部で1回の食事として分析する） */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        data-testid="meal-photo-input"
        onChange={handleFileSelect}
      />

      {loading ? (
        <div className="flex justify-center py-12">
          <DumbbellLoader className="w-6 h-6 text-muted-foreground" />
        </div>
      ) : meals.length === 0 ? (
        <Card>
          <CardContent className="py-12 text-center">
            <ImagePlus className="w-12 h-12 mx-auto mb-3 text-muted-foreground/30" />
            <p className="text-sm text-muted-foreground">{t("meals.empty")}</p>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-6">
          {groupedMeals.map(({ dateKey, meals: dayMeals, totals, pfc }) => (
            <div key={dateKey} className="space-y-3">
              <div className="text-sm font-bold text-foreground flex items-center gap-1.5"><CalendarDays className="w-4 h-4" />{formatDateLabel(dateKey)}</div>
              <Card className="border-accent/30 bg-accent/5">
                <CardContent className="p-4 space-y-3">
                  <div className="flex items-end gap-4">
                    <div className="flex-1">
                      <p className="text-xs text-muted-foreground mb-1">{t("meals.totalCalories")}</p>
                      <div className="flex items-baseline gap-1">
                        <Flame className="w-5 h-5 text-destructive shrink-0" />
                        <span className="text-3xl font-extrabold text-foreground">{totals.calories.toLocaleString()}</span>
                        <span className="text-sm text-muted-foreground">kcal</span>
                      </div>
                    </div>
                    <div className="flex gap-4 text-center">
                      <div>
                        <p className="text-[10px] text-muted-foreground">P</p>
                        <p className="text-sm font-bold text-accent">{totals.protein.toFixed(1)}<span className="text-[10px] text-muted-foreground ml-0.5">g</span></p>
                        <p className="text-[10px] font-semibold text-accent">{pfc.pPct}%</p>
                        <p className="text-[9px] text-muted-foreground">{t("meals.pfcGoal", { pct: PFC_GOALS.p })}</p>
                      </div>
                      <div>
                        <p className="text-[10px] text-muted-foreground">F</p>
                        <p className="text-sm font-bold text-warning">{totals.fat.toFixed(1)}<span className="text-[10px] text-muted-foreground ml-0.5">g</span></p>
                        <p className="text-[10px] font-semibold text-warning">{pfc.fPct}%</p>
                        <p className="text-[9px] text-muted-foreground">{t("meals.pfcGoal", { pct: PFC_GOALS.f })}</p>
                      </div>
                      <div>
                        <p className="text-[10px] text-muted-foreground">C</p>
                        <p className="text-sm font-bold text-info">{totals.carbs.toFixed(1)}<span className="text-[10px] text-muted-foreground ml-0.5">g</span></p>
                        <p className="text-[10px] font-semibold text-info">{pfc.cPct}%</p>
                        <p className="text-[9px] text-muted-foreground">{t("meals.pfcGoal", { pct: PFC_GOALS.c })}</p>
                      </div>
                    </div>
                  </div>
                  {(pfc.pPct + pfc.fPct + pfc.cPct) > 0 && (
                    <div className="space-y-1">
                      <div className="relative">
                        <div className="flex h-2.5 rounded-full overflow-hidden">
                          <div className="bg-accent transition-all" style={{ width: `${pfc.pPct}%` }} />
                          <div className="bg-warning transition-all" style={{ width: `${pfc.fPct}%` }} />
                          <div className="bg-info transition-all" style={{ width: `${pfc.cPct}%` }} />
                        </div>
                        <div className="absolute top-0 h-full w-0.5 bg-foreground/60 rounded" style={{ left: `${PFC_GOALS.p}%` }} title="P目標" />
                        <div className="absolute top-0 h-full w-0.5 bg-foreground/60 rounded" style={{ left: `${PFC_GOALS.p + PFC_GOALS.f}%` }} title="F目標" />
                      </div>
                      <div className="flex justify-between text-[9px] text-muted-foreground">
                        <span>{t("meals.actualBalance")}</span>
                        <span>{t("meals.goalLine")}</span>
                      </div>
                    </div>
                  )}
                </CardContent>
              </Card>

              {dayMeals.map((meal) => (
                <Card key={meal.id} className="overflow-hidden card-hover">
                  <CardContent className="p-0">
                    <div className={mealPhotoPaths(meal).length ? "relative" : "relative bg-accent/5 px-4 pt-12 pb-4"}>
                      {mealPhotoPaths(meal).length ? (
                        <MealPhotoStrip
                          urls={meal.resolved_image_urls?.length ? meal.resolved_image_urls : [meal.resolved_image_url || meal.image_url]}
                          heightClass="h-48"
                          alt={(n, count) => (count > 1 ? t("meals.mealPhotoNumberAlt", { n, count }) : t("meals.mealPhotoAlt"))}
                        />
                      ) : (
                        <p className="text-sm text-foreground leading-relaxed whitespace-pre-wrap break-words flex gap-2" data-testid="meal-text-entry">
                          <NotebookPen className="w-4 h-4 text-accent shrink-0 mt-0.5" aria-label={t("meals.textOnlyLabel")} />
                          <span>{meal.description}</span>
                        </p>
                      )}
                      <div className="absolute top-2 left-2 bg-foreground/70 text-primary-foreground px-2.5 py-1 rounded-lg text-xs font-bold backdrop-blur-sm flex items-center gap-1">
                        <MealTypeIcon type={meal.meal_type} className="w-3 h-3" />{meal.meal_type}
                      </div>
                      <button
                        onClick={() => openEditTime(meal)}
                        className="absolute top-2 right-12 bg-foreground/70 text-primary-foreground px-2.5 py-1 rounded-lg text-xs backdrop-blur-sm flex items-center gap-1 hover:bg-foreground/90 transition-colors"
                      >
                        {formatDate(meal.created_at)}
                        <Pencil className="w-3 h-3" />
                      </button>
                      <button
                        onClick={() => setDeleteTarget(meal)}
                        aria-label={t("common.delete")}
                        className="absolute top-2 right-2 bg-destructive/80 text-destructive-foreground p-1.5 rounded-lg backdrop-blur-sm hover:bg-destructive transition-colors"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    {mealPhotoPaths(meal).length > 0 && meal.description && (
                      <p className="px-4 pt-3 text-xs text-muted-foreground leading-relaxed whitespace-pre-wrap break-words flex gap-1.5">
                        <NotebookPen className="w-3.5 h-3.5 shrink-0 mt-0.5" aria-label={t("meals.memoLabel")} />
                        <span>{meal.description}</span>
                      </p>
                    )}

                    {analysisStateOf(meal) === "ok" ? (
                      <div className="p-4 space-y-3">
                        <div className="grid grid-cols-5 gap-2">
                          <NutrientBadge icon={Flame} label={t("meals.nutrient.calories")} value={`${meal.calories ?? 0}`} unit="kcal" color="text-destructive" />
                          <NutrientBadge icon={Beef} label={t("meals.nutrient.protein")} value={`${meal.protein ?? 0}`} unit="g" color="text-accent" />
                          <NutrientBadge icon={Droplets} label={t("meals.nutrient.fat")} value={`${meal.fat ?? 0}`} unit="g" color="text-warning" />
                          <NutrientBadge icon={Wheat} label={t("meals.nutrient.carbs")} value={`${meal.carbs ?? 0}`} unit="g" color="text-info" />
                          <NutrientBadge icon={Leaf} label={t("meals.nutrient.fiber")} value={`${meal.fiber ?? 0}`} unit="g" color="text-success" />
                        </div>

                        {/* Dishes breakdown accordion */}
                        {meal.dishes && Array.isArray(meal.dishes) && meal.dishes.length > 0 && (
                          <DishesBreakdown dishes={meal.dishes} />
                        )}

                        {meal.feedback && (
                          <div className="bg-accent/10 rounded-xl p-3">
                            <p className="text-xs font-bold text-accent mb-1 flex items-center gap-1"><Bot className="w-3.5 h-3.5" />{t("meals.aiAdvice")}</p>
                            <p className="text-sm text-foreground leading-relaxed">{meal.feedback}</p>
                          </div>
                        )}

                        <MealChatEntry
                          summary={chatSummaries.get(meal.id)}
                          onOpen={() => {
                            setChatMeal({ id: meal.id, label: `${meal.meal_type}・${formatDate(meal.created_at)}` });
                            setChatOpen(true);
                          }}
                        />
                      </div>
                    ) : analysisStateOf(meal) === "failed" ? (
                      <div className="p-4 space-y-2" data-testid="meal-analysis-failed">
                        <p className="text-sm font-bold text-foreground flex items-center gap-1.5">
                          <AlertCircle className="w-4 h-4 text-warning shrink-0" />
                          {t("meals.analysisFailed.title")}
                        </p>
                        <p className="text-xs text-muted-foreground leading-relaxed">
                          {mealServerWillRetry(meal) ? t("meals.analysisFailed.description") : t("meals.analysisFailed.descriptionManual")}
                        </p>
                        <Button
                          size="sm"
                          variant="outline"
                          className="gap-1.5"
                          disabled={retryingId !== null}
                          onClick={() => retryAnalysis(meal)}
                        >
                          {retryingId === meal.id ? <DumbbellLoader className="w-4 h-4" /> : <RefreshCw className="w-4 h-4" />}
                          {retryingId === meal.id ? t("meals.analysisFailed.retrying") : t("meals.analysisFailed.retry")}
                        </Button>
                      </div>
                    ) : (
                      <div className="p-4 flex items-center gap-2 text-muted-foreground">
                        <DumbbellLoader className="w-4 h-4" />
                        <span className="text-sm">{t("meals.aiAnalyzing")}</span>
                      </div>
                    )}
                  </CardContent>
                </Card>
              ))}
            </div>
          ))}
        </div>
      )}

      <MealComposerDialog
        open={composerOpen}
        initialFiles={composerFiles}
        initialMealType={composerMealType}
        busy={uploading}
        onCancel={closeComposer}
        onSubmit={handleComposerSubmit}
      />

      <MealChatSheet
        key={chatMeal?.id ?? "none"}
        meal={chatMeal}
        open={chatOpen}
        onClose={() => setChatOpen(false)}
        onMealUpdated={handleMealUpdated}
        onMessagesChanged={handleChatChanged}
      />

      {/* Delete Confirmation Dialog */}
      <AlertDialog open={!!deleteTarget} onOpenChange={(open) => !open && setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("meals.deleteDialog.title")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("meals.deleteDialog.description")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={handleDelete} disabled={deleting} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">
              {deleting ? <DumbbellLoader className="w-4 h-4 mr-1" /> : null}
              {t("meals.deleteDialog.confirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Edit DateTime Dialog */}
      <Dialog open={!!editTarget} onOpenChange={(open) => !open && setEditTarget(null)}>
        <DialogContent className="max-w-[340px] rounded-xl">
          <DialogHeader>
            <DialogTitle>{t("meals.editDateDialog.title")}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-2">
              <Label>{t("meals.editDateDialog.date")}</Label>
              <Input type="date" value={editDate} onChange={(e) => setEditDate(e.target.value)} />
            </div>
            <div className="space-y-2">
              <Label>{t("meals.editDateDialog.time")}</Label>
              <Input type="time" value={editTime} onChange={(e) => setEditTime(e.target.value)} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditTarget(null)} disabled={saving}>{t("common.cancel")}</Button>
            <Button onClick={handleSaveTime} disabled={saving}>
              {saving ? <DumbbellLoader className="w-4 h-4 mr-1" /> : null}
              {t("common.save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};

const DishesBreakdown = ({ dishes }: { dishes: DishDetail[] }) => {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger className="flex items-center gap-1 text-xs text-accent font-medium hover:text-accent/80 transition-colors w-full">
        <ChevronDown className={`w-3.5 h-3.5 transition-transform ${open ? "rotate-180" : ""}`} />
        {t("meals.dishesBreakdown", { count: dishes.length })}
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="mt-2 space-y-1.5">
          {dishes.map((dish, i) => (
            <div key={i} className="flex items-center justify-between bg-muted/50 rounded-lg px-3 py-2 text-xs">
              <div className="flex-1 min-w-0">
                <p className="font-medium text-foreground truncate">{dish.name}</p>
                <p className="text-muted-foreground">{dish.weight_g}g</p>
              </div>
              <div className="flex gap-3 text-right shrink-0 ml-2">
                <span className="text-destructive font-semibold">{dish.calories}<span className="text-muted-foreground font-normal">kcal</span></span>
                <span className="text-accent">P{dish.protein}</span>
                <span className="text-warning">F{dish.fat}</span>
                <span className="text-info">C{dish.carbs}</span>
              </div>
            </div>
          ))}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
};

const NutrientBadge = ({
  icon: Icon,
  label,
  value,
  unit,
  color,
}: {
  icon: React.ElementType;
  label: string;
  value: string;
  unit: string;
  color: string;
}) => (
  <div className="text-center">
    <Icon className={`w-4 h-4 mx-auto mb-1 ${color}`} />
    <p className="text-xs text-muted-foreground leading-none mb-0.5">{label}</p>
    <p className="text-sm font-bold">{value}</p>
    <p className="text-[10px] text-muted-foreground">{unit}</p>
  </div>
);

export default CustomerMeals;
