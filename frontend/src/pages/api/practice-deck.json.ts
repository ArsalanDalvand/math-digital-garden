import type { APIRoute } from 'astro';
import { getKnowledgeIndex } from '../../lib/catalogue.mjs';
import { renderInlineMathHtml } from '../../lib/inline-katex.mjs';
import { detectNoteLang, localizedNoteTitle } from '../../lib/pipeline/wikilink-utils.mjs';

export const prerender = false;

export interface PracticeClozeCard {
  id: string;
  slug: string;
  title: string;
  lang: 'fa' | 'en';
  prompt: string;
  promptHtml: string;
  answer: string;
  answerHtml: string;
  hint: string;
}

const CLOZE_SOURCE = String.raw`:cloze\[([^\]\r\n]+)\](?:\{([^}\r\n]*)\})?`;
const HINT_ATTR_RE = /\bhint=(?:"([^"]*)"|'([^']*)')/;

let cachedFingerprint = '';
let cachedDeck: Array<Omit<PracticeClozeCard, 'promptHtml' | 'answerHtml'>> = [];

function cleanSentenceSnippet(raw: string): string {
  return raw
    .replace(/^---[\s\S]*?---\s*/, '')
    .replace(/:::+[a-zA-Z0-9_-]*(\[[^\]]*\])?(\{[^}]*\})?/g, '')
    .replace(/\[\[([^|\]]+)\|([^\]]+)\]\]/g, '$2')
    .replace(/\[\[([^\]]+)\]\]/g, '$1')
    .replace(/:sidenote\[[^\]]*\]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractCardsFromMarkdown(
  slug: string,
  title: string,
  lang: 'fa' | 'en',
  raw: string,
): Array<Omit<PracticeClozeCard, 'promptHtml' | 'answerHtml'>> {
  const out: Array<Omit<PracticeClozeCard, 'promptHtml' | 'answerHtml'>> = [];
  const cleanBody = String(raw || '').replace(/^---[\s\S]*?---\s*/, '');
  const scanRe = new RegExp(CLOZE_SOURCE, 'g');
  const stripRe = new RegExp(CLOZE_SOURCE, 'g');
  let idx = 0;

  for (const line of cleanBody.split(/\r?\n/)) {
    if (!line.includes(':cloze[')) continue;
    scanRe.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = scanRe.exec(line)) !== null) {
      const answer = match[1].trim();
      const attrRaw = match[2] ?? '';
      const hintMatch = HINT_ATTR_RE.exec(attrRaw);
      const hint = (hintMatch?.[1] || hintMatch?.[2] || '').trim();
      const replacedLine = `${line.slice(0, match.index)} [ ___ ] ${line.slice(match.index + match[0].length)}`;
      const prompt = cleanSentenceSnippet(replacedLine.replace(stripRe, '$1'));
      if (!answer || prompt.length < 8) continue;
      out.push({
        id: `${slug}#cloze-${idx++}`,
        slug,
        title,
        lang,
        prompt,
        answer,
        hint,
      });
    }
  }
  return out;
}

export const GET: APIRoute = async ({ request }) => {
  try {
    const index = await getKnowledgeIndex();
    if (index.namesFingerprint !== cachedFingerprint || cachedDeck.length === 0) {
      const cards: Array<Omit<PracticeClozeCard, 'promptHtml' | 'answerHtml'>> = [];
      for (const note of index.notes) {
        if (!note.current_content?.includes(':cloze[')) continue;
        const lang = detectNoteLang(note);
        const title = localizedNoteTitle(note, lang);
        cards.push(...extractCardsFromMarkdown(note.slug, title, lang, note.current_content));
      }
      cachedDeck = cards;
      cachedFingerprint = index.namesFingerprint;
    }

    const url = new URL(request.url);
    const langFilter = url.searchParams.get('lang') ?? '';
    const filtered =
      langFilter === 'fa' || langFilter === 'en'
        ? cachedDeck.filter((c) => c.lang === langFilter)
        : cachedDeck;

    const sliced: PracticeClozeCard[] = filtered.slice(0, 80).map((card) => ({
      ...card,
      promptHtml: renderInlineMathHtml(card.prompt),
      answerHtml: renderInlineMathHtml(card.answer),
    }));

    return Response.json(
      {
        total: filtered.length,
        cards: sliced,
      },
      {
        status: 200,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'public, max-age=120',
        },
      },
    );
  } catch {
    return Response.json({ detail: 'Practice deck unavailable' }, { status: 503 });
  }
};
