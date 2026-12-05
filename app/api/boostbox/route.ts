/**
 * POST /api/boostbox — stores a boost's metadata on BoostBox (tardbox.com) and returns
 * tardbox's {id, url, desc}. The payment paths put the url in the LNURL comment
 * (`rss::payment::boost <url> <message>`).
 *
 * The key is the server-only variable BOOSTBOX_API_KEY, this app's own key on tardbox
 * (BB_APP_KEYS id `lnaddress-music`, scope store). It must never get a NEXT_PUBLIC_
 * prefix: Next.js copies NEXT_PUBLIC_ values into the browser bundle, which is how the
 * shared key was public until 2026-12-05.
 *
 * Guard: same-origin check, rate limit per IP and per instance, body size cap, and the
 * record built field by field on the server (lib/boostbox-guard.ts). Without the key
 * the route answers 503 and the payment goes ahead without a record, as before.
 */
import { NextRequest, NextResponse } from 'next/server';
import { buildBoostBoxRecord, readBoostBoxAnswer, readCappedBody, BOOSTBOX_LIMITS } from '@/lib/boostbox-guard';
import { createSlidingWindowLimiter, isSameOrigin } from '@/lib/boost-note-guard';
import { USER_AGENT } from '@/lib/user-agent';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// One boost stores one record per split, and auto boost one per split per track, so
// these limits sit well above the boost-note route's.
const perIpLimiter = createSlidingWindowLimiter({ limit: 60, windowMs: 60_000 });
const instanceLimiter = createSlidingWindowLimiter({ limit: 600, windowMs: 60_000 });

const TIMEOUT_MS = 8000;

const json = (status: number, body: Record<string, unknown>, headers: Record<string, string> = {}) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store', ...headers } });

export async function POST(request: NextRequest) {
  const apiKey = process.env.BOOSTBOX_API_KEY?.trim();
  if (!apiKey) return json(503, { error: 'BoostBox is not configured' });
  const base = (process.env.BOOSTBOX_URL?.trim() || 'https://tardbox.com').replace(/\/+$/, '');

  if (!isSameOrigin(request.headers.get('origin'), request.headers.get('host'))) {
    return json(403, { error: 'Cross-origin request refused' });
  }

  const ip =
    request.headers.get('x-real-ip') ||
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    'unknown';
  if (!perIpLimiter.hit(ip) || !instanceLimiter.hit('all')) {
    return json(429, { error: 'Too many boosts, try again later' }, { 'Retry-After': '60' });
  }

  // Counted while it streams: a body with no Content-Length is not read past the cap.
  const text = await readCappedBody(request, BOOSTBOX_LIMITS.maxBodyBytes);
  if (text === null) return json(413, { error: 'Body too large' });
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return json(400, { error: 'Body must be JSON' });
  }

  const checked = buildBoostBoxRecord(body);
  if (!checked.ok) return json(checked.status, { error: checked.error });

  let res: Response;
  try {
    res = await fetch(`${base}/boost`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Api-Key': apiKey,
        'User-Agent': USER_AGENT
      },
      body: JSON.stringify(checked.record),
      cache: 'no-store',
      // fetch keeps a custom header such as X-Api-Key on a redirect to another host.
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS)
    });
  } catch (error) {
    console.error('boostbox: tardbox did not answer', error instanceof Error ? error.name : 'error');
    return json(502, { error: 'BoostBox did not answer' });
  }

  if (res.status !== 201) {
    // 401 here means tardbox no longer accepts this app's key (BB_APP_KEYS).
    console.error(`boostbox: tardbox answered ${res.status}`);
    return json(502, { error: `BoostBox answered ${res.status}` });
  }
  const answer = readBoostBoxAnswer(await res.json().catch(() => null));
  if (!answer) return json(502, { error: 'BoostBox answer was not a record' });
  return json(201, answer);
}
