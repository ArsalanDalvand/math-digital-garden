import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { APIRoute } from 'astro';
import { type GlossaryEntry, searchGlossaryEntries } from '../../lib/glossary-search';

export const prerender = false;

interface GlossaryPayload {
  entries: GlossaryEntry[];
  per_letter_counts?: Record<string, number>;
}

let cachedGlossary: GlossaryPayload | null = null;

async function loadGlossary(): Promise<GlossaryPayload> {
  if (cachedGlossary) return cachedGlossary;
  const candidatePaths = [
    resolve(process.cwd(), 'frontend/src/data/ims-glossary.json'),
    resolve(process.cwd(), 'src/data/ims-glossary.json'),
    new URL('../../data/ims-glossary.json', import.meta.url).pathname,
  ];
  for (const path of candidatePaths) {
    try {
      const raw = await readFile(path, 'utf8');
      const parsed = JSON.parse(raw) as GlossaryPayload;
      if (Array.isArray(parsed.entries)) {
        cachedGlossary = parsed;
        return cachedGlossary;
      }
    } catch {
      // Try next candidate path
    }
  }
  return { entries: [], per_letter_counts: {} };
}

export const GET: APIRoute = async ({ request }) => {
  const url = new URL(request.url);
  const q = (url.searchParams.get('q') ?? '').trim();
  const letter = (url.searchParams.get('letter') ?? '').trim().toLowerCase();
  const rawLimit = Number.parseInt(url.searchParams.get('limit') ?? '25', 10);
  const rawOffset = Number.parseInt(url.searchParams.get('offset') ?? '0', 10);
  const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(100, rawLimit)) : 25;
  const offset = Number.isFinite(rawOffset) ? Math.max(0, rawOffset) : 0;

  const data = await loadGlossary();
  const result = searchGlossaryEntries(data.entries, { q, letter, limit, offset });

  return Response.json(
    {
      total: result.total,
      totalEntries: data.entries.length,
      perLetterCounts: data.per_letter_counts ?? {},
      items: result.items,
    },
    {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'public, max-age=300',
      },
    },
  );
};
