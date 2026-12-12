/**
 * Computes downstream impact ("Why should I care?") for a note from typed
 * reverse semantic relations and plain backlinks.
 */

const PRIORITY_REVERSE_RELS = [
  { key: 'rel_requires', fa: 'پیش‌نیاز برای', en: 'Prerequisite for' },
  { key: 'rel_depends_proof', fa: 'در برهانِ', en: 'Used in proof of' },
  { key: 'rel_applies_theorem', fa: 'کاربرد در حل', en: 'Applied in problem' },
  { key: 'rel_depends_def', fa: 'در تعریفِ', en: 'Used in definition of' },
  { key: 'rel_depends_sig', fa: 'در بیانِ', en: 'Used in statement of' },
  { key: 'rel_proves', fa: 'اثباتِ', en: 'Proved for' },
  { key: 'rel_generalizes', fa: 'تعمیم‌یافته در', en: 'Specialized from' },
];

export interface ImpactNoteLike {
  slug: string;
  kind?: string;
  subtype?: string;
  title?: string;
  title_fa?: string;
  title_en?: string;
  lang?: string;
  reverseRelations?: Record<string, string[]>;
  backlinks?: string[];
}

export interface ForwardImpactItem {
  slug: string;
  title: string;
  kind: string;
  kindLabel: string;
  kindColor: string;
  relationLabel: string;
}

export interface ForwardImpactSummary {
  total: number;
  theoremsCount: number;
  exercisesCount: number;
  conceptsCount: number;
  items: ForwardImpactItem[];
}

function noteLangOf(note: ImpactNoteLike): 'fa' | 'en' {
  if (note.lang === 'en' || note.slug.endsWith('--en')) return 'en';
  return 'fa';
}

function localizedTitle(note: ImpactNoteLike, lang: 'fa' | 'en'): string {
  if (lang === 'en') return note.title_en || note.title || note.title_fa || note.slug;
  return note.title_fa || note.title || note.title_en || note.slug;
}

export function computeForwardImpact(
  note: ImpactNoteLike,
  bySlug: Map<string, ImpactNoteLike>,
  lang: 'fa' | 'en',
  kindsMeta: Record<string, { label: string; en?: string; color: string }> = {},
  maxItems = 4,
): ForwardImpactSummary {
  const collected: ForwardImpactItem[] = [];
  const seen = new Set<string>([note.slug]);
  const reverseRelations = note.reverseRelations ?? {};

  const pushSlug = (targetSlug: string, relLabel: string) => {
    if (!targetSlug || seen.has(targetSlug)) return;
    const target = bySlug.get(targetSlug);
    if (!target) return;
    if (noteLangOf(target) !== lang) return;
    if (target.kind === 'roadmap' || target.subtype === 'chapter_guide') return;
    seen.add(targetSlug);

    const kKey = target.kind || 'note';
    const kMeta = kindsMeta[kKey];
    collected.push({
      slug: target.slug,
      title: localizedTitle(target, lang),
      kind: kKey,
      kindLabel: kMeta ? (lang === 'en' ? kMeta.en || kKey : kMeta.label) : '',
      kindColor: kMeta?.color || 'var(--primary)',
      relationLabel: relLabel,
    });
  };

  for (const rel of PRIORITY_REVERSE_RELS) {
    const slugs = reverseRelations[rel.key] ?? [];
    for (const s of slugs) {
      pushSlug(s, lang === 'en' ? rel.en : rel.fa);
    }
  }

  for (const [relKey, slugs] of Object.entries(reverseRelations)) {
    if (PRIORITY_REVERSE_RELS.some((r) => r.key === relKey)) continue;
    for (const s of slugs ?? []) {
      pushSlug(s, lang === 'en' ? 'Connected to' : 'مرتبط با');
    }
  }

  for (const backSlug of note.backlinks ?? []) {
    pushSlug(backSlug, lang === 'en' ? 'Referenced in' : 'ارجاع در');
  }

  let theoremsCount = 0;
  let exercisesCount = 0;
  let conceptsCount = 0;
  for (const item of collected) {
    if (item.kind === 'assertion' || item.kind === 'proof') theoremsCount += 1;
    else if (item.kind === 'problem' || item.kind === 'solution') exercisesCount += 1;
    else conceptsCount += 1;
  }

  return {
    total: collected.length,
    theoremsCount,
    exercisesCount,
    conceptsCount,
    items: collected.slice(0, maxItems),
  };
}
