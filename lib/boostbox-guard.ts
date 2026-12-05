/**
 * Input checks for POST /api/boostbox, the server route that stores boost metadata
 * on BoostBox (tardbox.com) with the server-only BOOSTBOX_API_KEY.
 *
 * Until 2026-12-05 the browser sent the record to tardbox itself, with the key in
 * NEXT_PUBLIC_BOOSTBOX_API_KEY, so every visitor could read the key from the bundle
 * and store any record under it. Now the browser sends the same fields to this
 * site, and the server builds the record field by field: only the fields below,
 * each with a type and a length limit, `app_name` and `timestamp` set here.
 *
 * What these checks cannot do: prove that a payment happened (the wallets pay from
 * the browser), or that a GUID is in the catalog. There is no catalog check on
 * purpose: the main-page album boost sends no GUID at all, and a stale
 * data/parsed-feeds.json would drop the record of a new album. The rate limits of
 * the route, and tardbox's own log of each record under this app's key id
 * (`lnaddress-music`), are the backstop. test/boostbox-route.test.ts pins the rules.
 */

export const BOOSTBOX_LIMITS = {
  maxSats: 10_000_000,
  maxMessage: 1000, // tardbox's own limit for message
  maxText: 300, // titles
  maxName: 100, // sender and recipient names
  maxId: 256, // GUIDs
  maxAddress: 320, // a Lightning address or a node pubkey
  maxBodyBytes: 8192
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

function text(v: unknown, max: number, keepNewlines = false): string | undefined | false {
  if (v === undefined || v === null || v === '') return undefined;
  if (typeof v !== 'string') return false;
  const clean = v.replace(keepNewlines ? CONTROL : CONTROL_ANY, '').trim();
  if (clean.length > max) return false;
  return clean || undefined;
}

function msat(v: unknown): number | null {
  if (typeof v !== 'number' || !Number.isSafeInteger(v)) return null;
  if (v < 1000 || v > BOOSTBOX_LIMITS.maxSats * 1000) return null;
  return v;
}

const TEXT_FIELDS: Array<[string, number, boolean?]> = [
  ['message', BOOSTBOX_LIMITS.maxMessage, true],
  ['sender_name', BOOSTBOX_LIMITS.maxName],
  ['recipient_name', BOOSTBOX_LIMITS.maxName],
  ['recipient_address', BOOSTBOX_LIMITS.maxAddress],
  ['feed_guid', BOOSTBOX_LIMITS.maxId],
  ['item_guid', BOOSTBOX_LIMITS.maxId],
  ['publisher_guid', BOOSTBOX_LIMITS.maxId],
  ['feed_title', BOOSTBOX_LIMITS.maxText],
  ['item_title', BOOSTBOX_LIMITS.maxText]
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
  if (totalMsat === null || totalMsat < valueMsat) return bad('Bad value_msat_total');

  const split = body.split;
  if (typeof split !== 'number' || !Number.isFinite(split) || split < 0 || split > 100) return bad('Bad split');

  const record: Record<string, string | number> = {
    action: body.action,
    split,
    value_msat: valueMsat,
    value_msat_total: totalMsat,
    timestamp: now.toISOString(),
    app_name: BOOSTBOX_APP_NAME
  };
  for (const [key, max, keepNewlines] of TEXT_FIELDS) {
    const v = text(body[key], max, keepNewlines);
    if (v === false) return bad(`Bad ${key}`);
    if (v !== undefined) record[key] = v;
  }
  return { ok: true, record };
}

/** tardbox's answer to a stored record, or null when it is not one. */
export function readBoostBoxAnswer(body: unknown): { id: string; url: string; desc: string } | null {
  if (!isObject(body)) return null;
  const { id, url, desc } = body;
  if (typeof id !== 'string' || typeof url !== 'string' || typeof desc !== 'string') return null;
  if (id.length > 64 || url.length > 2048 || desc.length > 4096 || !/^https?:\/\//.test(url)) return null;
  return { id, url, desc };
}
