// 運用の知らせ（_shared/opsAlert.ts）のプッシュを、send-push-notification を service_role で呼んで送る（2026-12-04）。
// 宛先（ops_alert_recipients）は opsAlert.ts が引く。ここは送るだけ。
import { invokeAsService } from "./invokeAsService.ts";
import type { OpsPushSender } from "./opsAlert.ts";

export const sendOpsPush: OpsPushSender = async (userIds, push) => {
  const res = await invokeAsService(
    "send-push-notification",
    { user_ids: userIds, title: push.title, body: push.body, url: "/", tag: push.tag },
    // 知らせが詰まっても、分析・会話の応答を長く待たせない
    { timeoutMs: 8_000 },
  );
  return res.error;
};
