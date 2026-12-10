// Every local image path that the code names must exist in public/.
//
// b7bbf87 (the template conversion) deleted public/bloodshot-lies-big.png,
// but three guide pages and three album fallbacks still named it, so the live
// site asked for it and got 404 until 2026-12-10. This test fails when code
// names a "/<file>.png|jpg|jpeg|gif|webp|svg|ico" that public/ does not have.
// Route paths (/api/...) and comment lines are not checked.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, statSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = new URL('../', import.meta.url).pathname;
const DIRS = ['app', 'components', 'lib', 'hooks', 'utils', 'contexts'];
const ASSET = /["'`(](\/[A-Za-z0-9._/-]+\.(?:png|jpe?g|gif|webp|svg|ico))["'`)]/g;

function files(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...files(p));
    else if (/\.(ts|tsx|js|jsx|mjs|css)$/.test(name)) out.push(p);
  }
  return out;
}

test('every local image path in the code exists in public/', () => {
  const missing: string[] = [];
  for (const file of DIRS.flatMap((d) => files(join(ROOT, d)))) {
    readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
      const t = line.trim();
      if (t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')) return;
      for (const m of Array.from(line.matchAll(ASSET))) {
        const path = m[1];
        if (path.startsWith('/api/') || path.startsWith('/_next/')) continue;
        if (!existsSync(join(ROOT, 'public', path))) {
          missing.push(`${relative(ROOT, file)}:${i + 1} ${path}`);
        }
      }
    });
  }
  assert.deepEqual(missing, [], `code names files that public/ does not have:\n${missing.join('\n')}`);
});
