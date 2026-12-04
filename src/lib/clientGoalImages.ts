import { supabase } from "@/integrations/supabase/client";
import { resizeImageToJpeg } from "@/lib/imageResize";

/**
 * カルテの「目標・トレーニング目的」の画像（2026-12-04）。
 * 宗本さん「お客様のカルテの部分の目標、トレーニング目的の欄を画像添付できるようにして」。
 *
 * ## 置き場所
 * 非公開バケット `client-goal-images`。パスは `<tenant_id>/<お客様の user_id>/<uuid>.jpg`。
 * 読める・上げる・消せるのは「そのジムのスタッフ（オーナー・インストラクター）」で、そのお客様がそのジムに在籍しているときだけ
 * （ストレージの RLS で縛っている。`supabase/migrations/20261204020000_client_goal_images.sql`）。
 * お客様本人には見せない（目標はお客様の画面に出していない）。
 *
 * 行は `profiles.training_goal_images`（6枚まで・そのお客様のフォルダの決まった形だけ。DB の制約でも縛ってある）。
 *
 * ## ここの検査は「親切」であって「防御」ではない
 * 枚数・形・大きさは DB とバケットでも縛ってある。ここで止めるのは、上げてから断られる体験を避けるため。
 */

export const CLIENT_GOAL_IMAGE_BUCKET = "client-goal-images";

/** DB の profiles_training_goal_images_shape（_training_goal_image_paths_ok）と同じ上限。片方だけ変えないこと。 */
export const MAX_CLIENT_GOAL_IMAGES = 6;

/** 長い辺をこの幅に縮めた JPEG で上げる（シートの文字が読める大きさ。バケットの上限 5MB に十分収まる） */
const MAX_WIDTH = 1600;
const JPEG_QUALITY = 0.85;

/** input[type=file] の accept。iPhone の HEIC も JPEG にして渡ってくる。何が来ても JPEG に描き直してから上げる */
export const CLIENT_GOAL_IMAGE_ACCEPT = "image/*";

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

/** DB の _training_goal_image_paths_ok と同じ形か（`<tenant_id>/<そのお客様>/<uuid>.jpg|png|webp`） */
export function isClientGoalImagePath(path: unknown, clientId: string): path is string {
  if (typeof path !== "string" || !clientId) return false;
  return new RegExp(`^${UUID}/${clientId}/${UUID}\\.(jpg|png|webp)$`).test(path);
}

/** 行の値（training_goal_images）から、表示してよいパスだけを取り出す（形の違うもの・重複は捨て、6枚まで） */
export function cleanClientGoalImagePaths(value: unknown, clientId: string): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const v of value) {
    if (!isClientGoalImagePath(v, clientId) || out.includes(v)) continue;
    out.push(v);
    if (out.length >= MAX_CLIENT_GOAL_IMAGES) break;
  }
  return out;
}

/** 新しい画像のパス（そのジム・そのお客様のフォルダ・推測できない名前） */
export function newClientGoalImagePath(tenantId: string, clientId: string): string {
  return `${tenantId}/${clientId}/${crypto.randomUUID()}.jpg`;
}

/** 選んだ画像を上限までに切る。溢れた枚数も返す（お知らせ用） */
export function capClientGoalImages<T>(currentCount: number, added: T[]): { accepted: T[]; dropped: number } {
  const room = Math.max(0, MAX_CLIENT_GOAL_IMAGES - currentCount);
  return { accepted: added.slice(0, room), dropped: Math.max(0, added.length - room) };
}

/** 画像を縮めて JPEG にし、そのお客様のフォルダへ上げる。上げたパスを返す。読めない画像（壊れている・対応していない形式）は投げる */
export async function uploadClientGoalImage(file: File, tenantId: string, clientId: string): Promise<string> {
  if (!file.type.startsWith("image/")) throw new Error("unsupported");
  const blob = await resizeImageToJpeg(file, MAX_WIDTH, JPEG_QUALITY);
  const path = newClientGoalImagePath(tenantId, clientId);
  const { error } = await supabase.storage
    .from(CLIENT_GOAL_IMAGE_BUCKET)
    .upload(path, blob, { contentType: "image/jpeg", upsert: false });
  if (error) throw error;
  return path;
}

/** 使わなくなった画像を片付ける。失敗は無視してよい（参照する行が無ければ、カルテには出ない） */
export async function removeClientGoalImages(paths: string[]): Promise<void> {
  const list = [...new Set(paths.filter(Boolean))];
  if (list.length === 0) return;
  try {
    await supabase.storage.from(CLIENT_GOAL_IMAGE_BUCKET).remove(list);
  } catch {
    // 消せなくても実害は無い
  }
}

/** 署名つき URL の有効期間（カルテを開いたまま置いておいても切れないくらい） */
export const CLIENT_GOAL_IMAGE_URL_TTL_SECONDS = 60 * 60;

/**
 * パスの配列から署名つき URL をまとめて作る（1枚ずつ呼ばない）。取れなかったものは入らない。
 * 🔴 1枚ずつの createSignedUrl(path) にしない。パスが URL の一部になり、`..` を含むパスで別の API に届く
 *    （2026-12-02 の食事の写真のレビューで見つけた穴。createSignedUrls はパスを本文で送る）
 */
export async function signClientGoalImageUrls(paths: string[]): Promise<Map<string, string>> {
  const unique = [...new Set(paths.filter(Boolean))];
  if (unique.length === 0) return new Map();
  const { data } = await supabase.storage
    .from(CLIENT_GOAL_IMAGE_BUCKET)
    .createSignedUrls(unique, CLIENT_GOAL_IMAGE_URL_TTL_SECONDS);
  const map = new Map<string, string>();
  (data ?? []).forEach((row, i) => {
    if (row?.signedUrl) map.set(unique[i], row.signedUrl);
  });
  return map;
}
