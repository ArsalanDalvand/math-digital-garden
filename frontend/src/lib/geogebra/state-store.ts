/**
 * Persistent lab state store (`garden-lab-states-v1`), URL hash/query state codec,
 * bookmarks, POE predictions, and completed missions.
 */

export const LAB_STATE_STORAGE_KEY = 'garden-lab-states-v1';

export interface LabBookmark {
  id: string;
  label: string;
  values: Record<string, number>;
  createdAt: number;
}

export interface LabPoeState {
  answer: string;
  isCorrect?: boolean;
  skipped?: boolean;
  answeredAt: number;
}

export interface PersistedLabState {
  values?: Record<string, number>;
  completedMissions?: string[];
  poe?: LabPoeState;
  bookmarks?: LabBookmark[];
  updatedAt: number;
}

export type LabStateMap = Record<string, PersistedLabState>;

const SAFE_ID_RE = /^[a-zA-Z0-9_-]{1,80}$/;

export function parseLabStateMap(raw: string | null): LabStateMap {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: LabStateMap = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (!SAFE_ID_RE.test(k) || !v || typeof v !== 'object' || Array.isArray(v)) continue;
      const entry = v as Record<string, unknown>;
      const clean: PersistedLabState = {
        updatedAt: typeof entry.updatedAt === 'number' && Number.isFinite(entry.updatedAt) ? entry.updatedAt : Date.now(),
      };
      if (entry.values && typeof entry.values === 'object' && !Array.isArray(entry.values)) {
        const vals: Record<string, number> = {};
        for (const [vk, vv] of Object.entries(entry.values)) {
          if (typeof vv === 'number' && Number.isFinite(vv)) vals[vk] = vv;
        }
        clean.values = vals;
      }
      if (Array.isArray(entry.completedMissions)) {
        clean.completedMissions = entry.completedMissions.filter((m): m is string => typeof m === 'string').slice(0, 20);
      }
      if (entry.poe && typeof entry.poe === 'object' && !Array.isArray(entry.poe)) {
        const p = entry.poe as Record<string, unknown>;
        if (typeof p.answer === 'string' && typeof p.answeredAt === 'number') {
          clean.poe = {
            answer: p.answer.slice(0, 120),
            ...(typeof p.isCorrect === 'boolean' ? { isCorrect: p.isCorrect } : {}),
            ...(typeof p.skipped === 'boolean' ? { skipped: p.skipped } : {}),
            answeredAt: p.answeredAt,
          };
        }
      }
      if (Array.isArray(entry.bookmarks)) {
        clean.bookmarks = entry.bookmarks
          .filter((b): b is LabBookmark => Boolean(b && typeof b === 'object' && typeof b.id === 'string' && typeof b.label === 'string'))
          .slice(0, 12);
      }
      out[k] = clean;
    }
    return out;
  } catch {
    return {};
  }
}

export function loadAllLabStates(): LabStateMap {
  if (typeof window === 'undefined') return {};
  try {
    return parseLabStateMap(window.localStorage.getItem(LAB_STATE_STORAGE_KEY));
  } catch {
    return {};
  }
}

export function saveAllLabStates(map: LabStateMap, emit = true): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(LAB_STATE_STORAGE_KEY, JSON.stringify(map));
    if (emit) {
      window.dispatchEvent(new CustomEvent('garden:lab-state-changed', { detail: { map } }));
    }
  } catch {}
}

export function getLabState(labId: string): PersistedLabState | undefined {
  if (!labId) return undefined;
  return loadAllLabStates()[labId];
}

export function updateLabState(
  labId: string,
  patch: Partial<PersistedLabState>,
): PersistedLabState | undefined {
  if (!labId || !SAFE_ID_RE.test(labId)) return undefined;
  const all = loadAllLabStates();
  const prev = all[labId] ?? { updatedAt: 0 };
  const merged: PersistedLabState = {
    ...prev,
    ...patch,
    values: patch.values ? { ...(prev.values || {}), ...patch.values } : prev.values,
    completedMissions: patch.completedMissions
      ? Array.from(new Set([...(prev.completedMissions || []), ...patch.completedMissions]))
      : prev.completedMissions,
    updatedAt: Date.now(),
  };
  all[labId] = merged;
  saveAllLabStates(all, true);
  return merged;
}

/**
 * Encode parameter state into shareable URL hash `#ggb:<labId>:<urlencoded k=v&...>`.
 */
export function encodeLabShareHash(labId: string, values: Record<string, number>): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(values)) {
    if (typeof v === 'number' && Number.isFinite(v)) {
      qs.set(k, String(Number(v.toFixed(6))));
    }
  }
  return `#ggb:${encodeURIComponent(labId)}:${qs.toString()}`;
}

/**
 * Decode shared lab state from either `#ggb:<labId>:<qs>` hash or `?lab=<labId>&<qs>` query string.
 */
export function decodeLabShareParams(
  urlLike: string,
): { labId: string; values: Record<string, number> } | null {
  try {
    const u = new URL(urlLike, 'https://local.invalid');
    if (u.hash.startsWith('#ggb:')) {
      const rest = u.hash.slice('#ggb:'.length);
      const colonIdx = rest.indexOf(':');
      if (colonIdx <= 0) return null;
      const labId = decodeURIComponent(rest.slice(0, colonIdx));
      if (!SAFE_ID_RE.test(labId)) return null;
      const qs = new URLSearchParams(rest.slice(colonIdx + 1));
      const values: Record<string, number> = {};
      for (const [k, v] of qs.entries()) {
        const num = Number(v);
        if (/^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/.test(k) && Number.isFinite(num)) {
          values[k] = num;
        }
      }
      return { labId, values };
    }
    const qLab = u.searchParams.get('lab');
    if (qLab && SAFE_ID_RE.test(qLab)) {
      const values: Record<string, number> = {};
      for (const [k, v] of u.searchParams.entries()) {
        if (k === 'lab') continue;
        const num = Number(v);
        if (/^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/.test(k) && Number.isFinite(num)) {
          values[k] = num;
        }
      }
      if (Object.keys(values).length > 0) return { labId: qLab, values };
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Format a numeric value dictionary into a `:param[...]{lab="..." set="..."}` snippet for authors.
 */
export function formatAuthorParamSnippet(
  labId: string,
  values: Record<string, number>,
  label = 'نمای برگزیده',
): string {
  const pairs = Object.entries(values)
    .filter(([, v]) => typeof v === 'number' && Number.isFinite(v))
    .map(([k, v]) => `${k}=${Number(v.toFixed(4))}`)
    .join(',');
  return `:param[${label}]{lab="${labId}" set="${pairs}"}`;
}
