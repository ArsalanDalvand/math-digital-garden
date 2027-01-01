import { parse as parseYaml } from 'yaml';
import { validateExpression } from './geogebra/expression-eval.mjs';

const VALID_ENGINES = new Set(['geogebra', 'websimple', 'mathplot', 'microlab', 'auto']);
const VALID_MICROLAB_WIDGETS = new Set(['venn', 'cantor', 'tromino', 'cantor-zigzag', 'compactness']);
const VALID_CONTROL_TYPES = new Set(['slider', 'segmented', 'toggle', 'number']);
const VALID_THEME_MODES = new Set(['auto', 'light', 'dark']);
const VALID_SWATCH_STYLES = new Set(['dot', 'line', 'dashed', 'square']);
const IDENTIFIER_RE = /^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/;
const HEX_COLOR_RE = /^#[0-9a-fA-F]{3,8}$/;

/** @param {string} str @param {number} seed */
function fnv1aHex(str, seed) {
  let h = seed >>> 0;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/**
 * Deterministic cross-environment content hash (no Node builtins required)
 * keyed by core lab rendering fields for build-time poster lookup & caching.
 * @param {Record<string, any>} config
 * @returns {string}
 */
export function computeGeoGebraHash(config) {
  const payload = JSON.stringify({
    engine: config.engine || 'geogebra',
    widget: config.widget || '',
    appName: config.appName || 'graphing',
    width: config.width || 700,
    height: config.height || 450,
    bounds: config.bounds || null,
    equalAxes: Boolean(config.equalAxes),
    showAxes: config.showAxes !== undefined ? Boolean(config.showAxes) : true,
    showGrid: config.showGrid !== undefined ? Boolean(config.showGrid) : true,
    commands: Array.isArray(config.commands) ? config.commands : [],
    plots: Array.isArray(config.plots) ? config.plots : [],
    points: Array.isArray(config.points) ? config.points : [],
    segments: Array.isArray(config.segments) ? config.segments : [],
    intervals: Array.isArray(config.intervals) ? config.intervals : [],
    regions: Array.isArray(config.regions) ? config.regions : [],
    labels: Array.isArray(config.labels) ? config.labels : [],
    repeat: Array.isArray(config.repeat) ? config.repeat : [],
    pdfStates: Array.isArray(config.pdfStates) ? config.pdfStates : [],
    materialId: config.materialId || '',
    filename: config.filename || '',
  });
  return `${fnv1aHex(payload, 0x811c9dc5)}${fnv1aHex(payload, 0x9e3779b1)}`;
}

/** @param {unknown} rawPdfStates */
function validatePdfStates(rawPdfStates) {
  if (!Array.isArray(rawPdfStates) || rawPdfStates.length === 0 || rawPdfStates.length > 4) {
    throw new Error('Invalid pdfStates list');
  }
  return rawPdfStates.map((/** @type {any} */ item, idx) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error(`Invalid pdfStates entry at ${idx}`);
    }
    const label =
      typeof item.label === 'string' && item.label.length <= 200
        ? item.label
        : `State ${idx + 1}`;
    if (!item.set || typeof item.set !== 'object' || Array.isArray(item.set)) {
      throw new Error(`Invalid pdfStates set at ${idx}`);
    }
    /** @type {Record<string, number | boolean | string>} */
    const cleanSet = {};
    for (const [k, v] of Object.entries(item.set)) {
      if (!IDENTIFIER_RE.test(k)) throw new Error(`Invalid pdfStates key: ${k}`);
      if (typeof v !== 'number' && typeof v !== 'boolean' && typeof v !== 'string') {
        throw new Error(`Invalid pdfStates value for ${k}`);
      }
      cleanSet[k] = v;
    }
    return { label, set: cleanSet };
  });
}

/** @param {unknown} rawTicks @param {string} key */
function validateTicks(rawTicks, key) {
  if (!Array.isArray(rawTicks) || rawTicks.length > 32) {
    throw new Error(`Invalid ${key}`);
  }
  return rawTicks.map((/** @type {any} */ item) => {
    if (typeof item === 'number' && Number.isFinite(item)) return item;
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      if (typeof item.value !== 'number' || !Number.isFinite(item.value)) {
        throw new Error(`Invalid ${key} value`);
      }
      const label =
        typeof item.label === 'string' && item.label.length <= 80
          ? item.label
          : String(item.value);
      return { value: item.value, label };
    }
    throw new Error(`Invalid ${key} item`);
  });
}

/** @param {unknown} rawControls */
function validateControls(rawControls) {
  if (!Array.isArray(rawControls) || rawControls.length > 24) {
    throw new Error('Invalid controls list');
  }
  return rawControls.map((/** @type {any} */ item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error('Invalid control entry');
    }
    const name = typeof item.name === 'string' ? item.name.trim() : '';
    if (!IDENTIFIER_RE.test(name)) {
      throw new Error(`Invalid control name: ${String(item.name)}`);
    }
    const type = typeof item.type === 'string' ? item.type : 'slider';
    if (!VALID_CONTROL_TYPES.has(type)) {
      throw new Error(`Invalid control type: ${type}`);
    }
    const label = typeof item.label === 'string' && item.label.length <= 200 ? item.label : name;
    /** @type {Record<string, any>} */
    const clean = { name, type, label };

    for (const numKey of ['min', 'max', 'step', 'default']) {
      if (item[numKey] !== undefined) {
        if (typeof item[numKey] !== 'number' || !Number.isFinite(item[numKey])) {
          if (!(numKey === 'default' && typeof item[numKey] === 'boolean')) {
            throw new Error(`Invalid control ${numKey} for ${name}`);
          }
        }
        clean[numKey] = item[numKey];
      }
    }

    if (item.visibleWhen !== undefined) {
      if (typeof item.visibleWhen !== 'string' || !validateExpression(item.visibleWhen).ok) {
        throw new Error(`Invalid visibleWhen expression for ${name}`);
      }
      clean.visibleWhen = item.visibleWhen;
    }

    if (item.ticks !== undefined) {
      if (typeof item.ticks === 'boolean') {
        clean.ticks = item.ticks;
      } else if (
        Array.isArray(item.ticks) &&
        item.ticks.length <= 16 &&
        item.ticks.every((/** @type {unknown} */ t) => typeof t === 'number' && Number.isFinite(t))
      ) {
        clean.ticks = item.ticks;
      } else {
        throw new Error(`Invalid ticks for ${name}`);
      }
    }

    if (item.play !== undefined) {
      if (typeof item.play !== 'boolean') throw new Error(`Invalid play flag for ${name}`);
      clean.play = item.play;
    }

    if (item.playIntervalMs !== undefined) {
      if (
        !Number.isInteger(item.playIntervalMs) ||
        item.playIntervalMs < 250 ||
        item.playIntervalMs > 4000
      ) {
        throw new Error(`Invalid playIntervalMs for ${name}`);
      }
      clean.playIntervalMs = item.playIntervalMs;
    }

    if (item.options !== undefined) {
      if (!Array.isArray(item.options) || item.options.length > 16) {
        throw new Error(`Invalid options for ${name}`);
      }
      clean.options = item.options.map((/** @type {any} */ opt) => {
        if (!opt || typeof opt !== 'object' || Array.isArray(opt)) {
          throw new Error(`Invalid option in ${name}`);
        }
        const optVal = opt.value;
        if (typeof optVal !== 'number' && typeof optVal !== 'string' && typeof optVal !== 'boolean') {
          throw new Error(`Invalid option value in ${name}`);
        }
        const optLabel =
          typeof opt.label === 'string' && opt.label.length <= 160 ? opt.label : String(optVal);
        return { value: optVal, label: optLabel };
      });
    }
    return clean;
  });
}

/** @param {unknown} rawReadouts */
function validateReadouts(rawReadouts) {
  if (!Array.isArray(rawReadouts) || rawReadouts.length > 16) {
    throw new Error('Invalid readouts list');
  }
  return rawReadouts.map((/** @type {any} */ item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error('Invalid readout entry');
    }
    const formula =
      typeof item.formula === 'string' && item.formula.trim()
        ? item.formula.trim()
        : '';
    if (item.formula !== undefined && (typeof item.formula !== 'string' || item.formula.length > 500)) {
      throw new Error('Invalid readout formula');
    }
    /** @type {Array<{ when?: string; value?: number | string | boolean; text: string }> | undefined} */
    let cases;
    if (item.cases !== undefined) {
      if (!Array.isArray(item.cases) || item.cases.length === 0 || item.cases.length > 16) {
        throw new Error('Invalid readout cases');
      }
      cases = item.cases.map((/** @type {any} */ cs) => {
        if (!cs || typeof cs !== 'object' || Array.isArray(cs)) {
          throw new Error('Invalid readout case');
        }
        if (typeof cs.text !== 'string' || !cs.text.trim() || cs.text.length > 240) {
          throw new Error('Invalid readout case text');
        }
        /** @type {{ when?: string; value?: number | string | boolean; text: string }} */
        const cleanCase = { text: cs.text };
        if (cs.when !== undefined) {
          if (typeof cs.when !== 'string' || !validateExpression(cs.when).ok) {
            throw new Error(`Invalid readout case when: ${String(cs.when)}`);
          }
          cleanCase.when = cs.when;
        }
        if (cs.value !== undefined) {
          if (typeof cs.value !== 'number' && typeof cs.value !== 'string' && typeof cs.value !== 'boolean') {
            throw new Error('Invalid readout case value');
          }
          cleanCase.value = cs.value;
        }
        return cleanCase;
      });
    }
    if (!formula && (!cases || cases.length === 0)) {
      throw new Error('Readout requires formula or cases');
    }
    const label =
      typeof item.label === 'string' && item.label.length <= 160 ? item.label : '';
    const vars = Array.isArray(item.vars)
      ? item.vars
          .filter((/** @type {unknown} */ v) => typeof v === 'string' && IDENTIFIER_RE.test(v))
          .slice(0, 20)
      : [];
    /** @type {Record<string, any>} */
    const out = { label, vars };
    if (formula) out.formula = formula;
    if (cases) out.cases = cases;
    if (item.unit !== undefined) {
      if (typeof item.unit !== 'string' || item.unit.length > 48) {
        throw new Error('Invalid readout unit');
      }
      out.unit = item.unit;
    }
    if (item.visibleWhen !== undefined) {
      if (typeof item.visibleWhen !== 'string' || !validateExpression(item.visibleWhen).ok) {
        throw new Error('Invalid readout visibleWhen');
      }
      out.visibleWhen = item.visibleWhen;
    }
    if (item.accent !== undefined) {
      if (typeof item.accent !== 'string' || !HEX_COLOR_RE.test(item.accent)) {
        throw new Error('Invalid readout accent color');
      }
      out.accent = item.accent;
    }
    return out;
  });
}

/** @param {unknown} rawExplain */
function validateExplain(rawExplain) {
  if (!Array.isArray(rawExplain) || rawExplain.length > 120) {
    throw new Error('Invalid list');
  }
  return rawExplain.map((/** @type {any} */ entry) => {
    if (typeof entry === 'string') {
      if (entry.length > 2000) throw new Error('Invalid list');
      return entry;
    }
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error('Invalid explain entry');
    }
    if (typeof entry.text !== 'string' || !entry.text.trim() || entry.text.length > 2000) {
      throw new Error('Invalid explain text');
    }
    /** @type {Record<string, any>} */
    const clean = { text: entry.text };
    if (entry.color !== undefined) {
      if (typeof entry.color !== 'string' || !HEX_COLOR_RE.test(entry.color)) {
        throw new Error(`Invalid explain color: ${String(entry.color)}`);
      }
      clean.color = entry.color;
    }
    if (entry.style !== undefined) {
      if (typeof entry.style !== 'string' || !VALID_SWATCH_STYLES.has(entry.style)) {
        throw new Error(`Invalid explain style: ${String(entry.style)}`);
      }
      clean.style = entry.style;
    }
    if (entry.tag !== undefined) {
      if (typeof entry.tag !== 'string' || entry.tag.length > 48) {
        throw new Error('Invalid explain tag');
      }
      clean.tag = entry.tag;
    }
    if (entry.when !== undefined) {
      if (typeof entry.when !== 'string' || !validateExpression(entry.when).ok) {
        throw new Error(`Invalid explain when: ${String(entry.when)}`);
      }
      clean.when = entry.when;
    }
    if (entry.set !== undefined) {
      if (!entry.set || typeof entry.set !== 'object' || Array.isArray(entry.set)) {
        throw new Error('Invalid explain set map');
      }
      /** @type {Record<string, number | boolean | string>} */
      const setMap = {};
      for (const [k, v] of Object.entries(entry.set)) {
        if (!IDENTIFIER_RE.test(k)) throw new Error(`Invalid explain set key: ${k}`);
        if (typeof v !== 'number' && typeof v !== 'boolean' && typeof v !== 'string') {
          throw new Error(`Invalid explain set value for ${k}`);
        }
        setMap[k] = v;
      }
      clean.set = setMap;
    }
    return clean;
  });
}

/** @param {unknown} rawPresets */
function validatePresets(rawPresets) {
  if (!Array.isArray(rawPresets) || rawPresets.length > 24) {
    throw new Error('Invalid presets list');
  }
  return rawPresets.map((/** @type {any} */ item, idx) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error('Invalid preset entry');
    }
    const label = typeof item.label === 'string' && item.label.length <= 200 ? item.label : `Step ${idx + 1}`;
    if (!item.set || typeof item.set !== 'object' || Array.isArray(item.set)) {
      throw new Error('Invalid preset set map');
    }
    /** @type {Record<string, number | boolean | string>} */
    const set = {};
    for (const [k, v] of Object.entries(item.set)) {
      if (!IDENTIFIER_RE.test(k)) throw new Error(`Invalid preset param key: ${k}`);
      if (typeof v !== 'number' && typeof v !== 'boolean' && typeof v !== 'string') {
        throw new Error(`Invalid preset param value for ${k}`);
      }
      set[k] = v;
    }
    /** @type {{ id: string; label: string; set: Record<string, number | boolean | string>; note?: string }} */
    const clean = {
      id: typeof item.id === 'string' && item.id.length <= 80 ? item.id : `preset-${idx + 1}`,
      label,
      set,
    };
    if (typeof item.note === 'string' && item.note.length <= 600) {
      clean.note = item.note;
    }
    return clean;
  });
}

/** @param {any} rawPoe */
function validatePoe(rawPoe) {
  if (!rawPoe || typeof rawPoe !== 'object' || Array.isArray(rawPoe)) {
    throw new Error('Invalid poe configuration');
  }
  if (typeof rawPoe.prompt !== 'string' || !rawPoe.prompt.trim() || rawPoe.prompt.length > 600) {
    throw new Error('Invalid poe prompt');
  }
  const type = rawPoe.type === 'choice' ? 'choice' : 'number';
  /** @type {Record<string, any>} */
  const clean = { prompt: rawPoe.prompt, type };

  if (rawPoe.expected !== undefined) {
    if (typeof rawPoe.expected !== 'number' && typeof rawPoe.expected !== 'string') {
      throw new Error('Invalid poe expected value');
    }
    clean.expected = rawPoe.expected;
  }
  if (rawPoe.tolerance !== undefined) {
    if (typeof rawPoe.tolerance !== 'number' || !Number.isFinite(rawPoe.tolerance) || rawPoe.tolerance < 0) {
      throw new Error('Invalid poe tolerance');
    }
    clean.tolerance = rawPoe.tolerance;
  }
  if (rawPoe.options !== undefined) {
    if (!Array.isArray(rawPoe.options) || rawPoe.options.length > 8) {
      throw new Error('Invalid poe options');
    }
    clean.options = rawPoe.options.map((/** @type {any} */ opt) => {
      if (typeof opt === 'string') return { value: opt, label: opt };
      if (!opt || typeof opt !== 'object' || Array.isArray(opt)) throw new Error('Invalid poe option');
      return {
        value: String(opt.value ?? opt.label ?? ''),
        label: String(opt.label ?? opt.value ?? '').slice(0, 240),
      };
    });
  }
  if (typeof rawPoe.revealNote === 'string' && rawPoe.revealNote.length <= 600) {
    clean.revealNote = rawPoe.revealNote;
  }
  return clean;
}

/** @param {unknown} rawMissions */
function validateMissions(rawMissions) {
  if (!Array.isArray(rawMissions) || rawMissions.length > 12) {
    throw new Error('Invalid missions list');
  }
  return rawMissions.map((/** @type {any} */ item, idx) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error('Invalid mission entry');
    }
    if (typeof item.prompt !== 'string' || !item.prompt.trim() || item.prompt.length > 500) {
      throw new Error('Invalid mission prompt');
    }
    if (typeof item.check !== 'string' || !validateExpression(item.check).ok) {
      throw new Error(`Invalid mission check expression: ${String(item.check)}`);
    }
    return {
      id: typeof item.id === 'string' && item.id.length <= 80 ? item.id : `mission-${idx + 1}`,
      title: typeof item.title === 'string' && item.title.length <= 200 ? item.title : `مأموریت ${idx + 1}`,
      prompt: item.prompt,
      check: item.check,
      success: typeof item.success === 'string' && item.success.length <= 500 ? item.success : '',
    };
  });
}

/** @param {string} raw @param {string[]} assets @param {{ defaultEngine?: string }} [opts] */
export function parseGeoGebra(raw, assets = [], opts = {}) {
  if (raw.length > 600_000) throw new Error('GeoGebra block too large');
  const cleanRaw = raw
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*>\s?/, ''))
    .join('\n');
  let value = parseYaml(cleanRaw, { maxAliasCount: 0 });
  if (typeof value === 'string') {
    value = { commands: raw.split(/\r?\n/).map((x) => x.trim()).filter(Boolean) };
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Invalid GeoGebra block');
  }
  const config = {
    appName: 'graphing',
    width: 700,
    height: 450,
    caption: 'رسم تعاملی',
    commands: [],
    explain: [],
    ...(opts.defaultEngine ? { engine: opts.defaultEngine } : {}),
    ...value,
  };

  if (!['graphing', 'geometry', '3d', 'classic', 'suite', 'evaluator', 'scientific', 'notes'].includes(config.appName)) {
    throw new Error('Invalid app');
  }
  for (const [key, min, max] of [
    ['width', 200, 1600],
    ['height', 120, 1000],
  ]) {
    if (!Number.isInteger(config[key]) || config[key] < min || config[key] > max) {
      throw new Error('Invalid size');
    }
  }
  if (
    !Array.isArray(config.commands) ||
    config.commands.length > 220 ||
    !config.commands.every(/** @param {unknown} c */ (c) => typeof c === 'string' && c.length <= 2000)
  ) {
    throw new Error('Invalid list');
  }
  config.explain = validateExplain(config.explain);
  if (typeof config.caption !== 'string' || config.caption.length > 500) {
    throw new Error('Invalid caption');
  }

  const booleans = [
    'showToolBar',
    'showAlgebraInput',
    'showMenuBar',
    'showToolBarHelp',
    'allowStyleBar',
    'enableUndoRedo',
    'showZoomButtons',
    'showFullscreenButton',
    'showAnimationButton',
    'showResetIcon',
    'showSuggestionButtons',
    'showStartTooltip',
    'playButton',
    'enableRightClick',
    'enableLabelDrags',
    'enableShiftDragZoom',
    'preventFocus',
    'transparentGraphics',
    'randomize',
    'enable3d',
    'enableCAS',
    'textmode',
    'equalAxes',
    'showCanvasSliders',
    'showAxes',
    'showGrid',
  ];
  const strings = [
    'id',
    'perspective',
    'customToolBar',
    'language',
    'country',
    'rounding',
    'algebraInputPosition',
    'keyboardType',
    'summary',
    'poster',
    'widget',
  ];
  const extraKeys = [
    'engine',
    'clickToLoad',
    'themeMode',
    'bounds',
    'posterState',
    'pdfStates',
    'watch',
    'controls',
    'readouts',
    'presets',
    'poe',
    'missions',
    'plots',
    'points',
    'segments',
    'intervals',
    'regions',
    'labels',
    'repeat',
    'xTicks',
    'yTicks',
  ];
  const allowed = new Set([
    'appName',
    'width',
    'height',
    'caption',
    'commands',
    'explain',
    'materialId',
    'ggbBase64',
    'filename',
    ...booleans,
    ...strings,
    ...extraKeys,
  ]);

  for (const key of Object.keys(config)) {
    if (!allowed.has(key)) throw new Error(`Unsupported GeoGebra setting: ${key}`);
    if (booleans.includes(key) && typeof config[key] !== 'boolean') {
      throw new Error('Invalid boolean');
    }
    if (strings.includes(key) && (typeof config[key] !== 'string' || config[key].length > 500)) {
      throw new Error('Invalid setting');
    }
  }

  if (config.engine !== undefined) {
    if (typeof config.engine !== 'string' || !VALID_ENGINES.has(config.engine)) {
      throw new Error('Invalid engine');
    }
  }
  if (config.clickToLoad !== undefined) {
    if (typeof config.clickToLoad !== 'boolean' && config.clickToLoad !== 'auto') {
      throw new Error('Invalid clickToLoad');
    }
  }
  if (config.themeMode !== undefined) {
    if (typeof config.themeMode !== 'string' || !VALID_THEME_MODES.has(config.themeMode)) {
      throw new Error('Invalid themeMode');
    }
  }
  if (config.bounds !== undefined) {
    if (
      !Array.isArray(config.bounds) ||
      config.bounds.length !== 4 ||
      !config.bounds.every((/** @type {unknown} */ n) => typeof n === 'number' && Number.isFinite(n)) ||
      config.bounds[0] >= config.bounds[1] ||
      config.bounds[2] >= config.bounds[3]
    ) {
      throw new Error('Invalid bounds [xmin, xmax, ymin, ymax]');
    }
  }
  if (config.posterState !== undefined) {
    if (!config.posterState || typeof config.posterState !== 'object' || Array.isArray(config.posterState)) {
      throw new Error('Invalid posterState object');
    }
    /** @type {Record<string, number | boolean>} */
    const cleanPosterState = {};
    for (const [k, v] of Object.entries(config.posterState)) {
      if (!IDENTIFIER_RE.test(k)) throw new Error(`Invalid posterState param key: ${k}`);
      if (typeof v === 'boolean') cleanPosterState[k] = v;
      else if (typeof v === 'number' && Number.isFinite(v)) cleanPosterState[k] = v;
      else throw new Error(`Invalid posterState param value for ${k}`);
    }
    config.posterState = cleanPosterState;
  }
  if (config.watch !== undefined) {
    if (
      !Array.isArray(config.watch) ||
      config.watch.length > 40 ||
      !config.watch.every((/** @type {unknown} */ w) => typeof w === 'string' && IDENTIFIER_RE.test(w))
    ) {
      throw new Error('Invalid watch list');
    }
  }
  if (config.controls !== undefined) config.controls = validateControls(config.controls);
  if (config.readouts !== undefined) config.readouts = validateReadouts(config.readouts);
  if (config.presets !== undefined) config.presets = validatePresets(config.presets);
  if (config.poe !== undefined) config.poe = validatePoe(config.poe);
  if (config.missions !== undefined) config.missions = validateMissions(config.missions);

  if (config.engine === 'microlab') {
    if (typeof config.widget !== 'string' || !VALID_MICROLAB_WIDGETS.has(config.widget)) {
      throw new Error(`Invalid microlab widget: ${String(config.widget || '')}`);
    }
  } else if (config.widget !== undefined && !VALID_MICROLAB_WIDGETS.has(config.widget)) {
    throw new Error(`Invalid microlab widget: ${String(config.widget)}`);
  }
  if (config.pdfStates !== undefined) config.pdfStates = validatePdfStates(config.pdfStates);
  if (config.xTicks !== undefined) config.xTicks = validateTicks(config.xTicks, 'xTicks');
  if (config.yTicks !== undefined) config.yTicks = validateTicks(config.yTicks, 'yTicks');

  for (const listKey of ['plots', 'points', 'segments', 'intervals', 'regions']) {
    if (config[listKey] !== undefined && (!Array.isArray(config[listKey]) || config[listKey].length > 40)) {
      throw new Error(`Invalid mathplot ${listKey}`);
    }
  }
  if (config.labels !== undefined && (!Array.isArray(config.labels) || config.labels.length > 48)) {
    throw new Error('Invalid mathplot labels');
  }
  if (config.repeat !== undefined) {
    if (!Array.isArray(config.repeat) || config.repeat.length > 16) {
      throw new Error('Invalid mathplot repeat');
    }
    for (const rep of config.repeat) {
      if (!rep || typeof rep !== 'object' || Array.isArray(rep)) {
        throw new Error('Invalid mathplot repeat entry');
      }
      if (typeof rep.var !== 'string' || !IDENTIFIER_RE.test(rep.var)) {
        throw new Error(`Invalid repeat loop var: ${String(rep.var)}`);
      }
      if (rep.maxCount !== undefined && (!Number.isInteger(rep.maxCount) || rep.maxCount < 1 || rep.maxCount > 64)) {
        throw new Error('Invalid repeat maxCount (1..64)');
      }
    }
  }
  if (Array.isArray(config.points)) {
    for (const pt of config.points) {
      if (pt && typeof pt === 'object' && pt.draggable !== undefined) {
        if (!pt.draggable || typeof pt.draggable !== 'object' || Array.isArray(pt.draggable)) {
          throw new Error('Invalid point draggable config');
        }
        for (const vKey of ['xVar', 'yVar']) {
          if (pt.draggable[vKey] !== undefined && (typeof pt.draggable[vKey] !== 'string' || !IDENTIFIER_RE.test(pt.draggable[vKey]))) {
            throw new Error(`Invalid point draggable ${vKey}`);
          }
        }
      }
    }
  }

  if (config.materialId !== undefined && (typeof config.materialId !== 'string' || !/^[a-zA-Z0-9]{1,100}$/.test(config.materialId))) {
    throw new Error('Invalid material');
  }
  if (config.ggbBase64 !== undefined && (typeof config.ggbBase64 !== 'string' || config.ggbBase64.length > 500_000 || !/^[A-Za-z0-9+/=]+$/.test(config.ggbBase64))) {
    throw new Error('Invalid file');
  }
  if (config.filename !== undefined) {
    if (typeof config.filename !== 'string' || !config.filename.endsWith('.ggb')) {
      throw new Error('Invalid file');
    }
    const asset = resolveVaultImage(config.filename, assets);
    if (!asset) throw new Error('File is missing or ambiguous');
    config.filename = `/${asset.split('/').map(encodeURIComponent).join('/')}`;
  }
  return config;
}

/** @param {string} raw @param {string[]} [assets] */
export function parseMathPlot(raw, assets = []) {
  return parseGeoGebra(raw, assets, { defaultEngine: 'mathplot' });
}

/** @param {string} raw @param {string[]} [assets] */
export function parseMicrolab(raw, assets = []) {
  return parseGeoGebra(raw, assets, { defaultEngine: 'microlab' });
}

/** @param {string} name @param {string[]} assets */
export function resolveVaultImage(name, assets) {
  name = name.replace(/\\/g, '/');
  if (name.split('/').includes('..') || name.startsWith('/')) return;
  const names = /\.excalidraw(?:\.md)?$/.test(name)
    ? [name.replace(/\.md$/, '') + '.png', name.replace(/\.excalidraw(?:\.md)?$/, '.png'), name.replace(/\.md$/, '') + '.svg']
    : [name];
  for (const candidate of names) {
    const found = assets.filter((path) => path === candidate || path.endsWith(`/${candidate}`));
    if (found.length) return found.length === 1 ? found[0] : undefined;
  }
}
