import { BookOpen, BrainCircuit, CheckCircle2, Eye, RotateCcw, ShieldAlert, XCircle } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import {
  ARENA_CHALLENGES,
  evaluateArenaChoice,
  METRIC_ZOO_SPACES,
} from '../../lib/counterexample-arena';
import {
  isCardDue,
  parseSrsStateMap,
  scheduleSrsCard,
  SRS_STORAGE_KEY,
  type SrsRating,
  type SrsStateMap,
  summarizeSrsDeck,
} from '../../lib/srs-engine';

interface PracticeClozeCard {
  id: string;
  slug: string;
  title: string;
  lang: 'fa' | 'en';
  prompt: string;
  promptHtml: string;
  answer: string;
  answerHtml: string;
  hint: string;
}

const RATING_BUTTONS: Array<{ rating: SrsRating; label: string; sub: string }> = [
  { rating: 1, label: 'دوباره', sub: '۱۰ دقیقه' },
  { rating: 2, label: 'سخت', sub: 'کوتاه' },
  { rating: 3, label: 'خوب', sub: 'استاندارد' },
  { rating: 4, label: 'آسان', sub: 'بلندمدت' },
];

export default function PracticeHub() {
  const [activeTab, setActiveTab] = useState<'srs' | 'arena'>('srs');
  const [lang, setLang] = useState<'fa' | 'en'>('fa');
  const [cards, setCards] = useState<PracticeClozeCard[]>([]);
  const [loadingDeck, setLoadingDeck] = useState(true);
  const [srsState, setSrsState] = useState<SrsStateMap>({});
  const [revealed, setRevealed] = useState(false);
  const [practiceOffset, setPracticeOffset] = useState(0);

  // Counterexample Arena state
  const [challengeIdx, setChallengeIdx] = useState(0);
  const [selectedSpaceId, setSelectedSpaceId] = useState<string | null>(null);
  const [arenaShowHint, setArenaShowHint] = useState(false);
  const [arenaScore, setArenaScore] = useState(0);

  useEffect(() => {
    try {
      setSrsState(parseSrsStateMap(window.localStorage.getItem(SRS_STORAGE_KEY)));
    } catch {}
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoadingDeck(true);
    fetch(`/api/practice-deck.json?lang=${lang}`)
      .then((res) => (res.ok ? res.json() : { cards: [] }))
      .then((data: { cards?: PracticeClozeCard[] }) => {
        if (cancelled) return;
        setCards(Array.isArray(data.cards) ? data.cards : []);
        setRevealed(false);
        setPracticeOffset(0);
      })
      .catch(() => {
        if (!cancelled) setCards([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingDeck(false);
      });
    return () => {
      cancelled = true;
    };
  }, [lang]);

  const cardIds = useMemo(() => cards.map((c) => c.id), [cards]);
  const summary = useMemo(() => summarizeSrsDeck(cardIds, srsState), [cardIds, srsState]);
  const dueCards = useMemo(
    () => cards.filter((c) => isCardDue(srsState[c.id])),
    [cards, srsState],
  );
  const activePool = dueCards.length > 0 ? dueCards : cards;
  const activeCard =
    activePool.length > 0 ? activePool[practiceOffset % activePool.length] : undefined;

  const handleRateCard = (rating: SrsRating) => {
    if (!activeCard) return;
    const nextCardState = scheduleSrsCard(srsState[activeCard.id], activeCard.id, rating);
    const nextMap: SrsStateMap = { ...srsState, [activeCard.id]: nextCardState };
    setSrsState(nextMap);
    try {
      window.localStorage.setItem(SRS_STORAGE_KEY, JSON.stringify(nextMap));
    } catch {}
    setRevealed(false);
    if (dueCards.length === 0) {
      setPracticeOffset((p) => p + 1);
    }
  };

  const challenge = ARENA_CHALLENGES[challengeIdx % ARENA_CHALLENGES.length];
  const arenaOutcome = selectedSpaceId
    ? evaluateArenaChoice(challenge, selectedSpaceId, 'fa')
    : null;

  const handlePickSpace = (spaceId: string) => {
    if (selectedSpaceId !== null) return;
    setSelectedSpaceId(spaceId);
    const res = evaluateArenaChoice(challenge, spaceId, 'fa');
    if (res.correct) setArenaScore((s) => s + 1);
  };

  const handleNextChallenge = () => {
    setChallengeIdx((i) => (i + 1) % ARENA_CHALLENGES.length);
    setSelectedSpaceId(null);
    setArenaShowHint(false);
  };

  return (
    <section className="practice-hub flex flex-col gap-4" dir="rtl" lang="fa" data-practice-hub>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
        <div className="flex flex-wrap gap-2" role="tablist" aria-label="بخش‌های تمرین">
          <button
            type="button"
            role="tab"
            data-practice-tab="srs"
            aria-selected={activeTab === 'srs'}
            onClick={() => setActiveTab('srs')}
            className={`inline-flex items-center gap-2 rounded-lg border px-3.5 py-2 text-sm font-semibold transition-colors ${
              activeTab === 'srs'
                ? 'border-primary bg-primary text-primary-foreground'
                : 'border-border bg-surface text-foreground hover:bg-accent'
            }`}
          >
            <BrainCircuit size={16} aria-hidden="true" />
            <span>مرور دوره‌ای (Spaced Repetition)</span>
          </button>
          <button
            type="button"
            role="tab"
            data-practice-tab="arena"
            aria-selected={activeTab === 'arena'}
            onClick={() => setActiveTab('arena')}
            className={`inline-flex items-center gap-2 rounded-lg border px-3.5 py-2 text-sm font-semibold transition-colors ${
              activeTab === 'arena'
                ? 'border-primary bg-primary text-primary-foreground'
                : 'border-border bg-surface text-foreground hover:bg-accent'
            }`}
          >
            <ShieldAlert size={16} aria-hidden="true" />
            <span>میدان مثال‌های نقض (Steen–Seebach)</span>
          </button>
        </div>

        {activeTab === 'srs' && (
          <div className="flex items-center gap-1.5">
            {(['fa', 'en'] as const).map((l) => (
              <button
                key={l}
                type="button"
                aria-pressed={lang === l}
                onClick={() => setLang(l)}
                className={`rounded-md border px-2.5 py-1 text-xs font-semibold ${
                  lang === l
                    ? 'border-primary bg-primary/15 text-primary'
                    : 'border-border bg-surface text-muted-foreground'
                }`}
              >
                {l === 'fa' ? 'فارسی' : 'English'}
              </button>
            ))}
          </div>
        )}
      </div>

      {activeTab === 'srs' ? (
        <div data-practice-panel="srs" className="flex flex-col gap-4">
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            <div className="rounded-lg border border-border bg-surface p-3">
              <div className="text-xs text-muted-foreground">کل کارت‌های فعال</div>
              <div className="mt-1 text-lg font-bold" data-srs-total>
                {summary.total.toLocaleString('fa-IR')}
              </div>
            </div>
            <div className="rounded-lg border border-border bg-surface p-3">
              <div className="text-xs text-muted-foreground">آمادهٔ مرور اکنون</div>
              <div className="mt-1 text-lg font-bold text-primary" data-srs-due>
                {summary.due.toLocaleString('fa-IR')}
              </div>
            </div>
            <div className="rounded-lg border border-border bg-surface p-3">
              <div className="text-xs text-muted-foreground">مرورشده امروز</div>
              <div className="mt-1 text-lg font-bold" data-srs-reviewed>
                {summary.reviewedToday.toLocaleString('fa-IR')}
              </div>
            </div>
            <div className="rounded-lg border border-border bg-surface p-3">
              <div className="text-xs text-muted-foreground">تسلط بلندمدت (≥۷ روز)</div>
              <div className="mt-1 text-lg font-bold">
                {summary.mastered.toLocaleString('fa-IR')}
              </div>
            </div>
          </div>

          {loadingDeck ? (
            <p className="rounded-xl border border-border bg-surface p-6 text-center text-sm text-muted-foreground">
              در حال بارگذاری کارت‌های یادآوری فعال از یادداشت‌ها…
            </p>
          ) : !activeCard ? (
            <p className="rounded-xl border border-border bg-surface p-6 text-center text-sm text-muted-foreground">
              کارتی برای این زبان یافت نشد.
            </p>
          ) : (
            <div
              className="rounded-xl border border-border bg-surface p-5 shadow-sm"
              dir={activeCard.lang === 'en' ? 'ltr' : 'rtl'}
              lang={activeCard.lang}
              data-srs-card
            >
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                <a
                  href={`/notes/${encodeURIComponent(activeCard.slug)}`}
                  className="inline-flex items-center gap-1.5 font-semibold text-primary hover:underline"
                >
                  <BookOpen size={14} aria-hidden="true" />
                  <span>{activeCard.title}</span>
                </a>
                {dueCards.length === 0 && (
                  <span className="rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-emerald-700 dark:text-emerald-300">
                    همهٔ کارت‌های موعددار امروز مرور شدند (مرور پیش‌دستانه)
                  </span>
                )}
              </div>

              <div
                className="text-base leading-relaxed text-foreground"
                // biome-ignore lint/security/noDangerouslySetInnerHtml: server-escaped KaTeX HTML from practice-deck API
                dangerouslySetInnerHTML={{ __html: activeCard.promptHtml || activeCard.prompt }}
              />

              {activeCard.hint && (
                <p className="mt-3 text-xs text-muted-foreground">
                  <strong>سرنخ: </strong>
                  {activeCard.hint}
                </p>
              )}

              {!revealed ? (
                <div className="mt-5">
                  <button
                    type="button"
                    data-srs-reveal
                    onClick={() => setRevealed(true)}
                    className="inline-flex items-center gap-2 rounded-lg border border-primary bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground hover:opacity-90"
                  >
                    <Eye size={16} aria-hidden="true" />
                    <span>{activeCard.lang === 'en' ? 'Reveal Answer' : 'نمایش پاسخ'}</span>
                  </button>
                </div>
              ) : (
                <div className="mt-5 flex flex-col gap-3 border-t border-border pt-4" data-srs-answer>
                  <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3 text-sm font-semibold text-foreground">
                    <span
                      // biome-ignore lint/security/noDangerouslySetInnerHtml: server-escaped KaTeX HTML from practice-deck API
                      dangerouslySetInnerHTML={{
                        __html: activeCard.answerHtml || activeCard.answer,
                      }}
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4" dir="rtl">
                    {RATING_BUTTONS.map((btn) => (
                      <button
                        key={btn.rating}
                        type="button"
                        data-srs-rate={String(btn.rating)}
                        onClick={() => handleRateCard(btn.rating)}
                        className="flex flex-col items-center rounded-lg border border-border bg-background px-3 py-2 text-xs hover:border-primary hover:bg-accent"
                      >
                        <span className="font-bold text-foreground">{btn.label}</span>
                        <span className="text-[11px] text-muted-foreground">{btn.sub}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      ) : (
        <div data-practice-panel="arena" className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-surface p-4">
            <div className="text-sm font-semibold">
              چالش {(challengeIdx + 1).toLocaleString('fa-IR')} از{' '}
              {ARENA_CHALLENGES.length.toLocaleString('fa-IR')}
            </div>
            <div className="flex items-center gap-3 text-xs">
              <span
                className="rounded-full bg-primary/15 px-3 py-1 font-bold text-primary"
                data-arena-score
              >
                امتیاز: {arenaScore.toLocaleString('fa-IR')}
              </span>
              <button
                type="button"
                onClick={() => setArenaShowHint((h) => !h)}
                className="rounded-md border border-border bg-background px-2.5 py-1 font-medium hover:bg-accent"
              >
                {arenaShowHint ? 'مخفی کردن راهنما' : 'نمایش راهنما'}
              </button>
            </div>
          </div>

          <div className="rounded-xl border border-border bg-surface p-5">
            <p className="m-0 text-sm font-semibold text-rose-600 dark:text-rose-400">
              {challenge.claimFa}
            </p>
            <p className="mt-2 mb-0 text-base font-bold text-foreground">{challenge.promptFa}</p>
            {arenaShowHint && (
              <p className="mt-2 mb-0 rounded-md border border-dashed border-border bg-muted/40 p-2.5 text-xs text-muted-foreground">
                {challenge.hintFa}
              </p>
            )}

            <div className="mt-4 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {METRIC_ZOO_SPACES.map((space) => {
                const isPicked = selectedSpaceId === space.id;
                const isValidChoice = challenge.matches(space);
                let cardCls = 'border-border bg-background hover:border-primary hover:bg-accent';
                if (selectedSpaceId !== null) {
                  if (isPicked) {
                    cardCls = arenaOutcome?.correct
                      ? 'border-emerald-500 bg-emerald-500/10'
                      : 'border-rose-500 bg-rose-500/10';
                  } else if (isValidChoice) {
                    cardCls = 'border-emerald-500/50 bg-emerald-500/5';
                  }
                }
                return (
                  <button
                    key={space.id}
                    type="button"
                    data-arena-space={space.id}
                    disabled={selectedSpaceId !== null}
                    onClick={() => handlePickSpace(space.id)}
                    className={`flex flex-col items-start gap-1 rounded-lg border p-3 text-start transition-colors ${cardCls}`}
                  >
                    <span dir="ltr" className="font-mono text-sm font-bold text-primary">
                      {space.symbol}
                    </span>
                    <span className="text-xs text-foreground">{space.labelFa}</span>
                  </button>
                );
              })}
            </div>

            {arenaOutcome && (
              <div
                className={`mt-4 rounded-lg border p-3.5 text-sm ${
                  arenaOutcome.correct
                    ? 'border-emerald-500/50 bg-emerald-500/10'
                    : 'border-rose-500/50 bg-rose-500/10'
                }`}
                data-arena-feedback
                role="status"
              >
                <div className="flex items-center gap-2 font-bold">
                  {arenaOutcome.correct ? (
                    <CheckCircle2 size={17} aria-hidden="true" />
                  ) : (
                    <XCircle size={17} aria-hidden="true" />
                  )}
                  <span>
                    {arenaOutcome.correct
                      ? 'آفرین! مثال نقض دقیق انتخاب شد.'
                      : 'این فضا در تمام شرط‌های مثال نقض صدق نمی‌کند.'}
                  </span>
                </div>
                <p className="mt-1.5 mb-0 text-xs leading-relaxed text-foreground">
                  {arenaOutcome.explanation}
                </p>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    data-arena-next
                    onClick={handleNextChallenge}
                    className="inline-flex items-center gap-1.5 rounded-md border border-primary bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground"
                  >
                    <RotateCcw size={13} aria-hidden="true" />
                    <span>چالش بعدی</span>
                  </button>
                  {challenge.pitfallSlug && (
                    <a
                      href={`/notes/${encodeURIComponent(challenge.pitfallSlug)}`}
                      className="text-xs font-semibold text-primary hover:underline"
                    >
                      مطالعهٔ یادداشت دام مرتبط
                    </a>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
