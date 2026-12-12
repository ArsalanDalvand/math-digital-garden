/**
 * Parses prefix filters (`def:`, `thm:`, `ex:`, `pit:`, `lab:`, `ims:`) and
 * common math symbol shortcuts for CommandPalette (Cmd+K).
 */

const PREFIX_KINDS: Record<string, string> = {
  def: 'concept',
  thm: 'assertion',
  ex: 'problem',
  pit: 'pitfall',
  lab: 'visual_lab',
};

const SYMBOL_EXPANSIONS: Array<[RegExp, string]> = [
  [/ℝ\^k|R\^k/g, 'اقلیدسی Euclidean'],
  [/\bsup\b/gi, 'sup سوپرمم کوچک‌ترین کران بالا'],
  [/\binf\b/gi, 'inf اینفیمم بزرگ‌ترین کران پایین'],
  [/ℚ/g, 'گویا rational'],
  [/ℝ/g, 'حقیقی real'],
];

export interface ParsedCmdkQuery {
  prefix: string;
  cleanQuery: string;
  effectiveQuery: string;
  effectiveKind: string;
  glossaryOnly: boolean;
}

export function parseCmdkQuery(rawQuery: string, fallbackKind = ''): ParsedCmdkQuery {
  const trimmed = String(rawQuery || '').trim();
  const prefixMatch = /^(def|thm|ex|pit|lab|ims):(.*)$/i.exec(trimmed);

  let prefix = '';
  let body = trimmed;
  let effectiveKind = fallbackKind;
  let glossaryOnly = false;

  if (prefixMatch) {
    prefix = prefixMatch[1].toLowerCase();
    body = prefixMatch[2].trim();
    if (prefix === 'ims') {
      glossaryOnly = true;
    } else if (PREFIX_KINDS[prefix]) {
      effectiveKind = PREFIX_KINDS[prefix];
    }
  }

  let expanded = body;
  for (const [pattern, replacement] of SYMBOL_EXPANSIONS) {
    if (pattern.test(body) && body.split(/\s+/).length <= 2) {
      expanded = replacement;
      break;
    }
  }

  return {
    prefix,
    cleanQuery: body,
    effectiveQuery: expanded,
    effectiveKind,
    glossaryOnly,
  };
}
