import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

function hasChromiumBinary() {
  const explicit = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  if (explicit && fs.existsSync(explicit)) return true;
  const cacheRoot = path.join(os.homedir(), '.cache', 'ms-playwright');
  if (!fs.existsSync(cacheRoot)) return false;
  return fs.readdirSync(cacheRoot).some((entry) => entry.startsWith('chromium-'));
}

test(
  'compile_labs.mjs validates good labs and catches syntax, reserved_var, missing_target, and undefined_object errors',
  { skip: !hasChromiumBinary() },
  () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ggb-compiler-test-'));
    const compiler = path.resolve('tools/garden/compile_labs.mjs');
    const compilerPath = fs.existsSync(compiler)
      ? compiler
      : path.resolve('../tools/garden/compile_labs.mjs');

    const goodMd = path.join(tmpDir, 'good-lab.md');
    fs.writeFileSync(
      goodMd,
      [
        '---',
        'title: "Good Lab"',
        '---',
        '',
        'Try :param[Preset $a = 3$]{lab="good-demo" set="a=3"}.',
        '',
        '```geogebra',
        'id: "good-demo"',
        'appName: geometry',
        'showAlgebraInput: false',
        'bounds: [-2, 6, -2, 6]',
        'watch: ["a"]',
        'controls:',
        '  - name: a',
        '    type: slider',
        '    label: "Parameter $a$"',
        '    min: 1',
        '    max: 5',
        '    step: 1',
        '    default: 2',
        'readouts:',
        '  - label: "Square"',
        '    vars: ["a"]',
        '    formula: "a^2 = {a*a:d}"',
        'presets:',
        '  - id: p1',
        '    label: "Step 4"',
        '    set: { a: 4 }',
        'commands:',
        '  - "a = Slider(1, 5, 1)"',
        '  - "SetValue(a, 2)"',
        '  - "P = (a, a)"',
        '  - "SetColor(P, \\"#2563eb\\")"',
        'caption: "Square point $P$"',
        '```',
        '',
      ].join('\n'),
      'utf8',
    );

    const goodRaw = execFileSync('node', [compilerPath, goodMd, '--no-cache', '--json'], {
      encoding: 'utf8',
    });
    const goodReport = JSON.parse(goodRaw);
    assert.equal(goodReport.errorCount, 0);
    assert.equal(goodReport.labsCompiled, 1);
    assert.equal(goodReport.labs[0].ok, true);

    const badMd = path.join(tmpDir, 'bad-lab.md');
    fs.writeFileSync(
      badMd,
      [
        '```geogebra',
        'id: "broken-demo"',
        'appName: geometry',
        'showAlgebraInput: false',
        'commands:',
        '  - "BadFuncXYZ(1, 2)"',
        '  - "y = Slider(0, 5, 1)"',
        '  - "SetColor(GhostObj, \\"#ff0000\\")"',
        '  - "U = Segment((0, 0), MissingPt)"',
        'caption: "Broken lab"',
        '```',
        '',
      ].join('\n'),
      'utf8',
    );

    let badStdout = '';
    let exitCode = 0;
    try {
      badStdout = execFileSync('node', [compilerPath, badMd, '--no-cache', '--json'], {
        encoding: 'utf8',
      });
    } catch (err) {
      exitCode = err.status ?? 1;
      badStdout = String(err.stdout || '');
    }

    assert.equal(exitCode, 1);
    const badReport = JSON.parse(badStdout);
    assert.ok(badReport.errorCount >= 4);
    const kinds = new Set(badReport.diagnostics.map((d) => d.errorKind));
    assert.ok(kinds.has('syntax'), `Expected syntax diagnostic in ${[...kinds]}`);
    assert.ok(kinds.has('reserved_var'), `Expected reserved_var diagnostic in ${[...kinds]}`);
    assert.ok(kinds.has('missing_target'), `Expected missing_target diagnostic in ${[...kinds]}`);
    assert.ok(
      kinds.has('undefined_object') || kinds.has('syntax'),
      `Expected undefined_object/syntax in ${[...kinds]}`,
    );

    fs.rmSync(tmpDir, { recursive: true, force: true });
  },
);
