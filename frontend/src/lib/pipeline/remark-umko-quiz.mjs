import yaml from 'yaml';
import { unified } from 'unified';
import rehypeParse from 'rehype-parse';
import { visit } from 'unist-util-visit';
import { renderInlineMathHtml } from '../inline-katex.mjs';

const htmlFragmentParser = unified().use(rehypeParse, { fragment: true });

// biome-ignore lint/suspicious/noControlCharactersInRegex: detect YAML double-quoted LaTeX backslash corruption (\f, \t, \b, etc.)
const CONTROL_CHAR_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f]/;

/** @param {unknown} value @returns {boolean} */
function hasControlChars(value) {
  if (typeof value === 'string') return CONTROL_CHAR_RE.test(value);
  if (Array.isArray(value)) return value.some(hasControlChars);
  if (value && typeof value === 'object') return Object.values(value).some(hasControlChars);
  return false;
}

/** @param {string} value */
const normalizeKey = (value) => value.trim().normalize('NFC').toLocaleLowerCase('fa');

/**
 * Resolve a `pitfall_uid` (e.g. `MK-08PF02`) against the active knowledge index.
 * @param {unknown} rawUid
 * @param {Map<string, string[]>} [names]
 * @param {Map<string, any> | any[]} [metadata]
 * @returns {{ uid: string; slug?: string; href?: string; title?: string } | null}
 */
function resolvePitfallRef(rawUid, names, metadata) {
  if (typeof rawUid !== 'string' || !rawUid.trim()) return null;
  const uid = rawUid.trim();
  const candidates = names?.get(normalizeKey(uid)) ?? [];
  if (candidates.length === 1) {
    const slug = candidates[0];
    const meta =
      metadata instanceof Map
        ? metadata.get(slug)
        : Array.isArray(metadata)
          ? metadata.find((item) => item?.slug === slug)
          : undefined;
    return {
      uid,
      slug,
      href: `/notes/${encodeURIComponent(slug)}`,
      title: String(meta?.title_fa || meta?.title || uid),
    };
  }
  return { uid };
}

/**
 * Validate and pre-render a YAML `quiz` block into SSR-safe KaTeX payload + fallback HAST.
 * @param {string} rawYaml
 * @param {{ names?: Map<string, string[]>; metadata?: Map<string, any> | any[] }} [context]
 * @returns {{ ok: true; payload: any } | { ok: false; error: string }}
 */
export function parseAndValidateQuiz(rawYaml, context = {}) {
  let parsed;
  try {
    parsed = yaml.parse(rawYaml);
  } catch (err) {
    return { ok: false, error: `خطا در نحو YAML بلوک خودآزمایی: ${String(/** @type {any} */ (err)?.message || err)}` };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'ساختار بلوک خودآزمایی باید یک نگاشت YAML معتبر باشد.' };
  }

  if (hasControlChars(parsed)) {
    return {
      ok: false,
      error:
        'کاراکتر کنترلی نامعتبر در YAML شناسایی شد (احتمالاً بک‌اسلش LaTeX مانند \\frac یا \\text درون کوتیشن دوتایی "..." آمده است؛ از کوتیشن تکی \'...\' استفاده کنید).',
    };
  }

  const prompt = typeof parsed.prompt === 'string' ? parsed.prompt.trim() : '';
  if (!prompt) {
    return { ok: false, error: 'فیلد الزامی prompt در بلوک خودآزمایی خالی است.' };
  }

  if (!Array.isArray(parsed.options) || parsed.options.length < 2) {
    return { ok: false, error: 'بلوک خودآزمایی باید دست‌کم ۲ گزینه در options داشته باشد.' };
  }

  /** @type {Array<{ index: number; textHtml: string; correct: boolean; feedbackHtml: string; nudgeHtml: string; pitfall: ReturnType<typeof resolvePitfallRef> }>} */
  const options = [];
  let correctCount = 0;

  for (let i = 0; i < parsed.options.length; i++) {
    const opt = parsed.options[i];
    if (!opt || typeof opt !== 'object' || typeof opt.text !== 'string' || !opt.text.trim()) {
      return { ok: false, error: `گزینهٔ شمارهٔ ${i + 1} فاقد متن معتبر (text) است.` };
    }
    const isCorrect = opt.correct === true;
    if (opt.correct !== undefined && typeof opt.correct !== 'boolean') {
      return { ok: false, error: `مقدار correct در گزینهٔ شمارهٔ ${i + 1} باید true یا false باشد.` };
    }
    if (isCorrect) correctCount += 1;

    options.push({
      index: i,
      textHtml: renderInlineMathHtml(opt.text.trim()),
      correct: isCorrect,
      feedbackHtml: typeof opt.feedback === 'string' && opt.feedback.trim() ? renderInlineMathHtml(opt.feedback.trim()) : '',
      nudgeHtml: typeof opt.nudge === 'string' && opt.nudge.trim() ? renderInlineMathHtml(opt.nudge.trim()) : '',
      pitfall: resolvePitfallRef(opt.pitfall_uid, context.names, context.metadata),
    });
  }

  if (correctCount !== 1) {
    return {
      ok: false,
      error: `بلوک خودآزمایی باید دقیقاً ۱ گزینهٔ صحیح (correct: true) داشته باشد (تعداد فعلی: ${correctCount}).`,
    };
  }

  const timeSec =
    typeof parsed.time_sec === 'number' && Number.isFinite(parsed.time_sec) && parsed.time_sec > 0
      ? Math.round(parsed.time_sec)
      : null;

  /** @type {null | { promptHtml: string; options: Array<{ index: number; textHtml: string; correct: boolean; feedbackHtml: string }> }} */
  let tier2 = null;
  if (parsed.tier2_reason !== undefined) {
    const t2 = parsed.tier2_reason;
    if (!t2 || typeof t2 !== 'object' || typeof t2.prompt !== 'string' || !t2.prompt.trim() || !Array.isArray(t2.options) || t2.options.length < 2) {
      return { ok: false, error: 'بخش tier2_reason باید شامل prompt و دست‌کم ۲ گزینه باشد.' };
    }
    let t2Correct = 0;
    const t2Opts = [];
    for (let i = 0; i < t2.options.length; i++) {
      const o = t2.options[i];
      if (!o || typeof o !== 'object' || typeof o.text !== 'string' || !o.text.trim()) {
        return { ok: false, error: `گزینهٔ ${i + 1} در tier2_reason نامعتبر است.` };
      }
      const ok = o.correct === true;
      if (ok) t2Correct += 1;
      t2Opts.push({
        index: i,
        textHtml: renderInlineMathHtml(o.text.trim()),
        correct: ok,
        feedbackHtml: typeof o.feedback === 'string' && o.feedback.trim() ? renderInlineMathHtml(o.feedback.trim()) : '',
      });
    }
    if (t2Correct !== 1) {
      return { ok: false, error: 'بخش tier2_reason باید دقیقاً ۱ گزینهٔ صحیح داشته باشد.' };
    }
    tier2 = {
      promptHtml: renderInlineMathHtml(t2.prompt.trim()),
      options: t2Opts,
    };
  }

  return {
    ok: true,
    payload: {
      id: typeof parsed.id === 'string' ? parsed.id.trim() : '',
      timeSec,
      cbm: parsed.cbm === true,
      promptHtml: renderInlineMathHtml(prompt),
      options,
      tier2,
    },
  };
}

/**
 * Build safe SSR fallback HAST for an invalid quiz block.
 * @param {string} errorMessage
 * @param {string} rawSource
 * @returns {any}
 */
function makeQuizErrorHast(errorMessage, rawSource) {
  return {
    hName: 'div',
    hProperties: { className: ['umko-quiz-error'], role: 'alert' },
    hChildren: [
      { type: 'element', tagName: 'p', properties: {}, children: [{ type: 'text', value: errorMessage }] },
      {
        type: 'element',
        tagName: 'details',
        properties: {},
        children: [
          { type: 'element', tagName: 'summary', properties: {}, children: [{ type: 'text', value: 'کد منبع خودآزمایی' }] },
          { type: 'element', tagName: 'pre', properties: { dir: 'ltr', tabIndex: 0 }, children: [{ type: 'text', value: rawSource }] },
        ],
      },
    ],
  };
}

/**
 * Remark plugin transforming fenced ` ```quiz ` blocks before `remark-rehype` (and any highlighter).
 * Pre-renders KaTeX at SSR time so `<QuizIsland>` requires 0 KB KaTeX on the client.
 *
 * @param {{ names?: Map<string, string[]>; metadata?: Map<string, any> | any[] }} [context]
 */
export function remarkUmkoQuiz(context = {}) {
  return (/** @type {import('mdast').Root} */ tree) => {
    visit(tree, 'code', (node) => {
      if ((node.lang || '').toLowerCase() !== 'quiz') return;
      const rawSource = node.value || '';
      const result = parseAndValidateQuiz(rawSource, context);
      if (!result.ok) {
        node.data = makeQuizErrorHast(result.error, rawSource);
        return;
      }

      const { payload } = result;
      // Non-interactive SSR preview parsed into clean HAST elements (never leaks correct answer)
      const optionListItems = payload.options.map(
        (/** @type {{ textHtml: string }} */ opt, /** @type {number} */ idx) => ({
          type: /** @type {const} */ ('element'),
          tagName: 'li',
          properties: { className: ['umko-quiz-ssr-option'] },
          children: [
            {
              type: /** @type {const} */ ('element'),
              tagName: 'span',
              properties: { className: ['umko-quiz-option-index'] },
              children: [{ type: /** @type {const} */ ('text'), value: (idx + 1).toLocaleString('fa-IR') }],
            },
            {
              type: /** @type {const} */ ('element'),
              tagName: 'span',
              properties: {},
              children: /** @type {import('hast').ElementContent[]} */ (
                htmlFragmentParser.parse(opt.textHtml).children
              ),
            },
          ],
        })
      );

      node.data = /** @type {any} */ ({
        hName: 'div',
        hProperties: {
          className: ['umko-quiz-host'],
          'data-umko-quiz': JSON.stringify(payload),
          'data-spoiler-tier': '3',
          ...(payload.id ? { 'data-quiz-id': payload.id } : {}),
        },
        hChildren: [
          {
            type: 'element',
            tagName: 'div',
            properties: { className: ['umko-quiz-ssr', 'umko-quiz-card'] },
            children: [
              {
                type: 'element',
                tagName: 'div',
                properties: { className: ['umko-quiz-header'] },
                children: [
                  {
                    type: 'element',
                    tagName: 'span',
                    properties: { className: ['umko-quiz-title-wrap'] },
                    children: [{ type: 'text', value: `خودآزمایی تعاملی${payload.cbm ? ' (CBM)' : ''}` }],
                  },
                ],
              },
              {
                type: 'element',
                tagName: 'div',
                properties: { className: ['umko-quiz-prompt'] },
                children: htmlFragmentParser.parse(payload.promptHtml).children,
              },
              {
                type: 'element',
                tagName: 'ol',
                properties: { className: ['umko-quiz-options'] },
                children: optionListItems,
              },
            ],
          },
        ],
      });
    });
  };
}
