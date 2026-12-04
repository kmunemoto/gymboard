-- ============================================================================
-- カルテの「目標・トレーニング目的」に画像を付けられるようにする（2026-12-04）
-- ============================================================================
-- 宗本さん「お客様のカルテの部分の目標、トレーニング目的の欄を画像添付できるようにして」。
--
-- ■ 置き場（非公開。お知らせの画像 announcement-images と同じ考え方）
-- バケット client-goal-images: 非公開・1枚5MBまで・JPEG / PNG / WebP。
-- パスは <tenant_id>/<お客様の user_id>/<uuid>.<ext>。
-- - 読める・上げる・消せる: そのジムのスタッフ（オーナー・インストラクター。限定のインストラクターも）で、
--   そのお客様がそのジムに在籍しているとき（_may_touch_client_goal_image）。
--   カルテの目標の文章を読める・直せる人と同じ（profiles の「Trainers can view / update all profiles」）。
-- - お客様本人には見せない（目標はお客様の画面に出していない。体の写真を載せることもありうる）。
-- 公開のバケットにしない理由: URL を知っていれば誰でも見られる。画面は署名つきの URL（1時間）で表示する。
--
-- ■ 行: profiles.training_goal_images text[]（6枚まで・そのお客様のフォルダの、決まった形のパスだけ）。
--
-- 古いアプリ: 画像は出ない（文章は今まで通り）。古いアプリで文章を直して保存しても、画像は消えない
-- （古いアプリは training_goal だけを送る）。次のビルドから出る。Web は Publish で出る。
-- 見張り: src/test/clientGoalImages.test.tsx
-- ============================================================================

-- ---- 行 ----
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS training_goal_images text[] NOT NULL DEFAULT '{}';

COMMENT ON COLUMN public.profiles.training_goal_images IS
  'client-goal-images バケット内のパス（<tenant_id>/<user_id>/<uuid>.<ext>・6枚まで）。カルテの目標の画像。表示は署名つきの URL。2026-12-04';

-- そのお客様のフォルダの、決まった形のパスだけ・6枚まで・同じパスを2回入れない
CREATE OR REPLACE FUNCTION public._training_goal_image_paths_ok(p_paths text[], p_user uuid)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
  SELECT CASE
    WHEN p_paths IS NULL OR cardinality(p_paths) = 0 THEN true
    WHEN p_user IS NULL OR cardinality(p_paths) > 6 THEN false
    WHEN (SELECT count(DISTINCT p) FROM unnest(p_paths) AS p) <> cardinality(p_paths) THEN false
    ELSE (
      SELECT bool_and(
        p IS NOT NULL
        AND p ~ ('^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/' || p_user::text
                 || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$')
      )
      FROM unnest(p_paths) AS p
    )
  END
$function$;

ALTER TABLE public.profiles DROP CONSTRAINT IF EXISTS profiles_training_goal_images_shape;
ALTER TABLE public.profiles
  ADD CONSTRAINT profiles_training_goal_images_shape
  CHECK (public._training_goal_image_paths_ok(training_goal_images, user_id)) NOT VALID;
ALTER TABLE public.profiles VALIDATE CONSTRAINT profiles_training_goal_images_shape;

-- ---- 置き場 ----
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'client-goal-images',
  'client-goal-images',
  false,
  5242880,
  ARRAY['image/jpeg', 'image/png', 'image/webp']
)
ON CONFLICT (id) DO UPDATE
  SET public             = EXCLUDED.public,
      file_size_limit    = EXCLUDED.file_size_limit,
      allowed_mime_types = EXCLUDED.allowed_mime_types;

-- そのファイルを触ってよいか（読む・上げる・消す）: 決まった形のパスで、ログインした人がそのジムの
-- スタッフ（オーナー・インストラクター）で、そのお客様がそのジムに在籍している。
-- 🔴 形を先に見る（他の形の名前で uuid への変換を走らせない）。SECURITY DEFINER で tenant_members を引く
--    （呼ぶ人の tenant_members の権限に左右されない）
CREATE OR REPLACE FUNCTION public._may_touch_client_goal_image(p_name text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_tenant uuid;
  v_client uuid;
BEGIN
  IF p_name IS NULL
     OR p_name !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$'
  THEN
    RETURN false;
  END IF;
  v_tenant := split_part(p_name, '/', 1)::uuid;
  v_client := split_part(p_name, '/', 2)::uuid;

  RETURN EXISTS (
           SELECT 1 FROM public.tenant_members me
            WHERE me.tenant_id = v_tenant
              AND me.user_id = auth.uid()
              AND me.status = 'active'
              AND me.role IN ('owner', 'trainer')
         )
     AND EXISTS (
           SELECT 1 FROM public.tenant_members c
            WHERE c.tenant_id = v_tenant
              AND c.user_id = v_client
         );
END;
$function$;

REVOKE ALL ON FUNCTION public._may_touch_client_goal_image(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._may_touch_client_goal_image(text) TO authenticated, service_role;

-- 🔴 CASE で順番を決める（他のバケットの行で、関数を呼ばない）
DROP POLICY IF EXISTS "client goal images: staff can read" ON storage.objects;
CREATE POLICY "client goal images: staff can read"
ON storage.objects FOR SELECT
TO authenticated
USING (
  CASE
    WHEN bucket_id <> 'client-goal-images' THEN false
    ELSE public._may_touch_client_goal_image(name)
  END
);

DROP POLICY IF EXISTS "client goal images: staff can upload" ON storage.objects;
CREATE POLICY "client goal images: staff can upload"
ON storage.objects FOR INSERT
TO authenticated
WITH CHECK (
  CASE
    WHEN bucket_id <> 'client-goal-images' THEN false
    ELSE public._may_touch_client_goal_image(name)
  END
);

DROP POLICY IF EXISTS "client goal images: staff can delete" ON storage.objects;
CREATE POLICY "client goal images: staff can delete"
ON storage.objects FOR DELETE
TO authenticated
USING (
  CASE
    WHEN bucket_id <> 'client-goal-images' THEN false
    ELSE public._may_touch_client_goal_image(name)
  END
);

NOTIFY pgrst, 'reload schema';
