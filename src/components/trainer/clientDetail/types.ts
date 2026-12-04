// TrainerClientDetail とその子コンポーネントで共有するデータモデル型。
export interface SetEntry {
  weight: string;
  reps: string;
}

export interface ExerciseEntry {
  exerciseId: string;
  name: string;
  sets: SetEntry[];
}

export interface ExerciseMaster {
  id: string;
  name: string;
  category: string;
}

export interface WorkoutRecord {
  id: string;
  workout_date: string;
  exercise_id: string;
  weight: number | null;
  reps: number | null;
  sets: { set: number; weight: number; reps: number }[] | null;
  exercise_name?: string;
  notes?: string | null;
}

export interface MealRecord {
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
  /** サーバーが付ける「分析に失敗した」印（2026-12-04〜。AI が使えるようになると自動で分析し直す） */
  analysis_failed_at?: string | null;
  analysis_error?: string | null;
  analysis_retries?: number | null;
}
