/**
 * Pure Study Analytics helpers: 12-week GitHub-style activity heatmap + KPI rollups.
 */

import { type CbmStatsStore, summarizeCbmCalibration } from './cbm-stats.ts';
import { type SrsStateMap, summarizeSrsDeck } from './srs-engine.ts';

export interface HeatmapCell {
  date: string;
  count: number;
  level: 0 | 1 | 2 | 3 | 4;
}

export interface StudyAnalyticsSummary {
  readCount: number;
  solvedExercisesCount: number;
  srsMasteredCount: number;
  srsDueCount: number;
  cbmScore: number;
  cbmAttempts: number;
  estimatedStudyMinutes: number;
  streakDays: number;
  heatmap: HeatmapCell[];
}

function heatLevel(count: number): 0 | 1 | 2 | 3 | 4 {
  if (count <= 0) return 0;
  if (count === 1) return 1;
  if (count <= 3) return 2;
  if (count <= 6) return 3;
  return 4;
}

export function buildHeatmapCells(
  activityDays: Record<string, number> = {},
  daysCount = 84,
  todayIso?: string,
): HeatmapCell[] {
  const endDate = todayIso ? new Date(`${todayIso}T00:00:00Z`) : new Date();
  const cells: HeatmapCell[] = [];
  for (let offset = daysCount - 1; offset >= 0; offset -= 1) {
    const dt = new Date(endDate.getTime() - offset * 86_400_000);
    const iso = dt.toISOString().slice(0, 10);
    const count = Math.max(0, Number(activityDays[iso] || 0));
    cells.push({ date: iso, count, level: heatLevel(count) });
  }
  return cells;
}

export function computeStudyAnalytics({
  readSlugs = [],
  srsState = {},
  cbmStore = { attempts: {} },
  activityDays = {},
  nowMs = Date.now(),
  todayIso,
}: {
  readSlugs?: string[];
  srsState?: SrsStateMap;
  cbmStore?: CbmStatsStore;
  activityDays?: Record<string, number>;
  nowMs?: number;
  todayIso?: string;
}): StudyAnalyticsSummary {
  const solvedExercisesCount = readSlugs.filter(
    (slug) =>
      slug.startsWith('ex-') ||
      slug.includes('-ex-') ||
      slug.includes('exercise'),
  ).length;

  const srsIds = Object.keys(srsState);
  const srsSummary = summarizeSrsDeck(srsIds, srsState, nowMs);
  const cbmSummary = summarizeCbmCalibration(cbmStore);
  const heatmap = buildHeatmapCells(activityDays, 84, todayIso);

  let streakDays = 0;
  for (let i = heatmap.length - 1; i >= 0; i -= 1) {
    if (heatmap[i].count > 0) streakDays += 1;
    else if (i < heatmap.length - 1) break;
  }

  const estimatedStudyMinutes =
    readSlugs.length * 7 + srsSummary.reviewedToday * 2 + cbmSummary.totalAttempts * 3;

  return {
    readCount: readSlugs.length,
    solvedExercisesCount,
    srsMasteredCount: srsSummary.mastered,
    srsDueCount: srsSummary.due,
    cbmScore: cbmSummary.totalScore,
    cbmAttempts: cbmSummary.totalAttempts,
    estimatedStudyMinutes,
    streakDays,
    heatmap,
  };
}
