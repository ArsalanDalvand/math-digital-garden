import { AlertTriangle, CheckCircle2, Clock, HelpCircle, RotateCcw, Sparkles, XCircle } from 'lucide-react';
import { useEffect, useState } from 'react';

export interface QuizPitfallRef {
  uid: string;
  slug?: string;
  href?: string;
  title?: string;
}

export interface QuizOptionPayload {
  index: number;
  textHtml: string;
  correct: boolean;
  feedbackHtml: string;
  nudgeHtml: string;
  pitfall: QuizPitfallRef | null;
}

export interface QuizTier2Payload {
  promptHtml: string;
  options: Array<{
    index: number;
    textHtml: string;
    correct: boolean;
    feedbackHtml: string;
  }>;
}

export interface QuizPayload {
  id: string;
  timeSec: number | null;
  cbm: boolean;
  promptHtml: string;
  options: QuizOptionPayload[];
  tier2: QuizTier2Payload | null;
}

type ConfidenceLevel = 'low' | 'medium' | 'high';

const CONFIDENCE_LABELS: Array<{ key: ConfidenceLevel; label: string }> = [
  { key: 'low', label: 'اطمینان کم' },
  { key: 'medium', label: 'اطمینان متوسط' },
  { key: 'high', label: 'اطمینان زیاد' },
];

function HtmlFragment({ html, className }: { html: string; className?: string }) {
  return (
    <span
      className={className}
      // biome-ignore lint/security/noDangerouslySetInnerHtml: SSR-escaped KaTeX HTML produced by remark-umko-quiz
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

function formatSeconds(sec: number): string {
  const safe = Math.max(0, sec);
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export default function QuizIsland({ quiz }: { quiz: QuizPayload }) {
  const [confidence, setConfidence] = useState<ConfidenceLevel | null>(null);
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
  const [nudgeAttemptIndex, setNudgeAttemptIndex] = useState<number | null>(null);
  const [revealed, setRevealed] = useState(false);
  const [drillMode, setDrillMode] = useState(false);
  const [remainingSec, setRemainingSec] = useState<number>(quiz.timeSec ?? 60);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [tier2Selected, setTier2Selected] = useState<number | null>(null);

  useEffect(() => {
    if (revealed) return;
    const timer = window.setInterval(() => {
      setElapsedSec((prev) => prev + 1);
      if (drillMode && quiz.timeSec) {
        setRemainingSec((prev) => (prev > 0 ? prev - 1 : 0));
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [drillMode, quiz.timeSec, revealed]);

  const handleSelectOption = (idx: number) => {
    if (revealed) return;
    if (quiz.cbm && !confidence) {
      setConfidence('medium');
    }
    const opt = quiz.options[idx];
    if (!opt) return;

    setSelectedIndex(idx);

    if (opt.correct) {
      setNudgeAttemptIndex(null);
      setRevealed(true);
      return;
    }

    // 2-attempt flow: first wrong selection with `nudge` reveals only the nudge
    if (opt.nudgeHtml && nudgeAttemptIndex === null) {
      setNudgeAttemptIndex(idx);
      return;
    }

    setRevealed(true);
  };

  const handleReset = () => {
    setConfidence(null);
    setSelectedIndex(null);
    setNudgeAttemptIndex(null);
    setRevealed(false);
    setRemainingSec(quiz.timeSec ?? 60);
    setElapsedSec(0);
    setTier2Selected(null);
  };

  const toggleDrillMode = () => {
    setDrillMode((prev) => !prev);
    setRemainingSec(quiz.timeSec ?? 60);
  };

  const selectedOption = selectedIndex !== null ? quiz.options[selectedIndex] : null;
  const correctOption = quiz.options.find((o) => o.correct) ?? null;
  const nudgeOption = nudgeAttemptIndex !== null ? quiz.options[nudgeAttemptIndex] : null;

  const cbmNote = (() => {
    if (!quiz.cbm || !revealed || !selectedOption || !confidence) return '';
    if (selectedOption.correct) {
      if (confidence === 'high') return 'تطابق عالی: پاسخ صحیح با اطمینان بالا (امتیاز کامل CBM).';
      if (confidence === 'medium') return 'پاسخ صحیح با اطمینان متوسط — مرور مجدد برای تثبیت مفید است.';
      return 'پاسخ صحیح اما با اطمینان کم؛ بهتر است دلیل آن را دوباره مرور کنید.';
    }
    if (confidence === 'high') {
      return 'هشدار کج‌فهمی (اطمینان زیاد + پاسخ نادرست): این دام آموزشی را حتماً بررسی کنید.';
    }
    return 'تشخیص خوب عدم قطعیت: بررسی بازخورد و دام زیر کمک می‌کند شکاف مفهومی برطرف شود.';
  })();

  return (
    <div className="umko-quiz-card" data-quiz-hydrated="true">
      <div className="umko-quiz-header">
        <span className="umko-quiz-title-wrap">
          <HelpCircle size={17} aria-hidden="true" />
          <span>خودآزمایی تعاملی</span>
          {quiz.cbm && <span className="umko-quiz-timer">CBM</span>}
        </span>
        <div className="umko-quiz-controls">
          {quiz.timeSec && (
            <>
              <button
                type="button"
                className="umko-quiz-mode-btn"
                aria-pressed={drillMode}
                onClick={toggleDrillMode}
              >
                <Sparkles size={14} aria-hidden="true" />
                <span>{drillMode ? 'حالت آزمونی فعال' : 'شروع حالت آزمونی'}</span>
              </button>
              <span
                className={`umko-quiz-timer${drillMode && remainingSec <= 10 ? ' is-warning' : ''}`}
                dir="ltr"
                title={drillMode ? 'زمان باقی‌مانده' : 'زمان پیشنهادی'}
              >
                <Clock size={13} aria-hidden="true" />
                <span>{drillMode ? formatSeconds(remainingSec) : `${quiz.timeSec}s`}</span>
              </span>
            </>
          )}
          {(revealed || nudgeAttemptIndex !== null) && (
            <button type="button" className="umko-quiz-action-btn" onClick={handleReset}>
              <RotateCcw size={14} aria-hidden="true" />
              <span>تلاش مجدد</span>
            </button>
          )}
        </div>
      </div>

      <div className="umko-quiz-prompt">
        <HtmlFragment html={quiz.promptHtml} />
      </div>

      {quiz.cbm && (
        <fieldset className="umko-quiz-cbm" aria-label="سطح اطمینان پاسخ">
          <legend className="sr-only">میزان اطمینان شما پیش از انتخاب</legend>
          <span className="umko-quiz-cbm-label" aria-hidden="true">
            میزان اطمینان شما پیش از انتخاب:
          </span>
          {CONFIDENCE_LABELS.map((item) => (
            <button
              key={item.key}
              type="button"
              className="umko-quiz-cbm-btn"
              aria-pressed={confidence === item.key}
              disabled={revealed}
              onClick={() => setConfidence(item.key)}
            >
              {item.label}
            </button>
          ))}
        </fieldset>
      )}

      <fieldset className="umko-quiz-options" aria-label="گزینه‌های پاسخ">
        <legend className="sr-only">گزینه‌های پاسخ</legend>
        {quiz.options.map((opt, i) => {
          const isSelected = selectedIndex === i;
          const isNudgeTried = nudgeAttemptIndex === i;
          const stateClass = revealed
            ? opt.correct
              ? 'is-correct'
              : isSelected
                ? 'is-wrong'
                : ''
            : isNudgeTried
              ? 'is-wrong'
              : isSelected
                ? 'is-selected'
                : '';

          return (
            <button
              key={opt.index}
              type="button"
              aria-pressed={isSelected}
              disabled={revealed || isNudgeTried}
              className={`umko-quiz-option ${stateClass}`.trim()}
              onClick={() => handleSelectOption(i)}
            >
              <span className="umko-quiz-option-index">{(i + 1).toLocaleString('fa-IR')}</span>
              <HtmlFragment html={opt.textHtml} />
            </button>
          );
        })}
      </fieldset>

      {!revealed && nudgeOption && (
        <div className="umko-quiz-feedback is-nudge" role="status">
          <strong>سرنخ برای تلاش دوم:</strong>
          <HtmlFragment html={nudgeOption.nudgeHtml} />
          <div className="umko-quiz-footer">
            <button
              type="button"
              className="umko-quiz-action-btn"
              onClick={() => setRevealed(true)}
            >
              نمایش پاسخ کامل
            </button>
          </div>
        </div>
      )}

      {revealed && selectedOption && (
        <div
          className={`umko-quiz-feedback ${selectedOption.correct ? 'is-correct' : 'is-wrong'}`}
          role="status"
        >
          <div className="umko-quiz-title-wrap">
            {selectedOption.correct ? (
              <CheckCircle2 size={17} aria-hidden="true" />
            ) : (
              <XCircle size={17} aria-hidden="true" />
            )}
            <span>
              {selectedOption.correct ? 'پاسخ صحیح' : 'پاسخ نادرست'}
              {elapsedSec > 0 ? ` (${elapsedSec.toLocaleString('fa-IR')} ثانیه)` : ''}
            </span>
          </div>

          {cbmNote && <p>{cbmNote}</p>}

          {selectedOption.feedbackHtml && (
            <div>
              <HtmlFragment html={selectedOption.feedbackHtml} />
            </div>
          )}

          {!selectedOption.correct && correctOption?.feedbackHtml && (
            <div>
              <strong>توضیح گزینهٔ صحیح: </strong>
              <HtmlFragment html={correctOption.feedbackHtml} />
            </div>
          )}

          {selectedOption.pitfall && (
            <div className="umko-quiz-footer">
              {selectedOption.pitfall.href ? (
                <a className="umko-quiz-pitfall-link" href={selectedOption.pitfall.href}>
                  <AlertTriangle size={14} aria-hidden="true" />
                  <span>بررسی دام مرتبط: {selectedOption.pitfall.title}</span>
                </a>
              ) : (
                <span className="umko-quiz-pitfall-link">
                  <AlertTriangle size={14} aria-hidden="true" />
                  <span>دام آموزشی: {selectedOption.pitfall.uid}</span>
                </span>
              )}
            </div>
          )}
        </div>
      )}

      {revealed && quiz.tier2 && (
        <section className="umko-quiz-feedback" aria-label="پرسش دلیل مرحله دوم">
          <strong>گام دوم — علت‌یابی:</strong>
          <div className="umko-quiz-prompt">
            <HtmlFragment html={quiz.tier2.promptHtml} />
          </div>
          <div className="umko-quiz-options">
            {quiz.tier2.options.map((o, idx) => {
              const picked = tier2Selected === idx;
              const cls =
                tier2Selected !== null
                  ? o.correct
                    ? 'is-correct'
                    : picked
                      ? 'is-wrong'
                      : ''
                  : '';
              return (
                <button
                  key={o.index}
                  type="button"
                  disabled={tier2Selected !== null}
                  className={`umko-quiz-option ${cls}`.trim()}
                  onClick={() => setTier2Selected(idx)}
                >
                  <span className="umko-quiz-option-index">
                    {(idx + 1).toLocaleString('fa-IR')}
                  </span>
                  <HtmlFragment html={o.textHtml} />
                </button>
              );
            })}
          </div>
          {tier2Selected !== null && quiz.tier2.options[tier2Selected]?.feedbackHtml && (
            <HtmlFragment html={quiz.tier2.options[tier2Selected].feedbackHtml} />
          )}
        </section>
      )}
    </div>
  );
}
