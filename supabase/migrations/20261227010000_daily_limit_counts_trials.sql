-- ============================================================================
-- 会員の1日の上限に、体験・ドロップインも数える（2026-12-27）
--
-- 宗本さん（予定表のスクリーンショットを見ながら）:
--   「お客さん側から見た予約カレンダーは、満にしてほしい。体験の人から見たら1残ってるようにしてほしい」
--   「要は、体験も合わせたらもう5枠埋まってるのよ。だから、お客さん側の予約カレンダーは
--    もう埋まってるようにしたい」
--
-- 今までの会員の上限（daily_booking_limit・曜日ごとの上限・週の多い日）は、会員の予約だけを
-- 数えていた（2026-09-01「体験は数えない」）。会員5・合計6 の設定だと、会員4＋体験1 の日も
-- 会員はあと1人入れた（合計の6で初めて止まる）。
--
-- ## tenants.daily_limit_counts_trials（true の店だけ。false＝今まで通り）
--
-- 会員の上限を数えるとき、体験・ドロップイン（trial_bookings のキャンセル済み以外。
-- tenant_day_trial_count と同じ数え方）も人数に入れる。会員5・合計6 なら:
--
--                          会員の自己予約           体験予約
--   会員4＋体験1（計5）      止まる（満）             通る（残1）
--   会員5（計5）             止まる（今まで通り）      通る（残1）
--   会員4＋体験2（計6）      止まる                   止まる（合計6）
--
-- ＝ 会員は体験も含めて5人で締め切り、6人目は体験だけが入れる。
-- 曜日ごとの上限・週の「多い日」も同じ人数（体験込み）で数える。
-- 合計の上限（tenant_day_total_reached）・体験のガード・店の代理予約は変えない。
--
-- ## 変える関数
--
--   tenant_member_day_limits     … その日の人数（booked）に体験を足す（設定 ON の店だけ）。
--                                  会員のガード（tenant_day_closed）・カレンダーの受付終了
--                                  （get_tenant_closed_days）・残り枠が全部これを使うので、
--                                  今のアプリのままお客様のカレンダーが「満」になる
--   get_tenant_daily_limit_left  … 合計の残りを tenant_day_booking_count ＋ tenant_day_trial_count で
--                                  数える（booked に体験が入ると、今までの「合計 − booked − 体験」が
--                                  体験を2回引く）。合計の判定（tenant_day_total_reached）と同じ数え方
--
-- ⚠️ 特定のジムの値はここには書かない（リポジトリは public。値の設定は画面か本番で直接行う）。
-- ============================================================================

-- ── (1) 設定の列 ────────────────────────────────────────────────────────
ALTER TABLE public.tenants
  ADD COLUMN IF NOT EXISTS daily_limit_counts_trials boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.tenants.daily_limit_counts_trials IS
  '会員の1日の上限（daily_booking_limit・曜日ごとの上限・週の多い日）を数えるとき、体験・ドロップインの予約も人数に入れるか。true=会員は体験も含めた人数で締め切り、合計の上限（daily_total_limit）までの残りは体験だけが予約できる。false=会員の予約だけで数える（今まで通り）';

-- ── (2) その日の会員の上限と人数 ──────────────────────────────────────
-- 本番の定義（2026-12-27 の pg_get_functiondef。20261028010000 と同じ）から2か所だけ変えた:
--   - t に daily_limit_counts_trials を足す
--   - counts に体験・ドロップインを足す（設定 ON の店だけ）
-- member_limit: NULL=上限なし（曜日の上限も共通の上限も無い・その日だけ上限を外した日）
-- booked:       その日の人数（会員。設定 ON の店は体験・ドロップインも）
CREATE OR REPLACE FUNCTION public.tenant_member_day_limits(
  p_tenant_id uuid,
  from_date date,
  to_date date,
  p_exclude_booking_id uuid DEFAULT NULL
)
RETURNS TABLE(day date, member_limit integer, booked integer)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $fn$
  WITH t AS (
    SELECT x.daily_booking_limit AS lim, x.daily_booking_limit_weekdays AS wd,
           x.weekly_peak_limit AS peak, x.weekly_peak_days AS peak_days,
           x.daily_limit_counts_trials AS with_trials
      FROM public.tenants x WHERE x.id = p_tenant_id
  ),
  -- 範囲の両端を含む週（月曜〜日曜）をまるごと数える。範囲の外の日も「多い日」になりうる
  span AS (
    SELECT date_trunc('week', from_date::timestamp)::date AS w0,
           date_trunc('week', to_date::timestamp)::date + 6 AS w1
  ),
  -- その日の人数。会員の予約に、設定 ON の店だけ体験・ドロップインを足す
  -- （tenant_day_trial_count と同じ: キャンセル済み以外・JST の日付）
  counts AS (
    SELECT u.day, sum(u.n)::integer AS n
      FROM (
        SELECT c.day, c.n
          FROM span, public.tenant_member_day_counts(p_tenant_id, span.w0, span.w1, p_exclude_booking_id) c
        UNION ALL
        SELECT (x.booking_date AT TIME ZONE 'Asia/Tokyo')::date, count(*)::integer
          FROM t, span, public.trial_bookings x
         WHERE t.with_trials
           AND x.tenant_id = p_tenant_id
           AND x.status <> 'キャンセル済み'
           AND x.booking_date >= (span.w0::timestamp AT TIME ZONE 'Asia/Tokyo')
           AND x.booking_date <  ((span.w1 + 1)::timestamp AT TIME ZONE 'Asia/Tokyo')
         GROUP BY 1
      ) u
     GROUP BY u.day
  ),
  uncapped AS (
    SELECT u.uncapped_date AS day
      FROM public.booking_uncapped_days u, span
     WHERE u.tenant_id = p_tenant_id
       AND u.uncapped_date BETWEEN span.w0 AND span.w1
  ),
  -- 日ごとの曜日の上限。曜日の指定が無ければ共通（daily_booking_limit）。
  -- 曜日は 0=日曜〜6=土曜（isodow は 1=月曜〜7=日曜なので 7 で割った余り）
  days AS (
    SELECT g::date AS day,
           date_trunc('week', g::timestamp)::date AS wk,
           COALESCE((t.wd ->> (extract(isodow FROM g::date)::integer % 7)::text)::integer, t.lim) AS base
      FROM t, span, generate_series(span.w0, span.w1, interval '1 day') AS g
  ),
  -- 上限を増やした日: 増やせる曜日（曜日の上限が weekly_peak_limit より少ない）で、
  -- 曜日の上限を超えて入った日。上限を外した日は数えない
  raised AS (
    SELECT d.day, d.wk
      FROM days d JOIN counts c ON c.day = d.day, t
     WHERE t.peak IS NOT NULL AND t.peak_days IS NOT NULL
       AND d.base IS NOT NULL AND d.base < t.peak
       AND c.n > d.base
       AND NOT EXISTS (SELECT 1 FROM uncapped x WHERE x.day = d.day)
  )
  SELECT d.day,
         CASE
           WHEN EXISTS (SELECT 1 FROM uncapped x WHERE x.day = d.day) THEN NULL
           WHEN d.base IS NULL THEN NULL
           WHEN t.peak IS NULL OR t.peak_days IS NULL OR t.peak <= d.base THEN d.base
           WHEN (SELECT count(*) FROM raised r WHERE r.wk = d.wk AND r.day <> d.day) < t.peak_days
             THEN t.peak
           ELSE d.base
         END,
         COALESCE((SELECT c.n FROM counts c WHERE c.day = d.day), 0)
    FROM t, days d
   WHERE d.day BETWEEN from_date AND to_date
   ORDER BY 1;
$fn$;
REVOKE ALL ON FUNCTION public.tenant_member_day_limits(uuid, date, date, uuid) FROM PUBLIC, anon, authenticated;

-- ── (3) 残り枠（その日に予約しているお客様だけに見せる数） ─────────────────
-- 本番の定義（2026-12-27。20261028010000 と同じ）から1か所だけ変えた:
--   合計の残りを「合計 − 会員 − 体験」で数える（tenant_day_total_reached と同じ数え方）。
--   今までは「合計 − booked − 体験」。設定 ON の店は booked に体験が入るので、体験を2回引いてしまう。
--   設定 OFF の店は booked＝会員の件数（tenant_day_booking_count と同じ数え方）なので答えは変わらない。
CREATE OR REPLACE FUNCTION public.get_tenant_daily_limit_left(
  p_tenant_id uuid,
  from_date date,
  to_date date
)
RETURNS TABLE(limit_date date, left_count integer)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  v_limit integer;
  v_total integer;
  v_weekdays jsonb;
BEGIN
  IF p_tenant_id IS NULL OR from_date IS NULL OR to_date IS NULL
     OR to_date < from_date OR to_date > from_date + 92 THEN
    RETURN;
  END IF;

  IF v_uid IS NULL OR NOT public.is_tenant_member(p_tenant_id, v_uid) THEN
    RETURN;
  END IF;

  SELECT t.daily_booking_limit, t.daily_total_limit, NULLIF(t.daily_booking_limit_weekdays, '{}'::jsonb)
    INTO v_limit, v_total, v_weekdays
    FROM public.tenants t WHERE t.id = p_tenant_id;
  IF v_limit IS NULL AND v_total IS NULL AND v_weekdays IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT l.day,
         GREATEST(0, LEAST(
           CASE WHEN l.member_limit IS NULL THEN 2147483647
                ELSE l.member_limit - l.booked END,
           CASE WHEN v_total IS NULL THEN 2147483647
                ELSE v_total - public.tenant_day_booking_count(p_tenant_id, l.day)
                             - public.tenant_day_trial_count(p_tenant_id, l.day) END
         ))::integer
    FROM public.tenant_member_day_limits(p_tenant_id, from_date, to_date, NULL) l
   WHERE NOT EXISTS (
     SELECT 1 FROM public.booking_uncapped_days u
      WHERE u.tenant_id = p_tenant_id AND u.uncapped_date = l.day
   )
     AND (l.member_limit IS NOT NULL OR v_total IS NOT NULL)
   ORDER BY 1;
END;
$fn$;
REVOKE ALL ON FUNCTION public.get_tenant_daily_limit_left(uuid, date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_tenant_daily_limit_left(uuid, date, date) TO authenticated;
