/**
 * BoostBox client for storing boost metadata
 * https://github.com/noblepayne/boostbox
 *
 * POSTs boost metadata before each payment and returns a description string to
 * embed in the Lightning invoice comment. The browser sends the record to this
 * site's own route, POST /api/boostbox, which stores it on tardbox.com with the
 * server-only BOOSTBOX_API_KEY. The browser never holds a BoostBox key: until
 * 2026-12-05 it sent NEXT_PUBLIC_BOOSTBOX_API_KEY, so the key was in the bundle.
 * When the server has no key the route answers 503 and every call here is a no-op.
 */

const BOOSTBOX_ROUTE = '/api/boostbox';

interface BoostBoxResponse {
  id: string;
  url: string;
  desc: string;
}

interface BoostBoxStoreParams {
  action: 'boost' | 'stream';
  recipient: {
    address: string;
    name?: string;
    split: number;
  };
  amount: number;
  totalAmount: number;
  senderName?: string;
  message?: string;
  track?: {
    title?: string;
    guid?: string;
    feedGuid?: string;
    feedUrl?: string;
    artist?: string;
    publisherGuid?: string;
  } | null;
  album?: string | null;
  appName?: string;
}

/**
 * Store boost metadata in BoostBox, through this site's server route.
 * Returns the response with id, url, and desc fields.
 */
export async function storeBoost(params: BoostBoxStoreParams): Promise<BoostBoxResponse> {
  const body: Record<string, unknown> = {
    action: params.action,
    split: params.recipient.split,
    value_msat: params.amount * 1000,
    value_msat_total: params.totalAmount * 1000,
  };

  if (params.message) body.message = params.message;
  if (params.senderName) body.sender_name = params.senderName;
  if (params.recipient.name) body.recipient_name = params.recipient.name;
  if (params.recipient.address) body.recipient_address = params.recipient.address;
  if (params.track?.feedGuid) body.feed_guid = params.track.feedGuid;
  if (params.track?.title) body.item_title = params.track.title;
  if (params.track?.guid) body.item_guid = params.track.guid;
  if (params.track?.artist) body.feed_title = params.track.artist;
  if (params.track?.publisherGuid) body.publisher_guid = params.track.publisherGuid;
  // app_name and timestamp are set by the server

  const res = await fetch(BOOSTBOX_ROUTE, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

  if (res.status !== 201) {
    throw new Error(`BoostBox POST failed: ${res.status} ${res.statusText}`);
  }

  return res.json();
}

/**
 * Try to store boost metadata in BoostBox. Returns `{ desc, url }` on success,
 * or null if the server has no BoostBox key or the call fails.
 * Never throws — payment flow is never blocked.
 */
export async function tryStoreBoostBox(params: BoostBoxStoreParams): Promise<{ desc: string; url: string } | null> {
  try {
    const result = await storeBoost(params);
    console.log('📦 BoostBox stored:', result.url);
    return { desc: result.desc, url: result.url };
  } catch (error) {
    console.warn('⚠️ BoostBox storage failed (payment will proceed normally):', error);
    return null;
  }
}

const BOOSTBOX_HISTORY_KEY = 'boostbox_history';
const BOOSTBOX_HISTORY_MAX = 100;

export interface BoostHistoryEntry {
  url: string;
  amount: number;
  recipientName: string;
  trackTitle: string;
  timestamp: string;
  action: 'boost' | 'stream';
}

export function saveBoostHistory(entry: BoostHistoryEntry): void {
  try {
    const history = getBoostHistory();
    history.unshift(entry);
    if (history.length > BOOSTBOX_HISTORY_MAX) {
      history.length = BOOSTBOX_HISTORY_MAX;
    }
    localStorage.setItem(BOOSTBOX_HISTORY_KEY, JSON.stringify(history));
  } catch (error) {
    console.warn('Failed to save boost history:', error);
  }
}

export function getBoostHistory(): BoostHistoryEntry[] {
  try {
    const raw = localStorage.getItem(BOOSTBOX_HISTORY_KEY);
    if (!raw) return [];
    return JSON.parse(raw);
  } catch {
    return [];
  }
}
