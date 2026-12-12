import {
  STUDY_RESUME_STORAGE_KEY,
  STUDY_STORAGE_KEY,
  type StudyProgressState,
  markStudySlugRead,
  parseResumeState,
  parseStudyState,
  recordResumeEntry,
  toggleStudySlug,
} from '../lib/study-state.mjs';
import {
  findNewlyUnlockedExercises,
  type UnlockerGraphEdge,
  type UnlockerGraphNode,
} from '../lib/exercise-unlocker';
import { getSession } from './session';
import { showToast } from './toast';

let cachedGraphForUnlocker: {
  nodes: UnlockerGraphNode[];
  edges: UnlockerGraphEdge[];
} | null = null;

async function notifyUnlockedExercises(newlyReadSlug: string, readSlugs: string[], isEn: boolean) {
  try {
    if (!cachedGraphForUnlocker) {
      const res = await fetch('/api/graph.json', { credentials: 'same-origin' });
      if (!res.ok) return;
      const data = (await res.json()) as {
        nodes?: UnlockerGraphNode[];
        edges?: UnlockerGraphEdge[];
      };
      cachedGraphForUnlocker = {
        nodes: Array.isArray(data.nodes) ? data.nodes : [],
        edges: Array.isArray(data.edges) ? data.edges : [],
      };
    }
    const unlocked = findNewlyUnlockedExercises({
      newlyReadSlug,
      readSlugs,
      nodes: cachedGraphForUnlocker.nodes,
      edges: cachedGraphForUnlocker.edges,
    });
    if (unlocked.length === 0) return;
    const first = unlocked[0];
    showToast(
      isEn
        ? `Unlocked exercise: ${first.title}`
        : `تمرین جدید آمادهٔ حل شد: ${first.title}`,
      {
        variant: 'success',
        durationMs: 4500,
        actionLabel: isEn ? 'Solve Exercise' : 'حل تمرین',
        href: `/notes/${encodeURIComponent(first.slug)}`,
      },
    );
  } catch {
    // Non-critical progressive enhancement
  }
}

function readLocalStudyState(): StudyProgressState {
  try {
    return parseStudyState(localStorage.getItem(STUDY_STORAGE_KEY));
  } catch {
    return { read: [], bookmarked: [] };
  }
}

export const ACTIVITY_DAYS_STORAGE_KEY = 'garden-activity-days-v1';

function todayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

function readActivityDays(): Record<string, number> {
  try {
    const raw = localStorage.getItem(ACTIVITY_DAYS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, number>)
      : {};
  } catch {
    return {};
  }
}

export function bumpTodayStudyActivity(): void {
  try {
    const days = readActivityDays();
    const today = todayIsoDate();
    days[today] = (days[today] ?? 0) + 1;
    localStorage.setItem(ACTIVITY_DAYS_STORAGE_KEY, JSON.stringify(days));
  } catch {}
}

let syncPushTimer: ReturnType<typeof setTimeout> | undefined;

async function pullRemoteStudySync(): Promise<void> {
  try {
    const user = await getSession();
    if (!user) return;
    const res = await fetch('/api/study/sync', { credentials: 'same-origin' });
    if (!res.ok) return;
    const remote = (await res.json()) as {
      read_slugs?: string[];
      bookmarked_slugs?: string[];
      srs_cards?: Record<string, unknown>;
      cbm_stats?: { attempts?: Record<string, unknown> };
      activity_days?: Record<string, number>;
      lab_states?: Record<string, { updatedAt?: number }>;
    };
    const local = readLocalStudyState();
    const mergedRead = Array.from(new Set([...local.read, ...(remote.read_slugs ?? [])]));
    const mergedBm = Array.from(
      new Set([...local.bookmarked, ...(remote.bookmarked_slugs ?? [])]),
    );
    if (
      mergedRead.length !== local.read.length ||
      mergedBm.length !== local.bookmarked.length
    ) {
      localStorage.setItem(
        STUDY_STORAGE_KEY,
        JSON.stringify({ read: mergedRead, bookmarked: mergedBm }),
      );
      window.dispatchEvent(
        new CustomEvent('garden:study-progress', {
          detail: { read: mergedRead, bookmarked: mergedBm },
        }),
      );
    }

    if (remote.activity_days && typeof remote.activity_days === 'object') {
      const days = readActivityDays();
      for (const [d, cnt] of Object.entries(remote.activity_days)) {
        if (typeof cnt === 'number') days[d] = Math.max(days[d] ?? 0, cnt);
      }
      localStorage.setItem(ACTIVITY_DAYS_STORAGE_KEY, JSON.stringify(days));
    }

    if (remote.srs_cards && typeof remote.srs_cards === 'object') {
      const localSrsRaw = localStorage.getItem('garden-srs-v1');
      const localSrs = localSrsRaw ? (JSON.parse(localSrsRaw) as Record<string, unknown>) : {};
      localStorage.setItem(
        'garden-srs-v1',
        JSON.stringify({ ...remote.srs_cards, ...localSrs }),
      );
    }

    if (remote.lab_states && typeof remote.lab_states === 'object') {
      const localLabRaw = localStorage.getItem('garden-lab-states-v1');
      const localLabs = localLabRaw
        ? (JSON.parse(localLabRaw) as Record<string, { updatedAt?: number }>)
        : {};
      const mergedLabs = { ...remote.lab_states };
      for (const [k, v] of Object.entries(localLabs)) {
        const rem = mergedLabs[k];
        if (!rem || (v?.updatedAt ?? 0) >= (rem?.updatedAt ?? 0)) {
          mergedLabs[k] = v;
        }
      }
      localStorage.setItem('garden-lab-states-v1', JSON.stringify(mergedLabs));
    }
  } catch {
    // Offline or unauthenticated
  }
}

function scheduleRemoteStudyPush(): void {
  clearTimeout(syncPushTimer);
  syncPushTimer = setTimeout(async () => {
    try {
      const user = await getSession();
      if (!user) return;
      const progress = readLocalStudyState();
      const srsRaw = localStorage.getItem('garden-srs-v1');
      const cbmRaw = localStorage.getItem('garden-cbm-stats-v1');
      const labRaw = localStorage.getItem('garden-lab-states-v1');
      await fetch('/api/study/sync', {
        method: 'PUT',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          Origin: window.location.origin,
          'X-Requested-With': 'MathGarden',
        },
        body: JSON.stringify({
          read_slugs: progress.read,
          bookmarked_slugs: progress.bookmarked,
          srs_cards: srsRaw ? JSON.parse(srsRaw) : {},
          cbm_stats: cbmRaw ? JSON.parse(cbmRaw) : {},
          activity_days: readActivityDays(),
          lab_states: labRaw ? JSON.parse(labRaw) : {},
        }),
      });
    } catch {
      // Ignore network/401 errors silently
    }
  }, 600);
}

function writeLocalStudyState(state: StudyProgressState): void {
  try {
    localStorage.setItem(STUDY_STORAGE_KEY, JSON.stringify(state));
  } catch {
    /* Storage quota or private mode: keep UI state for current session only. */
  }
  bumpTodayStudyActivity();
  window.dispatchEvent(new CustomEvent('garden:study-progress', { detail: state }));
  scheduleRemoteStudyPush();
}

function syncStudyLinksAndTables(state: StudyProgressState): void {
  const readSet = new Set(state.read);
  const bookmarkSet = new Set(state.bookmarked);
  document.querySelectorAll<HTMLElement>('[data-study-link-slug]').forEach((el) => {
    const targetSlug = (el.dataset.studyLinkSlug || '').trim();
    if (!targetSlug) return;
    if (readSet.has(targetSlug)) el.dataset.studyRead = 'true';
    else delete el.dataset.studyRead;
    if (bookmarkSet.has(targetSlug)) el.dataset.studyBookmarked = 'true';
    else delete el.dataset.studyBookmarked;
  });

  document
    .querySelectorAll<HTMLAnchorElement>(
      'article.note table a[data-note-preview], article.note li a[data-note-preview]',
    )
    .forEach((el) => {
      const targetSlug = (el.dataset.notePreview || '').trim();
      if (!targetSlug) return;
      if (readSet.has(targetSlug)) el.dataset.studyRead = 'true';
      else delete el.dataset.studyRead;
      if (bookmarkSet.has(targetSlug)) el.dataset.studyBookmarked = 'true';
      else delete el.dataset.studyBookmarked;
    });
}

function syncStudyBarButtons(bar: HTMLElement | null, state: StudyProgressState): void {
  syncStudyLinksAndTables(state);
  if (!bar) return;
  const slug = (bar.dataset.noteSlug || '').trim();
  if (!slug) return;
  const readBtn = bar.querySelector<HTMLButtonElement>('[data-study-read]');
  const bmBtn = bar.querySelector<HTMLButtonElement>('[data-study-bookmark]');
  const isRead = state.read.includes(slug);
  const isBookmarked = state.bookmarked.includes(slug);
  if (readBtn) readBtn.setAttribute('aria-pressed', isRead ? 'true' : 'false');
  if (bmBtn) bmBtn.setAttribute('aria-pressed', isBookmarked ? 'true' : 'false');

  const completeNextBtn = document.querySelector<HTMLButtonElement>('[data-complete-and-next]');
  if (completeNextBtn) {
    completeNextBtn.dataset.read = isRead ? 'true' : 'false';
    const labelEl = completeNextBtn.querySelector<HTMLElement>('[data-complete-next-text]');
    const nextLabel = isRead
      ? completeNextBtn.dataset.labelRead
      : completeNextBtn.dataset.labelUnread;
    if (labelEl && nextLabel) labelEl.textContent = nextLabel;
  }
}

function persistResumeFromBar(bar: HTMLElement): void {
  const slug = (bar.dataset.noteSlug || '').trim();
  if (!slug) return;
  try {
    const current = parseResumeState(localStorage.getItem(STUDY_RESUME_STORAGE_KEY));
    const idx = Number.parseInt(bar.dataset.pagerIndex || '-1', 10);
    const total = Number.parseInt(bar.dataset.pagerTotal || '0', 10);
    const next = recordResumeEntry(current, {
      slug,
      title: bar.dataset.noteTitle || document.title || slug,
      bookSlug: bar.dataset.bookSlug || '',
      bookLabel: bar.dataset.bookLabel || '',
      chapterLabel: bar.dataset.chapterLabel || '',
      nextSlug: bar.dataset.nextSlug || '',
      nextTitle: bar.dataset.nextTitle || '',
      index: Number.isFinite(idx) ? idx : -1,
      total: Number.isFinite(total) ? total : 0,
      updatedAt: Date.now(),
    });
    localStorage.setItem(STUDY_RESUME_STORAGE_KEY, JSON.stringify(next));
  } catch {
    /* Ignore storage errors in private mode. */
  }
}

function isEditableKeyboardTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target.closest('input, textarea, select, math-field, [contenteditable], .cm-editor')) {
    return true;
  }
  return false;
}

function setExamDrillBanner(article: HTMLElement, enabled: boolean, isEn: boolean): void {
  const existing = article.previousElementSibling;
  if (existing?.hasAttribute('data-exam-drill-banner')) {
    existing.remove();
  }
  if (!enabled) return;
  const banner = document.createElement('div');
  banner.className = 'exam-drill-banner';
  banner.setAttribute('data-exam-drill-banner', 'true');
  banner.setAttribute('role', 'status');
  banner.textContent = isEn
    ? 'Exam Drill active — proofs, hints, and solutions are collapsed. Click any box to verify your work.'
    : 'حالت خودآزمایی فعال است — تمام برهان‌ها، راهنمایی‌ها و راه‌حل‌ها بسته شدند. پس از تلاش خودتان، با کلیک بررسی کنید.';
  article.before(banner);
}

function findPrimaryNoteArticle(): HTMLElement | null {
  return document.querySelector<HTMLElement>(
    '#main article.note[data-ai-scope="canonical"], #main article.note:not([data-live-preview-body])',
  );
}

function expandContentDetailsForPrint(): void {
  const article = findPrimaryNoteArticle();
  if (!article) return;
  for (const det of article.querySelectorAll<HTMLDetailsElement>('details:not([open])')) {
    if (
      det.classList.contains('mermaid-details') ||
      det.classList.contains('note-meta-details') ||
      det.closest('figure[data-geogebra]')
    ) {
      continue;
    }
    det.dataset.printAutoOpened = 'true';
    det.open = true;
  }
}

function restoreDetailsAfterPrint(): void {
  for (const det of document.querySelectorAll<HTMLDetailsElement>('details[data-print-auto-opened="true"]')) {
    det.open = false;
    delete det.dataset.printAutoOpened;
  }
}

function applyExamDrillMode(bar: HTMLElement, enabled: boolean): void {
  const article = findPrimaryNoteArticle();
  const drillBtn = bar.querySelector<HTMLButtonElement>('[data-study-drill]');
  const isEn = (bar.dataset.noteLang || '') === 'en';
  if (drillBtn) drillBtn.setAttribute('aria-pressed', enabled ? 'true' : 'false');
  if (!article) return;

  if (enabled) {
    article.dataset.examDrill = 'true';
    for (const det of article.querySelectorAll<HTMLDetailsElement>('details[open]')) {
      det.open = false;
    }
    for (const card of article.querySelectorAll<HTMLElement>('.umko-quick-check')) {
      card.classList.remove('is-correct', 'is-wrong');
      for (const btn of card.querySelectorAll<HTMLButtonElement>('.umko-qc-btn')) {
        btn.setAttribute('aria-pressed', 'false');
        btn.classList.remove('is-correct', 'is-wrong');
      }
      const fb = card.querySelector<HTMLElement>('.umko-qc-feedback');
      if (fb) fb.hidden = true;
      const bd = card.querySelector<HTMLElement>('.umko-qc-body');
      if (bd) bd.hidden = true;
    }
    for (const cloze of article.querySelectorAll<HTMLElement>(
      '.umko-cloze.is-revealed, .umko-cloze[aria-pressed="true"], .umko-cloze[data-revealed="true"]',
    )) {
      cloze.classList.remove('is-revealed');
      cloze.setAttribute('aria-pressed', 'false');
      cloze.dataset.revealed = 'false';
    }
    document.dispatchEvent(new CustomEvent('garden:cloze-sync'));
  } else {
    delete article.dataset.examDrill;
  }
  setExamDrillBanner(article, enabled, isEn);
}

export function initStudyTools(): void {
  const bar = document.querySelector<HTMLElement>('[data-study-bar]');

  const syncAll = () => syncStudyBarButtons(bar, readLocalStudyState());
  syncAll();

  if (bar) {
    persistResumeFromBar(bar);
    const slug = (bar.dataset.noteSlug || '').trim();

    bar.querySelector<HTMLButtonElement>('[data-study-read]')?.addEventListener('click', () => {
      const { nextState, active } = toggleStudySlug(readLocalStudyState(), 'read', slug);
      writeLocalStudyState(nextState);
      syncStudyBarButtons(bar, nextState);
      if (active) {
        void notifyUnlockedExercises(slug, nextState.read, (bar.dataset.noteLang || '') === 'en');
      }
    });

    bar.querySelector<HTMLButtonElement>('[data-study-bookmark]')?.addEventListener('click', () => {
      const { nextState } = toggleStudySlug(readLocalStudyState(), 'bookmarked', slug);
      writeLocalStudyState(nextState);
      syncStudyBarButtons(bar, nextState);
    });

    bar.querySelector<HTMLButtonElement>('[data-study-drill]')?.addEventListener('click', () => {
      const article = findPrimaryNoteArticle();
      const currentlyActive = article?.dataset.examDrill === 'true';
      applyExamDrillMode(bar, !currentlyActive);
    });

    bar.querySelector<HTMLButtonElement>('[data-study-print]')?.addEventListener('click', () => {
      expandContentDetailsForPrint();
      window.print();
    });

    document.querySelector<HTMLButtonElement>('[data-complete-and-next]')?.addEventListener('click', (e) => {
      const btn = e.currentTarget as HTMLButtonElement | null;
      if (!btn) return;
      const targetSlug = (btn.dataset.currentSlug || slug).trim();
      const nextHref = btn.dataset.nextHref;
      const { nextState } = markStudySlugRead(readLocalStudyState(), targetSlug);
      writeLocalStudyState(nextState);
      syncStudyBarButtons(bar, nextState);
      persistResumeFromBar(bar);
      if (nextHref) {
        window.location.assign(nextHref);
      }
    });
  }

  window.addEventListener('keydown', (event) => {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    if (document.querySelector('dialog[open]')) return;
    if (isEditableKeyboardTarget(event.target)) return;
    if (event.key === ']') {
      const nextLink = document.querySelector<HTMLAnchorElement>('[data-pager-next]');
      if (nextLink?.href) {
        event.preventDefault();
        window.location.assign(nextLink.href);
      }
    } else if (event.key === '[') {
      const prevLink = document.querySelector<HTMLAnchorElement>('[data-pager-prev]');
      if (prevLink?.href) {
        event.preventDefault();
        window.location.assign(prevLink.href);
      }
    }
  });

  window.addEventListener('garden:study-progress', syncAll);
  window.addEventListener('garden:lab-state-changed', () => scheduleRemoteStudyPush());
  window.addEventListener('storage', (event) => {
    if (event.key === STUDY_STORAGE_KEY) syncAll();
  });
}

if (typeof document !== 'undefined') {
  window.addEventListener('beforeprint', expandContentDetailsForPrint);
  window.addEventListener('afterprint', restoreDetailsAfterPrint);
  initStudyTools();
  void pullRemoteStudySync();
}
