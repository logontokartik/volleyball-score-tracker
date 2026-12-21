// src/rsvpValidation.js
//
// Input checks for the public RSVP endpoints (api/rsvp.js, api/link-player.js). Pure and
// import-free so Node can load it from api/ by relative path and CRA jest can test it.
//
// These guard Firestore path construction, not authorisation: an id is interpolated into
// a document path, so anything outside the doc-id-safe alphabet (a slash above all) is
// refused before it gets near the Admin SDK, which ignores security rules entirely.

// Same alphabet as send-invite's CLUB_ID_RE. Also covers slugs, which are lowercase
// letters, digits and hyphens.
export const CLUB_REF_RE = /^[A-Za-z0-9_-]{1,128}$/;
// newConsentToken() is 48 lowercase hex chars; the wider alphabet and range leave room to
// change the generator without a lockstep deploy, while still rejecting anything short
// enough to be guessable.
export const TOKEN_RE = /^[A-Za-z0-9_-]{16,128}$/;
// Series occurrences are `${seriesId}_${YYYYMMDD}`; one-offs use auto ids.
export const SESSION_ID_RE = /^[A-Za-z0-9_-]{1,200}$/;
export const RSVP_STATUSES = ['in', 'out'];

const str = (v) => (typeof v === 'string' ? v.trim() : '');

export function parseClubRef(value) {
  const club = str(value);
  return CLUB_REF_RE.test(club) ? club : null;
}

/** `{ club, token }` from a request body, or `{ error }`. */
export function parseRsvpLookup({ club, token } = {}) {
  const c = parseClubRef(club);
  if (!c) return { error: 'Invalid club.' };
  const t = str(token);
  if (!TOKEN_RE.test(t)) return { error: 'Invalid link.' };
  return { club: c, token: t };
}

/**
 * The POST /api/rsvp body, or `{ error }`. Both calls are POSTs so the token rides in the
 * body: a GET query string is written to the platform's request logs, and the token is
 * the whole authorisation.
 *
 *   { action:'lookup', club, token }                     -> { action, club, token }
 *   { action:'answer', club, token, sessionId, status }  -> { action, club, token, sessionId, status }
 */
export function parseRsvpRequest(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { error: 'Malformed request body.' };
  }
  const action = str(body.action);
  if (action !== 'lookup' && action !== 'answer') return { error: 'Unknown action.' };
  const base = parseRsvpLookup(body);
  if (base.error) return base;
  if (action === 'lookup') return { action, ...base };
  const sessionId = str(body.sessionId);
  if (!SESSION_ID_RE.test(sessionId)) return { error: 'Invalid session.' };
  const status = str(body.status);
  if (!RSVP_STATUSES.includes(status)) return { error: 'Status must be "in" or "out".' };
  return { action, ...base, sessionId, status };
}

/**
 * Enough of a token to correlate log lines, not enough to use. Holding the token IS
 * answering as that player, so a full one must never reach a log aggregator.
 */
export function maskToken(token) {
  const t = String(token || '');
  return t ? `${t.slice(0, 6)}…` : '';
}
