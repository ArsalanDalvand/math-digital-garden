/**
 * Pure normalization & ranking search over Iranian Mathematical Society (IMS) glossary entries.
 */

export interface GlossaryEntry {
  letter: string;
  en: string;
  ims_fa: string;
  encyclopedia_fa: string;
  member_suggested_fa: string;
}

export function normalizeGlossaryText(raw: string): string {
  return String(raw || '')
    .toLowerCase()
    .replace(/(?:\u200c|\u200d|\u200e|\u200f)/g, ' ')
    .replace(/[ي]/g, 'ی')
    .replace(/[ك]/g, 'ک')
    .replace(/[أإآ]/g, 'ا')
    .replace(/\s+/g, ' ')
    .trim();
}

function scoreEntry(entry: GlossaryEntry, qNorm: string): number {
  if (!qNorm) return 1;
  const enNorm = normalizeGlossaryText(entry.en);
  const imsNorm = normalizeGlossaryText(entry.ims_fa);
  const encNorm = normalizeGlossaryText(entry.encyclopedia_fa);
  const memNorm = normalizeGlossaryText(entry.member_suggested_fa);

  if (enNorm === qNorm || imsNorm === qNorm) return 100;
  if (enNorm.startsWith(qNorm) || imsNorm.startsWith(qNorm)) return 75;
  if (enNorm.includes(qNorm) || imsNorm.includes(qNorm)) return 50;
  if (encNorm.includes(qNorm) || memNorm.includes(qNorm)) return 25;
  return 0;
}

export function searchGlossaryEntries(
  entries: GlossaryEntry[],
  {
    q = '',
    letter = '',
    limit = 25,
    offset = 0,
  }: { q?: string; letter?: string; limit?: number; offset?: number } = {},
): { total: number; items: GlossaryEntry[] } {
  const cleanLetter = String(letter || '').trim().toLowerCase();
  const qNorm = normalizeGlossaryText(q);

  const scored: Array<{ entry: GlossaryEntry; score: number }> = [];
  for (const entry of entries) {
    if (cleanLetter && String(entry.letter || '').toLowerCase() !== cleanLetter) {
      continue;
    }
    const score = scoreEntry(entry, qNorm);
    if (score > 0) {
      scored.push({ entry, score });
    }
  }

  if (qNorm) {
    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return a.entry.en.length - b.entry.en.length || a.entry.en.localeCompare(b.entry.en);
    });
  }

  const safeOffset = Math.max(0, offset);
  const safeLimit = Math.max(1, Math.min(200, limit));
  return {
    total: scored.length,
    items: scored.slice(safeOffset, safeOffset + safeLimit).map((s) => s.entry),
  };
}
