/**
 * 計測データ（user_measurements）の入力の読み取りと、保存する列の組み立て（2026-12-14）。
 *
 * 他のジムの要望で「筋肉量（kg）」「基礎代謝（kcal）」を足した（PFC を出す・筋肉を増やしたいお客様のため）。
 * DB の CHECK（user_measurements_muscle_mass_range / _basal_metabolism_range）と範囲をそろえてある。
 * 範囲の外を送ると DB に断られて「保存できませんでした」としか出ないので、ここで先に理由を出す。
 */

/** 保存する値。undefined / null は「入力なし」＝その列は変えない */
export interface MeasurementValues {
  weight?: number | null;
  bodyFat?: number | null;
  muscleMass?: number | null;
  basalMetabolism?: number | null;
}

/** 画面の入力欄の文字列（空文字＝入力なし） */
export interface MeasurementInputText {
  weight: string;
  bodyFat: string;
  muscleMass: string;
  basalMetabolism: string;
}

/** DB の CHECK と同じ範囲（端は含まない） */
export const MUSCLE_MASS_MAX_KG = 200;
export const BASAL_METABOLISM_MAX_KCAL = 10000;

const readNumber = (raw: string): number | null | "invalid" => {
  const s = raw.trim();
  if (s === "") return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : "invalid";
};

export type ParsedMeasurementInput =
  | { ok: true; values: MeasurementValues }
  | { ok: false; errorKey: string };

/**
 * 入力欄の文字列を保存する値にする。
 * - 空欄は null（入力なし）
 * - 基礎代謝は整数の列なので四捨五入する（小数を送ると DB の型で断られる）
 * - 1つも入力が無ければ失敗（保存ボタンは押せないようにしてあるが、念のため）
 */
export const parseMeasurementInput = (input: MeasurementInputText): ParsedMeasurementInput => {
  const weight = readNumber(input.weight);
  const bodyFat = readNumber(input.bodyFat);
  const muscleMass = readNumber(input.muscleMass);
  const bmrRaw = readNumber(input.basalMetabolism);

  if (weight === "invalid" || bodyFat === "invalid") return { ok: false, errorKey: "hooks.enterWeightOrFat" };
  if (muscleMass === "invalid" || (muscleMass != null && (muscleMass <= 0 || muscleMass >= MUSCLE_MASS_MAX_KG))) {
    return { ok: false, errorKey: "clientDetail.muscleMassInvalid" };
  }
  const basalMetabolism = bmrRaw === "invalid" || bmrRaw == null ? bmrRaw : Math.round(bmrRaw);
  if (basalMetabolism === "invalid" || (basalMetabolism != null && (basalMetabolism <= 0 || basalMetabolism >= BASAL_METABOLISM_MAX_KCAL))) {
    return { ok: false, errorKey: "clientDetail.basalMetabolismInvalid" };
  }
  if (weight == null && bodyFat == null && muscleMass == null && basalMetabolism == null) {
    return { ok: false, errorKey: "hooks.enterWeightOrFat" };
  }
  return { ok: true, values: { weight, bodyFat, muscleMass, basalMetabolism } };
};

/**
 * 保存する列。**入力があった値だけ**を入れる（2026-12-14 から）。
 *
 * 🔴 空欄の列を null で送らない。同じ日の行が既にあると UPDATE になるので、null を送ると
 *    「体重だけ入れ直したら、その日の体脂肪率が消えた」になる（それまではそうなっていた）。
 *    筋肉量・基礎代謝を足して入力欄が4つになったので、別々に入れる日が増える。
 *    値を消したいときは、その日の記録を消して入れ直す。
 */
export const measurementColumns = (v: MeasurementValues) => {
  const cols: { weight?: number; body_fat?: number; muscle_mass?: number; basal_metabolism?: number } = {};
  if (v.weight != null) cols.weight = v.weight;
  if (v.bodyFat != null) cols.body_fat = v.bodyFat;
  if (v.muscleMass != null) cols.muscle_mass = v.muscleMass;
  if (v.basalMetabolism != null) cols.basal_metabolism = v.basalMetabolism;
  return cols;
};
