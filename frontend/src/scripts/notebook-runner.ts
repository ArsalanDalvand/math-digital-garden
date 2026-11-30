// Lazy Pyodide runner for notebook code cells. Nothing loads until the user clicks "اجرا".
const PYODIDE_VERSION = '0.27.5';
const PYODIDE_BASE = `https://cdn.jsdelivr.net/pyodide/v${PYODIDE_VERSION}/full/`;

type Pyodide = {
  runPythonAsync: (code: string) => Promise<unknown>;
  loadPackagesFromImports: (code: string) => Promise<void>;
};

let pyodidePromise: Promise<Pyodide> | null = null;
let buffer: string[] = [];
let runCount = 0;

function loadScript(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error('بارگذاری Pyodide ممکن نشد (اتصال اینترنت را بررسی کنید).'));
    document.head.append(s);
  });
}

function getPyodide(): Promise<Pyodide> {
  if (!pyodidePromise) {
    pyodidePromise = (async () => {
      await loadScript(`${PYODIDE_BASE}pyodide.js`);
      const load = (window as unknown as { loadPyodide: (o: object) => Promise<Pyodide> })
        .loadPyodide;
      return load({
        indexURL: PYODIDE_BASE,
        stdout: (s: string) => buffer.push(`${s}\n`),
        stderr: (s: string) => buffer.push(`${s}\n`),
      });
    })();
    pyodidePromise.catch(() => {
      pyodidePromise = null;
    });
  }
  return pyodidePromise;
}

function esc(s: string) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const PLOT_SNIPPET = `
import sys as _s
_r = ''
if 'matplotlib.pyplot' in _s.modules:
    import matplotlib.pyplot as _plt, io as _io, base64 as _b64
    if _plt.get_fignums():
        _b = _io.BytesIO()
        _plt.savefig(_b, format='png', bbox_inches='tight')
        _plt.close('all')
        _r = _b64.b64encode(_b.getvalue()).decode('ascii')
_r
`;

let batchRunning = false;
export async function runNotebookCells(trigger: HTMLButtonElement, mode: 'all' | 'above') {
  if (batchRunning) return;
  const root = trigger.closest('.nb-notebook') ?? document;
  const buttons = [...root.querySelectorAll<HTMLButtonElement>('[data-nb-run]')];
  let list = buttons;
  if (mode === 'above') {
    const own = trigger.closest('.nb-cell-code')?.querySelector<HTMLButtonElement>('[data-nb-run]');
    const idx = own ? buttons.indexOf(own) : -1;
    if (idx < 0) return;
    list = buttons.slice(0, idx + 1);
  }
  batchRunning = true;
  trigger.disabled = true;
  try {
    for (const b of list) {
      const ok = await runNotebookCell(b);
      if (!ok) break;
    }
  } finally {
    batchRunning = false;
    trigger.disabled = false;
  }
}

export async function runNotebookCell(btn: HTMLButtonElement): Promise<boolean> {
  const cell = btn.closest<HTMLElement>('.nb-cell-code');
  const code = cell?.querySelector<HTMLElement>('.nb-code-pre code')?.textContent ?? '';
  if (!cell || !code.trim()) return true;
  const label = btn.querySelector('span');
  const original = label?.textContent ?? 'اجرا';
  const execEl = cell.querySelector<HTMLElement>('[data-nb-exec-count]');
  const outputs = cell.querySelector<HTMLElement>('.nb-outputs');
  const body = outputs?.querySelector<HTMLElement>('.nb-outputs-body');
  const outLabel = outputs?.querySelector<HTMLElement>('[data-nb-out-label]');
  btn.disabled = true;
  if (execEl) execEl.textContent = 'In [*]:';
  let html = '';
  let success = true;
  try {
    if (label) label.textContent = pyodidePromise ? 'در حال اجرا…' : 'بارگذاری Python…';
    const py = await getPyodide();
    if (label) label.textContent = 'در حال اجرا…';
    buffer = [];
    let value: unknown;
    let failed = false;
    try {
      await py.loadPackagesFromImports(code);
      value = await py.runPythonAsync(code);
    } catch (err) {
      failed = true;
      success = false;
      buffer.push(String(err instanceof Error ? err.message : err));
    }
    const text = buffer.join('').replace(/\n$/, '');
    if (text) {
      html += `<pre class="${failed ? 'nb-output-error' : 'nb-output-stream'}" dir="ltr">${esc(text)}</pre>`;
    }
    if (!failed && value !== undefined && value !== null) {
      html += `<pre class="nb-output-text" dir="ltr">${esc(String(value))}</pre>`;
    }
    if (!failed) {
      try {
        const png = String(await py.runPythonAsync(PLOT_SNIPPET));
        if (png) {
          html += `<div class="nb-output-media"><img class="nb-output-image" src="data:image/png;base64,${png}" alt="نمودار" /></div>`;
        }
      } catch {
        /* no plot */
      }
    }
    runCount += 1;
    if (execEl) execEl.textContent = `In [${runCount}]:`;
    if (outLabel) outLabel.textContent = `Out [${runCount}]:`;
  } catch (err) {
    html = `<pre class="nb-output-error" dir="ltr">${esc(String(err instanceof Error ? err.message : err))}</pre>`;
    if (execEl) execEl.textContent = 'In [ ]:';
    success = false;
  } finally {
    btn.disabled = false;
    if (label) label.textContent = original;
  }
  if (outputs && body) {
    body.innerHTML = html || '<pre class="nb-output-stream" dir="ltr">(بدون خروجی)</pre>';
    outputs.hidden = false;
  }
  return success;
}
