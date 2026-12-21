// src/SessionDetailPage.js
//
// /c/:slug/s/:sessionId — one session: who is coming, the signed-in player's own answer,
// and the admin/scorer controls for that one date.
//
// Everything on this page is public to read (sessions and RSVPs are world-readable, see
// firestore.rules), so the controls below are shown or hidden for usability only. The
// rules are the gate: a linked player may write only their own rsvp, a scorer only the
// teams and score, and everything else is admin.
import React, { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  Timestamp,
  deleteDoc,
  getDoc,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import { useAuth } from './AuthContext';
import { useClub } from './ClubContext';
import { rsvpDoc, seriesDoc, sessionDoc } from './clubPaths';
import {
  dateStrInZone,
  resolveInvitedIds,
  rsvpCounts,
  toDate,
  zonedWallTimeToDate,
} from './sessionUtils';
import { useClubPlayerList, useSession, useSessionRsvps } from './useClubSessions';
import SessionRemindersPanel from './SessionRemindersPanel';
import {
  RsvpCountsRow,
  TypeChip,
  formatSessionDay,
  formatSessionTime,
  sessionTitle,
  sessionWinner,
  typeMeta,
} from './SessionCard';
import {
  cardQuiet,
  inputClass,
  labelClass,
  pageInnerNarrow,
  pageShell,
  primaryButtonClass,
  secondaryButtonClass,
  sectionLabel,
} from './communityUi';

// One-off sessions carry no zone of their own, and neither does a series session once its
// series is deleted. Every club so far is in New England, and the series editor defaults
// to the same zone, so an edit made here agrees with how the session was created.
export const DEFAULT_SESSION_TZ = 'America/New_York';

/** 'HH:MM' (24h) of instant `date` on a wall clock in `timeZone`, for a time input. */
export function timeStrInZone(date, timeZone) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(date);
  const get = (type) => parts.find((p) => p.type === type)?.value || '00';
  const hour = get('hour') === '24' ? '00' : get('hour');
  return `${hour}:${get('minute')}`;
}

function errorText(err) {
  return err?.code === 'permission-denied'
    ? 'Firestore refused that change — your account may not have permission for it.'
    : err?.message || 'Something went wrong.';
}

const smallBtn =
  'min-h-[44px] min-w-[44px] px-3 rounded-lg border text-xs font-bold transition-colors disabled:opacity-50';

function StatusButtons({ status, onSet, busy, allowClear = false }) {
  return (
    <div className="flex shrink-0 gap-1.5">
      <button
        type="button"
        disabled={busy}
        onClick={() => onSet('in')}
        aria-pressed={status === 'in'}
        className={`${smallBtn} ${
          status === 'in'
            ? 'border-emerald-400 bg-emerald-500 text-slate-950'
            : 'border-slate-600 bg-slate-800 text-emerald-300 hover:bg-slate-700'
        }`}
      >
        In
      </button>
      <button
        type="button"
        disabled={busy}
        onClick={() => onSet('out')}
        aria-pressed={status === 'out'}
        className={`${smallBtn} ${
          status === 'out'
            ? 'border-red-400 bg-red-500 text-slate-950'
            : 'border-slate-600 bg-slate-800 text-red-300 hover:bg-slate-700'
        }`}
      >
        Out
      </button>
      {allowClear && status && (
        <button
          type="button"
          disabled={busy}
          onClick={() => onSet(null)}
          className={`${smallBtn} border-slate-600 bg-slate-800 text-slate-300 hover:bg-slate-700`}
          title="Clear this answer"
        >
          Clear
        </button>
      )}
    </div>
  );
}

function NameList({ title, colour, ids, nameOf, statusOf, admin, onAdminSet, busyId }) {
  return (
    <section className={cardQuiet}>
      <h2 className={`text-sm font-bold uppercase tracking-wider ${colour}`}>
        {title} <span className="text-slate-500">({ids.length})</span>
      </h2>
      {ids.length === 0 ? (
        <p className="mt-2 text-sm text-slate-500">Nobody.</p>
      ) : (
        <ul className="mt-2 divide-y divide-slate-800">
          {ids.map((id) => (
            <li key={id} className="flex items-center justify-between gap-3 py-1.5 min-h-[44px]">
              <span className="text-slate-200 truncate">{nameOf(id)}</span>
              {admin && (
                <StatusButtons
                  status={statusOf(id)}
                  busy={busyId === id}
                  allowClear
                  onSet={(status) => onAdminSet(id, status)}
                />
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function EditDatePanel({ clubId, session, onDone }) {
  const [timeZone, setTimeZone] = useState(DEFAULT_SESSION_TZ);
  const start = toDate(session.startsAt) || new Date();
  const [form, setForm] = useState(() => ({
    title: session.title || '',
    date: dateStrInZone(start, DEFAULT_SESSION_TZ),
    time: timeStrInZone(start, DEFAULT_SESSION_TZ),
    durationMin: String(session.durationMin || ''),
    location: session.location || '',
  }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  // A series session is edited in its series' zone, so "7:15 PM" means the same thing it
  // meant when the series generated it. Re-derive the date/time fields once it is known.
  useEffect(() => {
    if (!session.seriesId) return undefined;
    let cancelled = false;
    getDoc(seriesDoc(clubId, session.seriesId))
      .then((snap) => {
        const tz = snap.exists() ? snap.data()?.timezone : '';
        if (cancelled || !tz || tz === DEFAULT_SESSION_TZ) return;
        setTimeZone(tz);
        setForm((f) => ({ ...f, date: dateStrInZone(start, tz), time: timeStrInZone(start, tz) }));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
    // Only on open: `start` is derived from the session and would re-run this on every
    // snapshot, overwriting what the admin is typing.
  }, [clubId, session.seriesId]);

  const save = async () => {
    const startsAt = zonedWallTimeToDate(form.date, form.time, timeZone);
    if (!startsAt) {
      setError('Pick a date and a time.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await updateDoc(sessionDoc(clubId, session.id), {
        title: form.title.trim() || typeMeta(session.type).label,
        startsAt: Timestamp.fromDate(startsAt),
        durationMin: Number(form.durationMin) || 0,
        location: form.location.trim(),
        // A one-off has no rule slot to protect, so its occurrence date simply follows the
        // edit. A series session keeps the date of the slot it replaced: that is what its
        // deterministic id encodes, and `edited` already keeps the sync away from it.
        ...(session.seriesId ? {} : { occurrenceDate: form.date }),
        // The whole point of "edit this date": the series sync must now leave it alone,
        // or the next run would put the old time back.
        edited: true,
      });
      onDone();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const field = (key) => ({
    value: form[key],
    onChange: (e) => setForm((f) => ({ ...f, [key]: e.target.value })),
  });

  return (
    <div className="space-y-3 rounded-xl border border-slate-700 bg-slate-950/60 p-3">
      <p className="text-xs text-slate-400">
        Changes apply to this date only. The series will stop updating it from now on.
      </p>
      <div>
        <label className={labelClass} htmlFor="edit-title">Title</label>
        <input id="edit-title" className={inputClass} {...field('title')} />
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className={labelClass} htmlFor="edit-date">Date</label>
          <input id="edit-date" type="date" className={inputClass} {...field('date')} />
        </div>
        <div>
          <label className={labelClass} htmlFor="edit-time">Time ({timeZone.split('/').pop().replace('_', ' ')})</label>
          <input id="edit-time" type="time" className={inputClass} {...field('time')} />
        </div>
        <div>
          <label className={labelClass} htmlFor="edit-duration">Minutes</label>
          <input id="edit-duration" type="number" min={0} className={inputClass} {...field('durationMin')} />
        </div>
        <div>
          <label className={labelClass} htmlFor="edit-location">Location</label>
          <input id="edit-location" className={inputClass} {...field('location')} />
        </div>
      </div>
      {error && <p className="text-sm text-red-300">{error}</p>}
      <div className="flex gap-2">
        <button type="button" onClick={save} disabled={busy} className={primaryButtonClass}>
          {busy ? 'Saving…' : 'Save this date'}
        </button>
        <button type="button" onClick={onDone} disabled={busy} className={secondaryButtonClass}>
          Cancel
        </button>
      </div>
    </div>
  );
}

function CancelPanel({ clubId, session }) {
  const cancelled = session.status === 'cancelled';
  const [reason, setReason] = useState(session.cancelReason || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const toggle = async () => {
    setBusy(true);
    setError('');
    try {
      // Cancelling does not set `edited`: status is not a field the series sync manages,
      // so a cancelled date stays cancelled through syncs while still following the
      // series if its time changes — and drops off with it if the rule no longer has it.
      await updateDoc(
        sessionDoc(clubId, session.id),
        cancelled
          ? { status: 'scheduled', cancelReason: '' }
          : { status: 'cancelled', cancelReason: reason.trim() }
      );
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2">
      {!cancelled && (
        <div>
          <label className={labelClass} htmlFor="cancel-reason">Reason (optional)</label>
          <input
            id="cancel-reason"
            className={inputClass}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g. Gym closed for the holiday"
          />
        </div>
      )}
      {error && <p className="text-sm text-red-300">{error}</p>}
      <button
        type="button"
        onClick={toggle}
        disabled={busy}
        className={
          cancelled
            ? secondaryButtonClass
            : 'inline-flex items-center justify-center min-h-[44px] px-4 rounded-xl border border-red-500/60 bg-red-500/10 text-red-200 font-semibold hover:bg-red-500/20 disabled:opacity-50'
        }
      >
        {busy ? 'Saving…' : cancelled ? `Reinstate this ${typeMeta(session.type).label.toLowerCase()}` : `Cancel this ${typeMeta(session.type).label.toLowerCase()}`}
      </button>
    </div>
  );
}

/**
 * Light / Dark assignment and the final score. Admins and scorers both get this — the
 * rules let a scorer change exactly these three fields (sessionScorerFieldsOnly).
 *
 * Candidates are everyone who said In plus anyone already on a team, so a player who
 * switched to Out after being picked does not silently vanish from a side.
 */
function TeamsAndScorePanel({ clubId, session, inIds, nameOf }) {
  const [light, setLight] = useState(() => session.lightPlayerIds || []);
  const [dark, setDark] = useState(() => session.darkPlayerIds || []);
  const [score, setScore] = useState(() => ({
    light: session.score?.light ?? '',
    dark: session.score?.dark ?? '',
  }));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  const candidates = useMemo(() => {
    const ids = [...new Set([...inIds, ...light, ...dark])];
    return ids.sort((a, b) => nameOf(a).localeCompare(nameOf(b)));
  }, [inIds, light, dark, nameOf]);

  const assign = (id, side) => {
    setLight((l) => (side === 'light' ? [...new Set([...l, id])] : l.filter((x) => x !== id)));
    setDark((d) => (side === 'dark' ? [...new Set([...d, id])] : d.filter((x) => x !== id)));
  };

  const save = async () => {
    const blank = score.light === '' && score.dark === '';
    const l = Number(score.light);
    const d = Number(score.dark);
    if (!blank && (!Number.isInteger(l) || !Number.isInteger(d) || l < 0 || d < 0)) {
      setMessage('Scores are whole numbers — or leave both blank for no score yet.');
      return;
    }
    setBusy(true);
    setMessage('');
    try {
      await updateDoc(sessionDoc(clubId, session.id), {
        lightPlayerIds: light,
        darkPlayerIds: dark,
        score: blank ? null : { light: l, dark: d },
      });
      setMessage('Saved.');
    } catch (err) {
      setMessage(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const sideBtn = (id, side, label, activeCls) => {
    const on = side === 'light' ? light.includes(id) : side === 'dark' ? dark.includes(id) : !light.includes(id) && !dark.includes(id);
    return (
      <button
        type="button"
        onClick={() => assign(id, side)}
        aria-pressed={on}
        className={`${smallBtn} ${on ? activeCls : 'border-slate-600 bg-slate-800 text-slate-300 hover:bg-slate-700'}`}
      >
        {label}
      </button>
    );
  };

  return (
    <section className={`${cardQuiet} space-y-3`}>
      <h2 className={sectionLabel}>Teams &amp; score</h2>
      {candidates.length === 0 ? (
        <p className="text-sm text-slate-400">Players appear here once they are In.</p>
      ) : (
        <ul className="divide-y divide-slate-800">
          {candidates.map((id) => (
            <li key={id} className="flex items-center justify-between gap-3 py-1.5">
              <span className="text-slate-200 truncate">{nameOf(id)}</span>
              <div className="flex shrink-0 gap-1.5">
                {sideBtn(id, 'light', 'Light', 'border-slate-100 bg-slate-100 text-slate-900')}
                {sideBtn(id, 'dark', 'Dark', 'border-slate-400 bg-slate-950 text-white')}
                {sideBtn(id, null, '—', 'border-slate-500 bg-slate-700 text-white')}
              </div>
            </li>
          ))}
        </ul>
      )}
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className={labelClass} htmlFor="score-light">Light Team</label>
          <input
            id="score-light"
            type="number"
            min={0}
            inputMode="numeric"
            className={inputClass}
            value={score.light}
            onChange={(e) => setScore((s) => ({ ...s, light: e.target.value }))}
          />
        </div>
        <div>
          <label className={labelClass} htmlFor="score-dark">Dark Team</label>
          <input
            id="score-dark"
            type="number"
            min={0}
            inputMode="numeric"
            className={inputClass}
            value={score.dark}
            onChange={(e) => setScore((s) => ({ ...s, dark: e.target.value }))}
          />
        </div>
      </div>
      {message && <p className="text-sm text-slate-300">{message}</p>}
      <button type="button" onClick={save} disabled={busy} className={primaryButtonClass}>
        {busy ? 'Saving…' : 'Save teams & score'}
      </button>
    </section>
  );
}

export default function SessionDetailPage() {
  const { sessionId } = useParams();
  const { clubId, slug, club, isClubAdmin, canScore } = useClub();
  const { user } = useAuth();
  const { session, loading, notFound } = useSession(clubId, sessionId);
  const rsvps = useSessionRsvps(clubId, sessionId);
  const { players } = useClubPlayerList(clubId);
  const [busyId, setBusyId] = useState('');
  const [error, setError] = useState('');
  const [editing, setEditing] = useState(false);

  const playerById = useMemo(() => new Map(players.map((p) => [p.id, p])), [players]);
  const playerIds = useMemo(() => players.map((p) => p.id), [players]);
  const nameOf = useMemo(() => (id) => playerById.get(id)?.name || 'Former player', [playerById]);
  const statusById = useMemo(() => new Map(rsvps.map((r) => [r.playerId || r.id, r.status])), [rsvps]);
  const me = user ? players.find((p) => p.uid === user.uid) : null;

  if (loading) {
    return (
      <div className={pageShell}>
        <p className={`${pageInnerNarrow} text-center text-slate-400`}>Loading session…</p>
      </div>
    );
  }
  if (notFound || !session) {
    return (
      <div className={pageShell}>
        <div className={`${pageInnerNarrow} text-center space-y-3`}>
          <h1 className="text-2xl font-black text-white">Session not found</h1>
          <Link to={`/c/${slug}/schedule`} className="text-amber-300 font-semibold">
            Back to schedule
          </Link>
        </div>
      </div>
    );
  }

  const invitedIds = resolveInvitedIds(session, playerIds);
  const counts = rsvpCounts({ invitedIds, rsvps });
  const byName = (ids) => [...ids].sort((a, b) => nameOf(a).localeCompare(nameOf(b)));
  const start = toDate(session.startsAt);
  const cancelled = session.status === 'cancelled';
  const label = typeMeta(session.type).label.toLowerCase();
  // A linked player answers if they are invited, or if they already have an answer (an
  // admin may have marked them for a session they were not invited to).
  const canSelfRsvp = !!me && (invitedIds.includes(me.id) || statusById.has(me.id)) && !cancelled;
  const winner = sessionWinner(session);

  const writeRsvp = async (playerId, status, via) => {
    setBusyId(playerId);
    setError('');
    try {
      const ref = rsvpDoc(clubId, sessionId, playerId);
      if (status === null) {
        await deleteDoc(ref);
      } else {
        // The rules pin a self-answer to exactly these keys with via 'app' and the
        // caller's own uid; an admin's answer is stamped 'admin' so the two are
        // distinguishable later.
        await setDoc(ref, {
          playerId,
          status,
          via,
          ...(via === 'app' ? { uid: user.uid } : {}),
          respondedAt: serverTimestamp(),
        });
      }
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusyId('');
    }
  };

  const listProps = {
    nameOf,
    statusOf: (id) => statusById.get(id) || null,
    admin: isClubAdmin,
    onAdminSet: (id, status) => writeRsvp(id, status, 'admin'),
    busyId,
  };

  return (
    <div className={pageShell}>
      <div className={`${pageInnerNarrow} space-y-4`}>
        <Link
          to={`/c/${slug}/schedule`}
          className="-ml-1 inline-flex min-h-[44px] items-center gap-1 px-1 text-sm font-medium text-slate-300 hover:text-white"
        >
          <span aria-hidden="true">‹</span> Schedule
        </Link>

        <header className={`${cardQuiet} space-y-3`}>
          <div className="flex items-center gap-2">
            <TypeChip type={session.type} />
            {session.edited && session.seriesId && (
              <span className="text-[11px] font-semibold text-slate-500">Changed from usual</span>
            )}
          </div>
          <div className={cancelled ? 'line-through text-red-400' : ''}>
            <h1 className={`text-2xl font-black ${cancelled ? '' : 'text-white'}`}>{sessionTitle(session)}</h1>
            <p className={`mt-1 text-sm ${cancelled ? '' : 'text-slate-300'}`}>
              {formatSessionDay(start)} · {formatSessionTime(start)}
              {session.durationMin ? ` · ${session.durationMin} min` : ''}
            </p>
            {session.location && (
              <p className={`text-sm ${cancelled ? '' : 'text-slate-400'}`}>{session.location}</p>
            )}
          </div>
          {cancelled && (
            <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-200">
              <p className="font-semibold">! This {label} has been canceled</p>
              {session.cancelReason && <p className="mt-0.5 text-red-200/80">{session.cancelReason}</p>}
            </div>
          )}
          <RsvpCountsRow counts={counts} invitedCount={invitedIds.length} struck={cancelled} />
          {session.score && !cancelled && (
            <div className="flex justify-center gap-6 border-t border-slate-800 pt-3 text-sm">
              <span className={winner === 'light' ? 'font-bold text-white' : 'text-slate-300'}>
                Light {session.score.light}
              </span>
              <span className={winner === 'dark' ? 'font-bold text-white' : 'text-slate-300'}>
                Dark {session.score.dark}
              </span>
              <span className="font-black tracking-widest text-slate-400">FINAL</span>
            </div>
          )}
        </header>

        {error && (
          <p className="rounded-xl border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-200">{error}</p>
        )}

        {canSelfRsvp && (
          <section className={`${cardQuiet} flex items-center justify-between gap-3`}>
            <div className="min-w-0">
              <p className="text-sm font-semibold text-white">Are you in, {me.name?.split(' ')[0] || 'there'}?</p>
              <p className="text-xs text-slate-400">
                {statusById.get(me.id) ? `You said ${statusById.get(me.id) === 'in' ? 'In' : 'Out'}.` : 'You have not answered yet.'}
              </p>
            </div>
            <StatusButtons
              status={statusById.get(me.id) || null}
              busy={busyId === me.id}
              onSet={(status) => writeRsvp(me.id, status, 'app')}
            />
          </section>
        )}

        <NameList title="In" colour="text-emerald-400" ids={byName(counts.inIds)} {...listProps} />
        <NameList title="Out" colour="text-red-400" ids={byName(counts.outIds)} {...listProps} />
        <NameList title="Unknown" colour="text-slate-300" ids={byName(counts.unknownIds)} {...listProps} />

        {/* Read-only sides for everyone; the editable version is below for scorers. */}
        {!canScore && ((session.lightPlayerIds || []).length > 0 || (session.darkPlayerIds || []).length > 0) && (
          <section className={`${cardQuiet} grid grid-cols-2 gap-4`}>
            {[
              ['Light Team', session.lightPlayerIds || []],
              ['Dark Team', session.darkPlayerIds || []],
            ].map(([title, ids]) => (
              <div key={title}>
                <h2 className={sectionLabel}>{title}</h2>
                <ul className="mt-2 space-y-1 text-sm text-slate-200">
                  {byName(ids).map((id) => (
                    <li key={id}>{nameOf(id)}</li>
                  ))}
                </ul>
              </div>
            ))}
          </section>
        )}

        {canScore && (
          <TeamsAndScorePanel
            clubId={clubId}
            session={session}
            inIds={counts.inIds}
            nameOf={nameOf}
          />
        )}

        {isClubAdmin && (
          <section className={`${cardQuiet} space-y-4`}>
            <h2 className={sectionLabel}>Admin</h2>
            {editing ? (
              <EditDatePanel clubId={clubId} session={session} onDone={() => setEditing(false)} />
            ) : (
              <button type="button" onClick={() => setEditing(true)} className={secondaryButtonClass}>
                Edit this date
              </button>
            )}
            <CancelPanel key={session.status} clubId={clubId} session={session} />
            <p className="text-xs text-slate-500">
              Use the In / Out buttons beside any name above to answer for that player.
            </p>
            <SessionRemindersPanel
              clubId={clubId}
              slug={slug}
              clubName={club?.name || ''}
              session={session}
              sessionId={sessionId}
              invitedIds={invitedIds}
              statusById={statusById}
            />
          </section>
        )}
      </div>
    </div>
  );
}
