/**
 * Safety checks for the media proxies (`/api/proxy-image`, `/api/proxy-video`).
 *
 * These routes fetch a caller-chosen URL on the server and send the result
 * back from this site's origin. Before 2026-11-29 they used a plain `fetch`,
 * which follows redirects with no check: a public host could answer 302 to
 * `http://169.254.169.254/` or `http://127.0.0.1/`, and the server fetched it
 * (SSRF). This file closes that, and adds limits the routes did not have:
 *
 * - **Address guard on every hop.** The rules are the feed fetch's
 *   (`lib/safe-fetch.ts`, PR #21), so there is one list: scheme, loopback,
 *   RFC 1918, link-local and cloud metadata, the other special-use ranges, IPv6
 *   in every spelling, and every address DNS returns. That file is a
 *   byte-identical copy of the PC20-Nostr recipe and has no rule for IPv6
 *   multicast (ff00::/8), so `isIPv6Multicast` adds it here, for the address
 *   as written on each hop. A name whose DNS answer is multicast is not
 *   refused by name; TCP cannot connect to a multicast address, so it fails at
 *   connect. Redirects are
 *   followed by hand (`redirect: 'manual'`), and each hop is checked before it
 *   gets a request. `safeFetch` is not used, because its own hop loop cannot
 *   add the multicast rule.
 * - **Hop limit.** At most 5 redirects (6 requests), as `safeFetch`.
 * - **Time limit.** One `AbortSignal.timeout` covers the connection, every
 *   redirect and the body: 15 s for an image, 30 s for video (the budgets the
 *   routes had before).
 * - **Size limit.** A declared `Content-Length` over the cap is refused before
 *   the body is read, and the body is counted as it streams through.
 * - **Media type.** The response is same-origin, so an upstream page or script
 *   passed through would run as this site. `isAllowedMediaType` passes only
 *   the types a route serves; `hardeningHeadersFor` sandboxes SVG.
 *
 * Pattern from ITDV-Lightning #23 (lib/proxy-guard.ts), with the multicast
 * check moved into the hop loop: ITDV checks it on the first URL only.
 *
 * Server only: `safe-fetch.ts` imports `node:dns/promises`.
 */
import { assertResolvedHostSafe, assertSafeFetchUrl } from './safe-fetch';
import { USER_AGENT } from './user-agent.js';

/** 1 request + 5 redirects. */
export const MAX_PROXY_REDIRECTS = 5;

const MB = 1024 * 1024;

/**
 * Time and size limits per kind of media. The size limit is per response and
 * sits well above real files (ITDV measured 41.7 MB for its largest GIF on
 * 2026-11-25).
 */
export const MEDIA_LIMITS = {
  image: { timeoutMs: 15_000, maxBytes: 64 * MB },
  video: { timeoutMs: 30_000, maxBytes: 200 * MB },
} as const;

export interface ProxyFetchLimits {
  timeoutMs: number;
  maxBytes: number;
}

/**
 * IPv6 multicast, ff00::/8: the first 16-bit group is ff00 to ffff. The URL
 * parser writes IPv6 in lower case and short form, so a 4-digit group that
 * starts with "ff" is the whole test. `ff::1` (group 00ff) is not multicast.
 */
export function isIPv6Multicast(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return /^ff[0-9a-f]{2}:/.test(host);
}

/** One hop: the shared literal check, the multicast check, then DNS. Throws "unsafe fetch url (...)". */
async function assertHopSafe(rawUrl: string): Promise<void> {
  assertSafeFetchUrl(rawUrl);
  const host = new URL(rawUrl).hostname.toLowerCase().replace(/\.+$/, '');
  if (isIPv6Multicast(host)) throw new Error(`unsafe fetch url (multicast address): ${host}`);
  await assertResolvedHostSafe(host);
}

export type ProxyTargetResult =
  | { ok: true; url: URL }
  | { ok: false; error: string; status: number };

/**
 * Parse and vet the caller's URL before any request. HTTPS only on the way in;
 * a later redirect hop may be plain http (real hosts still use it), and it
 * gets the same address check.
 */
export function validateProxyTarget(rawUrl: string | null | undefined): ProxyTargetResult {
  if (!rawUrl) return { ok: false, error: 'Missing url parameter', status: 400 };
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return { ok: false, error: 'Invalid URL format', status: 400 };
  }
  if (url.protocol !== 'https:') return { ok: false, error: 'Only HTTPS URLs are allowed', status: 400 };
  try {
    assertSafeFetchUrl(url.href);
  } catch {
    return { ok: false, error: 'Destination not allowed', status: 403 };
  }
  if (isIPv6Multicast(url.hostname)) return { ok: false, error: 'Destination not allowed', status: 403 };
  return { ok: true, url };
}

/**
 * Pass a body through while counting it. Past `maxBytes` the stream errors and
 * the upstream read is cancelled, which closes its socket. Pull-driven, so it
 * reads only as fast as the client takes the bytes.
 */
export function capStream(body: ReadableStream<Uint8Array>, maxBytes: number): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  let total = 0;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try {
        chunk = await reader.read();
      } catch (error) {
        controller.error(error);
        return;
      }
      if (chunk.done) {
        controller.close();
        return;
      }
      total += chunk.value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        controller.error(new Error(`response too large (exceeded ${maxBytes} bytes)`));
        return;
      }
      controller.enqueue(chunk.value);
    },
    cancel(reason) {
      return reader.cancel(reason).catch(() => {});
    },
  });
}

export type ProxyFetchResult =
  | { ok: true; response: Response; body: ReadableStream<Uint8Array> | null }
  | { ok: false; status: number; error: string };

/**
 * Fetch a vetted target inside the limits, following redirects by hand.
 *
 * `Accept-Encoding: identity`: media is already compressed, and a decoded body
 * would not match the upstream `Content-Length`. The `User-Agent` is the app's
 * own (`lib/user-agent.js`). A failure comes back as one fixed message per
 * kind, never the underlying error, which can name the host.
 */
export async function fetchProxyTarget(
  url: URL | string,
  limits: ProxyFetchLimits,
  init: { headers?: Record<string, string> } = {},
): Promise<ProxyFetchResult> {
  const signal = AbortSignal.timeout(limits.timeoutMs);
  const headers = { 'User-Agent': USER_AGENT, ...init.headers, 'Accept-Encoding': 'identity' };
  let current = String(url);
  let response: Response;
  try {
    for (let hop = 0; ; hop++) {
      await assertHopSafe(current);
      response = await fetch(current, { headers, signal, cache: 'no-store', redirect: 'manual' });
      if (response.status < 300 || response.status >= 400) break;
      const location = response.headers.get('location');
      if (!location) break; // a 3xx with no target (304, for one) goes back as it is
      await response.body?.cancel().catch(() => {});
      if (hop >= MAX_PROXY_REDIRECTS) throw new Error('unsafe fetch url (too many redirects)');
      current = new URL(location, current).toString();
    }
  } catch (error) {
    return { ok: false, ...describeFetchFailure(error) };
  }

  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > limits.maxBytes) {
    await response.body?.cancel().catch(() => {});
    return { ok: false, status: 502, error: 'Upstream response too large' };
  }
  return { ok: true, response, body: response.body ? capStream(response.body, limits.maxBytes) : null };
}

function describeFetchFailure(error: unknown): { status: number; error: string } {
  const e = error as { name?: string; message?: string; cause?: { name?: string } } | undefined;
  const message = String(e?.message ?? '');
  if (message.startsWith('unsafe fetch url (too many redirects)')) return { status: 502, error: 'Too many redirects' };
  if (message.startsWith('unsafe fetch url')) return { status: 403, error: 'Destination not allowed' };
  if (e?.name === 'TimeoutError' || e?.name === 'AbortError' || e?.cause?.name === 'TimeoutError') {
    return { status: 504, error: 'Upstream timed out' };
  }
  return { status: 502, error: 'Upstream fetch failed' };
}

/** The upstream `Content-Length`, when it is the length of the body passed on. */
export function forwardableLength(response: Response): string | null {
  const encoding = (response.headers.get('content-encoding') || '').trim().toLowerCase();
  if (encoding && encoding !== 'identity') return null;
  return response.headers.get('content-length');
}

/** What `/api/proxy-image` serves: images. */
export const IMAGE_TYPES = ['image/'] as const;

/** What `/api/proxy-video` serves: HLS playlists and segments. */
export const VIDEO_TYPES = ['video/', 'audio/', 'application/vnd.apple.mpegurl', 'application/x-mpegurl'] as const;

/**
 * May a proxy pass this upstream type on? An allow list, not a deny list: the
 * answer is same-origin, and a deny list misses types a browser renders as a
 * document (`text/xsl`, `application/rdf+xml`, `application/mathml+xml` …).
 * A missing type and `application/octet-stream` pass too, because real hosts
 * send them and a browser runs neither; the image route has always defaulted a
 * missing type to image/jpeg.
 */
export function isAllowedMediaType(contentType: string | null, allowedPrefixes: readonly string[]): boolean {
  const mediaType = (contentType || '').split(';')[0].trim().toLowerCase();
  if (!mediaType || mediaType === 'application/octet-stream') return true;
  return allowedPrefixes.some((prefix) => mediaType.startsWith(prefix));
}

/**
 * `nosniff` always. SVG can carry script, so it also gets a sandbox CSP: it
 * still renders in an `<img>`, but opened on its own it runs nothing.
 */
export function hardeningHeadersFor(contentType: string | null): Record<string, string> {
  const mediaType = (contentType || '').split(';')[0].trim().toLowerCase();
  const headers: Record<string, string> = { 'X-Content-Type-Options': 'nosniff' };
  if (mediaType === 'image/svg+xml') {
    headers['Content-Security-Policy'] = "default-src 'none'; style-src 'unsafe-inline'; sandbox";
  }
  return headers;
}
