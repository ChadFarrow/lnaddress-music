/**
 * Input checks for POST /api/boostbox, the server route that stores boost metadata
 * on BoostBox (tardbox.com) with the server-only BOOSTBOX_API_KEY.
 *
 * Until 2026-12-05 the browser sent the record to tardbox itself, with the key in
 * NEXT_PUBLIC_BOOSTBOX_API_KEY, so every visitor could read the key from the bundle
 * and store any record under it. Now the browser sends the same fields to this
 * site, and the server builds the record field by field: only the fields below,
 * `app_name` and `timestamp` set here.
 *
 * The checks are no stricter than tardbox's own schema (BoostMetadata): a refused
 * record is silent, because tryStoreBoostBox() answers null and the payment goes out
 * without a boost link. So the amounts and the split have tardbox's bounds only (a
 * split is a share count, not a percentage, and a fixedAmount can exceed the total),
 * an over-long name or title from a feed is cut, and an id that is too long or a
 * value that is not a string is left out rather than refused.
 *
 * What these checks cannot do: prove that a payment happened (the wallets pay from
 * the browser), or that a GUID is in the catalog. There is no catalog check on
 * purpose: the main-page album boost sends no GUID at all, and a stale
 * data/parsed-feeds.json would drop the record of a new album. The rate limits of
 * the route, and tardbox's own log of each record under this app's key id
 * (`lnaddress-music`), are the backstop. test/boostbox-route.test.ts pins the rules.
 */

export const BOOSTBOX_LIMITS = {
  maxMessage: 1000, // the UI allows 144 characters; generated text adds titles
  maxText: 300, // titles: longer ones are cut
  maxName: 200, // sender and recipient names: longer ones are cut
  maxId: 256, // GUIDs: a longer one is left out, since a cut GUID is a wrong GUID
  maxAddress: 320, // a Lightning address or a node pubkey: likewise left out
  maxBodyBytes: 32_768
} as const;

/** The app_name of every record this site stores. */
export const BOOSTBOX_APP_NAME = 'lnaddress music';

export type BoostBoxRecordCheck =
  | { ok: true; record: Record<string, string | number> }
  | { ok: false; status: 400; error: string };

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

// Control characters other than a newline. A listener's message may hold a line
// break; nothing else here should hold any.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g;
// eslint-disable-next-line no-control-regex
const CONTROL_ANY = /[\u0000-\u001f\u007f-\u009f]/g;

/** A clean string, or undefined to leave the field out. Over `max`: cut, or left out. */
function text(v: unknown, max: number, overLong: 'cut' | 'drop', keepNewlines = false): string | undefined {
  if (typeof v !== 'string') return undefined;
  const clean = v.replace(keepNewlines ? CONTROL : CONTROL_ANY, '').trim();
  if (clean.length > max) return overLong === 'cut' ? clean.slice(0, max).trim() : undefined;
  return clean || undefined;
}

/** tardbox's own bound: a whole number of msat, at least 1. */
function msat(v: unknown): number | null {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 1 ? v : null;
}

const TEXT_FIELDS: Array<[string, number, 'cut' | 'drop', boolean?]> = [
  ['message', BOOSTBOX_LIMITS.maxMessage, 'cut', true],
  ['sender_name', BOOSTBOX_LIMITS.maxName, 'cut'],
  ['recipient_name', BOOSTBOX_LIMITS.maxName, 'cut'],
  ['recipient_address', BOOSTBOX_LIMITS.maxAddress, 'drop'],
  ['feed_guid', BOOSTBOX_LIMITS.maxId, 'drop'],
  ['item_guid', BOOSTBOX_LIMITS.maxId, 'drop'],
  ['publisher_guid', BOOSTBOX_LIMITS.maxId, 'drop'],
  ['feed_title', BOOSTBOX_LIMITS.maxText, 'cut'],
  ['item_title', BOOSTBOX_LIMITS.maxText, 'cut']
];

/**
 * The record to POST to tardbox, built from the browser's body field by field.
 * Any field not named here is dropped.
 */
export function buildBoostBoxRecord(body: unknown, now: Date = new Date()): BoostBoxRecordCheck {
  const bad = (error: string): BoostBoxRecordCheck => ({ ok: false, status: 400, error });
  if (!isObject(body)) return bad('Body must be a JSON object');

  if (body.action !== 'boost' && body.action !== 'stream') return bad('Bad action');

  const valueMsat = msat(body.value_msat);
  const totalMsat = msat(body.value_msat_total);
  if (valueMsat === null) return bad('Bad value_msat');
  if (totalMsat === null) return bad('Bad value_msat_total');

  const split = body.split;
  if (typeof split !== 'number' || !Number.isFinite(split) || split < 0) return bad('Bad split');

  const record: Record<string, string | number> = {
    action: body.action,
    split,
    value_msat: valueMsat,
    value_msat_total: totalMsat,
    timestamp: now.toISOString(),
    app_name: BOOSTBOX_APP_NAME
  };
  for (const [key, max, overLong, keepNewlines] of TEXT_FIELDS) {
    const v = text(body[key], max, overLong, keepNewlines);
    if (v !== undefined) record[key] = v;
  }
  return { ok: true, record };
}

/**
 * The request body as text, counted while it streams, or null past `maxBytes`. A body
 * with no Content-Length is not read past the cap. Content-Length is only a fast path.
 */
export async function readCappedBody(request: Request, maxBytes: number): Promise<string | null> {
  const declared = Number(request.headers.get('content-length') || 0);
  if (declared > maxBytes) return null;
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  return new TextDecoder().decode(all);
}

/** tardbox's answer to a stored record, or null when it is not one. */
export function readBoostBoxAnswer(body: unknown): { id: string; url: string; desc: string } | null {
  if (!isObject(body)) return null;
  const { id, url, desc } = body;
  if (typeof id !== 'string' || typeof url !== 'string' || typeof desc !== 'string') return null;
  if (id.length > 64 || url.length > 2048 || desc.length > 4096 || !/^https?:\/\//.test(url)) return null;
  return { id, url, desc };
}
