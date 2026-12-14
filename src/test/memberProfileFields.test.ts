/**
 * カルテの会員情報（身長・生年月日・住所・メールアドレス）の読み取り（2026-12-14・他のジムの要望）。
 * src/lib/memberProfileFields.ts。DB の CHECK（drizzle/migrations/0002_…）と上限がそろっていることも見る。
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import {
  ADDRESS_MAX, BIRTH_DATE_MIN, EMAIL_MAX, HEIGHT_MAX_CM, HEIGHT_MIN_CM,
  ageOn, isIsoDate, isValidEmail, parseMemberProfile, type MemberProfileText,
} from "@/lib/memberProfileFields";

const TODAY = "2026-12-14";
const blank: MemberProfileText = { kana: "", phone: "", email: "", address: "", birthDate: "", height: "" };

describe("満年齢（ageOn）", () => {
  it("誕生日の前日までは上がらず、当日に上がる", () => {
    expect(ageOn("1990-12-15", TODAY)).toBe(35);
    expect(ageOn("1990-12-14", TODAY)).toBe(36);
    expect(ageOn("1990-01-01", TODAY)).toBe(36);
  });

  it("2/29 生まれは、平年は 3/1 に上がる", () => {
    expect(ageOn("2000-02-29", "2027-02-28")).toBe(26);
    expect(ageOn("2000-02-29", "2027-03-01")).toBe(27);
    expect(ageOn("2000-02-29", "2028-02-29")).toBe(28);
  });

  it("未入力・未来・存在しない日付は出さない（null）", () => {
    expect(ageOn(null, TODAY)).toBeNull();
    expect(ageOn("", TODAY)).toBeNull();
    expect(ageOn("2027-01-01", TODAY)).toBeNull();
    expect(ageOn("1990-02-30", TODAY)).toBeNull();
    expect(ageOn("1990/01/01", TODAY)).toBeNull();
  });

  it("今日生まれは0歳", () => {
    expect(ageOn(TODAY, TODAY)).toBe(0);
  });
});

describe("形の確認", () => {
  it("実在する yyyy-MM-dd だけ", () => {
    expect(isIsoDate("2024-02-29")).toBe(true);
    expect(isIsoDate("2023-02-29")).toBe(false);
    expect(isIsoDate("2026-13-01")).toBe(false);
    expect(isIsoDate("2026-1-1")).toBe(false);
  });

  it("メールアドレスはゆるく見る（@ の前後と、ドメインの .）", () => {
    expect(isValidEmail("taro@example.com")).toBe(true);
    expect(isValidEmail("taro.yamada+gym@mail.example.co.jp")).toBe(true);
    expect(isValidEmail("taro@example")).toBe(false);
    expect(isValidEmail("taro example@x.com")).toBe(false);
    expect(isValidEmail("@example.com")).toBe(false);
    expect(isValidEmail(`${"a".repeat(EMAIL_MAX)}@x.jp`)).toBe(false);
  });
});

describe("会員情報の読み取り（parseMemberProfile）", () => {
  it("全部入れると、前後の空白を落として列の値にする", () => {
    const r = parseMemberProfile({
      kana: " やまだ たろう ", phone: " 090-1234-5678 ", email: " taro@example.com ",
      address: " 京都府京都市中京区 ", birthDate: "1990-04-01", height: " 170.5 ",
    }, TODAY);
    expect(r).toEqual({
      ok: true,
      values: {
        phone: "090-1234-5678", name_kana: "やまだ たろう", contact_email: "taro@example.com",
        address: "京都府京都市中京区", birth_date: "1990-04-01", height_cm: 170.5,
      },
    });
  });

  it("空欄は null（消す）", () => {
    expect(parseMemberProfile(blank, TODAY)).toEqual({
      ok: true,
      values: { phone: null, name_kana: null, contact_email: null, address: null, birth_date: null, height_cm: null },
    });
  });

  it.each([
    [{ phone: "0".repeat(31) }, "member.phoneTooLong"],
    [{ kana: "あ".repeat(101) }, "member.kanaTooLong"],
    [{ email: "taro@" }, "member.emailInvalid"],
    [{ address: "あ".repeat(ADDRESS_MAX + 1) }, "member.addressTooLong"],
    [{ birthDate: "2026-12-15" }, "member.birthDateInvalid"],
    [{ birthDate: "1899-12-31" }, "member.birthDateInvalid"],
    [{ birthDate: "1990-02-30" }, "member.birthDateInvalid"],
    [{ height: String(HEIGHT_MIN_CM - 0.1) }, "member.heightInvalid"],
    [{ height: String(HEIGHT_MAX_CM + 0.1) }, "member.heightInvalid"],
    [{ height: "abc" }, "member.heightInvalid"],
  ])("範囲の外は、送る前に理由を出す: %o", (over, key) => {
    expect(parseMemberProfile({ ...blank, ...over }, TODAY)).toEqual({ ok: false, errorKey: key });
  });

  it("境目は通す（DB の CHECK と同じ）", () => {
    for (const h of [HEIGHT_MIN_CM, HEIGHT_MAX_CM]) {
      expect(parseMemberProfile({ ...blank, height: String(h) }, TODAY).ok).toBe(true);
    }
    expect(parseMemberProfile({ ...blank, birthDate: BIRTH_DATE_MIN }, TODAY).ok).toBe(true);
    expect(parseMemberProfile({ ...blank, birthDate: TODAY }, TODAY).ok).toBe(true);
    expect(parseMemberProfile({ ...blank, address: "あ".repeat(ADDRESS_MAX) }, TODAY).ok).toBe(true);
  });
});

describe("DB の CHECK と上限がそろっている", () => {
  it("drizzle のマイグレーションに、同じ上限の CHECK がある", () => {
    const dir = "drizzle/migrations";
    const file = readdirSync(dir).find((f) => f.endsWith(".sql") && readFileSync(`${dir}/${f}`, "utf8").includes("profiles_height_cm_range"));
    expect(file, "会員情報の列のマイグレーションが無い").toBeTruthy();
    const sql = readFileSync(`${dir}/${file}`, "utf8").replace(/\s+/g, " ");
    for (const col of ["height_cm numeric", "birth_date date", "address text", "contact_email text"]) {
      expect(sql).toContain(`ADD COLUMN ${col}`);
    }
    expect(sql).toContain(`height_cm >= ${HEIGHT_MIN_CM} AND height_cm <= ${HEIGHT_MAX_CM}`);
    expect(sql).toContain(`birth_date >= DATE '${BIRTH_DATE_MIN}'`);
    expect(sql).toContain(`char_length(address) <= ${ADDRESS_MAX}`);
    expect(sql).toContain(`char_length(contact_email) <= ${EMAIL_MAX}`);
  });
});
