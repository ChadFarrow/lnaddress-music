// Tests for the media proxies (/api/proxy-image, /api/proxy-video) and their
// guard (lib/proxy-guard.ts): the address check on the first URL and on every
// redirect hop, the hop limit, one time limit over all hops, the size limit and
// the media-type check.
//
// The route handlers themselves run here, not only the guard, so a route that
// goes back to a plain fetch fails. A stub of globalThis.fetch plays the
// upstream and records each request, so "refused before the second request"
// is a count. The public literal 93.184.215.14 needs no DNS.
//
// The video cases start at the one allowed host, and the guard resolves it
// (it checks every address DNS returns). Without DNS they are skipped.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lookup } from 'node:dns/promises';
import { NextRequest } from 'next/server';
import { GET as imageGET } from '../app/api/proxy-image/route.ts';
import { GET as videoGET } from '../app/api/proxy-video/route.ts';
import {
  capStream,
  isIPv6Multicast,
  validateProxyTarget,
  MAX_PROXY_REDIRECTS,
  MEDIA_LIMITS,
} from '../lib/proxy-guard.ts';
import { USER_AGENT } from '../lib/user-agent.js';

type Call = { url: string; init?: RequestInit };
const realFetch = globalThis.fetch;
const PUBLIC = 'https://93.184.215.14';
const VIDEO = 'https://customer-dlnbepb8zpz7h846.cloudflarestream.com';
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function stubFetch(answer: (url: string, n: number) => Response): Call[] {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    return answer(url, calls.length);
  }) as typeof fetch;
  return calls;
}
const redirect = (to: string, status = 302) => new Response(null, { status, headers: { location: to } });
const png = () => new Response(PNG, { headers: { 'content-type': 'image/png' } });
const image = (target: string) =>
  imageGET(new NextRequest(`http://localhost/api/proxy-image?url=${encodeURIComponent(target)}`));
const video = (target: string) =>
  videoGET(new NextRequest(`http://localhost/api/proxy-video?url=${encodeURIComponent(target)}`));

// The routes log every refusal; keep the test output to the results.
const quiet = () => {
  const saved = { log: console.log, error: console.error, warn: console.warn };
  console.log = console.error = console.warn = () => {};
  return () => Object.assign(console, saved);
};

/** Every redirect target the task names, and their neighbours. Each one must stop the chain. */
const BAD_HOPS: [string, string][] = [
  ['http://127.0.0.1/', 'loopback'],
  ['https://127.0.0.1:3000/api/admin/feeds', 'loopback with a port'],
  ['http://localhost/', 'localhost'],
  ['http://10.0.0.5/', 'RFC 1918 10/8'],
  ['http://10.255.255.254/', 'RFC 1918 10/8 upper edge'],
  ['http://192.168.1.1/', 'RFC 1918 192.168/16'],
  ['http://169.254.169.254/latest/meta-data/', 'cloud metadata (link-local)'],
  ['http://[::1]/', 'IPv6 loopback'],
  ['http://[::ffff:127.0.0.1]/', 'v4-mapped loopback'],
  ['http://[fe80::1]/', 'IPv6 link-local'],
  ['http://[fd00::1]/', 'IPv6 unique-local'],
  ['http://[ff02::1]/', 'IPv6 multicast, link scope'],
  ['https://[ff0e::114]/', 'IPv6 multicast, global scope'],
  ['http://[ff05::1:3]/', 'IPv6 multicast, site scope'],
  ['http://[FF00::]/', 'IPv6 multicast, first address, upper case'],
  ['http://224.0.0.1/', 'IPv4 multicast'],
  ['gopher://93.184.215.14/', 'another scheme'],
];

// --- the guard on its own ---------------------------------------------------

test('isIPv6Multicast matches ff00::/8 and nothing else', () => {
  for (const host of ['ff02::1', '[ff02::1]', 'FF0E::114', 'ff00::', 'ff05::1:3']) {
    assert.equal(isIPv6Multicast(host), true, host);
  }
  for (const host of ['ff::1', 'fe80::1', '2606:4700::1111', 'ff.example.com', 'ffff.example.com', '93.184.215.14']) {
    assert.equal(isIPv6Multicast(host), false, host);
  }
});

test('validateProxyTarget: https only, and no private or multicast address as written', () => {
  assert.equal(validateProxyTarget('https://93.184.215.14/a.png').ok, true);
  assert.equal(validateProxyTarget('https://[2606:4700:4700::1111]/a.png').ok, true);
  for (const [raw, status] of [
    [null, 400],
    ['', 400],
    ['not a url', 400],
    ['http://93.184.215.14/a.png', 400],
    ['file:///etc/passwd', 400],
    ['https://127.0.0.1/', 403],
    ['https://10.1.2.3/', 403],
    ['https://169.254.169.254/', 403],
    ['https://[::1]/', 403],
    ['https://[ff02::1]/', 403],
    ['https://localhost/', 403],
    ['https://metadata.google.internal./', 403],
  ] as [string | null, number][]) {
    const r = validateProxyTarget(raw);
    assert.equal(r.ok, false, String(raw));
    if (!r.ok) assert.equal(r.status, status, String(raw));
  }
});

test('capStream passes a body under the cap and errors past it', async () => {
  const chunks = (n: number, size: number) =>
    new ReadableStream<Uint8Array>({
      start(c) {
        for (let i = 0; i < n; i++) c.enqueue(new Uint8Array(size).fill(65));
        c.close();
      },
    });
  assert.equal((await new Response(capStream(chunks(3, 4), 12)).arrayBuffer()).byteLength, 12);
  await assert.rejects(new Response(capStream(chunks(3, 4), 10)).arrayBuffer(), /response too large/);
  assert.equal(MEDIA_LIMITS.image.maxBytes, 64 * 1024 * 1024);
  assert.equal(MEDIA_LIMITS.video.maxBytes, 200 * 1024 * 1024);
  assert.equal(MAX_PROXY_REDIRECTS, 5);
});

// --- /api/proxy-image ---------------------------------------------------------

test('image: a target that is not https or is private as written gets no request', async (t) => {
  t.after(() => { globalThis.fetch = realFetch; });
  t.after(quiet());
  const calls = stubFetch(() => png());
  for (const [target, status] of [
    ['http://93.184.215.14/a.png', 400],
    ['https://127.0.0.1/a.png', 403],
    ['https://10.0.0.5/a.png', 403],
    ['https://169.254.169.254/latest/meta-data/', 403],
    ['https://[::1]/a.png', 403],
    ['https://[ff02::1]/a.png', 403],
  ] as [string, number][]) {
    const res = await image(target);
    assert.equal(res.status, status, target);
  }
  assert.equal(calls.length, 0);
});

test('image: a redirect to a private, local, link-local or multicast address is refused before the second request', async (t) => {
  t.after(() => { globalThis.fetch = realFetch; });
  t.after(quiet());
  for (const [target, why] of BAD_HOPS) {
    for (const status of [301, 302, 303, 307, 308]) {
      const calls = stubFetch(() => redirect(target, status));
      const res = await image(`${PUBLIC}/art.png`);
      assert.equal(res.status, 403, `${why} (${status}): ${target}`);
      assert.equal((await res.json()).error, 'Destination not allowed', why);
      assert.equal(calls.length, 1, `${why} (${status}): the redirect target got a request`);
      assert.equal(calls[0].init?.redirect, 'manual', 'redirects must not be followed by fetch');
      assert.equal(calls[0].init?.cache, 'no-store');
    }
  }
});

test('image: a redirect in the middle of a chain is checked too', async (t) => {
  t.after(() => { globalThis.fetch = realFetch; });
  t.after(quiet());
  const calls = stubFetch((_u, n) => (n < 3 ? redirect(`${PUBLIC}/hop${n}.png`) : redirect('http://[ff02::1]/')));
  const res = await image(`${PUBLIC}/art.png`);
  assert.equal(res.status, 403);
  assert.equal(calls.length, 3);
});

test('image: a good redirect is followed, relative or absolute, and the image comes back', async (t) => {
  t.after(() => { globalThis.fetch = realFetch; });
  let calls = stubFetch((_u, n) => (n === 1 ? redirect('https://93.184.215.14/cdn/real.png') : png()));
  let res = await image(`${PUBLIC}/art.png`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'image/png');
  assert.deepEqual(new Uint8Array(await res.arrayBuffer()), PNG);
  assert.equal(calls[1].url, 'https://93.184.215.14/cdn/real.png');

  calls = stubFetch((_u, n) => (n === 1 ? redirect('/moved/real.png', 301) : png()));
  res = await image(`${PUBLIC}/art.png`);
  assert.equal(res.status, 200);
  assert.equal(calls[1].url, 'https://93.184.215.14/moved/real.png');
  assert.equal(res.headers.get('access-control-allow-origin'), '*', 'color extraction reads the pixels');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
});

test('image: 5 redirects are followed, a 6th is refused', async (t) => {
  t.after(() => { globalThis.fetch = realFetch; });
  t.after(quiet());
  let calls = stubFetch((_u, n) => (n <= 5 ? redirect(`${PUBLIC}/hop${n}.png`) : png()));
  let res = await image(`${PUBLIC}/art.png`);
  assert.equal(res.status, 200);
  assert.equal(calls.length, 6, '1 request + 5 redirects');

  calls = stubFetch((_u, n) => redirect(`${PUBLIC}/hop${n}.png`));
  res = await image(`${PUBLIC}/art.png`);
  assert.equal(res.status, 502);
  assert.equal((await res.json()).error, 'Too many redirects');
  assert.equal(calls.length, 6, 'no request after the 5th redirect');
});

test('image: every hop carries the one time limit and the app User-Agent', async (t) => {
  t.after(() => { globalThis.fetch = realFetch; });
  const calls = stubFetch((_u, n) => (n < 3 ? redirect(`${PUBLIC}/hop${n}.png`) : png()));
  await image(`${PUBLIC}/art.png`);
  assert.equal(calls.length, 3);
  const signal = calls[0].init?.signal;
  assert.ok(signal, 'a time limit is passed');
  for (const c of calls) {
    assert.equal(c.init?.signal, signal, 'one signal over every hop, not a fresh one per hop');
    assert.equal(c.init?.redirect, 'manual');
    assert.equal(new Headers(c.init?.headers).get('user-agent'), USER_AGENT);
  }
});

test('image: an upstream error status is passed on', async (t) => {
  t.after(() => { globalThis.fetch = realFetch; });
  t.after(quiet());
  stubFetch(() => new Response('gone', { status: 404 }));
  assert.equal((await image(`${PUBLIC}/art.png`)).status, 404);
});

test('image: a page or a script is refused; an SVG is sandboxed; no type still works', async (t) => {
  t.after(() => { globalThis.fetch = realFetch; });
  t.after(quiet());
  for (const type of [
    'text/html; charset=utf-8', 'application/javascript', 'application/xhtml+xml', 'text/xml',
    'text/xsl', 'application/rdf+xml', 'application/mathml+xml', 'application/vnd.wap.xhtml+xml',
    'text/plain', 'application/json', 'video/mp4',
  ]) {
    stubFetch(() => new Response('<script>alert(1)</script>', { headers: { 'content-type': type } }));
    assert.equal((await image(`${PUBLIC}/art.png`)).status, 415, type);
  }
  for (const type of ['image/png', 'image/webp', 'image/gif', 'application/octet-stream']) {
    stubFetch(() => new Response(PNG, { headers: { 'content-type': type } }));
    assert.equal((await image(`${PUBLIC}/art.png`)).status, 200, type);
  }

  stubFetch(() => new Response('<svg xmlns="http://www.w3.org/2000/svg"/>', { headers: { 'content-type': 'image/svg+xml' } }));
  let res = await image(`${PUBLIC}/art.svg`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-security-policy') || '', /sandbox/);

  stubFetch(() => new Response(PNG));
  res = await image(`${PUBLIC}/art.png`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'image/jpeg', 'the old default stays');
});

test('image: a declared length over the cap is refused before the body is read', async (t) => {
  t.after(() => { globalThis.fetch = realFetch; });
  t.after(quiet());
  stubFetch(() => new Response(PNG, { headers: { 'content-type': 'image/png', 'content-length': String(65 * 1024 * 1024) } }));
  const res = await image(`${PUBLIC}/art.png`);
  assert.equal(res.status, 502);
  assert.equal((await res.json()).error, 'Upstream response too large');
});

// --- /api/proxy-video ---------------------------------------------------------

async function needsDns(t: { skip: (m: string) => void }): Promise<boolean> {
  try {
    await lookup(new URL(VIDEO).hostname);
    return true;
  } catch (e) {
    t.skip(`no DNS here (${(e as Error).message})`);
    return false;
  }
}

test('video: a host off the allow list gets no request', async (t) => {
  t.after(() => { globalThis.fetch = realFetch; });
  t.after(quiet());
  const calls = stubFetch(() => new Response('x'));
  for (const target of [`${PUBLIC}/v.m3u8`, 'https://127.0.0.1/v.m3u8', 'https://[ff02::1]/v.m3u8', 'https://169.254.169.254/']) {
    assert.equal((await video(target)).status, 403, target);
  }
  assert.equal((await video(`${VIDEO.replace('https:', 'http:')}/v.m3u8`)).status, 400, 'https only on the way in');
  assert.equal(calls.length, 0);
});

test('video: a redirect to a private, local, link-local or multicast address is refused before the second request', async (t) => {
  if (!(await needsDns(t))) return;
  t.after(() => { globalThis.fetch = realFetch; });
  t.after(quiet());
  for (const [target, why] of BAD_HOPS) {
    const calls = stubFetch(() => redirect(target));
    const res = await video(`${VIDEO}/abc/manifest/video.m3u8`);
    assert.equal(res.status, 403, `${why}: ${target}`);
    assert.equal(calls.length, 1, `${why}: the redirect target got a request`);
    assert.equal(calls[0].init?.redirect, 'manual');
  }
});

test('video: a good redirect is followed; too many are refused; a page is refused', async (t) => {
  if (!(await needsDns(t))) return;
  t.after(() => { globalThis.fetch = realFetch; });
  t.after(quiet());
  const m3u8 = () => new Response('#EXTM3U\n', { headers: { 'content-type': 'application/vnd.apple.mpegurl' } });
  let calls = stubFetch((_u, n) => (n === 1 ? redirect(`${PUBLIC}/edge/video.m3u8`) : m3u8()));
  let res = await video(`${VIDEO}/abc/manifest/video.m3u8`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/vnd.apple.mpegurl');
  assert.equal(await res.text(), '#EXTM3U\n');
  assert.equal(calls[1].url, `${PUBLIC}/edge/video.m3u8`);
  assert.equal(new Headers(calls[1].init?.headers).get('user-agent'), USER_AGENT);

  calls = stubFetch((_u, n) => redirect(`${PUBLIC}/hop${n}.m3u8`));
  res = await video(`${VIDEO}/abc/manifest/video.m3u8`);
  assert.equal(res.status, 502);
  assert.equal(calls.length, 6);

  for (const type of ['text/html', 'text/xsl', 'application/rdf+xml', 'image/svg+xml', 'application/json']) {
    stubFetch(() => new Response('<script>alert(1)</script>', { headers: { 'content-type': type } }));
    assert.equal((await video(`${VIDEO}/abc/watch`)).status, 415, type);
  }
  for (const type of ['video/mp4', 'video/mp2t', 'audio/mp4', 'application/vnd.apple.mpegurl', 'application/x-mpegURL', 'application/octet-stream']) {
    stubFetch(() => new Response('x', { headers: { 'content-type': type } }));
    assert.equal((await video(`${VIDEO}/abc/seg.mp4`)).status, 200, type);
  }
});
