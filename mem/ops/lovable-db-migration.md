# Lovable の DB 変更の仕組み（drizzle）と、package-lock.json のずれ（2026-12-09）

## 何が起きたか

宗本さんが Lovable の画面のセキュリティ指摘から「4件を直す」を押した（12/09 10:52 UTC）。
Lovable のエージェントが `gpt-engineer-app[bot]` として main に直接コミットした（`79f2a56`「4件対象のセキュリティ修正」）。

- 4件のうち3件は Google カレンダー同期の権限の指摘で、**既存のコードで対策済み**（Lovable の判断。コードは変えていない）
- 1件は `booking_closed_days_select`（`USING (true)` の「常に真」のポリシー）。Lovable が本番に適用:

```sql
ALTER POLICY booking_closed_days_select ON public.booking_closed_days
  TO authenticated
  USING (tenant_id IS NOT NULL AND tenant_id = public.get_my_tenant_id());
```

  **実際に読める範囲は変わっていない。** 同じ条件の RESTRICTIVE `tenant_isolation`（2026-09-01 の
  `20260901000000_booking_daily_cap.sql`）が前からあり、AND で効いていたため。未ログインは前から読めない
  （`TO authenticated` だった）。画面は表を直接読まず `get_tenant_closed_days`（RPC）で読む。
  12/10 にオーナー・お客様・未ログインを演じて確認済み（自分のジムの6件だけ・他のジム0件・RPC は3者とも同じ件数）。

## 🔴 副作用: main の CI が赤になった

Lovable は DB の変更を **drizzle の仕組み**で記録するようになった（このとき初めて入った）:

- `drizzle.config.ts`・`drizzle/schema.ts`（空）・`drizzle/migrations/0000_….sql`
- `package.json` の devDependencies に `drizzle-kit`・`drizzle-orm`・`postgres`
- **`bun.lock` だけ更新し、`package-lock.json` は更新しなかった**

CI は `npm ci` なので、`package.json` と `package-lock.json` がずれると **Install dependencies で落ちる**
（run 855: verify・e2e とも `npm ci can only install packages when your package.json and package-lock.json … are in sync`）。
main から切った PR は全部落ちる。

直し方: `npm install --package-lock-only` で lock だけ合わせる（node_modules は触らない）。
12/10 の差分は 11 パッケージの追加だけで、既存のパッケージの版は1つも変わっていない
（行数が多いのは esbuild の OS 別の項目が版ごとに増えるため）。捨てフォルダで `npm ci` が通ることを確かめてから PR にした。

iOS（`ios-build.yml`）と Android（`build-android.bat`）は `npm install --legacy-peer-deps` なので、このずれでは落ちない。

⚠️ **Lovable がまた DB を変えると、同じことが起きうる**（パッケージを足して lock を合わせない）。
main の CI が Install dependencies で落ちたら、まずこれを疑う。

## 🔴 これからの DDL は Lovable のエージェント経由

`drizzle/migrations` ができたので、Lovable の `query_database` ツールの決まりで、
**このリポジトリでは `query_database` から DDL（ポリシー・関数・表の変更）を流さない**
（「記録が残らないので、send_message で Lovable のエージェントに頼むこと」）。

- 読み取り・役を演じた確認（`SET LOCAL ROLE` ＋ 例外でロールバック）・行の UPDATE は今まで通り `query_database` で自分でやる
- DDL は `send_message` で Lovable に頼む。**依頼文に秘密情報を書かない**（CLAUDE.md）。
  Lovable はそのとき `drizzle/migrations` にファイルを足して main にコミットする（＝ lock のずれに注意）
- 適用後の確認（役を演じて読む）は、これまでどおり自分でやる
