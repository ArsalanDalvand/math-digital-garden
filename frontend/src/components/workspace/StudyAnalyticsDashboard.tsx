import { BarChart3, BookCheck, BrainCircuit, Clock, Flame } from 'lucide-react';
import { useEffect, useState } from 'react';
import { CBM_STATS_STORAGE_KEY, parseCbmStatsStore } from '../../lib/cbm-stats';
import { parseSrsStateMap, SRS_STORAGE_KEY } from '../../lib/srs-engine';
import { computeStudyAnalytics, type StudyAnalyticsSummary } from '../../lib/study-analytics';
import { parseStudyState, STUDY_STORAGE_KEY } from '../../lib/study-state.mjs';

const LEVEL_COLORS = [
  'bg-muted/60 border-border/50',
  'bg-emerald-500/25 border-emerald-500/35',
  'bg-emerald-500/50 border-emerald-500/60',
  'bg-emerald-500/75 border-emerald-600/75',
  'bg-emerald-600 border-emerald-700',
];

function loadSummary(): StudyAnalyticsSummary {
  if (typeof window === 'undefined') {
    return computeStudyAnalytics({});
  }
  try {
    const study = parseStudyState(window.localStorage.getItem(STUDY_STORAGE_KEY));
    const srs = parseSrsStateMap(window.localStorage.getItem(SRS_STORAGE_KEY));
    const cbm = parseCbmStatsStore(window.localStorage.getItem(CBM_STATS_STORAGE_KEY));
    const actRaw = window.localStorage.getItem('garden-activity-days-v1');
    const act = actRaw ? (JSON.parse(actRaw) as Record<string, number>) : {};
    return computeStudyAnalytics({
      readSlugs: study.read,
      srsState: srs,
      cbmStore: cbm,
      activityDays: act,
    });
  } catch {
    return computeStudyAnalytics({});
  }
}

export default function StudyAnalyticsDashboard() {
  const [summary, setSummary] = useState<StudyAnalyticsSummary>(() => computeStudyAnalytics({}));

  useEffect(() => {
    const refresh = () => setSummary(loadSummary());
    refresh();
    window.addEventListener('garden:study-progress', refresh);
    window.addEventListener('garden:cbm-updated', refresh);
    return () => {
      window.removeEventListener('garden:study-progress', refresh);
      window.removeEventListener('garden:cbm-updated', refresh);
    };
  }, []);

  return (
    <section
      className="garden-panel my-4 flex flex-col gap-4 rounded-xl border border-border bg-surface p-4"
      dir="rtl"
      lang="fa"
      data-study-analytics
      aria-label="آمار و تحلیل مطالعه"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <BarChart3 size={18} className="text-primary" aria-hidden="true" />
          <h2 className="m-0 text-base font-bold">آمار پیشرفت مطالعه و آزمون‌ها</h2>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <a
            href="/practice"
            className="rounded-md border border-primary/40 bg-primary/10 px-2.5 py-1 font-semibold text-primary no-underline hover:bg-primary/20"
          >
            مرکز مرور و مثال‌های نقض
          </a>
          <a
            href="/glossary"
            className="rounded-md border border-border bg-background px-2.5 py-1 font-semibold text-foreground no-underline hover:bg-accent"
          >
            واژه‌نامهٔ انجمن ریاضی
          </a>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        <div className="rounded-lg border border-border bg-background p-3">
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <BookCheck size={14} aria-hidden="true" />
            <span>مطالعه‌شده / تمرین‌ها</span>
          </div>
          <div className="mt-1 text-lg font-bold" data-analytics-read>
            {summary.readCount.toLocaleString('fa-IR')} (
            {summary.solvedExercisesCount.toLocaleString('fa-IR')} تمرین)
          </div>
        </div>

        <div className="rounded-lg border border-border bg-background p-3">
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Clock size={14} aria-hidden="true" />
            <span>زمان تخمینی مطالعه</span>
          </div>
          <div className="mt-1 text-lg font-bold" data-analytics-minutes>
            {summary.estimatedStudyMinutes.toLocaleString('fa-IR')} دقیقه
          </div>
        </div>

        <div className="rounded-lg border border-border bg-background p-3">
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <BrainCircuit size={14} aria-hidden="true" />
            <span>امتیاز CBM / تسلط SRS</span>
          </div>
          <div className="mt-1 text-lg font-bold" data-analytics-cbm>
            {summary.cbmScore.toLocaleString('fa-IR')} /{' '}
            {summary.srsMasteredCount.toLocaleString('fa-IR')}
          </div>
        </div>

        <div className="rounded-lg border border-border bg-background p-3">
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Flame size={14} aria-hidden="true" />
            <span>روند روزانه</span>
          </div>
          <div className="mt-1 text-lg font-bold" data-analytics-streak>
            {summary.streakDays.toLocaleString('fa-IR')} روز پیاپی
          </div>
        </div>
      </div>

      <div>
        <div className="mb-1.5 flex items-center justify-between text-xs text-muted-foreground">
          <span>نقشهٔ حرارتی فعالیت ۱۲ هفتهٔ اخیر (۸۴ روز)</span>
          <span>کمتر ← بیشتر</span>
        </div>
        <div
          className="grid grid-cols-12 gap-1 sm:grid-cols-[repeat(28,minmax(0,1fr))]"
          data-study-heatmap
          dir="ltr"
        >
          {summary.heatmap.map((cell) => (
            <span
              key={cell.date}
              data-heatmap-cell={cell.date}
              data-level={String(cell.level)}
              title={`${cell.date}: ${cell.count} activity`}
              className={`aspect-square w-full rounded-[3px] border ${LEVEL_COLORS[cell.level]}`}
            />
          ))}
        </div>
      </div>
    </section>
  );
}
