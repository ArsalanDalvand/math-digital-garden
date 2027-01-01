import { Compass, CheckCircle2, Search, Sparkles } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { loadAllLabStates, type LabStateMap } from '../../lib/geogebra/state-store';

export interface LabVisualizeLink {
  slug: string;
  title: string;
}

export interface LabCatalogItem {
  slug: string;
  title: string;
  slogan: string;
  sloganHtml?: string;
  lang: 'fa' | 'en';
  chapter: string;
  chapterLabel?: string;
  labIds: string[];
  engines: string[];
  visualizes: Array<string | LabVisualizeLink>;
  poster: string;
  missionCount: number;
  hasPoe: boolean;
}

export default function LabsCatalog({ initialLabs }: { initialLabs: LabCatalogItem[] }) {
  const [langFilter, setLangFilter] = useState<'fa' | 'en' | 'all'>('fa');
  const [engineFilter, setEngineFilter] = useState<'all' | 'MathPlot' | 'Microlab' | 'GeoGebra'>('all');
  const [query, setQuery] = useState('');
  const [onlyRemaining, setOnlyRemaining] = useState(false);
  const [labStates, setLabStates] = useState<LabStateMap>({});

  useEffect(() => {
    setLabStates(loadAllLabStates());
  }, []);

  const enriched = useMemo(() => {
    return initialLabs.map((item) => {
      let completedCount = 0;
      for (const id of item.labIds) {
        const st = labStates[id];
        if (st?.completedMissions?.length) {
          completedCount += st.completedMissions.length;
        }
      }
      const isComplete = item.missionCount > 0 && completedCount >= item.missionCount;
      return { ...item, completedCount, isComplete };
    });
  }, [initialLabs, labStates]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return enriched.filter((item) => {
      if (langFilter !== 'all' && item.lang !== langFilter) return false;
      if (engineFilter !== 'all' && !item.engines.includes(engineFilter)) return false;
      if (onlyRemaining && item.isComplete) return false;
      if (!q) return true;
      return (
        item.title.toLowerCase().includes(q) ||
        item.slogan.toLowerCase().includes(q) ||
        item.chapter.toLowerCase().includes(q) ||
        (item.chapterLabel || '').toLowerCase().includes(q) ||
        item.visualizes.some((v) =>
          (typeof v === 'string' ? v : `${v.title} ${v.slug}`).toLowerCase().includes(q),
        )
      );
    });
  }, [enriched, langFilter, engineFilter, onlyRemaining, query]);

  const { featured, secondary } = useMemo(() => {
    const f: typeof filtered = [];
    const s: typeof filtered = [];
    for (const item of filtered) {
      if (item.poster || item.missionCount > 0 || item.hasPoe) f.push(item);
      else s.push(item);
    }
    return { featured: f, secondary: s };
  }, [filtered]);

  const renderCard = (item: (typeof filtered)[number], idx: number, eager = false) => (
          <article
            key={`${item.lang}:${item.slug}`}
            className="flex flex-col overflow-hidden rounded-xl border border-border bg-surface transition hover:border-primary/50"
            dir={item.lang === 'en' ? 'ltr' : 'rtl'}
            lang={item.lang}
            data-lab-card={item.slug}
          >
            {item.poster ? (
              <img
                src={item.poster}
                alt={item.title}
                loading={eager && idx < 10 ? 'eager' : 'lazy'}
                decoding="async"
                className="h-44 w-full border-b border-border bg-white object-contain"
              />
            ) : (
              <div className="flex h-36 items-center justify-center border-b border-border bg-muted/20 text-xs text-muted-foreground">
                <Sparkles size={16} className="me-1.5 text-primary" aria-hidden="true" />
                <span>{item.engines.join(' / ')} Interactive Lab</span>
              </div>
            )}

            <div className="flex flex-1 flex-col gap-2 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="rounded bg-muted px-2 py-0.5 text-[11px] font-semibold text-muted-foreground">
                  {item.engines.join(' · ')}
                  {item.chapterLabel || item.chapter ? ` · ${item.chapterLabel || item.chapter}` : ''}
                </span>
                <div className="flex flex-wrap items-center gap-1.5">
                  {item.hasPoe && (
                    <span className="inline-flex items-center rounded bg-amber-500/15 px-2 py-0.5 text-[11px] font-semibold text-amber-700 dark:text-amber-300">
                      {item.lang === 'en' ? 'POE' : 'پیش‌بینی–مشاهده'}
                    </span>
                  )}
                  {item.missionCount > 0 && (
                    <span
                      className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-semibold ${
                        item.isComplete
                          ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                          : 'bg-primary/10 text-primary'
                      }`}
                    >
                      <CheckCircle2 size={12} aria-hidden="true" />
                      {item.lang === 'en'
                        ? `${item.completedCount}/${item.missionCount} missions`
                        : `${item.completedCount} از ${item.missionCount} مأموریت`}
                    </span>
                  )}
                </div>
              </div>

              <h3 className="m-0 text-base font-bold">
                <a
                  href={`/notes/${encodeURIComponent(item.slug)}`}
                  className="text-foreground no-underline hover:text-primary"
                >
                  {item.title}
                </a>
              </h3>

              {item.slogan &&
                (item.sloganHtml ? (
                  <p
                    className="m-0 text-xs leading-relaxed text-muted-foreground"
                    dangerouslySetInnerHTML={{ __html: item.sloganHtml }}
                  />
                ) : (
                  <p className="m-0 text-xs leading-relaxed text-muted-foreground">{item.slogan}</p>
                ))}

              <div className="mt-auto flex flex-wrap items-center justify-between gap-2 pt-2">
                <div className="flex flex-wrap gap-1.5">
                  {item.visualizes.slice(0, 3).map((v) => {
                    const slug = typeof v === 'string' ? v : v.slug;
                    const label = typeof v === 'string' ? v : v.title;
                    return (
                      <a
                        key={slug}
                        href={`/notes/${encodeURIComponent(slug)}`}
                        className="rounded border border-border px-2 py-0.5 text-[11px] text-muted-foreground no-underline hover:border-primary/40 hover:text-foreground"
                      >
                        {label}
                      </a>
                    );
                  })}
                </div>
                <a
                  href={`/notes/${encodeURIComponent(item.slug)}`}
                  className="rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground no-underline hover:opacity-90"
                >
                  {item.lang === 'en' ? 'Open Lab →' : 'ورود به آزمایشگاه'}
                </a>
              </div>
            </div>
          </article>
  );

  return (
    <section className="my-4 flex flex-col gap-4" dir="rtl" lang="fa" data-labs-catalog>
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface p-4">
        <div>
          <div className="flex items-center gap-2">
            <Compass size={20} className="text-primary" aria-hidden="true" />
            <h2 className="m-0 text-lg font-bold">گالری آزمایشگاه‌های بصری و تعاملی</h2>
          </div>
          <p className="mt-1 mb-0 text-sm text-muted-foreground">
            مجموعهٔ آزمایشگاه‌های تعاملی MathPlot v2، Microlab و GeoGebra با پیش‌بینی تعاملی (POE) و مأموریت‌های اکتشافی.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {(['fa', 'en', 'all'] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              onClick={() => setLangFilter(mode)}
              className={`rounded-lg border px-3 py-1.5 text-xs font-semibold cursor-pointer ${
                langFilter === mode
                  ? 'border-primary bg-primary/15 text-primary'
                  : 'border-border bg-background text-foreground'
              }`}
            >
              {mode === 'fa' ? 'فارسی' : mode === 'en' ? 'English' : 'همه'}
            </button>
          ))}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[220px]">
          <Search
            size={15}
            className="pointer-events-none absolute top-1/2 start-3 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="جست‌وجوی آزمایشگاه یا مفهوم (مثلاً سوپریمم، هاینه–بورل، آپولونیوس)…"
            className="w-full rounded-lg border border-border bg-surface py-2 ps-9 pe-3 text-sm text-foreground"
          />
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {(['all', 'MathPlot', 'Microlab', 'GeoGebra'] as const).map((eng) => (
            <button
              key={eng}
              type="button"
              onClick={() => setEngineFilter(eng)}
              className={`rounded-lg border px-2.5 py-1.5 text-xs font-semibold cursor-pointer ${
                engineFilter === eng
                  ? 'border-primary bg-primary/15 text-primary'
                  : 'border-border bg-surface text-muted-foreground'
              }`}
            >
              {eng === 'all' ? 'همهٔ موتورها' : eng}
            </button>
          ))}
        </div>
        <label className="flex items-center gap-2 text-xs font-medium text-muted-foreground cursor-pointer">
          <input
            type="checkbox"
            checked={onlyRemaining}
            onChange={(e) => setOnlyRemaining(e.target.checked)}
          />
          <span>فقط آزمایشگاه‌های ناتمام</span>
        </label>
      </div>

      {featured.length > 0 && (
        <div className="flex flex-col gap-3">
          <h3 className="m-0 text-sm font-bold text-foreground">
            آزمایشگاه‌های تعاملی ویژه ({featured.length})
          </h3>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {featured.map((item, idx) => renderCard(item, idx, true))}
          </div>
        </div>
      )}

      {secondary.length > 0 && (
        <div className="flex flex-col gap-3 pt-2">
          <h3 className="m-0 text-sm font-bold text-muted-foreground">
            سایر نمودارهای درون‌متنی ({secondary.length})
          </h3>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {secondary.map((item, idx) => renderCard(item, idx, false))}
          </div>
        </div>
      )}
    </section>
  );
}
