-- ============================================================================
-- 食事: 写真を何枚かまとめて分析・文章でも記録・AI と会話して詳しく伝える（2026-12-02）
--
-- 宗本さん「コース料理とか食べた時に1個ずつ送ってるとあれやっていう意見があって、
--   複数の画像を同時に送って、すべての画像を一度に判断できるような機能をつけてほしい。
--   あと、食事の写真を撮り忘れた時用に、文章でも食事の内容を送れるようにしてほしい。
--   …AI で、お客さん、なんか会話できるようにもしてほしい。詳細に食事の内容を聞けるように」。
--
-- 1) meals.image_urls: 1回の食事の写真の一覧（最大10枚）。まとめて1回の食事として分析する。
--    🔴 image_url（今までの1枚）は残し、新しい行でも「1枚目」を入れる。
--       古いアプリ（ストアの更新前）は image_url しか読まないので、1枚目は今まで通り出る。
--    文章だけの記録は image_url = ''（空文字）・image_urls = NULL。
--       NULL にしないのは、古いアプリが image_url.startsWith(...) で落ちて一覧ごと出なくなるため
--       （空文字なら壊れた画像が1つ出るだけ）。
--    今までの行（1枚）は image_urls = NULL のまま。読む側は「image_urls が無ければ image_url」。
--
-- 2) meals.description: お客様が書いた食事の内容（文章だけの記録）・写真への補足（最大1000文字）。
--    AI の分析（analyze-meal）は、写真と同じく**行から**読む（リクエストの値は信じない）。
--
-- 3) meal_ai_messages: 食事ごとの AI との会話。
--    - 読めるのは、お客様本人と、そのジムのオーナー・トレーナー（食事の記録と同じ）
--    - 🔴 書けるのはサーバー（meal-chat / analyze-meal の service_role）だけ。
--      お客様が「AI の発言」を作れないように、authenticated には INSERT/UPDATE/DELETE の権限もポリシーも渡さない
--    - 食事を消すと会話も消える（meal_id ON DELETE CASCADE。お客様の削除・退会も食事経由で消える）
--
-- 4) delete_my_gym: meal_ai_messages を meals より先に消す（1回の定義に全テーブル。
--    20261031090000 の定義に1行足しただけ。ほかは変えていない）
--
-- 見張り: src/test/mealPhotosTextChat.migration.test.ts
-- ============================================================================

-- ---- 1) 2) meals ----------------------------------------------------------
ALTER TABLE public.meals ADD COLUMN IF NOT EXISTS image_urls text[];
ALTER TABLE public.meals ADD COLUMN IF NOT EXISTS description text;

ALTER TABLE public.meals DROP CONSTRAINT IF EXISTS meals_image_urls_max;
ALTER TABLE public.meals
  ADD CONSTRAINT meals_image_urls_max CHECK (image_urls IS NULL OR cardinality(image_urls) <= 10);

ALTER TABLE public.meals DROP CONSTRAINT IF EXISTS meals_description_len;
ALTER TABLE public.meals
  ADD CONSTRAINT meals_description_len CHECK (description IS NULL OR char_length(description) <= 1000);

-- ---- 3) meal_ai_messages --------------------------------------------------
CREATE TABLE IF NOT EXISTS public.meal_ai_messages (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  meal_id      uuid NOT NULL REFERENCES public.meals(id) ON DELETE CASCADE,
  user_id      uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  tenant_id    uuid NOT NULL REFERENCES public.tenants(id),
  role         text NOT NULL CHECK (role IN ('user', 'assistant')),
  content      text NOT NULL CHECK (char_length(content) BETWEEN 1 AND 2000),
  -- この発言で AI が食事の記録（料理・数字）を直したか
  updated_meal boolean NOT NULL DEFAULT false,
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS meal_ai_messages_meal_idx ON public.meal_ai_messages (meal_id, created_at);
-- 1日の上限を数える（meal-chat）
CREATE INDEX IF NOT EXISTS meal_ai_messages_user_idx ON public.meal_ai_messages (user_id, created_at);

ALTER TABLE public.meal_ai_messages ENABLE ROW LEVEL SECURITY;

-- 別のジムからは何をしても届かない
DROP POLICY IF EXISTS tenant_isolation ON public.meal_ai_messages;
CREATE POLICY tenant_isolation ON public.meal_ai_messages AS RESTRICTIVE
  FOR ALL TO authenticated
  USING (tenant_id IS NOT NULL AND tenant_id = public.get_my_tenant_id())
  WITH CHECK (tenant_id IS NOT NULL AND tenant_id = public.get_my_tenant_id());

-- 読む: お客様本人
DROP POLICY IF EXISTS meal_ai_messages_select_own ON public.meal_ai_messages;
CREATE POLICY meal_ai_messages_select_own ON public.meal_ai_messages
  FOR SELECT TO authenticated
  USING (auth.uid() = user_id);

-- 読む: そのジムのオーナー・トレーナー（食事の記録 "Trainers can view all meals" と同じ範囲）
DROP POLICY IF EXISTS meal_ai_messages_select_staff ON public.meal_ai_messages;
CREATE POLICY meal_ai_messages_select_staff ON public.meal_ai_messages
  FOR SELECT TO authenticated
  USING (public.has_tenant_role(tenant_id, auth.uid(), ARRAY['owner', 'trainer']));

-- 🔴 書くのはサーバーだけ（INSERT/UPDATE/DELETE のポリシーは作らない・権限も渡さない）
REVOKE ALL ON public.meal_ai_messages FROM anon;
REVOKE ALL ON public.meal_ai_messages FROM authenticated;
GRANT SELECT ON public.meal_ai_messages TO authenticated;
GRANT ALL ON public.meal_ai_messages TO service_role;

-- ---- 4) delete_my_gym -----------------------------------------------------
CREATE OR REPLACE FUNCTION public.delete_my_gym()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_uid       UUID := auth.uid();
  v_tenant_id UUID;
  v_others    INT;
  v_owned     INT;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not_authenticated' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT count(*), (array_agg(tenant_id))[1] INTO v_owned, v_tenant_id
    FROM public.tenant_members
   WHERE user_id = v_uid AND role = 'owner' AND status = 'active';

  IF v_owned = 0 THEN
    RAISE EXCEPTION 'not_owner' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF v_owned > 1 THEN
    RAISE EXCEPTION 'ambiguous_tenant:%', v_owned USING ERRCODE = 'check_violation';
  END IF;

  SELECT count(*) INTO v_others
    FROM public.tenant_members
   WHERE tenant_id = v_tenant_id
     AND user_id <> v_uid
     AND status = 'active';

  IF v_others > 0 THEN
    RAISE EXCEPTION 'members_remain:%', v_others USING ERRCODE = 'check_violation';
  END IF;

  DELETE FROM public.announcement_reads
   WHERE announcement_id IN (SELECT id FROM public.announcements WHERE tenant_id = v_tenant_id);
  DELETE FROM public.announcement_audience WHERE tenant_id = v_tenant_id;

  DELETE FROM public.member_agreements   WHERE tenant_id = v_tenant_id;
  DELETE FROM public.message_reactions   WHERE tenant_id = v_tenant_id;
  DELETE FROM public.messages            WHERE tenant_id = v_tenant_id;
  DELETE FROM public.message_templates   WHERE tenant_id = v_tenant_id;
  DELETE FROM public.gym_videos          WHERE tenant_id = v_tenant_id;
  DELETE FROM public.operator_feedback   WHERE tenant_id = v_tenant_id;

  DELETE FROM public.workouts            WHERE tenant_id = v_tenant_id;
  DELETE FROM public.exercise_id_map     WHERE tenant_id = v_tenant_id;
  DELETE FROM public.exercises           WHERE tenant_id = v_tenant_id;
  DELETE FROM public.tenant_muscle_groups WHERE tenant_id = v_tenant_id;

  DELETE FROM public.booking_waitlist    WHERE tenant_id = v_tenant_id;
  DELETE FROM public.bookings            WHERE tenant_id = v_tenant_id;
  DELETE FROM public.booking_notify_log  WHERE tenant_id = v_tenant_id;
  DELETE FROM public.email_send_log     WHERE tenant_id = v_tenant_id;
  DELETE FROM public.blocked_slots       WHERE tenant_id = v_tenant_id;
  DELETE FROM public.trial_bookings      WHERE tenant_id = v_tenant_id;
  DELETE FROM public.booking_questions   WHERE tenant_id = v_tenant_id;
  DELETE FROM public.staff_schedules     WHERE tenant_id = v_tenant_id;
  DELETE FROM public.booking_frequency_limits WHERE tenant_id = v_tenant_id;
  DELETE FROM public.booking_capacity_windows WHERE tenant_id = v_tenant_id;
  DELETE FROM public.booking_blocked_windows WHERE tenant_id = v_tenant_id;
  DELETE FROM public.booking_closed_days  WHERE tenant_id = v_tenant_id;
  DELETE FROM public.booking_uncapped_days WHERE tenant_id = v_tenant_id;
  DELETE FROM public.booking_option_customers WHERE tenant_id = v_tenant_id;
  DELETE FROM public.booking_options      WHERE tenant_id = v_tenant_id;
  DELETE FROM public.booking_menus        WHERE tenant_id = v_tenant_id;

  DELETE FROM public.member_payments     WHERE tenant_id = v_tenant_id;
  DELETE FROM public.counseling_responses WHERE tenant_id = v_tenant_id;
  DELETE FROM public.monthly_reports     WHERE tenant_id = v_tenant_id;
  DELETE FROM public.progress_photos     WHERE tenant_id = v_tenant_id;
  DELETE FROM public.user_measurements   WHERE tenant_id = v_tenant_id;
  DELETE FROM public.meal_ai_messages    WHERE tenant_id = v_tenant_id;
  DELETE FROM public.meals               WHERE tenant_id = v_tenant_id;
  DELETE FROM public.notification_settings WHERE tenant_id = v_tenant_id;
  DELETE FROM public.announcements       WHERE tenant_id = v_tenant_id;
  DELETE FROM public.migration_user_map  WHERE tenant_id = v_tenant_id;
  DELETE FROM public.tenant_plans        WHERE tenant_id = v_tenant_id;
  DELETE FROM public.tenant_staff_invites WHERE tenant_id = v_tenant_id;
  DELETE FROM public.tenant_billing_flags WHERE tenant_id = v_tenant_id;

  DELETE FROM public.tenant_members      WHERE tenant_id = v_tenant_id;

  UPDATE public.profiles SET tenant_id = NULL WHERE tenant_id = v_tenant_id;

  DELETE FROM public.tenants WHERE id = v_tenant_id;
END;
$function$;
