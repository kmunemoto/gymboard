-- ============================================================================
-- 食事の AI の分析: 失敗したらサーバーが自動で分析し直す・仮の数字を記録に入れない・
-- AI の残高切れを運営に知らせる（2026-12-04）
--
-- 起きたこと（2026-12-04）: Lovable のクレジット（ワークスペース全体の残高）が 0 になり、
--   AI Gateway が全部の呼び出しを 402（Not enough credits）で断った。アプリは分析に失敗すると
--   **仮の数字（500kcal・P20・F15・C60・食物繊維5）を記録に書く**作りだったので、
--   12/4 6:37 からのお客様の食事がすべて 500kcal になり、1日の合計も狂った。
--   402 は AI Gateway の記録に残らず、お客様から連絡が来る（13時すぎ）まで誰も気づけなかった。
--   宗本さん「進めて」（①サーバーで自動でやり直す ②残高切れを知らせる ③仮の数字をやめる）。
--
-- 1) meals に「分析の失敗」の印（付ける・消すのはサーバーだけ）
--    analysis_failed_at: 分析に失敗した時刻（最初の1回）。NULL = 失敗していない・直った
--    analysis_error:     何で失敗したか（ai_credit・ai_busy・ai_failed・invalid・error・stalled・app_fallback）
--    analysis_retries:   サーバーのやり直しが、残高切れ・混雑以外で失敗した回数（2回で止める）
--    analysis_retry_at:  サーバーがやり直しを始めた時刻（同じ食事を同時に2回やらない）
--
-- 2) 古いアプリが書く「仮の数字」を受け付けない（BEFORE トリガー meals_guard_analysis）
--    アプリの更新を待たずに、いま出ている全部のアプリで効かせるため。
--    - サーバーが分析を終えていた（アプリが結果を受け取れなかっただけ）→ 仮の数字を捨て、分析の結果を残す
--      （お客様の 11/26・12/3 の2件がこれ。料理の内訳は残っていたのに 500kcal で上書きされていた）
--    - サーバーが失敗を記録していた → 仮の数字を捨てる（古いアプリは「AI分析中...」のまま。サーバーが分析し直す）
--    - それ以外（サーバーに届かなかった等）→ 今まで通り受け取る（印が無く、分析し直す手がかりが無いため）
--    🔴 印の4列はアプリから書かせない（INSERT では空・UPDATE では前のまま）。
--       アプリが印を付けられると、回数の上限（reserve_meal_ai_call）を通らずに、サーバーに何度でも分析させられる
--
-- 3) 10分ごとにサーバーが分析し直す（pg_cron → analyze-meal。x-cron-secret）
--    claim_meal_analysis_retries:
--      a) 止まったままの分析（分析の予約から10分たっても、結果も失敗の印も無い。関数が時間切れで落ちた等）に印を付ける
--      b) 印のある食事を最大4件、「やり直し中」（analysis_retry_at）にして返す
--         対象: 失敗して14日以内・やり直しの失敗が2回未満・9分以内に始めていない・持ち主がいる・
--               直しようのない失敗（invalid: 写真のパスが壊れている・写真も文章も無い）ではない
--         順番: まだやり直していない食事 → やり直しが古い順（同じ食事ばかり選んで、ほかを待たせない）
--    残高切れ（402）・混雑（429）は回数に数えない（AI が戻れば必ず分析し直す）
--    analyze-meal は「cron がいま予約した食事」しかやり直さない（秘密が漏れても、それ以上には使えない）
--
-- 4) 運用の知らせ（ops_alert_recipients・ops_alert_state・note_ops_outage・resolve_ops_outage）
--    AI が残高切れで断ったら、運営（宗本さん）のスマホに知らせる。始まったとき1回・その後6時間ごと・戻ったとき1回。
--    🔴 宛先は本番で入れる（リポジトリは public。ここには誰の ID も書かない）
--
-- 5) いまある仮の数字の行に印を付ける（3 で分析し直される）
--
-- 見張り: src/test/mealAnalysisRetry.test.ts
-- ============================================================================

-- ---- 1) 失敗の印 ------------------------------------------------------------
ALTER TABLE public.meals ADD COLUMN IF NOT EXISTS analysis_failed_at timestamptz;
ALTER TABLE public.meals ADD COLUMN IF NOT EXISTS analysis_error text;
ALTER TABLE public.meals ADD COLUMN IF NOT EXISTS analysis_retries integer NOT NULL DEFAULT 0;
ALTER TABLE public.meals ADD COLUMN IF NOT EXISTS analysis_retry_at timestamptz;

ALTER TABLE public.meals DROP CONSTRAINT IF EXISTS meals_analysis_error_len;
ALTER TABLE public.meals
  ADD CONSTRAINT meals_analysis_error_len CHECK (analysis_error IS NULL OR char_length(analysis_error) <= 40);

CREATE INDEX IF NOT EXISTS meals_analysis_failed_idx
  ON public.meals (analysis_failed_at) WHERE analysis_failed_at IS NOT NULL;

-- 分析の予約を食事から引く（3a の「止まったままの分析」を探す）
CREATE INDEX IF NOT EXISTS meal_ai_usage_meal_idx ON public.meal_ai_usage (meal_id, kind, created_at);

-- アプリが分析に失敗したときに書く「仮の数字」の説明文（src/locales/*.json の meals.dummyFeedback・5言語）。
-- アプリ側の写し: src/lib/mealAnalysisState.ts・サーバー側の写し: supabase/functions/_shared/mealDummy.ts（テストが一致を見張る）
CREATE OR REPLACE FUNCTION public.is_meal_dummy_feedback(_feedback text)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
  SELECT coalesce(_feedback IN (
    'AI分析に一時的に接続できませんでした。ダミーデータを表示しています。',
    'Couldn''t connect to AI analysis temporarily. Showing sample data.',
    'AI 분석에 일시적으로 연결할 수 없습니다. 샘플 데이터를 표시하고 있습니다.',
    '暂时无法连接 AI 分析。正在显示示例数据。',
    '暫時無法連接 AI 分析。正在顯示範例資料。'
  ), false);
$function$;

-- 文字列を見分けるだけ（何も読まない）。トリガーがお客様の権限で呼ぶので、ログインした人も呼べる
REVOKE ALL ON FUNCTION public.is_meal_dummy_feedback(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_meal_dummy_feedback(text) TO anon, authenticated, service_role;

-- ---- 2) 古いアプリの仮の数字を受け付けない・印をアプリから書かせない ------------
CREATE OR REPLACE FUNCTION public.meals_guard_analysis()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
BEGIN
  -- サーバー（service_role）・DB の管理（postgres・cron）の書き込みはそのまま通す
  IF current_user NOT IN ('authenticated', 'anon') THEN
    RETURN NEW;
  END IF;

  -- 🔴 失敗の印はアプリから書かせない（付けられると、回数の上限を通らずにサーバーへ分析させられる）
  IF TG_OP = 'INSERT' THEN
    NEW.analysis_failed_at := NULL;
    NEW.analysis_error := NULL;
    NEW.analysis_retries := 0;
    NEW.analysis_retry_at := NULL;
    RETURN NEW;
  END IF;

  NEW.analysis_failed_at := OLD.analysis_failed_at;
  NEW.analysis_error := OLD.analysis_error;
  NEW.analysis_retries := OLD.analysis_retries;
  NEW.analysis_retry_at := OLD.analysis_retry_at;

  -- 古いアプリの「AI に繋がらなかったので仮の数字（500kcal）」
  IF public.is_meal_dummy_feedback(NEW.feedback) AND NOT public.is_meal_dummy_feedback(OLD.feedback) THEN
    IF OLD.analyzed THEN
      -- サーバーが分析を終えていた（アプリが結果を受け取れなかっただけ）: 分析の結果を残す
      NEW.meal_type := OLD.meal_type;
      NEW.calories := OLD.calories;
      NEW.protein := OLD.protein;
      NEW.fat := OLD.fat;
      NEW.carbs := OLD.carbs;
      NEW.fiber := OLD.fiber;
      NEW.feedback := OLD.feedback;
      NEW.dishes := OLD.dishes;
      NEW.analyzed := OLD.analyzed;
    ELSIF OLD.analysis_failed_at IS NOT NULL THEN
      -- サーバーが失敗を記録した: 仮の数字は入れない（サーバーが分析し直す）。
      -- 食事の種類（お客様が選んだもの）だけ受け取る（やり直しの手がかりになる）
      NEW.calories := OLD.calories;
      NEW.protein := OLD.protein;
      NEW.fat := OLD.fat;
      NEW.carbs := OLD.carbs;
      NEW.fiber := OLD.fiber;
      NEW.feedback := OLD.feedback;
      NEW.dishes := OLD.dishes;
      NEW.analyzed := OLD.analyzed;
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS meals_guard_analysis ON public.meals;
CREATE TRIGGER meals_guard_analysis
  BEFORE INSERT OR UPDATE ON public.meals
  FOR EACH ROW EXECUTE FUNCTION public.meals_guard_analysis();

-- 分析に失敗した印を付ける（analyze-meal が呼ぶ）。分析済みの記録には付けない（前の結果を残す）。
-- _count_retry: サーバーのやり直しの失敗として数える（残高切れ・混雑は数えない。関数側で決める）
CREATE OR REPLACE FUNCTION public.mark_meal_analysis_failed(_meal_id uuid, _error text, _count_retry boolean DEFAULT false)
 RETURNS void
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  UPDATE public.meals
     SET analysis_failed_at = coalesce(analysis_failed_at, now()),
         analysis_error = left(coalesce(_error, 'error'), 40),
         analysis_retries = analysis_retries + CASE WHEN _count_retry THEN 1 ELSE 0 END
   WHERE id = _meal_id
     AND (NOT analyzed OR public.is_meal_dummy_feedback(feedback));
$function$;

REVOKE ALL ON FUNCTION public.mark_meal_analysis_failed(uuid, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mark_meal_analysis_failed(uuid, text, boolean) TO service_role;

-- ---- 3) やり直す食事を選ぶ（pg_cron が10分ごとに呼ぶ）---------------------------
CREATE OR REPLACE FUNCTION public.claim_meal_analysis_retries(_limit integer DEFAULT 4)
 RETURNS TABLE(meal_id uuid)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  -- a) 止まったままの分析: 分析の予約から10分たっても、結果も失敗の印も無い（関数が時間切れで落ちた等）。
  --    古いアプリが仮の数字を書いた行もここで拾う（予約がある＝サーバーに届いていた）
  UPDATE public.meals m
     SET analysis_failed_at = now(),
         analysis_error = 'stalled'
   WHERE m.analysis_failed_at IS NULL
     AND (NOT m.analyzed OR public.is_meal_dummy_feedback(m.feedback))
     AND EXISTS (SELECT 1 FROM public.meal_ai_usage u
                  WHERE u.meal_id = m.id AND u.kind = 'analyze'
                    AND u.created_at < now() - interval '10 minutes'
                    AND u.created_at > now() - interval '14 days')
     AND NOT EXISTS (SELECT 1 FROM public.meal_ai_usage u
                      WHERE u.meal_id = m.id AND u.kind = 'analyze'
                        AND u.created_at >= now() - interval '10 minutes');

  -- b) 印のある食事を「やり直し中」にして返す（同時に2回やらない: SKIP LOCKED・9分の間を空ける）。
  --    まだやり直していない食事から、次にやり直しが古い順（止まっている間、同じ4件ばかり選ばない）
  RETURN QUERY
  UPDATE public.meals m
     SET analysis_retry_at = now()
   WHERE m.id IN (
     SELECT x.id FROM public.meals x
      WHERE x.analysis_failed_at IS NOT NULL
        AND x.analysis_failed_at > now() - interval '14 days'
        AND x.analysis_retries < 2
        AND x.user_id IS NOT NULL
        AND x.analysis_error IS DISTINCT FROM 'invalid'
        AND (x.analysis_retry_at IS NULL OR x.analysis_retry_at < now() - interval '9 minutes')
      ORDER BY x.analysis_retry_at NULLS FIRST, x.analysis_failed_at, x.id
      LIMIT least(greatest(coalesce(_limit, 4), 1), 10)
      FOR UPDATE SKIP LOCKED
   )
  RETURNING m.id;
END;
$function$;

REVOKE ALL ON FUNCTION public.claim_meal_analysis_retries(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_meal_analysis_retries(integer) TO service_role;

-- ---- 4) 運用の知らせ --------------------------------------------------------
-- 知らせを受け取る人（GymBoard を運営している人。ジムのオーナーのことではない）。本番で入れる
CREATE TABLE IF NOT EXISTS public.ops_alert_recipients (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.ops_alert_recipients ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ops_alert_recipients FROM anon;
REVOKE ALL ON public.ops_alert_recipients FROM authenticated;
GRANT ALL ON public.ops_alert_recipients TO service_role;

-- いま起きている障害（同じ知らせを何度も送らない）。kind: 'ai_credit'（AI の残高切れ）
CREATE TABLE IF NOT EXISTS public.ops_alert_state (
  kind text PRIMARY KEY,
  active boolean NOT NULL DEFAULT false,
  since timestamptz,
  last_alerted_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.ops_alert_state ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ops_alert_state FROM anon;
REVOKE ALL ON public.ops_alert_state FROM authenticated;
GRANT ALL ON public.ops_alert_state TO service_role;

-- 障害を見たとき。知らせるなら 'alert'（始まった）・'remind'（6時間たってもまだ）、知らせないなら 'quiet'
CREATE OR REPLACE FUNCTION public.note_ops_outage(_kind text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v public.ops_alert_state%ROWTYPE;
BEGIN
  IF _kind IS NULL OR _kind = '' THEN
    RAISE EXCEPTION 'bad_request' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.ops_alert_state (kind) VALUES (_kind) ON CONFLICT (kind) DO NOTHING;
  -- 同時に何本見ても、知らせるのは1本だけ
  SELECT * INTO v FROM public.ops_alert_state WHERE kind = _kind FOR UPDATE;

  IF NOT v.active THEN
    UPDATE public.ops_alert_state
       SET active = true, since = now(), last_alerted_at = now(), updated_at = now()
     WHERE kind = _kind;
    RETURN 'alert';
  END IF;

  IF v.last_alerted_at IS NULL OR v.last_alerted_at < now() - interval '6 hours' THEN
    UPDATE public.ops_alert_state SET last_alerted_at = now(), updated_at = now() WHERE kind = _kind;
    RETURN 'remind';
  END IF;

  RETURN 'quiet';
END;
$function$;

REVOKE ALL ON FUNCTION public.note_ops_outage(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.note_ops_outage(text) TO service_role;

-- 戻ったとき。障害が続いていたなら、始まった時刻を返す（知らせる）。続いていなければ NULL
CREATE OR REPLACE FUNCTION public.resolve_ops_outage(_kind text)
 RETURNS timestamptz
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_since timestamptz;
BEGIN
  UPDATE public.ops_alert_state
     SET active = false, updated_at = now()
   WHERE kind = _kind AND active
  RETURNING since INTO v_since;
  RETURN v_since;
END;
$function$;

REVOKE ALL ON FUNCTION public.resolve_ops_outage(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_ops_outage(text) TO service_role;

-- ---- 5) いまある仮の数字の行に印を付ける（10分ごとのやり直しで分析し直される）----
UPDATE public.meals
   SET analysis_failed_at = now(),
       analysis_error = 'app_fallback'
 WHERE public.is_meal_dummy_feedback(feedback)
   AND analysis_failed_at IS NULL;

-- ---- 3') 10分ごとのやり直し（pg_cron）----------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    RAISE NOTICE 'pg_cron が無いためスキップします';
    RETURN;
  END IF;

  -- 冪等: 既にあれば作り直さない（スケジュールを手で変えていたら尊重する）
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'retry-meal-analysis') THEN
    RAISE NOTICE 'retry-meal-analysis は既に登録済みです';
    RETURN;
  END IF;

  PERFORM cron.schedule(
    'retry-meal-analysis',
    '*/10 * * * *',
    $cron$
    SELECT net.http_post(
      -- 🔴 project ref を焼き込まない（見張り: src/test/messageNotification.test.ts）
      url := (SELECT decrypted_secret FROM vault.decrypted_secrets
               WHERE name = 'project_functions_url' LIMIT 1) || '/analyze-meal',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'x-cron-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'cron_secret' LIMIT 1)
      ),
      body := jsonb_build_object('mealId', c.meal_id),
      timeout_milliseconds := 150000
    )
    FROM public.claim_meal_analysis_retries(4) AS c;
    $cron$
  );
  RAISE NOTICE 'retry-meal-analysis を登録しました';
END $$;
