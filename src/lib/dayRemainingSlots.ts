/**
 * お客様の予約カレンダーに出す「その日の残り枠」（2026-10-06）。
 *
 * 宗本さん（予約画面のスクリーンショット）:
 *
 * > お客様側の予約サイトで各日にちが残り何枠空いているかリアルタイムで表示される機能を追加して
 *
 * ## 🔴 「枠」は開始時刻の数ではない
 *
 * 予約の開始時刻は **15分刻み**で並ぶ（`staffBookingSlotMinutes`）。御所南
 * （10:00〜22:30・60分）なら 1日47通りある。これを数えると「残47」になり、
 * お客様にとって意味のない数字になる。
 *
 * 数えるのは **「その日、あと何回（何人）入れられるか」**。
 * 朝から順に、取れる最初の時刻に1回ぶん（1枠＋間）を置き、置いたものも
 * 「埋まっている」として次を探す——を繰り返した回数。
 * 同時に1人の店では、これが入れられる最大の回数になる（同じ長さの予定を
 * 早い順に詰めるのが最適、という性質）。同時に複数人の店でも、帯ごとの受入数まで
 * 同じ判定（`isFootprintBlocked`）で数えるので、画面の枠一覧とズレない。
 *
 * ## 何を「取れない」とするか（`isDayFull` と同じ）
 *
 *   効く     … 他の予約・店のブロック・同時受入数・指名した担当の重なり
 *              ／受付しない時間帯／予約の締切（当日の分）
 *   効かない … **その人の事情**（予約回数の制限・プランの残り回数）。
 *              日付の空きではないので数えない（`bookingDayFull.ts` と同じ理由）。
 *
 * 判定の式は持たない。呼ぶ側の `isSlotBlocked` と同じ材料を受け取って
 * `isFootprintBlocked` に渡すだけ。ここに式を写すと、カレンダーの数字と
 * 押した先の枠一覧が食い違う。
 */
import { isFootprintBlocked, type FootprintBlockedInput } from "@/lib/bookingOptionFit";
import { sessionFootprintMinutes } from "@/lib/bookingOptions";
import { minutesToTime } from "@/lib/businessHours";
import type { BookedSlot } from "@/lib/bookedSlots";
import type { DayUnselectableReason } from "@/lib/bookingCalendarDay";

/** これ以下なら「残りわずか」として色を変える（オレンジ）。 */
export const FEW_REMAINING_SLOTS = 2;

/**
 * 残りがこれだけなら「最後の1枠」としてさらに目立たせる（赤）。2026-10-11 宗本さん
 * （カレンダーのスクリーンショットで「残1は色変えた方がいいと思いますか？ 私の意図わかりますか？」
 * →「最後の1枠」と「残り2枠」が同じオレンジでは足りない、と答えて「お願い」）。
 * 誰かが1件入れた瞬間に「満」になる日なので、迷っているお客様に今取る理由が伝わるようにする。
 */
export const LAST_REMAINING_SLOT = 1;

export interface RemainingSlotsInput
  extends Omit<FootprintBlockedInput, "startMinutes" | "bookedSlots"> {
  /** その日に出る枠の開始時刻（分）。営業時間・担当のシフトを反映済みのもの（枠一覧と同じ）。 */
  starts: readonly number[];
  /** その日の占有（`bookedSlotsOnDate` の結果）。 */
  bookedSlots: ReadonlyArray<BookedSlot>;
  /** 重なり以外の理由で、その開始時刻を受けないか（受付しない時間帯・締切）。 */
  isClosedAt: (startMinutes: number) => boolean;
}

/** その日、あと何回入れられるか。 */
export const countRemainingSlots = (input: RemainingSlotsInput): number => {
  const { starts, isClosedAt, bookedSlots, ...rest } = input;
  const placed: BookedSlot[] = [];
  for (const m of starts) {
    if (isClosedAt(m)) continue;
    const taken = isFootprintBlocked({
      ...rest,
      bookedSlots: placed.length === 0 ? bookedSlots : [...bookedSlots, ...placed],
      startMinutes: m,
    });
    if (taken) continue;
    // 置いた1回ぶんも「埋まっている」として次を探す（間 buffer も含めた長さで塞ぐ）
    placed.push({
      date: rest.date,
      startTime: minutesToTime(m),
      endTime: minutesToTime(m + rest.footprintMinutes),
      isBlock: false,
      staffUserId: rest.staffUserId,
    });
  }
  return placed.length;
};

/** ジムの1枠の長さが無いときの値（`CustomerBooking` の `tenant?.slot_duration_minutes ?? 60` と同じ）。 */
const FALLBACK_SLOT_MINUTES = 60;

/**
 * 「残N」を数える1回ぶんの長さ（2026-12-07）。
 *
 * 宗本さん（12/25（金）に「残6」と出ているスクリーンショット）:
 *
 * > 私のジムの12/25のトレーニング、残り6枠って違くない？
 * > 予約と予約の間に15分空くの分かってる？
 *
 * 以前は**見ているお客様のプランの長さ**で数えていた。御所南の金曜（18:00〜23:00・間15分）は、
 * 60分なら 18:00・19:15・20:30・21:45 の4回。ところが30分のプラン（「月4回(30分)」）の
 * お客様には 30分＋間15分が7回入るので、1日の上限（6）で止まって「残6」と出ていた。
 * 同じ日でも見る人で数字が変わり、30分のお客様には実際（ほとんどが60分の予約）より空いて見える。
 *
 * そこで数えるのは**ジムの基本の長さ（`tenants.slot_duration_minutes`）＋間**にする。
 * 「その日にあと何回入るか」は日の性質なので、見る人のプランやオプション（予約変更中に
 * 引き継ぐ分）では変えない（宗本さん「はい」＝全員に「残4」）。
 *
 * - 「満」（押せない日）は今まで通り**その人の長さ**で決める（`isDayFull`）。取れるかどうかはその人の話
 * - そのため基本より短いプランのお客様には、「基本の長さは入らないが自分の長さなら入る」日がある。
 *   そこでは 0 になり数字は出ない（押せる。枠一覧にはその人の長さの枠が出る）
 * - 基本より長いプランのお客様は、自分の長さが入らない日は今まで通り「満」
 */
export const remainingCountLength = (
  tenantSlotMinutes: number | null | undefined,
  bufferMinutes: number,
): { slotMinutes: number; footprintMinutes: number } => {
  const slotMinutes = tenantSlotMinutes ?? FALLBACK_SLOT_MINUTES;
  return { slotMinutes, footprintMinutes: sessionFootprintMinutes(slotMinutes, 0, bufferMinutes) };
};

export type DayRemainingBadge =
  | { kind: "remaining"; count: number; few: boolean; last: boolean }
  | { kind: "full" }
  | null;

/**
 * カレンダーの日付の下に何を出すか。
 *
 * - 選べる日 … 「残N」（N が少なければ色を変える。残2 以下はオレンジ、残1 は赤）。0 なら何も出さない
 *   （当日で締切を過ぎた日など。押せるが取れない＝数字を出すと誤解させる）
 * - **満枠・1日の上限に達した日・受付を止めた日**は「満」。定休日・予約できる範囲の外などは何も出さない
 *
 * 受付を止めた日（ジムが手で受付終了にした日。トレーナー側の「受付停止中」）も「満」にする
 * （2026-10-07 宗本さん「受付停止中も満と表示するようにして、枠の上限と同意味」）。
 * お客様から見れば「その日はもう取れない」で同じ。定休日（曜日で決まった休み）は今まで通り出さない。
 */
export const dayRemainingBadge = (
  reason: DayUnselectableReason | null,
  /** 残りの回数。選べない日では数えないで済むよう、関数でも受ける */
  count: number | (() => number),
): DayRemainingBadge => {
  // 満枠の日・1日の上限人数に達した日・受付を止めた日は「満」（お客様にはどれも「もう取れない日」）
  if (reason === "full" || reason === "limitReached" || reason === "hardClosed") return { kind: "full" };
  if (reason !== null) return null;
  const n = typeof count === "function" ? count() : count;
  if (n <= 0) return null;
  return { kind: "remaining", count: n, few: n <= FEW_REMAINING_SLOTS, last: n <= LAST_REMAINING_SLOT };
};
