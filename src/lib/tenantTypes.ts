// テナント（ジム）の型。
//
// 🔴 lib に置くのは、**lib が hooks に依存しないため**。
//    もともと `useTenant.ts` にあり、`gymDisplaySettings.ts` /
//    `subscriptionStatus.ts` がそこから import していた。
//    向きが逆だと、lib を型検査するだけで hooks とコンポーネントの木が
//    丸ごと引きずり込まれる（tsconfig.strict.json を入れたときに判明）。
//
// 取得やキャッシュの仕組みは `@/hooks/useTenant` のまま。ここは形だけ。

export interface Tenant {
  id: string;
  gym_name: string;
  gym_name_short: string | null;
  business_type: string;
  logo_url: string | null;
  primary_color: string;
  address: string | null;
  phone: string | null;
  email: string | null;
  website_url: string | null;
  /**
   * 営業時間。曜日別（`days`）と定休日を持てる。解釈は `src/lib/businessHours.ts`。
   * `start`/`end` は**開いている曜日全体を包む包絡線**（`days` を知らない古いアプリ版が
   * 端末に残るため、そこを狭めると取れるはずの枠が消える）。
   */
  operating_hours: import("@/lib/businessHours").OperatingHours;
  slot_duration_minutes: number;
  /** 予約と予約の間に必ず空ける時間（分）。既定15分。予約の重複判定に使う（60分セッション+この値）*/
  booking_buffer_minutes: number;
  /**
   * 同じ時間帯に受けられる予約の数（ベッド数・施術者数など）。既定1＝同時1件のみ。
   * ブロック枠はこの数に関係なく店全体を塞ぐ（mem/features/booking-capacity.md）。
   */
  booking_capacity: number;
  booking_cutoff_type: string;
  /** 同時受入数を店が確認済みか。null=未確認 / undefined=列が読めない */
  booking_capacity_confirmed_at?: string | null;
  booking_cutoff_hours: number;
  same_day_cancel_penalty_enabled: boolean;
  /**
   * 当日の予約を、同じ日の後ろの時間へお客様がアプリから変更できるか（2026-11-07）。既定 false。
   * 消化しない。判定は `src/lib/sameDayReschedule.ts`、動かすのは DB の `move_booking_later_today`。
   * undefined＝列がまだ読めない環境（出さない）。
   */
  same_day_later_reschedule_enabled?: boolean;
  /**
   * 体験予約だけ、予定表の「時間ブロック」（blocked_slots）を無視して受けるか。既定 false。
   * 会員予約・店の代理予約・ドロップインには効かない。
   * 同時受入数・営業時間・予約の締切は true でもそのまま効く。
   */
  trial_ignores_blocked_slots: boolean;
  /**
   * 次回分の入金を確認するまで、次回分（次のサイクル窓）の予約を受け付けないか。既定 false。
   * 🔴 店側の代理予約には効かない。体験・ドロップインは無関係。
   * 規則は `src/lib/nextCyclePayment.ts`、最終判定は DB（GB009）。
   */
  next_cycle_payment_required?: boolean;
  /**
   * 上の設定を ON にした日（yyyy-MM-dd）。
   * 🔴 **この日までに始まっていたサイクル窓は「払い済み」扱い**にする。
   * 無いと ON にした瞬間に在籍会員が全員まとめて止まる。
   */
  next_cycle_payment_required_since?: string | null;
  /**
   * お客様の予約カレンダーの日付の下に「残N」（その日あと何回入れられるか）を出すか。既定 false。
   * 数え方は `src/lib/dayRemainingSlots.ts`。ON の店だけ、開いている間1分ごとに読み直す。
   */
  show_remaining_slots?: boolean;
  /**
   * お客様に案内する「開始の何分前から来てよいか」（分）。null=案内を出さない。
   * 予約完了画面・ホームの次回の予約・体験予約の完了画面に「ご来店は 13:55 以降にお願いします」を出す
   * （`src/lib/arrivalGuide.ts`）。undefined=列がまだ読めない環境（出さない）。
   */
  arrival_lead_minutes?: number | null;
  /**
   * お客様に伝える「ご来店前のお願い」（2026-10-27・src/lib/preVisitNote.ts）。
   * 予約完了画面・ホームの次回の予約・体験予約の完了画面に出す。null=出さない
   */
  pre_visit_note?: string | null;
  /**
   * お客様の予約画面のいちばん上に出す「予約画面のご案内」（2026-11-14・src/lib/bookingPageNote.ts）。
   * 会員の予約画面だけに出す（体験・ドロップインには出さない）。null=出さない
   */
  booking_page_note?: string | null;
  /**
   * ホーム画面の「アクティブ顧客」の数え方。既定 "enrolled"（在籍の全員＝今まで通り）。
   * "next_booking" は今日以降に予約がある人だけ。判定は `src/lib/activeClients.ts`。
   */
  active_client_basis?: string;
  /**
   * 最後の来店からこの日数が経ち次の予約も無い人を「離れている」とみなす。既定 14。
   * 「フォローが必要な顧客」も同じ値を使う（数字を2か所に持たない）。
   */
  follow_up_after_days?: number;
  /** トレーナーのホーム画面に「フォローが必要な顧客」を表示するか。既定true */
  show_retention_alerts: boolean;
  /** 毎朝、その日の予約一覧をオーナー/トレーナーへプッシュ通知するか。既定true */
  daily_summary_enabled: boolean;
  /**
   * 1日に受ける予約の上限件数（体験・ドロップイン含む）。null=上限なし。
   * 達した日はお客様側の受付を自動で終了する（`src/lib/bookingClosedDays.ts`）。
   * 🔴 店側の代理予約には効かない。undefined=列がまだ読めない環境。
   */
  daily_booking_limit?: number | null;
  /**
   * 体験も含めた1日の合計の上限（会員の予約＋体験・ドロップイン）。null=上限なし。
   * 達した日は会員の自己予約も体験予約も受け付けない（判定は DB の `tenant_day_total_reached`）。
   * 会員の上限（daily_booking_limit）より大きくすると、その差の分だけ体験を受けられる。
   * 「その日だけ上限を外す」日は外れる。undefined=列がまだ読めない環境（上限なし）。
   */
  daily_total_limit?: number | null;
  /**
   * 週（月曜〜日曜）に `weekly_peak_days` 日まで、会員の1日の上限をこの人数に増やす（2026-10-22）。
   * その週に、その曜日の上限を超えて入った日が `weekly_peak_days` 日になったら、残りの日は曜日の上限
   * （曜日ごとの上限が無ければ daily_booking_limit。数え方は 2026-10-28 に改めた・src/lib/weeklyPeak.ts）。
   * どちらかが null なら増やさない（今まで通り）。判定は DB の `tenant_member_day_limits`。
   */
  weekly_peak_limit?: number | null;
  /** 会員の1日の上限を weekly_peak_limit に増やせる日数（週に）。null=増やさない */
  weekly_peak_days?: number | null;
  /**
   * 曜日ごとの会員の1日の上限（2026-10-28）。`{"0": 4, "2": 6}`（0=日曜〜6=土曜）。
   * キーの無い曜日は daily_booking_limit。null=全曜日共通（今まで通り）。解釈は `src/lib/weekdayLimits.ts`、
   * 判定は DB の `tenant_member_day_limits`。体験込みの合計（daily_total_limit）は全曜日同じ
   */
  daily_booking_limit_weekdays?: Record<string, number> | null;
  /**
   * 会員の1日の上限（daily_booking_limit・曜日ごとの上限・週の多い日）に、体験・ドロップインも
   * 数えるか（2026-12-27）。true=会員は体験も含めた人数で締め切り、合計の上限（daily_total_limit）
   * までの残りは体験だけが予約できる。false=会員だけで数える（今まで通り）。
   * 判定は DB の `tenant_member_day_limits`（予定表の「n/◯人」は src/hooks/useDayReception.ts の写し）
   */
  daily_limit_counts_trials?: boolean;
  /**
   * 担当のいる予約メニュー（例: ピラティス）の担当のシフトの時間を、そのメニュー専用にするか（2026-10-28）。
   * true=専用（担当のいない予約・体験を受けない）/ false=先着順。判定は DB（src/lib/bookingMenus.ts）
   */
  menu_staff_hours_exclusive?: boolean;
  /** ジムのLINE連絡先URL。null/空なら「LINEで連絡」ボタンを表示しない */
  line_url: string | null;
  /** Googleの口コミ投稿ページURL。null/空なら口コミ依頼バナーを表示しない */
  google_review_url: string | null;
  /** ダッシュボード上部の統計カード表示可否（各既定true） */
  show_stat_today_sessions: boolean;
  show_stat_active_clients: boolean;
  show_stat_month_sessions: boolean;
  show_stat_month_revenue: boolean;
  /** トレーナーのホーム画面の各セクション表示可否（各既定true） */
  show_today_schedule: boolean;
  show_trial_followup_alert: boolean;
  show_renewal_alerts: boolean;
  show_counseling_responses: boolean;
  show_revenue_chart: boolean;
  show_utilization_heatmap: boolean;
  /**
   * メニュー（サイドバー/モバイル下部ナビ）の各タブ表示可否（各既定true）。
   * ホーム・顧客・予約・設定は隠すと操作不能になり得るため対象外。
   * 非表示はメニューから消えるだけで、機能自体や他画面からの遷移は生きている。
   */
  show_nav_messages: boolean;
  show_nav_exercises: boolean;
  show_nav_counseling: boolean;
  show_nav_announcements: boolean;
  show_nav_videos: boolean;
  show_nav_notifications: boolean;
  show_nav_trial_followups: boolean;
  /** 体験予約ページの案内カード見出し。null/空なら既定文言を表示 */
  trial_info_title: string | null;
  /** 体験予約ページの案内カード説明文。null/空なら既定文言を表示 */
  trial_info_body: string | null;
  /**
   * 体験トレーニングの料金（税込・円）。
   * null は「料金を表示しない」。**0（無料と明示する）とは別**。
   */
  trial_price_yen: number | null;
  /**
   * お客様に見せるキャンセルについての案内。
   * null/空なら**何も表示しない**（既定文は持たない。店ごとに方針が違うため）。
   */
  cancel_policy_body: string | null;
  /**
   * キャンセルについての案内を、当日の予約のキャンセルと、当日の予約を明日以降へ変える確認のときだけ出すか
   * （2026-11-07）。既定 false＝予約画面の上とキャンセルの確認に出す（今まで通り）。
   * 判定は `src/lib/cancelPolicyDisplay.ts`。undefined＝列がまだ読めない環境（今まで通り）。
   */
  cancel_policy_same_day_only?: boolean;
  /**
   * 何日先まで予約を受け付けるか。null = 未設定で、画面ごとの従来の上限に従う
   * （会員は1ヶ月・公開ページは10日）。解釈は `src/lib/bookingWindow.ts`。
   */
  booking_window_days: number | null;
  /**
   * 体験予約（公開ページ・メニューの体験）だけの「何日先まで」（2026-11-08）。
   * null = booking_window_days と同じ（それも未設定なら10日）。会員の予約には効かない。`src/lib/bookingWindow.ts`
   */
  trial_booking_window_days?: number | null;
  /** 予約確認メールに足す、店からの案内。null/空なら何も足さない。 */
  booking_email_note: string | null;
  /** 前日リマインドメールに足す、店からの案内。null/空なら何も足さない。 */
  reminder_email_note: string | null;
  /**
   * 体験の確認・リマインドメールの「キャンセル・変更」欄の文章。
   * null/空なら従来の固定文（ジムのメールアドレスへの案内）。
   * 🔴 設定時は**この文章だけ**を出す（アドレスのリンクも自動では足さない）。
   */
  trial_email_cancel_note: string | null;
  invite_code?: string;
  status: string;
  gymboard_plan: string;
  max_customers: number | null;
  subscription_status?: string | null;
  trial_ends_at?: string | null;
}
