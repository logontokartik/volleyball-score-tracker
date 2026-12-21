/**
 * Vercel Function: tell someone a club admin just added them to a roster from their
 * public VolleyScores profile.
 *
 *   POST /api/notify-added  { club: <clubId|slug>, playerId }
 *   Authorization: Bearer <Firebase ID token>
 *   -> { ok: true, id }
 *
 * ## Why this is server-side
 *
 * The person's address lives on `users/{uid}`, which only they (and super admins) can
 * read — profiles deliberately never carry email, and an add-from-profile writes no
 * `playerContacts` row. So the club never learns it, and the only place that can put
 * the two together is here, with the Admin SDK.
 *
 * ## Why this is not an open email relay
 *
 * - The caller is verified (ID token, Admin SDK) and must be an admin of THIS club —
 *   member role 'admin', or a super admin — the same two ways firestore.rules'
 *   isClubAdmin() lets them in, mirrored from api/session-reminders.js.
 * - The recipient comes from the player document's `uid`, never from the request, and
 *   only for entries created from a profile (`profileLinked == true`): an admin cannot
 *   use this to mail an arbitrary account, or a player who linked themselves.
 * - One email per entry: `addedNotifiedAt` is stamped after a send and a second call is
 *   refused, with Resend's Idempotency-Key covering a retry racing the stamp. Re-adding
 *   someone is a new entry, which the IP rate limit bounds.
 *
 * Addresses never reach the logs in full (maskEmail).
 */

import { parseClubRef } from '../src/rsvpValidation.js';

const FIREBASE_PROJECT_ID = process.env.FIREBASE_PROJECT_ID || 'volleyball-score-tracker';
// Same derivation as send-invite.js; see the comment there.
const RESEND_FROM =
  process.env.RESEND_FROM ||
  (process.env.RESEND_EMAIL_DOMAIN
    ? `VolleyScores <invites@${process.env.RESEND_EMAIL_DOMAIN.trim().replace(/^https?:\/\//, '').replace(/\/+$/, '')}>`
    : 'VolleyScores <invites@volleyscores.app>');
// Configuration, never the Host header — see send-invite.js.
const APP_BASE_URL = (process.env.APP_BASE_URL || 'https://volleyscores.app').replace(/\/+$/, '');
// Mirror of firestore.rules superAdmins(), with the same fallback as session-reminders.js.
const SUPER_ADMIN_EMAILS = (() => {
  const list = String(process.env.SUPER_ADMIN_EMAILS || process.env.REACT_APP_SUPER_ADMIN_EMAILS || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  return list.length ? list : ['logontokartik@gmail.com'];
})();

// Firestore auto ids, and the doc-id-safe alphabet everything else here uses: the id is
// interpolated into a path the Admin SDK reads with no rules in the way.
const PLAYER_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const RATE_LIMIT_MAX = 10; // per IP per window — an admin adds people one tap at a time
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

const escapeHtml = (value) =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

function maskEmail(email) {
  const [user, domain] = String(email || '').split('@');
  return domain ? `${user.slice(0, 1)}***@${domain}` : '***';
}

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

// Lazy: unauthorized or malformed requests never load firebase-admin, and a missing
// credential is a 503 rather than a module-load crash.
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

// Club id or slug, as in api/rsvp.js.
async function resolveClub(db, ref) {
  const clubSnap = await db.collection('clubs').doc(ref).get();
  if (clubSnap.exists) return clubSnap;
  const slugSnap = await db.collection('slugs').doc(ref).get();
  const clubId = slugSnap.exists ? slugSnap.get('clubId') : null;
  if (typeof clubId !== 'string' || !clubId) return null;
  const viaSlug = await db.collection('clubs').doc(clubId).get();
  return viaSlug.exists ? viaSlug : null;
}

function addedEmailHtml({ adminName, clubName, url }) {
  const club = escapeHtml(clubName);
  const who = escapeHtml(adminName);
  return `<!doctype html>
<html><body style="margin:0;padding:24px;background:#0f172a;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
  <table role="presentation" cellpadding="0" cellspacing="0" style="max-width:520px;margin:0 auto;background:#ffffff;border-radius:16px;overflow:hidden;">
    <tr><td style="padding:28px 28px 8px;">
      <p style="margin:0 0 4px;font-size:20px;font-weight:800;color:#0f172a;">Volley<span style="color:#f59e0b;">Scores</span></p>
      <h1 style="margin:16px 0 8px;font-size:22px;line-height:1.3;color:#0f172a;">
        ${who} added you to ${club}
      </h1>
      <p style="margin:0 0 16px;font-size:15px;line-height:1.6;color:#334155;">
        ${who} found your public VolleyScores profile and added you to the
        <strong>${club}</strong> roster. You can see the club's upcoming sessions and answer
        In or Out from your account.
      </p>
      <p style="margin:0 0 24px;">
        <a href="${url}" style="display:inline-block;background:#f59e0b;color:#0f172a;font-weight:700;font-size:15px;text-decoration:none;padding:14px 24px;border-radius:12px;">
          See your sessions
        </a>
      </p>
      <p style="margin:0 0 24px;font-size:13px;line-height:1.6;color:#64748b;">
        Not you, or don't want to be on this roster? Leave it from that page.
      </p>
    </td></tr>
    <tr><td style="padding:16px 28px 24px;border-top:1px solid #e2e8f0;">
      <p style="margin:0;font-size:12px;color:#94a3b8;word-break:break-all;">${url}</p>
    </td></tr>
  </table>
</body></html>`;
}

export default {
  async fetch(request) {
    if (request.method !== 'POST') return json({ error: 'Use POST.' }, 405);

    const ip =
      request.headers.get('x-forwarded-for')?.split(',')[0].trim() ||
      request.headers.get('x-real-ip') ||
      'unknown';
    if (rateLimited(ip)) return json({ error: 'Too many in a row — give it a minute.' }, 429);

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
    const playerId = typeof body?.playerId === 'string' ? body.playerId.trim() : '';
    if (!PLAYER_ID_RE.test(playerId)) return json({ error: 'Invalid player.' }, 400);

    if (!process.env.RESEND_API_KEY) {
      return json({ error: 'email is not configured on this deployment' }, 503);
    }

    let admin;
    try {
      admin = await getAdmin();
    } catch (err) {
      console.error('[notify-added] admin init failed:', err.message);
      return json({ error: 'email is not configured on this deployment' }, 503);
    }

    let decoded;
    try {
      decoded = await admin.auth.verifyIdToken(idToken);
    } catch {
      return json({ error: 'Sign in again and retry.' }, 401);
    }

    try {
      const clubSnap = await resolveClub(admin.db, club);
      if (!clubSnap) return json({ error: 'Club not found.' }, 404);

      const callerEmail = String(decoded.email || '').toLowerCase();
      const isSuper = decoded.email_verified === true && SUPER_ADMIN_EMAILS.includes(callerEmail);
      if (!isSuper) {
        const member = await clubSnap.ref.collection('members').doc(decoded.uid).get();
        if (!member.exists || member.get('role') !== 'admin') {
          return json({ error: 'Only a club admin can do this.' }, 403);
        }
      }

      const playerRef = clubSnap.ref.collection('players').doc(playerId);
      const playerSnap = await playerRef.get();
      if (!playerSnap.exists) return json({ error: 'That player is no longer on the roster.' }, 404);
      const uid = playerSnap.get('uid');
      if (playerSnap.get('profileLinked') !== true || typeof uid !== 'string' || !uid) {
        return json({ error: 'that player was not added from a profile' }, 409);
      }
      if (playerSnap.get('addedNotifiedAt')) return json({ error: 'they were already emailed' }, 409);

      const userSnap = await admin.db.collection('users').doc(uid).get();
      const recipient = String((userSnap.exists && userSnap.get('email')) || '').trim().toLowerCase();
      if (!EMAIL_RE.test(recipient)) return json({ error: 'their account has no email address' }, 422);

      const clubName = String(clubSnap.get('name') || 'a club');
      const slug = String(clubSnap.get('slug') || clubSnap.id);
      // The admin as the person being added would know them: the display name on their
      // sign-in, never their email address.
      const adminName = String(decoded.name || '').trim() || 'A club admin';
      const url = `${APP_BASE_URL}/c/${encodeURIComponent(slug)}/me`;
      const subject = `${adminName} added you to ${clubName} on VolleyScores`;

      let res;
      try {
        res = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${process.env.RESEND_API_KEY}`,
            // One key per roster entry: a double tap, or a retry that races the
            // addedNotifiedAt stamp below, is collapsed by Resend into the first send.
            'idempotency-key': `notify-added/${clubSnap.id}/${playerId}`,
          },
          body: JSON.stringify({
            from: RESEND_FROM,
            to: [recipient],
            subject,
            html: addedEmailHtml({ adminName, clubName, url }),
            text:
              `${adminName} found your public VolleyScores profile and added you to the ` +
              `${clubName} roster.\n\nSee your sessions: ${url}\n\n` +
              `Not you, or don't want to be on this roster? Leave it from that page.`,
          }),
        });
      } catch (err) {
        console.error('[notify-added] resend network error:', err.message);
        return json({ error: 'could not reach the email service' }, 502);
      }
      if (!res.ok) {
        // Only the error's name: Resend's message text can quote the address.
        const detail = await res.json().catch(() => ({}));
        console.error(`[notify-added] resend ${res.status} ${detail?.name || ''}`);
        return json({ error: 'the email service did not accept it' }, 502);
      }

      const sent = await res.json().catch(() => ({}));
      await playerRef.update({ addedNotifiedAt: admin.FieldValue.serverTimestamp() });
      console.log(
        `[notify-added] club=${clubSnap.id} player=${playerId} to=${maskEmail(recipient)} id=${sent?.id || '?'}`
      );
      return json({ ok: true, id: sent?.id || null });
    } catch (err) {
      console.error('[notify-added] failed:', err);
      return json({ error: 'something went wrong' }, 500);
    }
  },
};
