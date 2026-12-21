/**
 * Vercel Function: link the signed-in account to its roster entry.
 *
 *   POST /api/link-player  { club: <clubId|slug> }
 *   Authorization: Bearer <Firebase ID token>
 *   -> { playerId, name, players:[{ playerId, name }] }
 *
 * ## Why this is server-side
 *
 * `players/{id}.uid` is what lets an account answer RSVPs as that player (see
 * isLinkedPlayer in firestore.rules), so writing it is claiming a roster spot. `players`
 * stays admin-write in the rules, and the only non-admin path to `uid` is this function,
 * which sets it from facts the caller cannot forge:
 *
 * - the uid and email come from an ID token verified by the Admin SDK, never the body;
 * - the email must be `email_verified` — an unverified address is just a string anyone
 *   can type into a sign-up form;
 * - the match is against `playerContacts`, which only club admins write. So the club
 *   decided which address belongs to which player; this only connects the dots.
 *
 * A player already linked to a different account is refused (409) rather than
 * reassigned: silently moving the link would let whoever later controls an address take
 * over a history someone else built. An admin can clear `uid` by hand if that is wanted.
 */

import { parseClubRef } from '../src/rsvpValidation.js';

const FIREBASE_PROJECT_ID = process.env.FIREBASE_PROJECT_ID || 'volleyball-score-tracker';

// Must match normalizePlayerEmail (src/playerUtils.js), which is how contact emails are
// written; that module pulls in nothing Node-hostile today, but a copy of one line is
// cheaper than coupling a server function to a UI helper module.
const normalizeEmail = (value) => String(value ?? '').trim().toLowerCase();

const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const RATE_LIMIT_MAX = 10; // per IP per window — a person links once, not in a loop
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

async function getAdmin() {
  const { initializeApp, getApps, cert } = await import('firebase-admin/app');
  const { getFirestore, FieldValue } = await import('firebase-admin/firestore');
  const { getAuth } = await import('firebase-admin/auth');
  if (!getApps().length) {
    const cred = await loadServiceAccount();
    initializeApp({ credential: cert(cred), projectId: FIREBASE_PROJECT_ID || cred.project_id });
  }
  return { db: getFirestore(), auth: getAuth(), FieldValue };
}

// Club id or slug, as in api/rsvp.js: the page knows both, and accepting either keeps
// callers from having to care.
async function resolveClub(db, ref) {
  const clubSnap = await db.collection('clubs').doc(ref).get();
  if (clubSnap.exists) return clubSnap;
  const slugSnap = await db.collection('slugs').doc(ref).get();
  const clubId = slugSnap.exists ? slugSnap.get('clubId') : null;
  if (typeof clubId !== 'string' || !clubId) return null;
  const viaSlug = await db.collection('clubs').doc(clubId).get();
  return viaSlug.exists ? viaSlug : null;
}

export default {
  async fetch(request) {
    if (request.method !== 'POST') return json({ error: 'Use POST.' }, 405);

    const ip =
      request.headers.get('x-forwarded-for')?.split(',')[0].trim() ||
      request.headers.get('x-real-ip') ||
      'unknown';
    if (rateLimited(ip)) return json({ error: 'Too many attempts — give it a minute.' }, 429);

    const match = /^Bearer\s+(\S+)$/i.exec(request.headers.get('authorization') || '');
    if (!match) return json({ error: 'Sign in again and retry.' }, 401);
    const idToken = match[1];

    let body;
    try {
      body = await request.json();
    } catch {
      return json({ error: 'Malformed request body.' }, 400);
    }
    const club = parseClubRef(body?.club);
    if (!club) return json({ error: 'Invalid club.' }, 400);

    let admin;
    try {
      admin = await getAdmin();
    } catch (err) {
      console.error('[link-player] admin init failed:', err.message);
      return json({ error: 'Account linking is not configured on this deployment.' }, 503);
    }

    let decoded;
    try {
      decoded = await admin.auth.verifyIdToken(idToken);
    } catch {
      return json({ error: 'Sign in again and retry.' }, 401);
    }
    const email = normalizeEmail(decoded.email);
    if (!email) return json({ error: 'Your account has no email address.' }, 403);
    if (decoded.email_verified !== true) {
      return json({ error: `Verify ${email} with your sign-in provider first.` }, 403);
    }

    try {
      const clubSnap = await resolveClub(admin.db, club);
      if (!clubSnap) return json({ error: 'Club not found.' }, 404);

      const contactsSnap = await clubSnap.ref
        .collection('playerContacts')
        .where('email', '==', email)
        .get();
      if (contactsSnap.empty) {
        return json(
          {
            error:
              `No roster entry uses ${email}. Ask a club admin to add that address to your ` +
              'player, or sign in with the address the club has for you.',
          },
          404
        );
      }

      // Someone on the roster twice (two teams' worth of entries, a duplicate import)
      // gets every entry linked, so their history is not split by which row they hit.
      const linked = [];
      let conflicts = 0;
      for (const contact of contactsSnap.docs) {
        const playerRef = clubSnap.ref.collection('players').doc(contact.id);
        const playerSnap = await playerRef.get();
        if (!playerSnap.exists) continue; // contact row orphaned by a deleted player
        const existing = playerSnap.get('uid');
        if (existing && existing !== decoded.uid) {
          conflicts += 1;
          continue;
        }
        if (existing !== decoded.uid) {
          await playerRef.update({ uid: decoded.uid, linkedAt: admin.FieldValue.serverTimestamp() });
        }
        linked.push({ playerId: contact.id, name: String(playerSnap.get('name') || '') });
      }

      if (!linked.length) {
        return conflicts
          ? json(
              {
                error:
                  'That roster entry is already linked to a different account. Ask a club admin to reset it.',
              },
              409
            )
          : json({ error: `No roster entry uses ${email}.` }, 404);
      }

      console.log(`[link-player] club=${clubSnap.id} linked=${linked.length} conflicts=${conflicts}`);
      return json({ playerId: linked[0].playerId, name: linked[0].name, players: linked });
    } catch (err) {
      console.error('[link-player] failed:', err);
      return json({ error: 'Something went wrong. Try again shortly.' }, 500);
    }
  },
};
