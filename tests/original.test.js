import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { PINS, UPSTREAM_COMMIT, UPSTREAM_VERSION, verify } from '../scripts/verify-original.mjs';
import { RUNTIME_SHA256, WORLD_PANEL_SHA256 } from '../src/memory/ui/patch.mjs';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('0.39.2 provenance covers all original cores and both source and deliverable screens', () => {
    assert.equal(UPSTREAM_VERSION, '0.39.2');
    assert.match(UPSTREAM_COMMIT, /^3087e72[0-9a-f]{33}$/);
    assert.deepEqual(verify(), []);
    assert.equal(RUNTIME_SHA256, PINS['src/memory/ui/runtime.orig.js']);
    assert.equal(WORLD_PANEL_SHA256, PINS['src/memory/ui/world-panel.orig.js']);
    for (const name of readdirSync(new URL('../src/memory/core/', import.meta.url)).filter(n => !n.includes('.generated.'))) {
        assert.ok(PINS[`src/memory/core/${name}`], `${name} needs a provenance pin`);
    }
    assert.ok(PINS['src/memory/ui/extension.orig.js']);
});

test('the pinned deliverable is exactly the pinned runtime, CSS, version and embedded world panel', () => {
    // Upstream extension/build.py substitutions and wrapper, with no host adaptations.
    let runtime = read('src/memory/ui/runtime.orig.js');
    for (const [marker, value] of [
        ["/*__UI_CSS__*/ ''", '/*__UI_CSS__*/ ' + JSON.stringify(read('src/memory/ui/ui.orig.css'))],
        ["/*__THEME_CSS__*/ ''", '/*__THEME_CSS__*/ ' + JSON.stringify(read('src/memory/ui/theme.orig.css'))],
        ["'/*__VERSION__*/'", JSON.stringify(UPSTREAM_VERSION)],
    ]) runtime = runtime.replace(marker, () => value);
    runtime += '\n/* 세계관 설정집 화면 (연동 v2 · 세계관 칸) */\n(() => {\n  const __WORLD_ARCHIVE_EMBEDDED__ = true;\n' + read('src/memory/ui/world-panel.orig.js') + '\n})();\n';
    assert.equal(read('src/memory/ui/extension.orig.js'), '/* 기억 서재 · 마리나라 엔진용 기억 모듈 (비공식) */\n' + runtime);
});

test('the provenance verifier rejects edits to every pinned original', t => {
    const root = mkdtempSync(join(tmpdir(), 'memory-pins-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    for (const file of Object.keys(PINS)) {
        mkdirSync(dirname(join(root, file)), { recursive: true });
        writeFileSync(join(root, file), read(file));
    }
    assert.deepEqual(verify(root), []);
    for (const file of Object.keys(PINS)) {
        writeFileSync(join(root, file), read(file) + '\n');
        assert.ok(verify(root).some(problem => problem.startsWith(file + ': sha256')), file);
        writeFileSync(join(root, file), read(file));
    }
});
