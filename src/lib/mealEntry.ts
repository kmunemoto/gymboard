/**
 * 食事の記録の入れ方（2026-12-02）: 写真を何枚かまとめて・文章だけでも。
 *
 * 宗本さん「コース料理とか食べた時に1個ずつ送ってるとあれやっていう意見があって、複数の画像を同時に送って、
 * すべての画像を一度に判断できるような機能」「写真を撮り忘れた時用に、文章でも食事の内容を送れるように」。
 *
 * 行の形（supabase/migrations/20261202010000_meal_photos_text_chat.sql）:
 *   - image_urls: 写真のパスの一覧（最大10枚）。1回の食事として、まとめて分析する
 *   - image_url:  🔴 1枚目（古いアプリは image_url しか読まない）。文章だけの記録は ''（NULL にしない。古いアプリが落ちる）
 *   - description: お客様が書いた食事の内容（文章だけの記録・写真への補足）
 *   今までの行（1枚）は image_urls が NULL。読む側は mealPhotoPaths で「image_urls が無ければ image_url」。
 */

/** 1回の食事に付けられる写真の上限（DB の meals_image_urls_max・Edge Function の MAX_MEAL_PHOTOS と同じ） */
export const MAX_MEAL_PHOTOS = 10;
/** お客様が書く食事の内容の上限（DB の meals_description_len・Edge Function の MAX_MEAL_DESCRIPTION と同じ） */
export const MAX_MEAL_DESCRIPTION = 1000;

export const MEAL_TYPE_OPTIONS = ["朝食", "昼食", "夕食", "間食"] as const;
export type MealTypeOption = (typeof MEAL_TYPE_OPTIONS)[number];

/** 記録した時刻（日本時間の時）から、食事の種類の初期値を決める */
export const autoMealType = (hour: number): MealTypeOption => {
  if (hour >= 5 && hour < 10) return "朝食";
  if (hour >= 10 && hour < 15) return "昼食";
  if (hour >= 15 && hour < 21) return "夕食";
  return "間食";
};

export interface MealPhotoFields {
  image_url: string | null;
  image_urls?: string[] | null;
}

/** 食事の写真のパスの一覧（新しい行は image_urls、今までの行は image_url の1枚、文章だけの記録は空） */
export const mealPhotoPaths = (meal: MealPhotoFields): string[] => {
  const list = (meal.image_urls ?? []).filter((p): p is string => typeof p === "string" && p !== "");
  if (list.length > 0) return list.slice(0, MAX_MEAL_PHOTOS);
  return meal.image_url ? [meal.image_url] : [];
};

/** 写真の無い（文章だけの）記録か */
export const isTextOnlyMeal = (meal: MealPhotoFields): boolean => mealPhotoPaths(meal).length === 0;

const EXT_BY_TYPE: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
};

/**
 * 写真の置き場所（meal-photos の中）。`<user_id>/<時刻>-<番号>-<名前>.<拡張子>`。
 * 🔴 Edge Function の isSafeOwnStoragePath を通る形にする（英数字と _ - だけ。日本語・空白・% # ? は _ に）。
 *    以前は元のファイル名をそのまま使っていたので、名前に % や # がある写真は分析で「Invalid image path」になっていた。
 */
export const mealPhotoStoragePath = (
  userId: string,
  stamp: number,
  index: number,
  file: { name: string; type: string },
): string => {
  const base = file.name.replace(/\.[^.]*$/, "").replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 40) || "photo";
  const ext = EXT_BY_TYPE[file.type] ?? "jpg";
  return `${userId}/${stamp}-${index}-${base}.${ext}`;
};

export interface MealInsertRow {
  user_id: string;
  image_url: string;
  image_urls: string[] | null;
  description: string | null;
  /**
   * お客様が選んだ食事の種類（2026-12-04〜）。分析の前・分析に失敗したときも「昼食」などと出し、
   * サーバーが分析し直すときの手がかりにする（選んでいなければ入れない＝DB の既定の「食事」）
   */
  meal_type?: MealTypeOption;
}

/** お客様が選べる食事の種類か */
export const isMealTypeOption = (v: unknown): v is MealTypeOption =>
  typeof v === "string" && (MEAL_TYPE_OPTIONS as readonly string[]).includes(v);

/** 新しい食事の行（写真は1枚目を image_url にも入れる。文章だけなら image_url = ''） */
export const buildMealInsert = (args: {
  userId: string;
  paths: string[];
  description: string;
  mealType?: string;
}): MealInsertRow => {
  const paths = args.paths.slice(0, MAX_MEAL_PHOTOS);
  const text = args.description.trim().slice(0, MAX_MEAL_DESCRIPTION);
  const row: MealInsertRow = {
    user_id: args.userId,
    image_url: paths[0] ?? "",
    image_urls: paths.length > 0 ? paths : null,
    description: text ? text : null,
  };
  if (isMealTypeOption(args.mealType)) row.meal_type = args.mealType;
  return row;
};

/** 選んだ写真を上限までに切る。溢れた枚数も返す（お知らせ用） */
export const capMealPhotos = <T,>(current: T[], added: T[]): { files: T[]; dropped: number } => {
  const room = Math.max(0, MAX_MEAL_PHOTOS - current.length);
  return { files: [...current, ...added.slice(0, room)], dropped: Math.max(0, added.length - room) };
};
