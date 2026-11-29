// No open Podcast Index proxy: no route signs a Podcast Index request for any
// caller.
//
// /api/podcastindex/search and /api/discover/fountain-music signed requests
// with the server key for anyone, and nothing in the site called them (only
// docs/PODCASTINDEX_DISCOVERY.md named them), so they were removed on
// 2026-11-29. The cron route still signs one fixed search, behind CRON_SECRET.
// A new route that signs a Podcast Index request fails this test: it must be
// added to SIGNERS on purpose, with the same care.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = new URL('../', import.meta.url).pathname;
const SIGNERS = ['app/api/cron/refresh-feeds/route.ts'];

function files(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...files(p));
    else if (/\.(ts|tsx|js|mjs)$/.test(name)) out.push(p);
  }
  return out;
}

test('the two open Podcast Index routes are gone', () => {
  for (const route of ['app/api/podcastindex/search/route.ts', 'app/api/discover/fountain-music/route.ts']) {
    assert.equal(existsSync(join(ROOT, route)), false, `${route} is back`);
  }
});

test('only the cron route signs a Podcast Index request', () => {
  const signers = files(join(ROOT, 'app'))
    .filter((f) => /X-Auth-Key/i.test(readFileSync(f, 'utf8')))
    .map((f) => relative(ROOT, f));
  assert.deepEqual(signers.sort(), SIGNERS);
});

test('nothing in the site calls the removed routes', () => {
  const callers = ['app', 'components', 'hooks', 'lib', 'contexts', 'utils']
    .filter((d) => existsSync(join(ROOT, d)))
    .flatMap((d) => files(join(ROOT, d)))
    .filter((f) => /\/api\/podcastindex|\/api\/discover\/fountain-music/.test(readFileSync(f, 'utf8')))
    .map((f) => relative(ROOT, f));
  assert.deepEqual(callers, []);
});
