import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { GEOGEBRA_FRAME_VERSION, geogebraFrame, resolveViewerPolicy } from '../../frontend/src/lib/geogebra.mjs';
import {
  decodeLabShareParams,
  encodeLabShareHash,
  formatAuthorParamSnippet,
  parseLabStateMap,
} from '../../frontend/src/lib/geogebra/state-store.ts';

const require = createRequire(new URL('../../frontend/package.json', import.meta.url));
const { JSDOM } = await import(require.resolve('jsdom'));

test('geogebraFrame RPC supports setValues, reset, evalPatch, failedCommands detection, and 2D resize', async () => {
  const config = {
    appName: 'geometry',
    width: 800,
    height: 480,
    bounds: [-1, 3, -1, 3],
    watch: ['eps'],
    commands: ['eps = 0.4', 'badCommand(123'],
  };
  const html = geogebraFrame(config, 'rpc-tok');
  const scripts = new JSDOM(html).window.document.querySelectorAll('script');
  assert.equal(scripts.length, 2);

  const messages = [];
  const listeners = {};
  const values = { eps: 0.4 };
  let resetCalled = 0;
  let coordArgs = null;
  let lastThemeAttr = '';
  const evalLog = [];

  const context = {
    innerWidth: 800,
    innerHeight: 480,
    addEventListener: (type, fn) => {
      listeners[type] = fn;
    },
    window: {},
    document: {
      getElementById: () => ({ textContent: '' }),
      documentElement: {
        setAttribute: (_k, v) => {
          lastThemeAttr = v;
        },
      },
    },
    parent: { postMessage: (m) => messages.push(m) },
    setTimeout: () => {},
    clearTimeout: () => {},
    GGBApplet: class {
      constructor(p) {
        this.p = p;
      }
      inject() {
        this.api = {
          evalCommand: (cmd) => {
            evalLog.push(cmd);
            return cmd !== 'badCommand(123';
          },
          setValue: (k, v) => {
            values[k] = v;
          },
          getValue: (k) => values[k],
          exists: (k) => k in values,
          reset: () => {
            resetCalled += 1;
          },
          setCoordSystem: (...args) => {
            coordArgs = args;
          },
          setSize: () => {},
        };
        this.p.appletOnLoad(this.api);
      }
    },
  };
  context.window = context;

  vm.runInNewContext(scripts[0].textContent || '', context);
  context.boot();

  const readyMsg = messages.find((m) => m.type === 'garden:geogebra' && m.status === 'ready');
  assert.ok(readyMsg);
  assert.deepEqual(Array.from(readyMsg.failedCommands), ['badCommand(123']);
  assert.deepEqual(Array.from(coordArgs), [-1, 3, -1, 3]);

  // Send RPC setValues, reset, setTheme, evalPatch
  listeners.message({
    source: context.parent,
    data: { type: 'garden:geogebra:rpc', token: 'rpc-tok', reqId: 'r1', action: 'setValues', payload: { values: { eps: 0.15 } } },
  });
  assert.equal(values.eps, 0.15);

  listeners.message({
    source: context.parent,
    data: { type: 'garden:geogebra:rpc', token: 'rpc-tok', reqId: 'r2', action: 'setTheme', payload: { theme: 'dark' } },
  });
  assert.equal(lastThemeAttr, 'dark');

  listeners.message({
    source: context.parent,
    data: { type: 'garden:geogebra:rpc', token: 'rpc-tok', reqId: 'r3', action: 'reset' },
  });
  assert.equal(resetCalled, 1);

  listeners.message({
    source: context.parent,
    data: { type: 'garden:geogebra:rpc', token: 'rpc-tok', reqId: 'r4', action: 'evalPatch', payload: { commands: ['y = 1.2'] } },
  });
  assert.ok(evalLog.includes('y = 1.2'));
});

test('resolveViewerPolicy avoids unsafe allow-same-origin in unisolated production while isolating local dev', () => {
  const local = resolveViewerPolicy('http://127.0.0.1:4321');
  assert.equal(local.isolated, true);
  assert.equal(local.origin, 'http://localhost:4321');
  assert.ok(local.sandboxTokens.includes('allow-same-origin'));

  const unisolatedProd = resolveViewerPolicy('https://atomathix.ir');
  assert.equal(unisolatedProd.isolated, false);
  assert.deepEqual(unisolatedProd.sandboxTokens, ['allow-scripts']);

  const isolatedProd = resolveViewerPolicy('https://atomathix.ir', 'https://ggb.atomathix.ir');
  assert.equal(isolatedProd.isolated, true);
  assert.equal(isolatedProd.origin, 'https://ggb.atomathix.ir');
});

test('state-store share hash encoding/decoding and author :param snippet formatting work cleanly', () => {
  const hash = encodeLabShareHash('supremum-nth-root-lab', { mode: 2, y: 1.35 });
  assert.equal(hash, '#ggb:supremum-nth-root-lab:mode=2&y=1.35');
  const decoded = decodeLabShareParams(`https://atomathix.ir/notes/test${hash}`);
  assert.deepEqual(decoded, { labId: 'supremum-nth-root-lab', values: { mode: 2, y: 1.35 } });

  const qDecoded = decodeLabShareParams('https://atomathix.ir/notes/test?lab=venn-lab&mode=3');
  assert.deepEqual(qDecoded, { labId: 'venn-lab', values: { mode: 3 } });

  assert.equal(
    formatAuthorParamSnippet('open-cover-lab', { N: 10, k: 4 }, 'گام'),
    ':param[گام]{lab="open-cover-lab" set="N=10,k=4"}',
  );

  const sanitized = parseLabStateMap(
    JSON.stringify({
      'good-lab': { values: { eps: 0.15 }, completedMissions: ['m1'], updatedAt: 1000 },
      '../bad': { values: { a: 1 }, updatedAt: 1 },
    }),
  );
  assert.ok('good-lab' in sanitized);
  assert.ok(!('../bad' in sanitized));
});

test('runCmd ignores successful scripting false returns, catches missing targets and reserved axis renames, and collapses geometry sidebar', () => {
  const config = {
    appName: 'geometry',
    showAlgebraInput: false,
    width: 700,
    height: 450,
    commands: [
      'eps = Slider(0.05, 0.8, 0.05)',
      'SetValue(eps, 0.2)',
      'ShowAxes(true)',
      'ZoomIn(-1, -1, 5, 5)',
      'SetColor(missingObj, "#ff0000")',
      'y = Slider(0.5, 1.4, 0.05)',
    ],
  };
  const html = geogebraFrame(config, 'real-sim-tok');
  const scripts = new JSDOM(html).window.document.querySelectorAll('script');
  assert.equal(scripts.length, 2);

  const messages = [];
  const existing = new Set();
  const perspectives = [];
  let errorDialogsActive = true;

  const context = {
    innerWidth: 700,
    innerHeight: 450,
    addEventListener: () => {},
    window: {},
    document: {
      getElementById: () => ({ textContent: '' }),
      documentElement: { setAttribute: () => {} },
    },
    parent: { postMessage: (m) => messages.push(m) },
    setTimeout: () => {},
    clearTimeout: () => {},
    GGBApplet: class {
      constructor(p) {
        this.p = p;
      }
      inject() {
        this.api = {
          setErrorDialogsActive: (flag) => {
            errorDialogsActive = flag;
          },
          setPerspective: (persp) => {
            perspectives.push(persp);
          },
          evalCommand: (cmd) => {
            if (cmd.startsWith('eps =')) {
              existing.add('eps');
              return true;
            }
            if (cmd.startsWith('y =')) {
              return true;
            }
            if (/^(SetValue|ShowAxes|ZoomIn|SetColor)\(/.test(cmd)) {
              return false;
            }
            return true;
          },
          exists: (k) => existing.has(k),
          getValue: () => 0.2,
          setCoordSystem: () => {},
          setSize: () => {},
        };
        this.p.appletOnLoad(this.api);
      }
    },
  };
  context.window = context;

  vm.runInNewContext(scripts[0].textContent || '', context);
  context.boot();

  assert.equal(errorDialogsActive, false);
  assert.deepEqual(Array.from(perspectives), ['G']);

  const readyMsg = messages.find((m) => m.type === 'garden:geogebra' && m.status === 'ready');
  assert.ok(readyMsg);
  assert.deepEqual(Array.from(readyMsg.failedCommands), [
    'SetColor(missingObj, "#ff0000")',
    'y = Slider(0.5, 1.4, 0.05)',
  ]);
  assert.match(GEOGEBRA_FRAME_VERSION, /^[0-9a-f]{12}$/);
});

test('geogebraFrame supports equalAxes expansion, hideManagedSliders, lossless XML reset, and discrete non-tweening', async () => {
  const config = {
    appName: 'geometry',
    width: 800,
    height: 400, // 2:1 aspect ratio
    bounds: [-2, 2, -2, 2], // 1:1 bounds -> equalAxes must expand X to [-4, 4]
    equalAxes: true,
    showAlgebraInput: false,
    controls: [
      { name: 'mode', type: 'segmented', default: 1 },
      { name: 'k', type: 'slider', min: 0.4, max: 3, step: 0.1, default: 1.5 },
    ],
    commands: ['mode = Slider(1, 3, 1)', 'k = Slider(0.4, 3, 0.1)'],
  };
  const html = geogebraFrame(config, 'eq-tok');
  const scripts = new JSDOM(html).window.document.querySelectorAll('script');
  assert.equal(scripts.length, 2);

  const listeners = {};
  const messages = [];
  const hidden = [];
  const coordCalls = [];
  const setValCalls = [];
  let resetCalls = 0;
  let restoredXml = null;
  let appletOpts = null;

  const context = {
    innerWidth: 800,
    innerHeight: 400,
    addEventListener: (type, fn) => {
      listeners[type] = fn;
    },
    window: {},
    document: {
      getElementById: () => ({ textContent: '' }),
      documentElement: { setAttribute: () => {} },
    },
    parent: { postMessage: (m) => messages.push(m) },
    setTimeout: () => 1,
    clearTimeout: () => {},
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    GGBApplet: class {
      constructor(p) {
        appletOpts = p;
      }
      inject() {
        appletOpts.appletOnLoad({
          evalCommand: () => true,
          exists: (name) => name === 'mode' || name === 'k',
          getObjectType: () => 'numeric',
          setVisible: (name, vis) => {
            if (!vis) hidden.push(name);
          },
          setCoordSystem: (...args) => coordCalls.push(args),
          getXML: () => '<geogebra><snapshot/></geogebra>',
          setXML: (xml) => {
            restoredXml = xml;
          },
          reset: () => {
            resetCalls += 1;
          },
          getValue: (name) => (name === 'mode' ? 1 : 1.5),
          setValue: (name, v) => setValCalls.push([name, v]),
          setSize: () => {},
        });
      }
    },
  };
  context.window = context;

  vm.runInNewContext(scripts[0].textContent || '', context);
  context.boot();

  assert.equal(appletOpts.showResetIcon, false);
  assert.deepEqual(hidden.sort(), ['k', 'mode']);
  assert.deepEqual(Array.from(coordCalls[0]), [-4, 4, -2, 2]);

  // Discrete `mode` must be applied immediately during tween without waiting for animation frames
  listeners.message({
    source: context.parent,
    data: {
      type: 'garden:geogebra:rpc',
      token: 'eq-tok',
      reqId: 't1',
      action: 'tween',
      payload: { values: { mode: 3, k: 2.5 }, durationMs: 320 },
    },
  });
  assert.ok(setValCalls.some(([n, v]) => n === 'mode' && v === 3));
  assert.ok(!setValCalls.some(([n]) => n === 'k'));

  // Lossless XML reset must call setXML(initialXml) instead of blanking api.reset()
  listeners.message({
    source: context.parent,
    data: { type: 'garden:geogebra:rpc', token: 'eq-tok', reqId: 'r1', action: 'reset' },
  });
  assert.equal(restoredXml, '<geogebra><snapshot/></geogebra>');
  assert.equal(resetCalls, 0);
  assert.deepEqual(Array.from(coordCalls.at(-1)), [-4, 4, -2, 2]);
});
