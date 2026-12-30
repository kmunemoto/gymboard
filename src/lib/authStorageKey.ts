/**
 * ログイン情報（Supabase のセッション）を端末に保存するときの名前。
 *
 * 🔴 **変えないこと。変えた版に更新した人は、全員いちどログアウトされる。**
 *
 * 何も指定しないと、supabase-js は接続先の URL から名前を作る（`sb-<ホスト名の先頭>-auth-token`）。
 * 2026-12-08 に Lovable が `.env` の `VITE_SUPABASE_URL` を書き換えたとき、この名前も一緒に変わった。
 * 保存済みのログインは昔の名前の下に残ったままなのに、新しい版は新しい名前しか見ない。
 * そのため iOS 2.0.4 以前から 2.0.5 以降（これを直す前の版）に更新した人がログアウトされ、ログインし直す
 * ときに前と違う方法（Apple など）を選んで、記録の無い2つ目の登録ができてしまうこともあった。
 *
 * だから接続先とは切り離して固定する。次に接続先が変わっても、ここは変えない。
 * 値は 2.0.5 以降と Web が既に使っている名前（きれいな名前に直すと、その人たちがログアウトされる）。
 * 経緯: mem/auth/session-management.md
 */
export const AUTH_STORAGE_KEY = "sb-c--47b3df49-dde1-43e0-816a-f692ea9eb119-prod-auth-token";

/** 以前の版が使っていた名前。ここに残っているログインは、起動したときに今の名前へ引き継ぐ */
export const LEGACY_AUTH_STORAGE_KEYS: readonly string[] = ["sb-rrbfwitprzuevzytykrq-auth-token"];

type AuthKeyStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** 保存を禁じているブラウザでは、`localStorage` に触れただけで例外になる */
const browserStorage = (): AuthKeyStorage | undefined => {
  try {
    return typeof window === "undefined" ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
};

/**
 * 以前の名前に残っているログインを、今の名前へ引き継ぐ。
 *
 * 🔴 **createClient より前に呼ぶこと。** クライアントは作られた瞬間に、保存済みのログインを読みに行く。
 */
export function adoptLegacyAuthSession(storage: AuthKeyStorage | undefined = browserStorage()): void {
  if (!storage) return;
  for (const legacyKey of LEGACY_AUTH_STORAGE_KEYS) {
    try {
      const saved = storage.getItem(legacyKey);
      if (saved === null) continue;
      // 今の名前にもあるなら、更新のあとにログインし直した人。新しいほうを残す
      // （別の登録でログインし直していることがあり、昔のほうを採ると人が入れ替わる）
      if (storage.getItem(AUTH_STORAGE_KEY) === null) storage.setItem(AUTH_STORAGE_KEY, saved);
      // 🔴 昔の名前は必ず消す。残すと、次にご本人がログアウトしたあとの起動で、また引き継がれてしまう。
      storage.removeItem(legacyKey);
    } catch {
      // 容量いっぱい等で移せなかった。昔の名前には残っているので、次に起動したときにもう一度試す
    }
  }
}
