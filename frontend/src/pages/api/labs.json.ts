import crypto from 'node:crypto';
import type { APIRoute } from 'astro';
import staticLabPosters from '../../data/geogebra-posters.json' with { type: 'json' };
import { getKnowledgeIndex } from '../../lib/catalogue.mjs';
import { computeGeoGebraHash, parseGeoGebra, parseMathPlot, parseMicrolab } from '../../lib/obsidian-plugins.mjs';
import { detectNoteLang, localizedNoteTitle } from '../../lib/pipeline/wikilink-utils.mjs';

export const prerender = false;

export interface LabCatalogEntry {
  slug: string;
  title: string;
  slogan: string;
  lang: 'fa' | 'en';
  chapter: string;
  labIds: string[];
  engines: string[];
  visualizes: string[];
  poster: string;
  missionCount: number;
  hasPoe: boolean;
}

const FENCE_RE = /```(geogebra|ggb|mathplot|microlab)[ \t]*\r?\n([\s\S]*?)\r?\n```/gi;

let cachedFingerprint = '';
let cachedEntries: LabCatalogEntry[] = [];

function extractLabMetadata(raw: string): {
  labIds: string[];
  engines: string[];
  poster: string;
  missionCount: number;
  hasPoe: boolean;
} {
  const labIds: string[] = [];
  const engines = new Set<string>();
  const posters = staticLabPosters as Record<string, string | string[]>;
  let poster = '';
  let missionCount = 0;
  let hasPoe = false;

  const re = new RegExp(FENCE_RE.source, 'gi');
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    const lang = m[1].toLowerCase();
    try {
      const cfg =
        lang === 'mathplot'
          ? parseMathPlot(m[2])
          : lang === 'microlab'
            ? parseMicrolab(m[2])
            : parseGeoGebra(m[2]);
      const id = cfg.id || '';
      if (id) labIds.push(id);
      engines.add(
        cfg.engine === 'microlab' || lang === 'microlab'
          ? 'Microlab'
          : cfg.engine === 'mathplot' || lang === 'mathplot'
            ? 'MathPlot'
            : 'GeoGebra',
      );
      if (!poster) {
        const h = computeGeoGebraHash(cfg);
        const byId = id ? posters[`id:${id}`] : undefined;
        const byHash = posters[`hash:${h}`];
        poster =
          cfg.poster ||
          (typeof byId === 'string' ? byId : '') ||
          (typeof byHash === 'string' ? byHash : '') ||
          '';
      }
      if (Array.isArray(cfg.missions)) missionCount += cfg.missions.length;
      if (cfg.poe) hasPoe = true;
    } catch {}
  }

  return {
    labIds,
    engines: Array.from(engines),
    poster,
    missionCount,
    hasPoe,
  };
}

export const GET: APIRoute = async ({ request }) => {
  const url = new URL(request.url);
  const langFilter = url.searchParams.get('lang');

  const index = await getKnowledgeIndex();
  if (index.namesFingerprint !== cachedFingerprint) {
    const next: LabCatalogEntry[] = [];
    for (const note of index.notes) {
      const rm = (note.render_meta ?? {}) as Record<string, unknown>;
      const raw = String(note.current_content || '');
      const isVisualLab = rm.kind === 'visual_lab' || /```(?:geogebra|ggb|mathplot|microlab)/i.test(raw);
      if (!isVisualLab) continue;

      const lang: 'fa' | 'en' = detectNoteLang(note) === 'en' ? 'en' : 'fa';
      const title = localizedNoteTitle(note, lang);
      const meta = extractLabMetadata(raw);
      const visualizes = Array.isArray(rm.rel_visualizes)
        ? rm.rel_visualizes.filter((x): x is string => typeof x === 'string').slice(0, 6)
        : [];
      const chapter = note.chapter_slug || '';

      next.push({
        slug: note.slug,
        title,
        slogan: String((lang === 'en' ? rm.slogan_en : rm.slogan_fa) || rm.slogan_fa || rm.slogan_en || ''),
        lang,
        chapter,
        labIds: meta.labIds,
        engines: meta.engines.length > 0 ? meta.engines : ['GeoGebra'],
        visualizes,
        poster: meta.poster,
        missionCount: meta.missionCount,
        hasPoe: meta.hasPoe,
      });
    }
    cachedEntries = next;
    cachedFingerprint = index.namesFingerprint;
  }

  const filtered =
    langFilter === 'fa' || langFilter === 'en'
      ? cachedEntries.filter((e) => e.lang === langFilter)
      : cachedEntries;

  const payload = JSON.stringify({ labs: filtered, total: filtered.length });
  const etag = `"${crypto.createHash('sha1').update(payload).digest('hex').slice(0, 16)}"`;
  if (request.headers.get('if-none-match') === etag) {
    return new Response(null, { status: 304, headers: { ETag: etag } });
  }

  return new Response(payload, {
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'public, max-age=120',
      ETag: etag,
    },
  });
};
