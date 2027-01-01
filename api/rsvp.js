/**
 * Vercel Function: the RSVP magic link, for players who never sign in.
 *
 *   POST /api/rsvp  { action:'lookup', club:<clubId|slug>, token }
 *        -> { club:{name,slug}, player:{id,name}, sessions:[{ id, type, title, startsAt,
 *             location, status, cancelReason, myStatus, isSpare, lineup, waitlistPosition,
 *             counts:{in,out,waitlist,needed,short} }] }
 *   POST /api/rsvp  { action:'answer', club, token, sessionId, status:'in'|'out' }
 *        -> { ok, status, isSpare, lineup:'in'|'waitlist'|'out', waitlistPosition, counts }
 *
 * `lineup` is where the player stands once sessionLineup has applied the players-needed
 * cap: a spare who says In on a full session is on the waitlist, not in, and
 * `waitlistPosition` (1-based) says how far back. `counts.in` is the confirmed lineup,
 * so it matches the session page.
 *
 * POST only, the lookup included: a token in a GET query string would be written to
 * Vercel's request logs, and holding the token is answering as that player.
 *
 * ## The token is the authorisation
 *
 * `clubs/{c}/rsvpTokens/{token}` maps an unguessable id (newConsentToken: 192 random
 * bits) to one player. Whoever holds the link may answer In/Out for that player and
 * nothing else. The rules give the public no read on that collection at all, so the
 * lookup happens here with the Admin SDK — which bypasses the rules, which is why every
 * check the rules would otherwise make is made explicitly below:
 *
 * - the session exists, is `scheduled`, and has not started (answers about history would
 *   rewrite who played);
 * - the player is invited, by the same `resolveInvitedIds` the app uses, fed the player's
 *   own doc so a club spare (`isSpare`) is not taken for a whole-roster invitee;
 * - the write is pinned to this player's own rsvp doc with `via:'link'`.
 *
 * ## What is never returned
 *
 * Other players' names, and any contact data. The response is about the link holder
 * only; In/Out are bare counts. A forwarded link therefore leaks one person's schedule,
 * not the roster's phone numbers.
 *
 * Tokens are never logged in full (maskToken). Responses are `no-store`: a shared proxy
 * or the browser's back/forward cache must not serve one player's page to another.
 */

import {
  answerRespondedAt,
  lineupPosition,
  lineupWithAnswer,
  resolveInvite,
  resolveInvitedIds,
  sessionLineup,
} from '../src/sessionUtils.js';
import { maskToken, parseRsvpRequest } from '../src/rsvpValidation.js';

const FIREBASE_PROJECT_ID = process.env.FIREBASE_PROJECT_ID || 'volleyball-score-tracker';
const WINDOW_DAYS = 28;
// Returned to the player, after the invite filter.
const MAX_SESSIONS = 30;
// Read from Firestore, before it. The filter runs in memory (invitation is not queryable
// for 'roster' sessions), so fetching only MAX_SESSIONS would let a busy club's sessions
// the player is NOT invited to crowd out ones they are.
const MAX_SCANNED = 200;
const DAY_MS = 24 * 60 * 60 * 1000;

// Enumerating 192-bit tokens is hopeless regardless; the limit is about cost — each
// lookup fans out to up to 30 small reads — and about a leaked link being hammered.
const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const RATE_LIMIT_MAX = 60; // per IP per window
const rateLimiter = new Map();

function rateLimited(ip) {
  const now = Date.now();
  const hits = (rateLimiter.get(ip) || []).filter((t) => now - t < RATE_LIMIT_WINDOW_MS);
  if (hits.length >= RATE_LIMIT_MAX) return true;
  hits.push(now);
  rateLimiter.set(ip, hits);
  if (rateLimiter.size > 500) {
    for (const [key, times] of rateLimiter) {
      if (!times.some((t) => now - t < RATE_LIMIT_WINDOW_MS)) rateLimiter.delete(key);
    }
  }
  return false;
}

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });

async function loadServiceAccount() {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (raw && raw.trim() && raw.trim() !== '{' && raw.trim().startsWith('{')) {
    return JSON.parse(raw);
  }
  const rel = process.env.FIREBASE_SERVICE_ACCOUNT_PATH || './service-account.local.json';
  const abs = path.isAbsolute(rel) ? rel : path.join(process.cwd(), rel);
  if (!fs.existsSync(abs)) {
    throw new Error('FIREBASE_SERVICE_ACCOUNT_JSON is not set (and no service-account.local.json)');
  }
  return JSON.parse(fs.readFileSync(abs, 'utf8'));
}

// Lazy, as in sync-sessions: a malformed request is rejected before firebase-admin is
// even loaded, and a missing credential is a 503 instead of a module-load crash.
async function getAdmin() {
  const { initializeApp, getApps, cert } = await import('firebase-admin/app');
  const { getFirestore, Timestamp, FieldValue } = await import('firebase-admin/firestore');
  if (!getApps().length) {
    const cred = await loadServiceAccount();
    initializeApp({ credential: cert(cred), projectId: FIREBASE_PROJECT_ID || cred.project_id });
  }
  return { db: getFirestore(), Timestamp, FieldValue };
}

/**
 * Accept a club id or a slug. The link the player holds carries the slug (it is what the
 * page URL has), while app callers know the id; trying the id first costs one read when
 * it is a slug, and the two namespaces cannot collide in practice (slugs are
 * human-readable, ids are random).
 */
async function resolveClub(db, ref) {
  const clubSnap = await db.collection('clubs').doc(ref).get();
  if (clubSnap.exists) return clubSnap;
  const slugSnap = await db.collection('slugs').doc(ref).get();
  const clubId = slugSnap.exists ? slugSnap.get('clubId') : null;
  if (typeof clubId !== 'string' || !clubId) return null;
  const viaSlug = await db.collection('clubs').doc(clubId).get();
  return viaSlug.exists ? viaSlug : null;
}

/**
 * Token -> { clubSnap, playerId, playerName, player }, or a Response to return as-is.
 * `player` is `{ id, isSpare }`, the shape resolveInvite wants.
 *
 * A token whose player has since been removed from the roster is treated as dead: the
 * link should stop working the moment the person is no longer in the club, without an
 * admin having to remember to revoke it.
 */
async function resolveToken(db, club, token) {
  const clubSnap = await resolveClub(db, club);
  if (!clubSnap) return json({ error: 'This link is not valid.' }, 404);
  const tokenSnap = await clubSnap.ref.collection('rsvpTokens').doc(token).get();
  const playerId = tokenSnap.exists ? tokenSnap.get('playerId') : null;
  if (typeof playerId !== 'string' || !playerId) {
    return json({ error: 'This link is not valid.' }, 404);
  }
  const playerSnap = await clubSnap.ref.collection('players').doc(playerId).get();
  if (!playerSnap.exists) return json({ error: 'This link is not valid.' }, 404);
  return {
    clubSnap,
    playerId,
    playerName: String(playerSnap.get('name') || ''),
    player: { id: playerId, isSpare: playerSnap.get('isSpare') === true },
  };
}

/**
 * Whether `player` is invited to `session`. Passing just this player's doc as "the roster"
 * is deliberate and exact: for 'roster' sessions resolveInvite means "every current club
 * player who is not a club spare, plus the listed spares", resolveToken has already
 * established that this player has a player doc, and the doc carries `isSpare` — so
 * membership is known without reading the whole collection.
 */
function isInvited(session, player) {
  return resolveInvitedIds(session, [player]).includes(player.id);
}

/**
 * The disclosed numbers and this player's place, from a lineup. Still bare counts: which
 * other players are in or waiting is never returned (see "What is never returned").
 *
 * The lineup can be computed from this one player's doc rather than the whole roster:
 * inIds and waitlistIds depend only on the session (who is a spare is `spareIds`, minus
 * `invitedPlayerIds` in custom mode) and the RSVPs. Only the No reply lists need the
 * roster, and those are not disclosed here.
 */
function lineupSummary(lineup, session, player) {
  return {
    isSpare: resolveInvite(session, [player]).spareIds.includes(player.id),
    ...lineupPosition(lineup, player.id),
    counts: {
      in: lineup.inIds.length,
      out: lineup.outIds.length,
      waitlist: lineup.waitlistIds.length,
      needed: lineup.needed,
      short: lineup.short,
    },
  };
}

// `via` too: sessionLineup counts an In from someone not invited only when an admin
// marked it (`via: 'admin'`).
const rsvpFromDoc = (r) => ({
  playerId: r.id,
  status: r.get('status'),
  via: r.get('via') ?? null,
  respondedAt: r.get('respondedAt') ?? null,
});

const toIso = (ts) => (ts && typeof ts.toDate === 'function' ? ts.toDate().toISOString() : null);

async function handleLookup(parsed, db, Timestamp) {
  const resolved = await resolveToken(db, parsed.club, parsed.token);
  if (resolved instanceof Response) return resolved;
  const { clubSnap, playerId, playerName, player } = resolved;

  const now = new Date();
  // A single range on one field orders by that field without a composite index.
  const sessionsSnap = await clubSnap.ref
    .collection('sessions')
    .where('startsAt', '>=', Timestamp.fromDate(now))
    .where('startsAt', '<=', Timestamp.fromDate(new Date(now.getTime() + WINDOW_DAYS * DAY_MS)))
    .orderBy('startsAt')
    .limit(MAX_SCANNED)
    .get();

  const mine = sessionsSnap.docs.filter((d) => isInvited(d.data(), player)).slice(0, MAX_SESSIONS);
  // RSVPs per session in parallel; each subcollection is one small read of a few docs.
  const sessions = await Promise.all(
    mine.map(async (d) => {
      const s = d.data();
      const rsvpSnap = await d.ref.collection('rsvps').get();
      const rsvps = rsvpSnap.docs.map(rsvpFromDoc);
      const { isSpare, lineup, waitlistPosition, counts } = lineupSummary(
        sessionLineup({ session: s, players: [player], rsvps }),
        s,
        player
      );
      return {
        id: d.id,
        type: s.type || '',
        title: s.title || '',
        startsAt: toIso(s.startsAt),
        location: s.location || '',
        status: s.status === 'cancelled' ? 'cancelled' : 'scheduled',
        cancelReason: s.status === 'cancelled' ? s.cancelReason || '' : '',
        myStatus: rsvps.find((r) => r.playerId === playerId)?.status || null,
        isSpare,
        lineup,
        waitlistPosition,
        counts,
      };
    })
  );

  return json({
    club: { name: String(clubSnap.get('name') || ''), slug: String(clubSnap.get('slug') || '') },
    player: { id: playerId, name: playerName },
    sessions,
  });
}

async function handleAnswer(parsed, db, FieldValue) {
  const resolved = await resolveToken(db, parsed.club, parsed.token);
  if (resolved instanceof Response) return resolved;
  const { clubSnap, playerId, player } = resolved;

  const sessionRef = clubSnap.ref.collection('sessions').doc(parsed.sessionId);
  const rsvpsRef = sessionRef.collection('rsvps');

  // A transaction, because `waitlisted` is worked out from the other RSVPs: if another
  // answer changes an rsvp this one read, the transaction retries on fresh data instead of
  // stamping a stale flag. It is not a hard guarantee — an rsvp doc CREATED concurrently is
  // not one this read locked, and the app's own writes are not transactional — but it does
  // not need to be: the lineup itself is always recomputed from `respondedAt` when read,
  // and the flag only decides who gets the "spot opened" email. Reads are one session doc
  // plus that session's rsvps — a few dozen small docs at most, and no player docs beyond
  // the one resolveToken read (see lineupSummary).
  const outcome = await db.runTransaction(async (tx) => {
    const sessionSnap = await tx.get(sessionRef);
    if (!sessionSnap.exists) return { error: 'That session no longer exists.', code: 404 };
    const session = sessionSnap.data();
    if (session.status !== 'scheduled') {
      return { error: 'That session has been cancelled.', code: 409 };
    }
    const startsAt = session.startsAt?.toDate?.();
    if (!startsAt || startsAt.getTime() <= Date.now()) {
      return { error: 'That session has already started.', code: 409 };
    }
    if (!isInvited(session, player)) {
      return { error: 'You are not on the list for that session.', code: 403 };
    }

    const rsvps = (await tx.get(rsvpsRef)).docs.map(rsvpFromDoc);
    const previous = rsvps.find((r) => r.playerId === playerId) || null;
    const lineup = lineupWithAnswer({ session, players: [player], rsvps, playerId, status: parsed.status });

    // `set` without merge: the doc is exactly these fields, so a previous in-app answer's
    // `uid` does not linger on what is now a link answer. `respondedAt` is the waitlist
    // order, so the same answer again (a double tap, a retried request) keeps the old
    // stamp rather than sending a spare to the back of the queue.
    tx.set(rsvpsRef.doc(playerId), {
      playerId,
      status: parsed.status,
      via: 'link',
      respondedAt: answerRespondedAt(previous, parsed.status, FieldValue.serverTimestamp()),
      waitlisted: lineup.waitlistIds.includes(playerId),
    });
    return { summary: lineupSummary(lineup, session, player) };
  });
  if (outcome.error) return json({ error: outcome.error }, outcome.code);

  console.log(
    `[rsvp] club=${clubSnap.id} session=${parsed.sessionId} token=${maskToken(parsed.token)} ` +
      `status=${parsed.status} lineup=${outcome.summary.lineup}`
  );
  return json({ ok: true, status: parsed.status, ...outcome.summary });
}

export default {
  async fetch(request) {
    if (request.method !== 'POST') return json({ error: 'Use POST.' }, 405);

    const ip =
      request.headers.get('x-forwarded-for')?.split(',')[0].trim() ||
      request.headers.get('x-real-ip') ||
      'unknown';
    if (rateLimited(ip)) return json({ error: 'Too many requests — give it a minute.' }, 429);

    // Parse and validate before touching firebase-admin, so junk never costs a cold
    // Admin SDK init or a read.
    let body;
    try {
      body = await request.json();
    } catch {
      return json({ error: 'Malformed request body.' }, 400);
    }
    const parsed = parseRsvpRequest(body);
    if (parsed.error) return json({ error: parsed.error }, 400);

    let admin;
    try {
      admin = await getAdmin();
    } catch (err) {
      console.error('[rsvp] admin init failed:', err.message);
      return json({ error: 'RSVP is not configured on this deployment.' }, 503);
    }

    try {
      return parsed.action === 'lookup'
        ? await handleLookup(parsed, admin.db, admin.Timestamp)
        : await handleAnswer(parsed, admin.db, admin.FieldValue);
    } catch (err) {
      console.error('[rsvp] failed:', err);
      return json({ error: 'Something went wrong. Try again shortly.' }, 500);
    }
  },
};
