/**
 * 食事の写真を送る前に小さくする（2026-12-02）。
 *
 * 写真を最大10枚まとめて送れるようにしたので、スマホの写真（1枚 3〜5MB）をそのまま送ると、
 * 送るのも AI が読むのも遅くなる。長い辺を 2048px までにして JPEG にする（料理を見分けるには十分）。
 *
 * - もともと小さい JPEG（2048px 以下・1.5MB 以下）はそのまま送る（作り直して画質を落とさない）
 * - HEIC など JPEG/PNG/WebP/GIF 以外は、ここで JPEG にする（以前の convertToJpeg と同じ役目）
 * - 読み込めなかったときは、そのまま送れる形式なら元のまま送る（記録できないよりよい）
 */

export const MEAL_PHOTO_MAX_EDGE = 2048;
export const MEAL_PHOTO_QUALITY = 0.88;
const SMALL_JPEG_BYTES = 1.5 * 1024 * 1024;
const PASS_THROUGH_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"];

/** 縮める倍率（1 = そのまま） */
export const mealPhotoScale = (width: number, height: number, maxEdge = MEAL_PHOTO_MAX_EDGE): number => {
  const longest = Math.max(width, height);
  return longest > maxEdge ? maxEdge / longest : 1;
};

/** 読み込みを待つ上限。読めない形式で load も error も来ない端末があっても、記録が止まらないように */
const LOAD_TIMEOUT_MS = 15_000;

const loadImage = (file: File): Promise<HTMLImageElement> =>
  new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    const done = (ok: boolean) => {
      clearTimeout(timer);
      URL.revokeObjectURL(url);
      if (ok) resolve(img);
      else reject(new Error("Image load failed"));
    };
    const timer = setTimeout(() => done(false), LOAD_TIMEOUT_MS);
    img.onload = () => done(true);
    img.onerror = () => done(false);
    img.src = url;
  });

const toJpeg = async (file: File): Promise<File> => {
  const img = await loadImage(file);
  const width = img.naturalWidth || img.width;
  const height = img.naturalHeight || img.height;
  if (!width || !height) throw new Error("Image has no size");
  const scale = mealPhotoScale(width, height);
  if (scale === 1 && file.type === "image/jpeg" && file.size <= SMALL_JPEG_BYTES) return file;

  const canvas = document.createElement("canvas");
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas not supported");
  // 透過の PNG が黒くならないように白で塗ってから描く
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", MEAL_PHOTO_QUALITY));
  if (!blob) throw new Error("Conversion failed");
  return new File([blob], file.name.replace(/\.[^.]+$/, "") + ".jpg", { type: "image/jpeg" });
};

/** 送る前の写真（小さくした JPEG。だめなら送れる形式の元の写真） */
export async function prepareMealPhoto(file: File): Promise<File> {
  try {
    return await toJpeg(file);
  } catch (e) {
    if (PASS_THROUGH_TYPES.includes(file.type)) return file;
    throw e;
  }
}
