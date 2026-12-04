// 運用の知らせ: AI の残高切れを、運営（GymBoard を動かしている人）のスマホに知らせる（2026-12-04）。
//
// 2026-12-04 に Lovable のクレジットが 0 になり、AI Gateway が全部の呼び出しを 402 で断った。
// 402 は AI Gateway の記録に残らず、お客様から「カロリーが反映されていない」と連絡が来るまで
// 約6時間半、誰も気づけなかった。
//
// - 402 を見たら note_ops_outage('ai_credit')。始まったとき・その後6時間ごとに知らせる。
//   🔴 届いたときだけ ops_alert_delivered で「知らせた」にする（宛先が空・送れなかったら、5分後の次の 402 でもう一度。
//   2026-12-04 のレビュー: 先に「知らせた」にすると、宛先を入れる前の最初の知らせが消え、次は6時間後になっていた）
// - 分析・会話が通ったら resolve_ops_outage('ai_credit')。止まっていたなら「戻りました」を知らせる
// - 宛先は ops_alert_recipients（本番で入れる。リポジトリは public なので、ここには書かない）
// - 知らせに失敗しても、呼んだ側（分析・会話）は止めない（ログだけ）
//
// プッシュの送り方（send-push-notification を service_role で呼ぶ）は _shared/opsPush.ts。
// ここは import なし（vitest からそのまま読んで試す。Deno を使う部品を持ち込まない）。
//
// 見張り: src/test/mealAnalysisRetry.test.ts

/** supabase-js のうち、ここで使う部分だけ（テストで差し替えられるように） */
export interface OpsAlertDb {
  rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message: string } | null }>;
  from: (table: string) => {
    select: (cols: string) => PromiseLike<{ data: unknown; error: { message: string } | null }>;
  };
}

export interface OpsPush {
  title: string;
  body: string;
}

/** プッシュを送る。失敗したらその理由、届けたら null（本番は _shared/opsPush.ts の sendOpsPush） */
export type OpsPushSender = (userIds: string[], push: OpsPush & { tag: string }) => Promise<string | null>;

export const AI_CREDIT_KIND = "ai_credit";

export const AI_CREDIT_PUSH = {
  alert: {
    title: "食事のAIが止まっています",
    body: "Lovable のクレジットが足りず、AI が食事を分析できません。クレジットを追加してください。戻れば、止まっていた間の食事は自動で分析し直します。",
  },
  remind: {
    title: "食事のAIがまだ止まっています",
    body: "Lovable のクレジットが足りず、AI が食事を分析できないままです。クレジットを追加してください。",
  },
  recovered: {
    title: "食事のAIが戻りました",
    body: "止まっていた間の食事は、10分ごとに自動で分析し直します。",
  },
} as const;

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** 宛先全員にプッシュを送る。送れたら true */
async function pushToOps(db: OpsAlertDb, push: OpsPush, send: OpsPushSender): Promise<boolean> {
  const { data, error } = await db.from("ops_alert_recipients").select("user_id");
  if (error) {
    console.error("[ops-alert] could not read recipients:", error.message);
    return false;
  }
  const ids = (Array.isArray(data) ? data : [])
    .map((r) => (r as { user_id?: unknown }).user_id)
    .filter((id): id is string => typeof id === "string" && id !== "");
  if (ids.length === 0) {
    console.error("[ops-alert] no recipients (ops_alert_recipients is empty)");
    return false;
  }
  const failed = await send(ids, { ...push, tag: `ops-${AI_CREDIT_KIND}` });
  if (failed) {
    console.error("[ops-alert] push failed:", failed);
    return false;
  }
  return true;
}

/** AI が残高切れ（402）で断ったとき。知らせるのは始まったとき（届くまで）と、届いてから6時間ごとだけ */
export async function reportAiCreditOutage(db: OpsAlertDb, send: OpsPushSender): Promise<void> {
  try {
    const { data, error } = await db.rpc("note_ops_outage", { _kind: AI_CREDIT_KIND });
    if (error) {
      console.error("[ops-alert] note_ops_outage failed:", error.message);
      return;
    }
    const push = data === "alert" ? AI_CREDIT_PUSH.alert : data === "remind" ? AI_CREDIT_PUSH.remind : null;
    if (!push) return;
    if (await pushToOps(db, push, send)) {
      const { error: doneErr } = await db.rpc("ops_alert_delivered", { _kind: AI_CREDIT_KIND });
      if (doneErr) console.error("[ops-alert] ops_alert_delivered failed:", doneErr.message);
    }
  } catch (e) {
    console.error("[ops-alert] reportAiCreditOutage:", errorText(e));
  }
}

/** AI が通ったとき。止まっていたなら「戻りました」を知らせる（止まっていなければ何もしない） */
export async function reportAiRecovered(db: OpsAlertDb, send: OpsPushSender): Promise<void> {
  try {
    const { data, error } = await db.rpc("resolve_ops_outage", { _kind: AI_CREDIT_KIND });
    if (error) {
      console.error("[ops-alert] resolve_ops_outage failed:", error.message);
      return;
    }
    if (data) await pushToOps(db, AI_CREDIT_PUSH.recovered, send);
  } catch (e) {
    console.error("[ops-alert] reportAiRecovered:", errorText(e));
  }
}
