/**
 * カルテの「会員情報」の入力の読み取り（2026-12-14）。
 *
 * ふりがな・電話番号（2026-08-08）に、他のジムの要望で
 * 身長・生年月日（年齢は生年月日から出す）・住所・メールアドレスを足した。
 * どれも profiles の列で、DB の CHECK（profiles_height_cm_range / _birth_date_range /
 * _address_len / _contact_email_len / _phone_len / _name_kana_len）と上限をそろえてある。
 * 範囲の外を送ると DB に断られて「保存できませんでした」としか出ないので、ここで先に理由を出す。
 *
 * メールアドレスは**連絡用に店が書く欄**（contact_email）。ログインのメールアドレスとは別物で、
 * こちらを変えてもログインには何も起きない。
 */

export const PHONE_MAX = 30;
export const KANA_MAX = 100;
export const ADDRESS_MAX = 200;
export const EMAIL_MAX = 254;
export const HEIGHT_MIN_CM = 50;
export const HEIGHT_MAX_CM = 250;
export const BIRTH_DATE_MIN = "1900-01-01";

/** ゆるい形の確認（@ の前後に文字があり、ドメインに . がある）。厳密な判定はしない */
export const isValidEmail = (s: string): boolean =>
  s.length <= EMAIL_MAX && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);

/** yyyy-MM-dd で、実在する日付か（2/30 などを断る） */
export const isIsoDate = (s: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
};

/**
 * 満年齢。today は JST の yyyy-MM-dd（getJSTToday()）。
 * 誕生日の当日に1つ上がる。2/29 生まれは、平年は 3/1 に上がる。未来の生年月日は null。
 */
export const ageOn = (birthDate: string | null | undefined, today: string): number | null => {
  if (!birthDate || !isIsoDate(birthDate) || !isIsoDate(today) || birthDate > today) return null;
  const years = Number(today.slice(0, 4)) - Number(birthDate.slice(0, 4));
  return today.slice(5) < birthDate.slice(5) ? years - 1 : years;
};

export interface MemberProfileText {
  kana: string;
  phone: string;
  email: string;
  address: string;
  birthDate: string;
  height: string;
}

/** profiles に保存する値（空欄は null＝消す。この欄は画面に今の値が入っているので、空にしたら消す意味になる） */
export interface MemberProfileValues {
  phone: string | null;
  name_kana: string | null;
  contact_email: string | null;
  address: string | null;
  birth_date: string | null;
  height_cm: number | null;
}

export type ParsedMemberProfile =
  | { ok: true; values: MemberProfileValues }
  | { ok: false; errorKey: string };

export const parseMemberProfile = (input: MemberProfileText, today: string): ParsedMemberProfile => {
  const phone = input.phone.trim();
  const kana = input.kana.trim();
  const email = input.email.trim();
  const address = input.address.trim();
  const birthDate = input.birthDate.trim();
  const heightText = input.height.trim();

  if (phone.length > PHONE_MAX) return { ok: false, errorKey: "member.phoneTooLong" };
  if (kana.length > KANA_MAX) return { ok: false, errorKey: "member.kanaTooLong" };
  if (email && !isValidEmail(email)) return { ok: false, errorKey: "member.emailInvalid" };
  if (address.length > ADDRESS_MAX) return { ok: false, errorKey: "member.addressTooLong" };
  if (birthDate && (!isIsoDate(birthDate) || birthDate < BIRTH_DATE_MIN || birthDate > today)) {
    return { ok: false, errorKey: "member.birthDateInvalid" };
  }
  let height: number | null = null;
  if (heightText) {
    const h = Number(heightText);
    if (!Number.isFinite(h) || h < HEIGHT_MIN_CM || h > HEIGHT_MAX_CM) return { ok: false, errorKey: "member.heightInvalid" };
    height = h;
  }
  return {
    ok: true,
    values: {
      phone: phone || null,
      name_kana: kana || null,
      contact_email: email || null,
      address: address || null,
      birth_date: birthDate || null,
      height_cm: height,
    },
  };
};
