---
name: Session management
description: Session restoration, email confirmation required, PKCE fallback
type: feature
---
- Supabase auth: **Confirm email is required** (self-service open signup model). Users must click the confirmation email link before signing in. After signUp, no session is returned.
- **Do NOT switch to login mode after signUp.** The old code fired a toast and called `setMode("login")`.
  That produced a screen ("email filled in, password blank, アカウントにログイン") indistinguishable from
  a failed registration, and the only feedback was an 8-second toast pinned to the bottom of the viewport —
  the owner reported it as unnoticeable. `Auth.tsx` now keeps a `signupSent` state and swaps the card body
  for a panel (same pattern as `forgotSent`), which stays until the user dismisses it.
  While the panel is up, the customer/owner tab row, the social buttons, the mode-switch link and the
  agreement line are all hidden, so the panel is a terminal state with a single exit. Hiding the tab row is
  load-bearing: it calls `setMode("login")` only, so leaving it visible let one tap silently restore the
  broken screen. (An earlier version of this note claimed re-registering under the other tab would
  overwrite `user_metadata.role` — that's wrong. gotrue does NOT update the user row on a repeat `signUp`
  for an unconfirmed existing user, on purpose, since it can't verify the caller's identity yet. The real
  failure mode is the opposite: the role stays stuck on whatever was picked first. See the roleMismatch
  entry below.)
- **Login failing with `email_not_confirmed` shows the same panel** (reason `"unconfirmed"`, distinct title —
  "we haven't just sent anything" is not the same claim as "we sent it"), not a toast. Otherwise someone who
  missed the first notice hits the identical invisible wall twice.
- New hooks in `Auth.tsx` must go above the `authLoading` / `user` early returns, or React throws
  "Rendered more hooks than expected" when `authLoading` flips.
- **`signupSent` has 4 reasons**, one shared panel skeleton (`Auth.tsx`'s `panelContent` map):
  - `sent` — fresh unconfirmed signUp. 60s resend cooldown starts immediately (matches gotrue's own
    `confirmation_sent_at` frequency limit, so the first click won't just 429).
  - `unconfirmed` — login failed with `email_not_confirmed`. No cooldown guess (we don't know the last
    send time client-side); the resend endpoint's own 429 is the real enforcement, handled via error code.
  - `alreadyRegistered` — `signUp` on an existing **confirmed** user. Two different shapes from gotrue:
    `identities: []` (fake success response, only when both Confirm email AND Confirm phone are enabled)
    or a thrown `user_already_exists` error (either disabled). No resend button here — `resend()` returns
    200 without sending anything for an already-confirmed address, so offering it would be misleading.
  - `roleMismatch` — see below.
- **Error matching is `error.code`-first, `message.includes` as fallback** (`errCodeOf()` in `Auth.tsx`).
  `msg.includes("Email rate limit exceeded")` alone is fragile — gotrue lowercased that string between
  v2.158.0 and v2.165.0, so the old check may already be dead on newer projects. Known codes in use:
  `email_not_confirmed`, `user_already_exists`, `over_email_send_rate_limit`, `invalid_credentials`,
  `weak_password`, `email_address_invalid`, `otp_expired` (via `AuthCallback`'s `?error=` param).
  `over_email_send_rate_limit` covers two different 429s with the same code: a per-user 60s cooldown
  ("For security purposes, you can only request this after N seconds.") and a project-wide hourly cap
  (no seconds in the message) — `parseRetrySeconds()` handles both, falling back to the generic
  `errRateLimit` string when no number is present.
- **Role-stuck detection (`src/lib/pendingSignupRole.ts`)**: since gotrue won't update metadata on a
  repeat unconfirmed `signUp`, and its response is indistinguishable from a fresh signup, `Auth.tsx`
  keeps its own `localStorage` record of `{email, role}` after every successful `sent`. Before calling
  `signUp` again, it checks for a conflicting record (same email, different role) and — if found — skips
  the network call entirely and shows the `roleMismatch` panel instead. This does NOT fix the stuck role
  (that needs either a support conversation or an admin-side fix); it only stops the UI from lying about
  what just happened. Cross-device re-registration isn't caught (this is `localStorage`, per browser).
  Cleared on successful login (`clearPendingSignup()`), 24h TTL otherwise.
- **Open redirect**: `AuthCallback`'s `next` query param is attacker-controlled (it's copied verbatim from
  the confirmation link). `sanitizeAuthNext()` in `nativeBridge.ts` allows only same-origin absolute URLs,
  `/`-prefixed relative paths (not `//`, which browsers treat as protocol-relative to another host), and
  the native app's own custom URL scheme (`app.gymboard.mobile:`) — that last one is load-bearing, not
  decorative: `auth-email-hook` puts the native `emailRedirectTo` into `next` so confirming on mobile hands
  the user back to the app. A same-origin-only allowlist would silently break that handoff.
- AuthContext restores session on mount via getSession, listens to onAuthStateChange without awaiting inside.
- TOKEN_REFRESHED / USER_UPDATED on the same user must NOT toggle loading or refetch role (prevents view remount when returning from another app).
- Trainer self-promotion: signup-trainer Edge Function is invoked from AuthContext.fetchRole when user_metadata.role === "trainer" AND email_confirmed_at is set AND no trainer role row exists yet. The function requires a valid JWT and a confirmed email — no invite code.
- PKCE fallback in AuthCallback: polls getSession up to 5x with 250ms gaps after exchangeCodeForSession.

## 🔴 ログイン情報を保存する名前は固定。変えると、更新した人が全員ログアウトされる（2026-12-30）

名前は `src/lib/authStorageKey.ts` の `AUTH_STORAGE_KEY`。`client.ts` が `storageKey` に渡している。

何も指定しないと、supabase-js は**接続先の URL から**名前を作る（`sb-<ホスト名の先頭>-auth-token`）。
2026-12-08 に Lovable が `.env` の `VITE_SUPABASE_URL` を書き換え（`5a850e8`・頼んでいない）、名前も一緒に変わった。

| 版 | 保存する名前 |
|---|---|
| iOS 2.0.4（#197）以前・書き換え前の Web | `sb-rrbfwitprzuevzytykrq-auth-token` |
| iOS 2.0.5（#198）〜 2.0.8 の #202・書き換え後の Web | `sb-c--47b3df49-…-prod-auth-token` |
| 直した版（#562。iOS は 2.0.9 から・Web は 12/30 に公開） | 後者に**固定**。前者に残っていれば、起動したときに引き継いで前者を消す |

- **起きたこと**: 2.0.4 以前から 2.0.5 以降に更新した人が、保存済みのログインを見つけられずログイン画面に戻された。
  ログインし直すときに前と違う方法（Apple など）を選び、記録の無い2つ目の登録ができた例もある。
- **固定する値に後者を選んだ理由**: 既に更新してログインし直した人と Web に、何も起きないようにするため。
- **引き継いだら昔の名前は必ず消す**: 残すと、ご本人がログアウトしたあとの起動でまた引き継がれる。
  両方にあるときは今の名前のほうを残す（別の登録でログインし直していることがあり、昔のほうを採ると人が入れ替わる）。
- **見落とした理由**: 12/8 に接続先の変更の影響を調べたとき（`social-login.md`）、Google の戻り先と関数の疎通だけを見て、
  **端末に保存しているもの**を見ていなかった。「ログインは保存され続けるか」と聞かれたときも、過去の実績だけで「続く」と答えた。

> ### 教訓: 接続先やライブラリの設定が変わったら、端末に保存しているものの名前と形が、前の版と同じかも見る
>
> サーバーとの疎通は、開発環境や Web の新しいログインでは何も問題なく見える。
> 壊れるのは「前の版の端末が、次の版に更新したとき」だけなので、その状態を作って起動して確かめる。

確かめ方:

- テスト: `src/test/authStorageKey.test.ts`（本物の `client.ts` を、昔の名前にログインが残った状態で起動する）
- 本番: `auth.sessions` で「ログアウトを押していない（前のセッションが残っている）のに、新しいセッションができた人数」を週ごとに見る。
  ふだんは毎週ほぼ一定で、更新のあとに跳ねたらこれを疑う。
  新しい接続先を通った更新は `user_agent` が空になる（昔の接続先は端末の情報が入る）ので、どちらの版が使っているかも見分けられる。
- **Android は手作業のビルド**なので、これを直したコミットより後の main から作ること（作るまで、更新した人は同じ目に遭う）。
