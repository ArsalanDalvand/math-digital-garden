/**
 * Pure FSRS-lite / SM-2 Spaced Repetition scheduler (`garden-srs-v1`).
 */

export const SRS_STORAGE_KEY = 'garden-srs-v1';
const DAY_MS = 24 * 60 * 60 * 1000;
const TEN_MIN_MS = 10 * 60 * 1000;

/** 1 = Again, 2 = Hard, 3 = Good, 4 = Easy */
export type SrsRating = 1 | 2 | 3 | 4;

export interface SrsCardState {
  cardId: string;
  reps: number;
  intervalDays: number;
  ease: number;
  dueAt: number;
  lastRatedAt: number;
}

export type SrsStateMap = Record<string, SrsCardState>;

export function parseSrsStateMap(raw: string | null): SrsStateMap {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const clean: SrsStateMap = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
      const item = v as Partial<SrsCardState>;
      if (
        typeof item.reps === 'number' &&
        typeof item.intervalDays === 'number' &&
        typeof item.ease === 'number' &&
        typeof item.dueAt === 'number'
      ) {
        clean[k] = {
          cardId: k,
          reps: item.reps,
          intervalDays: item.intervalDays,
          ease: item.ease,
          dueAt: item.dueAt,
          lastRatedAt: typeof item.lastRatedAt === 'number' ? item.lastRatedAt : 0,
        };
      }
    }
    return clean;
  } catch {
    return {};
  }
}

export function scheduleSrsCard(
  prev: SrsCardState | undefined,
  cardId: string,
  rating: SrsRating,
  nowMs = Date.now(),
): SrsCardState {
  const ease0 = prev?.ease ?? 2.5;
  const reps0 = prev?.reps ?? 0;
  const interval0 = prev?.intervalDays ?? 0;

  let reps = reps0;
  let intervalDays = interval0;
  let ease = ease0;

  if (rating === 1) {
    reps = 0;
    intervalDays = 0;
    ease = Math.max(1.3, ease0 - 0.2);
    return {
      cardId,
      reps,
      intervalDays,
      ease,
      dueAt: nowMs + TEN_MIN_MS,
      lastRatedAt: nowMs,
    };
  }

  reps = reps0 + 1;
  if (rating === 2) {
    intervalDays = reps === 1 ? 1 : Math.max(1, Math.round(interval0 * 1.2));
    ease = Math.max(1.3, ease0 - 0.14);
  } else if (rating === 3) {
    intervalDays = reps === 1 ? 1 : reps === 2 ? 4 : Math.max(1, Math.round(interval0 * ease0));
  } else {
    intervalDays = reps === 1 ? 3 : Math.max(2, Math.round(interval0 * ease0 * 1.3));
    ease = Math.min(3.2, ease0 + 0.15);
  }

  return {
    cardId,
    reps,
    intervalDays,
    ease: Number(ease.toFixed(2)),
    dueAt: nowMs + intervalDays * DAY_MS,
    lastRatedAt: nowMs,
  };
}

export function isCardDue(state: SrsCardState | undefined, nowMs = Date.now()): boolean {
  if (!state) return true;
  return state.dueAt <= nowMs;
}

export function summarizeSrsDeck(
  cardIds: string[],
  stateMap: SrsStateMap,
  nowMs = Date.now(),
): { total: number; due: number; mastered: number; reviewedToday: number } {
  let due = 0;
  let mastered = 0;
  let reviewedToday = 0;
  for (const id of cardIds) {
    const st = stateMap[id];
    if (isCardDue(st, nowMs)) due += 1;
    if (st && st.intervalDays >= 7) mastered += 1;
    if (st && nowMs - st.lastRatedAt <= DAY_MS) reviewedToday += 1;
  }
  return {
    total: cardIds.length,
    due,
    mastered,
    reviewedToday,
  };
}
