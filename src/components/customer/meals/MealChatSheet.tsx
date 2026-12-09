import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Bot, Maximize2, Send } from "lucide-react";
import { toast } from "sonner";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { DumbbellLoader } from "@/components/ui/dumbbell-loader";
import { MealChatLog } from "@/components/meals/MealChatLog";
import { MealPhotoViewer } from "@/components/meals/MealPhotoViewer";
import {
  MEAL_CHAT_MAX_CHARS, fetchMealChat, sendMealChat,
  type MealChatErrorCode, type MealChatMessage, type MealChatUpdate,
} from "@/lib/mealChat";

/**
 * 食事ごとの AI との会話（お客様の画面・2026-12-02）。
 *
 * 量・味付け・残した分などを伝えると、AI が記録（料理・数字・アドバイス）を直す。栄養の質問にも答える。
 * 分析のあと AI が質問していれば、それが最初の発言として出る。
 *
 * 🔴 キーボード: 画面の下から出る板（Sheet）。高さは画面の 85%（% は今見えている画面の高さに付いてくる。
 *    iOS はキーボードが出ると WebView ごと縮む＝入力欄がキーボードのすぐ上に来る。mem/features/messaging.md）
 *
 * 🔴 呼ぶ側は `key={食事の id}` で作り直すこと（別の食事を開いたら、前の食事の会話・送信中・入力を持ち越さない。
 *    以前は板を使い回していて、A の返事が B の会話に入り、A の文が B の入力欄に戻った＝レビューの指摘・2026-12-02）
 */
interface MealChatSheetProps {
  /**
   * 話す食事（閉じたあとも、閉じる動きのあいだは持っておく）。
   * photos は食事の写真（署名つき URL。文章だけの記録は空・無し）。見出しに小さく出して、押すと全体を見られる
   * （AI の質問に答えるとき、写真を見ながら答えられるように。2026-12-09 宗本さん「それお願いします」）
   */
  meal: { id: string; label: string; photos?: string[] } | null;
  open: boolean;
  onClose: () => void;
  /** AI が記録を直した */
  onMealUpdated: (mealId: string, update: MealChatUpdate) => void;
  /** 会話が増えた（一覧の「AIから質問があります」を消すため） */
  onMessagesChanged: (mealId: string, messages: MealChatMessage[]) => void;
}

const ERROR_KEYS: Record<MealChatErrorCode, string> = {
  chat_limit_meal: "meals.chat.limitMeal",
  chat_limit_day: "meals.chat.limitDay",
  not_analyzed: "meals.chat.notAnalyzed",
  ai_busy: "meals.chat.busy",
  ai_credit: "meals.chat.busy",
  failed: "meals.chat.failed",
};

export const MealChatSheet = ({ meal, open, onClose, onMealUpdated, onMessagesChanged }: MealChatSheetProps) => {
  const { t } = useTranslation();
  const [messages, setMessages] = useState<MealChatMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const messagesRef = useRef<MealChatMessage[]>([]);
  const mealId = meal?.id ?? null;
  const photos = meal?.photos ?? [];
  // 写真の全体表示で最初に出す写真（null なら閉じている）
  const [viewerAt, setViewerAt] = useState<number | null>(null);
  // 🔴 全体表示は板の「中」に出す。板の外（body）に出すと、Radix が「外」と見なして、押せない・押すと板が閉じる
  const [contentEl, setContentEl] = useState<HTMLDivElement | null>(null);

  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  useEffect(() => {
    if (!mealId) return;
    let alive = true;
    fetchMealChat(mealId).then((rows) => {
      if (!alive) return;
      // 読み込みのあいだに送った発言があれば、後ろに残す
      setMessages((cur) => [...rows, ...cur.filter((m) => m.id.startsWith("local-"))]);
      setLoading(false);
    });
    return () => { alive = false; };
  }, [mealId]);

  // 新しい発言が見えるところまで送る
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, sending]);

  // 会話を読み込んでいるあいだは送らない（読み込み前の空の会話に足して、これまでの会話が見えなくなるため）
  const canSend = !!mealId && !loading && !sending && input.trim().length > 0;

  const send = async () => {
    if (!mealId || !canSend) return;
    const text = input.trim();
    const now = new Date().toISOString();
    const mine: MealChatMessage = {
      id: `local-${now}`, meal_id: mealId, role: "user", content: text, updated_meal: false, created_at: now,
    };
    setMessages((cur) => [...cur, mine]);
    setInput("");
    setSending(true);
    const res = await sendMealChat(mealId, text);
    setSending(false);
    // （=== false で見る。tsconfig.app.json は strict でないので !res.ok では型が絞れない）
    if (res.ok === false) {
      // 送れなかった発言は消して、書いた文は入力欄に戻す（もう一度送れるように。送っているあいだ入力欄は押せない）
      setMessages((cur) => cur.filter((m) => m.id !== mine.id));
      setInput(text);
      toast.error(t(ERROR_KEYS[res.code]));
      return;
    }
    const reply: MealChatMessage = {
      id: `local-${now}-ai`, meal_id: mealId, role: "assistant", content: res.reply,
      updated_meal: res.updated, created_at: new Date().toISOString(),
    };
    setMessages((cur) => [...cur, reply]);
    onMessagesChanged(mealId, [...messagesRef.current, reply]);
    if (res.updated && res.meal) {
      onMealUpdated(mealId, res.meal);
      toast.success(t("meals.chat.updatedToast"));
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    // スマホは Enter で改行（送信はボタン）。PC は Enter で送信・Shift+Enter で改行（お店とのチャットと同じ）
    const isMobile = /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent);
    if (e.key === "Enter" && !e.shiftKey && !isMobile && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void send();
    }
  };

  return (
    <Sheet open={open && !!meal} onOpenChange={(o) => { if (!o) onClose(); }}>
      <SheetContent
        ref={setContentEl}
        side="bottom"
        className="h-[85%] p-0 gap-0 flex flex-col rounded-t-2xl sm:max-w-lg sm:mx-auto"
        // 開いたときに入力欄へ移らない（スマホでキーボードが出て、AI の質問が隠れるため。書くときに押してもらう）
        onOpenAutoFocus={(e) => e.preventDefault()}
        // 写真の全体表示を開いているときの Escape は、全体表示だけを閉じる（板まで閉じない。全体表示が自分で閉じる）
        onEscapeKeyDown={(e) => {
          if (viewerAt !== null) e.preventDefault();
        }}
      >
        <SheetHeader className="px-4 pt-4 pb-3 pr-12 text-left border-b border-border space-y-0">
          <div className="flex items-center gap-3">
            <div className="min-w-0 flex-1 space-y-0.5">
              <SheetTitle className="text-base flex items-center gap-1.5">
                <Bot className="w-4 h-4 text-accent" />
                {t("meals.chat.title")}
              </SheetTitle>
              {/* 2026-12-09 宗本さん「このやりとりはトレーナーも見られます の文字無くして」＝ここには食事の名前（種類・日時）だけ。
                  トレーナーのお客様詳細では、これまで通りやりとりが読める（ClientMealCard） */}
              <SheetDescription className="text-xs">{meal?.label}</SheetDescription>
            </div>
            {photos.length > 0 && (
              // 食事の写真（小さく）。押すと、切り取らずに全体が見られる。見出しの中なので、会話の高さは減らない
              <button
                type="button"
                onClick={() => setViewerAt(0)}
                aria-label={t("meals.photoViewer.open")}
                data-testid="meal-chat-photo"
                className="relative shrink-0 w-12 h-12 rounded-lg overflow-hidden border border-border bg-muted"
              >
                <img src={photos[0]} alt="" className="w-full h-full object-cover" />
                <span
                  aria-hidden="true"
                  className="absolute bottom-0.5 right-0.5 flex items-center gap-0.5 bg-foreground/70 text-primary-foreground rounded-full px-1 py-0.5 text-[10px] font-medium leading-none tabular-nums"
                >
                  <Maximize2 className="w-2.5 h-2.5" />
                  {photos.length > 1 ? photos.length : null}
                </span>
              </button>
            )}
          </div>
        </SheetHeader>

        <div ref={scrollRef} className="flex-1 overflow-y-auto px-4 py-3 space-y-3">
          <p className="text-xs text-muted-foreground bg-accent/5 rounded-lg p-3 leading-relaxed">{t("meals.chat.intro")}</p>
          {loading ? (
            <div className="flex justify-center py-6"><DumbbellLoader className="w-5 h-5 text-muted-foreground" /></div>
          ) : (
            <MealChatLog messages={messages} viewer="customer" />
          )}
          {sending && (
            <div className="flex items-center gap-2 text-xs text-muted-foreground" role="status">
              <DumbbellLoader className="w-4 h-4" />
              {t("meals.chat.thinking")}
            </div>
          )}
        </div>

        <div
          className="border-t border-border px-3 pt-2 flex items-end gap-2"
          style={{ paddingBottom: "max(0.5rem, env(safe-area-inset-bottom))" }}
        >
          <textarea
            value={input}
            maxLength={MEAL_CHAT_MAX_CHARS}
            rows={1}
            aria-label={t("meals.chat.placeholder")}
            placeholder={t("meals.chat.placeholder")}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            disabled={sending}
            className="flex-1 bg-secondary rounded-xl px-4 py-2.5 text-sm outline-none focus:ring-2 focus:ring-accent/30 transition-all placeholder:text-muted-foreground resize-none overflow-y-auto"
            style={{ maxHeight: 120 }}
          />
          <button
            type="button"
            aria-label={t("meals.chat.sendAria")}
            onClick={() => void send()}
            disabled={!canSend}
            className="w-10 h-10 rounded-xl accent-gradient flex items-center justify-center text-accent-foreground disabled:opacity-40 transition-opacity shadow-sm shrink-0"
          >
            <Send className="w-4 h-4" />
          </button>
        </div>

        {viewerAt !== null && photos.length > 0 && contentEl && (
          <MealPhotoViewer
            container={contentEl}
            urls={photos}
            startIndex={viewerAt}
            onClose={() => setViewerAt(null)}
            alt={(n, count) => (count > 1 ? t("meals.mealPhotoNumberAlt", { n, count }) : t("meals.mealPhotoAlt"))}
          />
        )}
      </SheetContent>
    </Sheet>
  );
};
