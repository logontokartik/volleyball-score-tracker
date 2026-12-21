/**
 * Vercel Cron (daily) / manual: keep every series' sessions materialised.
 *
 * Saving a series in the admin UI already writes its sessions immediately; this exists to
 * roll the window forward. A series only ever has ~8 weeks of sessions on file, so without
 * a daily pass the schedule would quietly run dry two months after the last edit.
 *
 * Auth: Authorization: Bearer ${CRON_SECRET} (Vercel cron sends this) or ?secret=.
 * Writes: Firebase Admin via FIREBASE_SERVICE_ACCOUNT_JSON, same as ingest-events.
 *
 * All decisions about what to create/update/delete live in src/sessionUtils.js, shared
 * with the client save path, so the cron and the admin UI can never disagree about what a
 * series means. That module has no imports, which is what makes the cross-tree import
 * safe: Vercel's Node builder traces and bundles `../src/sessionUtils.js` like any other
 * relative import, and locally Node detects it as ESM by its syntax.
 *
 * Deleted sessions go through `recursiveDelete`, not a batch delete, so their `rsvps`
 * subcollection goes with them: session ids are deterministic, and answers left behind
 * would reappear if the same date were ever recreated.
 */

import { planSeriesSync } from '../src/sessionUtils.js';

const FIREBASE_PROJECT_ID = process.env.FIREBASE_PROJECT_ID || 'volleyball-score-tracker';
const CRON_SECRET = process.env.CRON_SECRET || '';
// Firestore caps a batch at 500 writes; stay clear of it.
const MAX_BATCH_OPS = 450;

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function authorized(request) {
  if (!CRON_SECRET) return false;
  if ((request.headers.get('authorization') || '') === `Bearer ${CRON_SECRET}`) return true;
  return new URL(request.url).searchParams.get('secret') === CRON_SECRET;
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

// firebase-admin is loaded lazily so an unauthorized hit costs nothing and a missing
// credential surfaces as a 503 with a hint rather than a module-load crash.
async function getAdmin() {
  const { initializeApp, getApps, cert } = await import('firebase-admin/app');
  const { getFirestore, Timestamp, FieldValue } = await import('firebase-admin/firestore');
  if (!getApps().length) {
    const cred = await loadServiceAccount();
    initializeApp({ credential: cert(cred), projectId: FIREBASE_PROJECT_ID || cred.project_id });
  }
  return { db: getFirestore(), Timestamp, FieldValue };
}

// The pure layer speaks Date; Firestore wants its own Timestamp. Only top-level fields
// carry dates (startsAt), so a shallow pass is enough.
function toFirestore(data, Timestamp) {
  const out = {};
  for (const [key, value] of Object.entries(data)) {
    out[key] = value instanceof Date ? Timestamp.fromDate(value) : value;
  }
  return out;
}

export default {
  async fetch(request) {
    if (request.method !== 'GET' && request.method !== 'POST') {
      return json({ error: 'Method not allowed' }, 405);
    }
    if (!authorized(request)) return json({ error: 'Unauthorized' }, 401);

    let db;
    let Timestamp;
    let FieldValue;
    try {
      ({ db, Timestamp, FieldValue } = await getAdmin());
    } catch (err) {
      return json(
        { error: err.message, hint: 'Set FIREBASE_SERVICE_ACCOUNT_JSON and CRON_SECRET in Vercel env.' },
        503
      );
    }

    const now = new Date();
    // Every series, paused ones included. Pausing in the admin UI already runs the plan
    // that takes future sessions down, but a save racing the pause (or this cron) can
    // recreate some; visiting paused series here makes the next run clean them up. Their
    // plan is delete-only, so the cost is one sessions query per paused series. No
    // filter, so no index: a bare collection-group read needs none.
    const seriesSnap = await db.collectionGroup('series').get();

    // Queue every write first, then commit in chunks. Sessions of different series and
    // clubs can share a batch; batches are only about the 500-write cap, not atomicity
    // across series (a half-applied run is fixed by the next one, since the plan is
    // idempotent).
    const ops = [];
    const deletes = [];
    const perClub = {};
    const errors = [];

    for (const seriesDoc of seriesSnap.docs) {
      const clubRef = seriesDoc.ref.parent.parent;
      if (!clubRef) continue;
      const clubId = clubRef.id;
      const sessionsCol = clubRef.collection('sessions');
      try {
        const existingSnap = await sessionsCol.where('seriesId', '==', seriesDoc.id).get();
        const existingSessions = existingSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
        const plan = planSeriesSync({
          series: seriesDoc.data(),
          seriesId: seriesDoc.id,
          existingSessions,
          now,
        });
        for (const { id, data } of plan.create) {
          ops.push((batch) =>
            batch.set(sessionsCol.doc(id), {
              ...toFirestore(data, Timestamp),
              createdAt: FieldValue.serverTimestamp(),
            })
          );
        }
        for (const { id, data } of plan.update) {
          ops.push((batch) => batch.update(sessionsCol.doc(id), toFirestore(data, Timestamp)));
        }
        for (const id of plan.delete) deletes.push(sessionsCol.doc(id));
        const tally = (perClub[clubId] ||= { series: 0, created: 0, updated: 0, deleted: 0 });
        tally.series += 1;
        tally.created += plan.create.length;
        tally.updated += plan.update.length;
        tally.deleted += plan.delete.length;
      } catch (err) {
        console.error(`[sync-sessions] ${clubId}/series/${seriesDoc.id}:`, err);
        errors.push({ clubId, seriesId: seriesDoc.id, error: String(err.message || err) });
      }
    }

    let committed = 0;
    for (let i = 0; i < ops.length; i += MAX_BATCH_OPS) {
      const batch = db.batch();
      for (const op of ops.slice(i, i + MAX_BATCH_OPS)) op(batch);
      try {
        await batch.commit();
        committed += Math.min(MAX_BATCH_OPS, ops.length - i);
      } catch (err) {
        console.error('[sync-sessions] batch commit failed:', err);
        errors.push({ error: `batch ${i / MAX_BATCH_OPS}: ${err.message || err}` });
      }
    }

    // Deletes run one session at a time via recursiveDelete (BulkWriter under the hood),
    // which also removes the session's rsvps. They are few — a series only loses dates
    // when its rule changes — so sequential is fine and keeps failures attributable.
    for (const ref of deletes) {
      try {
        await db.recursiveDelete(ref);
        committed += 1;
      } catch (err) {
        console.error(`[sync-sessions] delete ${ref.path} failed:`, err);
        errors.push({ error: `delete ${ref.path}: ${err.message || err}` });
      }
    }

    const totals = Object.values(perClub).reduce(
      (acc, t) => ({
        series: acc.series + t.series,
        created: acc.created + t.created,
        updated: acc.updated + t.updated,
        deleted: acc.deleted + t.deleted,
      }),
      { series: 0, created: 0, updated: 0, deleted: 0 }
    );
    console.log(
      `[sync-sessions] clubs=${Object.keys(perClub).length} series=${totals.series} ` +
        `created=${totals.created} updated=${totals.updated} deleted=${totals.deleted} ` +
        `committed=${committed}/${ops.length + deletes.length} errors=${errors.length}`
    );

    return json({ ok: errors.length === 0, ...totals, committed, clubs: perClub, errors }, errors.length ? 500 : 200);
  },
};
