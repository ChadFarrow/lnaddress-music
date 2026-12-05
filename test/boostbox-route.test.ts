import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { NextRequest } from 'next/server.js';
import { buildBoostBoxRecord, readBoostBoxAnswer, BOOSTBOX_APP_NAME, BOOSTBOX_LIMITS } from '../lib/boostbox-guard.ts';
import { POST } from '../app/api/boostbox/route.ts';
import { USER_AGENT } from '../lib/user-agent.js';

const ROOT = path.resolve(import.meta.dirname, '..');

// The body lib/boostbox-service.ts sends for one split of a boost.
function body(over: Record<string, unknown> = {}) {
  return {
    action: 'boost',
    split: 90,
    value_msat: 90_000,
    value_msat_total: 100_000,
    message: 'Great song',
    sender_name: 'Satoshi',
    recipient_name: 'Artist',
    recipient_address: 'artist@getalby.com',
    feed_guid: '917393e3-1b1e-5cef-ace4-edaa54e1f810',
    item_guid: 'track-1',
    item_title: 'A Song',
    feed_title: 'An Artist',
    publisher_guid: 'pub-1',
    ...over
  };
}

test('the record is built field by field, app_name and timestamp on the server', () => {
  const now = new Date('2026-12-05T12:00:00Z');
  const r = buildBoostBoxRecord(body({ app_name: 'Not Us', timestamp: '1999-01-01T00:00:00Z', extra: 'x', id: 'x' }), now);
  assert.ok(r.ok);
  assert.equal(r.record.app_name, BOOSTBOX_APP_NAME);
  assert.equal(r.record.timestamp, now.toISOString());
  assert.equal(r.record.value_msat, 90_000);
  assert.equal(r.record.recipient_address, 'artist@getalby.com');
  assert.ok(!('extra' in r.record) && !('id' in r.record), 'unknown fields are dropped');
});

test('a main-page album boost with no GUID is still a record', () => {
  const r = buildBoostBoxRecord(body({ feed_guid: undefined, item_guid: undefined, item_title: undefined, feed_title: undefined, publisher_guid: undefined }));
  assert.ok(r.ok);
  assert.ok(!('feed_guid' in r.record));
});

test('a stream is a record; any other action is refused', () => {
  assert.ok(buildBoostBoxRecord(body({ action: 'stream' })).ok);
  for (const action of ['auto', 'BOOST', '', undefined, 1]) {
    assert.deepEqual(buildBoostBoxRecord(body({ action })), { ok: false, status: 400, error: 'Bad action' });
  }
});

test('amounts and split have tardbox\'s bounds only: whole msat >= 1, split >= 0', () => {
  const bad = (over: Record<string, unknown>) => !buildBoostBoxRecord(body(over)).ok;
  assert.ok(bad({ value_msat: 0 }));
  assert.ok(bad({ value_msat: 1000.5 }));
  assert.ok(bad({ value_msat: '90000' }));
  assert.ok(bad({ value_msat: -1000 }));
  assert.ok(bad({ value_msat_total: undefined }));
  assert.ok(bad({ split: -1 }));
  assert.ok(bad({ split: Number.NaN }));
  assert.ok(bad({ split: '90' }));
  // A split is a share count, not a percentage, and a fixedAmount can exceed the total.
  assert.ok(buildBoostBoxRecord(body({ split: 9900 })).ok);
  assert.ok(buildBoostBoxRecord(body({ value_msat: 200_000, value_msat_total: 100_000 })).ok);
  assert.ok(buildBoostBoxRecord(body({ value_msat: 1, value_msat_total: 2_100_000_000_000_000 })).ok);
});

test('text fields: names and titles cut, ids too long or non-strings left out, control characters removed', () => {
  const r = buildBoostBoxRecord(body({
    message: 'm'.repeat(1500),
    item_title: 't'.repeat(400),
    recipient_name: 'n'.repeat(250),
    feed_guid: 'g'.repeat(257),
    recipient_address: 'a'.repeat(321),
    sender_name: 5,
    feed_title: { a: 1 }
  }));
  assert.ok(r.ok);
  assert.equal(r.record.message, 'm'.repeat(BOOSTBOX_LIMITS.maxMessage));
  assert.equal(r.record.item_title, 't'.repeat(BOOSTBOX_LIMITS.maxText));
  assert.equal(r.record.recipient_name, 'n'.repeat(BOOSTBOX_LIMITS.maxName));
  for (const k of ['feed_guid', 'recipient_address', 'sender_name', 'feed_title']) assert.ok(!(k in r.record), k);
  const c = buildBoostBoxRecord(body({ message: 'line one\nline\ttwo\u0007', sender_name: 'Sa\ntoshi' }));
  assert.ok(c.ok);
  assert.equal(c.record.message, 'line one\nlinetwo');
  assert.equal(c.record.sender_name, 'Satoshi');
});

test('only a record answer from tardbox is passed on', () => {
  const good = { id: '01M91Y87GJE3P8DZE2XM653T98', url: 'https://tardbox.com/boost/01M91Y87GJE3P8DZE2XM653T98', desc: 'rss::payment::boost https://tardbox.com/boost/01M91Y87GJE3P8DZE2XM653T98 Great song' };
  assert.deepEqual(readBoostBoxAnswer({ ...good, extra: 1 }), good);
  assert.equal(readBoostBoxAnswer({ ...good, url: 'javascript:alert(1)' }), null);
  assert.equal(readBoostBoxAnswer({ id: 1 }), null);
  assert.equal(readBoostBoxAnswer(null), null);
});

// ---- the route, with tardbox replaced by a stub ----

const KEY = 'test-key-not-real';
const realFetch = globalThis.fetch;
type Sent = { url: string; init: RequestInit };

function stubTardbox(t: { after: (fn: () => void) => void }, status = 201, answer: unknown = null) {
  const sent: Sent[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push({ url: String(input), init: init ?? {} });
    const id = '01M91Y87GJE3P8DZE2XM653T98';
    const a = answer ?? { id, url: `https://tardbox.example/boost/${id}`, desc: `rss::payment::boost https://tardbox.example/boost/${id}` };
    return new Response(JSON.stringify(a), { status, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  process.env.BOOSTBOX_API_KEY = KEY;
  process.env.BOOSTBOX_URL = 'https://tardbox.example/';
  t.after(() => {
    globalThis.fetch = realFetch;
    delete process.env.BOOSTBOX_API_KEY;
    delete process.env.BOOSTBOX_URL;
  });
  return sent;
}

let ipCounter = 0;
function request(b: unknown, headers: Record<string, string> = {}) {
  const text = typeof b === 'string' ? b : JSON.stringify(b);
  return new NextRequest('http://localhost:3000/api/boostbox', {
    method: 'POST',
    headers: { host: 'localhost:3000', origin: 'http://localhost:3000', 'content-type': 'application/json', 'x-real-ip': `10.0.0.${++ipCounter}`, ...headers },
    body: text
  });
}

test('the route stores the record on tardbox with the server key and passes the answer on', async (t) => {
  const sent = stubTardbox(t);
  const res = await POST(request(body()));
  assert.equal(res.status, 201);
  const a = await res.json();
  assert.match(a.url, /^https:\/\/tardbox\.example\/boost\//);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, 'https://tardbox.example/boost');
  const h = new Headers(sent[0].init.headers);
  assert.equal(h.get('x-api-key'), KEY);
  assert.equal(h.get('user-agent'), USER_AGENT);
  assert.equal(sent[0].init.redirect, 'error', 'no redirect: the key goes to BOOSTBOX_URL only');
  const record = JSON.parse(String(sent[0].init.body));
  assert.equal(record.app_name, BOOSTBOX_APP_NAME);
  assert.equal(record.feed_guid, '917393e3-1b1e-5cef-ace4-edaa54e1f810');
});

test('without the server key the route answers 503 and calls nobody', async (t) => {
  const sent = stubTardbox(t);
  delete process.env.BOOSTBOX_API_KEY;
  const res = await POST(request(body()));
  assert.equal(res.status, 503);
  assert.equal(sent.length, 0);
});

test('the route refuses another origin, a bad body and a large body before tardbox', async (t) => {
  const sent = stubTardbox(t);
  assert.equal((await POST(request(body(), { origin: 'https://evil.example' }))).status, 403);
  assert.equal((await POST(request('not json'))).status, 400);
  assert.equal((await POST(request(body({ action: 'zap' })))).status, 400);
  assert.equal((await POST(request(body({ message: 'x'.repeat(BOOSTBOX_LIMITS.maxBodyBytes) })))).status, 413);
  const big = new TextEncoder().encode('{"a":"' + 'x'.repeat(BOOSTBOX_LIMITS.maxBodyBytes) + '"}');
  const chunked = new ReadableStream({ start(c) { c.enqueue(big.slice(0, 1000)); c.enqueue(big.slice(1000)); c.close(); } });
  const noLength = new NextRequest('http://localhost:3000/api/boostbox', {
    method: 'POST', headers: { host: 'localhost:3000', origin: 'http://localhost:3000', 'x-real-ip': '10.9.9.9' }, body: chunked, duplex: 'half'
  } as any);
  assert.equal((await POST(noLength)).status, 413, 'a large body with no Content-Length is refused while it streams');
  assert.equal(sent.length, 0);
});

test('a refused key or a non-record answer from tardbox is a 502', async (t) => {
  stubTardbox(t, 401, { error: 'unauthorized' });
  assert.equal((await POST(request(body()))).status, 502);
  globalThis.fetch = (async () => new Response('{"id":1}', { status: 201 })) as typeof fetch;
  assert.equal((await POST(request(body()))).status, 502);
});

test('the route limits each address to 60 records a minute', async (t) => {
  stubTardbox(t);
  const ip = { 'x-real-ip': '192.0.2.77' };
  for (let i = 0; i < 60; i++) assert.equal((await POST(request(body(), ip))).status, 201);
  assert.equal((await POST(request(body(), ip))).status, 429);
});

test('no browser code reads a BoostBox key or sends one', () => {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      const rel = path.join(dir, e.name);
      if (e.isDirectory()) walk(rel);
      else if (/\.(t|j)sx?$/.test(e.name)) files.push(rel);
    }
  };
  for (const dir of ['app', 'components', 'contexts', 'hooks', 'lib', 'utils']) {
    if (fs.existsSync(path.join(ROOT, dir))) walk(dir);
  }
  for (const f of files) {
    const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
    assert.doesNotMatch(src, /process\.env\.NEXT_PUBLIC_BOOSTBOX_API_KEY/, f);
  }
  const client = fs.readFileSync(path.join(ROOT, 'lib/boostbox-service.ts'), 'utf8');
  assert.doesNotMatch(client, /X-Api-Key/i, 'the browser service sends no key');
  assert.doesNotMatch(client, /process\.env/, 'the browser service reads no variable');
  assert.match(client, /fetch\(BOOSTBOX_ROUTE/);
});
