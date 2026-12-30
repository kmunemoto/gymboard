import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createClient } from "@supabase/supabase-js";
import { AUTH_STORAGE_KEY, LEGACY_AUTH_STORAGE_KEYS, adoptLegacyAuthSession } from "@/lib/authStorageKey";

// アップデートしてもログアウトされないことを見張る（2026-12-30）。
//
// ログイン情報を保存する名前は、何も指定しないと接続先の URL から作られる。
// 2026-12-08 に Lovable が接続先を書き換え、iOS 2.0.4 以前から 2.0.5 以降に更新した人が
// ログアウトされた。詳細は src/lib/authStorageKey.ts。

const [LEGACY_KEY] = LEGACY_AUTH_STORAGE_KEYS;
const ALL_KEYS = [AUTH_STORAGE_KEY, ...LEGACY_AUTH_STORAGE_KEYS];

/** 端末に保存されているログイン（期限はまだ先なので、読み込みに通信は要らない） */
const savedLogin = (userId: string): string =>
  JSON.stringify({
    access_token: `access-${userId}`,
    refresh_token: `refresh-${userId}`,
    token_type: "bearer",
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    user: { id: userId, aud: "authenticated", app_metadata: {}, user_metadata: {}, created_at: "2026-06-01T00:00:00Z" },
  });

/** アプリを起動し直す（本物の client.ts を読み込む）。ログインしている人の ID を返す */
const startApp = async (): Promise<string | null> => {
  vi.resetModules();
  const { supabase } = await import("@/integrations/supabase/client");
  const { data } = await supabase.auth.getSession();
  await supabase.auth.stopAutoRefresh();
  return data.session?.user.id ?? null;
};

const clearSaved = () => ALL_KEYS.forEach((k) => localStorage.removeItem(k));
beforeEach(clearSaved);
afterEach(() => {
  clearSaved();
  vi.unstubAllEnvs();
});

describe("🔴 アップデートしてもログアウトされない（本物の client.ts で起動する）", () => {
  it("2.0.4 以前から更新した人: 昔の名前に残っているログインのまま使える", async () => {
    localStorage.setItem(LEGACY_KEY, savedLogin("member"));
    expect(await startApp()).toBe("member");
    expect(localStorage.getItem(LEGACY_KEY)).toBeNull();
    // 2回目の起動でも続く（引き継いだものが、今の名前に保存されている）
    expect(await startApp()).toBe("member");
  });

  it("2.0.5 以降と Web の人: 今の名前のログインのまま使える", async () => {
    localStorage.setItem(AUTH_STORAGE_KEY, savedLogin("member"));
    expect(await startApp()).toBe("member");
  });

  it("更新でログアウトされ、別の登録でログインし直した人: いま使っているほうのまま", async () => {
    localStorage.setItem(LEGACY_KEY, savedLogin("first-account"));
    localStorage.setItem(AUTH_STORAGE_KEY, savedLogin("second-account"));
    expect(await startApp()).toBe("second-account");
  });

  it("🔴 ログアウトしたあとに起動しても、昔のログインが戻ってこない", async () => {
    localStorage.setItem(LEGACY_KEY, savedLogin("first-account"));
    localStorage.setItem(AUTH_STORAGE_KEY, savedLogin("second-account"));
    await startApp();
    localStorage.removeItem(AUTH_STORAGE_KEY); // ご本人がログアウトした
    expect(await startApp()).toBeNull();
  });

  it("🔴 接続先がまた変わっても、ログインしたまま（2026-12-08 の再発防止）", async () => {
    localStorage.setItem(AUTH_STORAGE_KEY, savedLogin("member"));
    vi.stubEnv("VITE_SUPABASE_URL", "https://moved-again.example.com");
    expect(await startApp()).toBe("member");
  });

  it("ログインしたことが無い人は、ログインしていないまま", async () => {
    expect(await startApp()).toBeNull();
    expect(ALL_KEYS.map((k) => localStorage.getItem(k))).toEqual([null, null]);
  });
});

describe("名前を固定する理由（ライブラリの既定の動き）", () => {
  /** 名前を指定しないで作ったクライアントが、保存に使う名前 */
  const defaultKey = (url: string): string => {
    const client = createClient(url, "publishable-key", { auth: { persistSession: false, autoRefreshToken: false } });
    return (client.auth as unknown as { storageKey: string }).storageKey;
  };

  it("既定の名前は接続先で変わる。昔の名前は、書き換えられる前の接続先のもの", () => {
    expect(defaultKey("https://rrbfwitprzuevzytykrq.supabase.co")).toBe(LEGACY_KEY);
    expect(defaultKey("https://moved-again.example.com")).not.toBe(LEGACY_KEY);
  });

  it("今の名前は、2.0.5 以降の版が既に使っている名前と同じ（違うと、その人たちがログアウトされる）", () => {
    expect(defaultKey("https://c--47b3df49-dde1-43e0-816a-f692ea9eb119-prod.lovable.cloud")).toBe(AUTH_STORAGE_KEY);
  });
});

describe("引き継ぎが失敗しても、起動を止めない・ログインを失わない", () => {
  it("容量いっぱいで移せないときは、昔の名前に残して次の起動に回す", () => {
    const saved = new Map([[LEGACY_KEY, "login"]]);
    const full = {
      getItem: (k: string) => saved.get(k) ?? null,
      setItem: () => { throw new DOMException("full", "QuotaExceededError"); },
      removeItem: (k: string) => { saved.delete(k); },
    };
    expect(() => adoptLegacyAuthSession(full)).not.toThrow();
    expect(saved.get(LEGACY_KEY)).toBe("login");
  });

  it("保存を禁じているブラウザでも落ちない", () => {
    const blocked = () => { throw new DOMException("blocked", "SecurityError"); };
    expect(() => adoptLegacyAuthSession({ getItem: blocked, setItem: blocked, removeItem: blocked })).not.toThrow();
    const spy = vi.spyOn(window, "localStorage", "get").mockImplementation(blocked);
    expect(() => adoptLegacyAuthSession()).not.toThrow();
    spy.mockRestore();
  });
});
