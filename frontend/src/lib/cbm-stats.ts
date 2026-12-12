/**
 * Pure Certainty-Based Marking (CBM) scoring and calibration tracker.
 */

export type CbmConfidence = 'low' | 'medium' | 'high';

export const CBM_STATS_STORAGE_KEY = 'garden-cbm-stats-v1';

export interface CbmAttempt {
  quizId: string;
  confidence: CbmConfidence;
  correct: boolean;
  points: number;
  at: number;
}

export interface CbmStatsStore {
  attempts: Record<string, CbmAttempt>;
}

export interface CbmBucketSummary {
  total: number;
  correct: number;
  accuracyPct: number;
  targetPct: number;
}

export interface CbmCalibrationSummary {
  totalAttempts: number;
  totalScore: number;
  overconfidentCount: number;
  buckets: Record<CbmConfidence, CbmBucketSummary>;
}

export function computeCbmPoints(confidence: CbmConfidence, correct: boolean): number {
  if (confidence === 'high') return correct ? 3 : -6;
  if (confidence === 'medium') return correct ? 2 : -2;
  return correct ? 1 : 0;
}

export function parseCbmStatsStore(raw: string | null): CbmStatsStore {
  if (!raw) return { attempts: {} };
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { attempts: {} };
    }
    const rawAttempts = (parsed as { attempts?: unknown }).attempts;
    if (!rawAttempts || typeof rawAttempts !== 'object' || Array.isArray(rawAttempts)) {
      return { attempts: {} };
    }
    const clean: Record<string, CbmAttempt> = {};
    for (const [k, v] of Object.entries(rawAttempts)) {
      if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
      const item = v as Partial<CbmAttempt>;
      if (
        (item.confidence === 'low' ||
          item.confidence === 'medium' ||
          item.confidence === 'high') &&
        typeof item.correct === 'boolean' &&
        typeof item.points === 'number'
      ) {
        clean[k] = {
          quizId: k,
          confidence: item.confidence,
          correct: item.correct,
          points: item.points,
          at: typeof item.at === 'number' ? item.at : 0,
        };
      }
    }
    return { attempts: clean };
  } catch {
    return { attempts: {} };
  }
}

export function recordCbmAttempt(
  store: CbmStatsStore,
  quizId: string,
  confidence: CbmConfidence,
  correct: boolean,
  nowMs = Date.now(),
): CbmStatsStore {
  const cleanId = String(quizId || '').trim() || 'quiz';
  return {
    attempts: {
      ...store.attempts,
      [cleanId]: {
        quizId: cleanId,
        confidence,
        correct,
        points: computeCbmPoints(confidence, correct),
        at: nowMs,
      },
    },
  };
}

export function summarizeCbmCalibration(store: CbmStatsStore): CbmCalibrationSummary {
  const buckets: Record<CbmConfidence, CbmBucketSummary> = {
    low: { total: 0, correct: 0, accuracyPct: 0, targetPct: 50 },
    medium: { total: 0, correct: 0, accuracyPct: 0, targetPct: 75 },
    high: { total: 0, correct: 0, accuracyPct: 0, targetPct: 95 },
  };
  let totalAttempts = 0;
  let totalScore = 0;
  let overconfidentCount = 0;

  for (const att of Object.values(store.attempts)) {
    const b = buckets[att.confidence];
    if (!b) continue;
    totalAttempts += 1;
    totalScore += att.points;
    b.total += 1;
    if (att.correct) {
      b.correct += 1;
    } else if (att.confidence === 'high') {
      overconfidentCount += 1;
    }
  }

  for (const key of ['low', 'medium', 'high'] as CbmConfidence[]) {
    const b = buckets[key];
    b.accuracyPct = b.total > 0 ? Math.round((b.correct / b.total) * 100) : 0;
  }

  return {
    totalAttempts,
    totalScore,
    overconfidentCount,
    buckets,
  };
}
