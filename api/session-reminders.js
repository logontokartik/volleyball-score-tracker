/**
 * Vercel Function: email session reminders, each carrying the player's RSVP magic link.
 *
 * Two callers, told apart by the bearer token alone:
 *
 *   Cron   GET|POST  Authorization: Bearer ${CRON_SECRET}   (or ?secret=, like sync-sessions)
 *          -> every scheduled session in the next 7 days that `dueForReminder` says is
 *             inside its reminder window and not yet reminded.
 *   Admin  POST { club, sessionId }   Authorization: Bearer <Firebase ID token>
 *          -> that one session now, whatever the window, as long as it is scheduled and
 *             has not started. Caller must be a club admin (member doc role 'admin') or a
 *             super admin, the same two ways firestore.rules' isClubAdmin() lets them in.
 *
 * Messaging is hybrid: this endpoint does the email half. WhatsApp and SMS are one-tap
 * links on the admin's own phone (src/SessionRemindersPanel.js), so there is no Twilio
 * account and nothing here sends a text.
 *
 * ## Schedule — NOTE the Vercel plan
 *
 * vercel.json runs this hourly (`0 * * * *`) so a 24h reminder lands within the hour.
 * Vercel's Hobby plan only allows daily crons and rejects the deployment otherwise; on
 * Hobby, change it to daily (reminders then go out up to a day early/late relative to
 * `reminderHours`) or trigger it hourly from an external scheduler with the secret.
 *
 * ## Exactly once, per session
 *
 * The cron claims a session by setting `remindedAt` in a transaction that first checks it
 * is still unset — BEFORE any email goes out. Two overlapping runs (a slow run meeting the
 * next hour's, or a Vercel retry) therefore cannot both send. If every send for a claimed
 * session then fails, the claim is released so the next run tries again; a partial
 * failure keeps the claim, because re-sending would double-email everyone who did get it.
 * Within one claim, each Resend batch carries an Idempotency-Key derived from the session
 * and its `remindedAt` stamp, so the one retry after a network error cannot double-send.
 * Without RESEND_API_KEY the cron logs what it would have sent and claims nothing, so
 * configuring email later still reminds the sessions that are due.
 *
 * The admin "Email everyone now" deliberately skips the claim check: an admin re-sending
 * after the automatic reminder is a choice, not a race, and the rate limit bounds it.
 *
 * ## Recipients and links
 *
 * Every invited player (resolveInvitedIds, the same rule as the app) with an address in
 * `playerContacts` — answered or not; the copy differs (src/reminderMessages.js). A player
 * with no contact address but a linked account (`players/{id}.uid` — typically someone
 * an admin added from their public profile) is mailed at `users/{uid}.email` instead.
 * That address is read here and nowhere else: the club never sees it. Players
 * whose roster entry is gone are skipped: /api/rsvp treats their tokens as dead anyway.
 * A player with no rsvpTokens doc gets one minted here (same shape as the admin UI's
 * ensureRsvpToken), and the link is APP_BASE_URL + rsvpPath — configuration, never the
 * Host header, for the reason given in send-invite.js.
 *
 * Tokens and email addresses never reach the logs in full (maskToken / maskEmail).
 */

import { resolveInvitedIds } from '../src/sessionUtils.js';
import { dueForReminder, reminderEmail } from '../src/reminderMessages.js';
import { rsvpPath } from '../src/rsvpPaths.js';
import { SESSION_ID_RE, maskToken, parseClubRef } from '../src/rsvpValidation.js';

const FIREBASE_PROJECT_ID = process.env.FIREBASE_PROJECT_ID || 'volleyball-score-tracker';
const CRON_SECRET = process.env.CRON_SECRET || '';
// Same derivation as send-invite.js; see the comment there.
const RESEND_FROM =
  process.env.RESEND_FROM ||
  (process.env.RESEND_EMAIL_DOMAIN
    ? `VolleyScores <invites@${process.env.RESEND_EMAIL_DOMAIN.trim().replace(/^https?:\/\//, '').replace(/\/+$/, '')}>`
    : 'VolleyScores <invites@volleyscores.app>');
const APP_BASE_URL = (process.env.APP_BASE_URL || 'https://volleyscores.app').replace(/\/+$/, '');
// Mirror of firestore.rules superAdmins(), with the same fallback as discover-sources.js.
const SUPER_ADMIN_EMAILS = (() => {
  const list = String(process.env.SUPER_ADMIN_EMAILS || process.env.REACT_APP_SUPER_ADMIN_EMAILS || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  return list.length ? list : ['logontokartik@gmail.com'];
})();

const DEFAULT_TZ = 'America/New_York';
const LOOKAHEAD_MS = 7 * 24 * 60 * 60 * 1000;
// Resend's batch endpoint takes at most 100 emails and fails the whole batch if any one
// is invalid, hence the pre-check below rather than trusting whatever is on file.
const RESEND_BATCH_MAX = 100;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Admin mode only: each call can mail a whole roster on this project's Resend account.
const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const RATE_LIMIT_MAX = 5; // per IP per window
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

// Lazy, as in the other functions: unauthorized or malformed requests never load
// firebase-admin, and a missing credential is a 503 rather than a module-load crash.
async function getAdmin() {
  const { initializeApp, getApps, cert } = await import('firebase-admin/app');
  const { getFirestore, Timestamp, FieldValue } = await import('firebase-admin/firestore');
  const { getAuth } = await import('firebase-admin/auth');
  if (!getApps().length) {
    const cred = await loadServiceAccount();
    initializeApp({ credential: cert(cred), projectId: FIREBASE_PROJECT_ID || cred.project_id });
  }
  return { db: getFirestore(), auth: getAuth(), Timestamp, FieldValue };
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

/**
 * Per-club data every session of that club needs: name/slug, players (names, and the
 * roster for invite:'roster'), and existing tokens. Loaded once per club per run, since
 * a club with three sessions due in one hour would otherwise read its roster three times.
 */
async function clubContext(clubRef, cache) {
  if (cache.has(clubRef.id)) return cache.get(clubRef.id);
  const [clubSnap, playersSnap, tokensSnap] = await Promise.all([
    clubRef.get(),
    clubRef.collection('players').get(),
    clubRef.collection('rsvpTokens').get(),
  ]);
  const tokenByPlayer = new Map();
  tokensSnap.docs.forEach((d) => {
    const playerId = d.get('playerId');
    // First one wins, matching useRsvpTokens, so the email carries the same link the
    // admin's share buttons do.
    if (typeof playerId === 'string' && playerId && !tokenByPlayer.has(playerId)) {
      tokenByPlayer.set(playerId, d.id);
    }
  });
  const ctx = {
    clubRef,
    name: String(clubSnap.get('name') || ''),
    slug: String(clubSnap.get('slug') || clubRef.id),
    nameById: new Map(playersSnap.docs.map((d) => [d.id, String(d.get('name') || '')])),
    uidById: new Map(
      playersSnap.docs
        .filter((d) => typeof d.get('uid') === 'string' && d.get('uid'))
        .map((d) => [d.id, d.get('uid')])
    ),
    tokenByPlayer,
  };
  cache.set(clubRef.id, ctx);
  return ctx;
}

async function ensureToken(ctx, playerId, FieldValue) {
  const existing = ctx.tokenByPlayer.get(playerId);
  if (existing) return existing;
  const { randomBytes } = await import('node:crypto');
  // Same 24 random bytes as hex as newConsentToken() in src/waiver.js.
  const token = randomBytes(24).toString('hex');
  await ctx.clubRef
    .collection('rsvpTokens')
    .doc(token)
    .create({ playerId, createdAt: FieldValue.serverTimestamp() });
  ctx.tokenByPlayer.set(playerId, token);
  return token;
}

/**
 * Build one email per invited player with a valid address. Mints missing tokens as a
 * side effect, so call it only once the session is claimed (or, without email
 * configured, with `dryRun` to count without minting).
 */
async function buildEmails({ db, ctx, sessionSnap, session, FieldValue, dryRun }) {
  const invited = resolveInvitedIds(session, [...ctx.nameById.keys()]).filter((id) => ctx.nameById.has(id));
  if (!invited.length) return { emails: [], invited: 0, noEmail: 0 };

  const contactRefs = invited.map((id) => ctx.clubRef.collection('playerContacts').doc(id));
  const [contactSnaps, rsvpSnap] = await Promise.all([
    db.getAll(...contactRefs),
    sessionSnap.ref.collection('rsvps').get(),
  ]);
  // Every session stores the zone it was generated (or created) in, so the email names
  // the same wall-clock time the schedule shows.
  const timeZone = session.timezone || DEFAULT_TZ;
  const statusById = new Map(rsvpSnap.docs.map((d) => [d.id, d.get('status')]));

  // The club's own address wins when it has one: the admin chose it for this player. The
  // account address is only the fallback, read in one batch for everyone who needs it.
  const addressById = new Map();
  const needAccount = [];
  for (const snap of contactSnaps) {
    const email = String((snap.exists && snap.get('email')) || '').trim().toLowerCase();
    if (EMAIL_RE.test(email)) addressById.set(snap.id, email);
    else if (ctx.uidById.has(snap.id)) needAccount.push(snap.id);
  }
  if (needAccount.length) {
    const userSnaps = await db.getAll(...needAccount.map((id) => db.collection('users').doc(ctx.uidById.get(id))));
    userSnaps.forEach((u, i) => {
      const email = String((u.exists && u.get('email')) || '').trim().toLowerCase();
      if (EMAIL_RE.test(email)) addressById.set(needAccount[i], email);
    });
  }

  const emails = [];
  let noEmail = 0;
  for (const playerId of invited) {
    const email = addressById.get(playerId);
    if (!email) {
      noEmail += 1;
      continue;
    }
    if (dryRun) {
      emails.push({ to: email });
      continue;
    }
    const token = await ensureToken(ctx, playerId, FieldValue);
    const link = `${APP_BASE_URL}${rsvpPath(ctx.slug, token)}`;
    const { subject, html, text } = reminderEmail({
      clubName: ctx.name,
      playerName: ctx.nameById.get(playerId),
      session,
      link,
      timeZone,
      alreadyAnswered: statusById.get(playerId) || null,
    });
    emails.push({ to: email, token, message: { from: RESEND_FROM, to: [email], subject, html, text } });
  }
  return { emails, invited: invited.length, noEmail };
}

/**
 * Idempotency-key prefix for this send: the session plus the `remindedAt` value this run
 * just stamped. Read back rather than computed because the stamp is a server timestamp.
 * One claim = one key, so a retried request inside this run is collapsed by Resend,
 * while a later claim (the cron after a release, or an admin's deliberate re-send) gets a
 * fresh key and really sends.
 */
async function claimKey(sessionSnap) {
  const fresh = await sessionSnap.ref.get();
  const stamp = fresh.get('remindedAt');
  const clubId = sessionSnap.ref.parent.parent.id;
  return `session-reminder/${clubId}/${sessionSnap.id}/${stamp?.toMillis?.() ?? 'unstamped'}`;
}

/**
 * Send via Resend's batch endpoint; returns how many were accepted.
 *
 * A network error leaves it unknown whether Resend received the chunk, so the chunk is
 * retried once with the same `Idempotency-Key` (`${keyBase}/${chunkIndex}`): if the first
 * attempt did land, Resend replays its response instead of emailing everyone twice. Keys
 * live 24h on Resend's side, far longer than this loop.
 */
async function sendEmails(emails, logTag, keyBase) {
  let sent = 0;
  for (let i = 0; i < emails.length; i += RESEND_BATCH_MAX) {
    const chunk = emails.slice(i, i + RESEND_BATCH_MAX);
    const body = JSON.stringify(chunk.map((e) => e.message));
    const headers = {
      'content-type': 'application/json',
      authorization: `Bearer ${process.env.RESEND_API_KEY}`,
      'idempotency-key': `${keyBase}/${i / RESEND_BATCH_MAX}`,
    };
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        const res = await fetch('https://api.resend.com/emails/batch', { method: 'POST', headers, body });
        if (!res.ok) {
          // Only the error's name: Resend's message text can quote the offending address.
          const detail = await res.json().catch(() => ({}));
          console.error(`[session-reminders] ${logTag} resend ${res.status} ${detail?.name || ''}`);
        } else {
          sent += chunk.length;
        }
        break;
      } catch (err) {
        console.error(`[session-reminders] ${logTag} resend network error (attempt ${attempt}):`, err.message);
      }
    }
  }
  return sent;
}

/**
 * Remind one session. `claim` (cron) makes the remindedAt write conditional on it still
 * being unset; without it (admin) remindedAt is simply stamped.
 */
async function remindSession({ db, FieldValue, sessionSnap, ctxCache, claim }) {
  const clubRef = sessionSnap.ref.parent.parent;
  const ctx = await clubContext(clubRef, ctxCache);
  const tag = `club=${clubRef.id} session=${sessionSnap.id}`;
  const session = sessionSnap.data();

  if (!process.env.RESEND_API_KEY) {
    const { emails, invited, noEmail } = await buildEmails({
      db, ctx, sessionSnap, session, FieldValue, dryRun: true,
    });
    console.log(`[session-reminders] ${tag} RESEND_API_KEY unset; would email ${emails.length}/${invited} (no email: ${noEmail})`);
    return { sessionId: sessionSnap.id, clubId: clubRef.id, skipped: 'email-not-configured', invited, wouldSend: emails.length };
  }

  if (claim) {
    const claimed = await db.runTransaction(async (t) => {
      const fresh = await t.get(sessionSnap.ref);
      const data = fresh.exists ? fresh.data() : null;
      if (!data || data.status !== 'scheduled' || data.remindedAt) return false;
      t.update(sessionSnap.ref, { remindedAt: FieldValue.serverTimestamp() });
      return true;
    });
    if (!claimed) return { sessionId: sessionSnap.id, clubId: clubRef.id, skipped: 'already-claimed' };
  } else {
    await sessionSnap.ref.update({ remindedAt: FieldValue.serverTimestamp() });
  }

  // If nothing goes out, put remindedAt back so the next run (or the admin) can retry. An
  // admin re-send restores the earlier automatic stamp rather than clearing it, or the
  // cron would re-send a reminder that did go out.
  const release = () => sessionSnap.ref.update({ remindedAt: claim ? null : session.remindedAt ?? null });
  let built;
  let sent;
  try {
    built = await buildEmails({ db, ctx, sessionSnap, session, FieldValue, dryRun: false });
    sent = built.emails.length ? await sendEmails(built.emails, tag, await claimKey(sessionSnap)) : 0;
  } catch (err) {
    await release().catch(() => {});
    throw err;
  }
  const { emails, invited, noEmail } = built;
  if (emails.length && sent === 0) await release();
  console.log(
    `[session-reminders] ${tag} invited=${invited} emailed=${sent}/${emails.length} noEmail=${noEmail} ` +
      `to=[${emails.map((e) => `${maskEmail(e.to)}:${maskToken(e.token)}`).join(',')}]`
  );
  return { sessionId: sessionSnap.id, clubId: clubRef.id, invited, emailed: sent, attempted: emails.length, noEmail };
}

async function runCron(admin) {
  const { db, Timestamp, FieldValue } = admin;
  const now = new Date();
  // Collection-group query: needs the (status ASC, startsAt ASC) COLLECTION_GROUP index
  // in firestore.indexes.json. The 7-day upper bound only bounds the scan; the real
  // window is per session (reminderHours) and is decided by dueForReminder.
  const snap = await db
    .collectionGroup('sessions')
    .where('status', '==', 'scheduled')
    .where('startsAt', '>=', Timestamp.fromDate(now))
    .where('startsAt', '<=', Timestamp.fromDate(new Date(now.getTime() + LOOKAHEAD_MS)))
    .get();

  const due = snap.docs.filter((d) => d.ref.parent.parent && dueForReminder(d.data(), now));
  const ctxCache = new Map();
  const results = [];
  const errors = [];
  // Sequential on purpose: Resend allows ~10 requests/second per team, and an hourly
  // cron has no reason to race it.
  for (const sessionSnap of due) {
    try {
      results.push(await remindSession({ db, FieldValue, sessionSnap, ctxCache, claim: true }));
    } catch (err) {
      console.error(`[session-reminders] ${sessionSnap.ref.path}:`, err);
      errors.push({ sessionId: sessionSnap.id, error: String(err.message || err) });
    }
  }
  const emailed = results.reduce((n, r) => n + (r.emailed || 0), 0);
  console.log(
    `[session-reminders] cron scanned=${snap.size} due=${due.length} emailed=${emailed} errors=${errors.length}`
  );
  return json(
    { ok: errors.length === 0, scanned: snap.size, due: due.length, emailed, results, errors },
    errors.length ? 500 : 200
  );
}

async function runAdmin(request, idToken) {
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: 'Malformed request body.' }, 400);
  }
  const club = parseClubRef(body?.club);
  if (!club) return json({ error: 'Invalid club.' }, 400);
  const sessionId = typeof body?.sessionId === 'string' ? body.sessionId.trim() : '';
  if (!SESSION_ID_RE.test(sessionId)) return json({ error: 'Invalid session.' }, 400);

  if (!process.env.RESEND_API_KEY) {
    return json({ error: 'Reminder email is not configured on this deployment.' }, 503);
  }

  let admin;
  try {
    admin = await getAdmin();
  } catch (err) {
    console.error('[session-reminders] admin init failed:', err.message);
    return json({ error: 'Reminders are not configured on this deployment.' }, 503);
  }

  let decoded;
  try {
    decoded = await admin.auth.verifyIdToken(idToken);
  } catch {
    return json({ error: 'Sign in again and retry.' }, 401);
  }

  const clubSnap = await resolveClub(admin.db, club);
  if (!clubSnap) return json({ error: 'Club not found.' }, 404);

  const email = String(decoded.email || '').toLowerCase();
  const isSuper = decoded.email_verified === true && SUPER_ADMIN_EMAILS.includes(email);
  if (!isSuper) {
    const member = await clubSnap.ref.collection('members').doc(decoded.uid).get();
    if (!member.exists || member.get('role') !== 'admin') {
      return json({ error: 'Only a club admin can send reminders.' }, 403);
    }
  }

  const sessionSnap = await clubSnap.ref.collection('sessions').doc(sessionId).get();
  if (!sessionSnap.exists) return json({ error: 'That session no longer exists.' }, 404);
  const session = sessionSnap.data();
  if (session.status !== 'scheduled') return json({ error: 'That session is cancelled.' }, 409);
  const startsAt = session.startsAt?.toDate?.();
  if (!startsAt || startsAt.getTime() <= Date.now()) {
    return json({ error: 'That session has already started.' }, 409);
  }

  const result = await remindSession({
    db: admin.db,
    FieldValue: admin.FieldValue,
    sessionSnap,
    ctxCache: new Map(),
    claim: false,
  });
  if (result.attempted && !result.emailed) {
    return json({ error: 'The email service did not accept the reminders. Try again shortly.' }, 502);
  }
  return json({ ok: true, invited: result.invited, emailed: result.emailed, noEmail: result.noEmail });
}

export default {
  async fetch(request) {
    if (request.method !== 'GET' && request.method !== 'POST') {
      return json({ error: 'Use GET or POST.' }, 405);
    }

    const bearer = /^Bearer\s+(\S+)$/i.exec(request.headers.get('authorization') || '')?.[1] || '';
    const querySecret = new URL(request.url).searchParams.get('secret') || '';
    const isCron = !!CRON_SECRET && (bearer === CRON_SECRET || querySecret === CRON_SECRET);

    if (isCron) {
      let admin;
      try {
        admin = await getAdmin();
      } catch (err) {
        return json(
          { error: err.message, hint: 'Set FIREBASE_SERVICE_ACCOUNT_JSON and CRON_SECRET in Vercel env.' },
          503
        );
      }
      try {
        return await runCron(admin);
      } catch (err) {
        console.error('[session-reminders] cron failed:', err);
        return json({ error: String(err.message || err) }, 500);
      }
    }

    // Anything else must be an admin with an ID token, by POST. A GET here is a cron
    // call with a wrong or missing secret, so it is a 401, not a 405.
    if (!bearer || request.method !== 'POST') return json({ error: 'Unauthorized' }, 401);

    const ip =
      request.headers.get('x-forwarded-for')?.split(',')[0].trim() ||
      request.headers.get('x-real-ip') ||
      'unknown';
    if (rateLimited(ip)) return json({ error: 'Too many reminder sends — give it a minute.' }, 429);

    try {
      return await runAdmin(request, bearer);
    } catch (err) {
      console.error('[session-reminders] admin send failed:', err);
      return json({ error: 'Something went wrong. Try again shortly.' }, 500);
    }
  },
};
