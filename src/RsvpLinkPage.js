// src/RsvpLinkPage.js
//
// /c/:slug/r/:token — the page a player opens from their personal RSVP link.
//
// The ConsentPage of sessions: no account, no club subscription, the token is the
// authorisation. Unlike a consent link it never touches Firestore from the browser —
// rsvpTokens are unreadable to the public, so everything goes through /api/rsvp, which
// also means this page renders only what that endpoint chose to disclose (this player and
// bare counts, never other names or contacts).
import React, { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import InOutButtons from './components/InOutButtons';
import { TYPE_META } from './sessionUtils';
import { TYPE_BADGE, applyMyStatus, capHint, formatSessionWhen, spareStatusLine } from './rsvpHelpers';
import { pageGlow, pageInnerNarrow, pageShell, sectionLabel } from './communityUi';

function Shell({ children }) {
  return (
    <div className={pageShell}>
      <div className={pageGlow} />
      <div className={`${pageInnerNarrow} space-y-4`}>{children}</div>
    </div>
  );
}

function Notice({ title, children }) {
  return (
    <div className="rounded-2xl border border-slate-700/60 bg-slate-900/60 p-8 text-center">
      <h1 className="text-xl font-bold text-white">{title}</h1>
      <div className="mt-3 text-sm text-slate-400">{children}</div>
    </div>
  );
}

function SessionRow({ session, saving, error, onAnswer }) {
  const meta = TYPE_META[session.type];
  const cancelled = session.status === 'cancelled';
  const when = formatSessionWhen(session.startsAt ? new Date(session.startsAt) : null);
  const needed = session.counts?.needed || 0;
  const hint = capHint({ needed, short: session.counts?.short, waitlist: session.counts?.waitlist });
  const spareLine = spareStatusLine({
    isSpare: session.isSpare,
    status: session.myStatus,
    lineup: session.lineup,
    waitlistPosition: session.waitlistPosition,
  });
  return (
    <li className="rounded-2xl border border-slate-700/60 bg-slate-900/60 p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <span
            className={`inline-block rounded-md px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide ring-1 ${
              TYPE_BADGE[session.type] || TYPE_BADGE.event
            }`}
          >
            {meta?.label || 'Session'}
          </span>
          <p className={`mt-1 font-semibold text-white ${cancelled ? 'line-through opacity-60' : ''}`}>
            {session.title || meta?.label || 'Session'}
          </p>
          <p className={`text-sm text-slate-300 ${cancelled ? 'line-through opacity-60' : ''}`}>{when}</p>
          {session.location && <p className="truncate text-xs text-slate-400">{session.location}</p>}
        </div>
        {!cancelled && (
          <div className="shrink-0 text-right text-xs text-slate-400 tabular-nums">
            <p>
              <span className="font-bold text-emerald-300">
                {session.counts?.in || 0}
                {needed ? ` / ${needed}` : ''}
              </span>{' '}
              in · <span className="font-bold text-rose-300">{session.counts?.out || 0}</span> out
            </p>
            {hint && <p className={hint.full ? 'text-emerald-300' : 'text-amber-300'}>{hint.text}</p>}
          </div>
        )}
      </div>
      {cancelled ? (
        <p className="mt-3 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-sm text-rose-200">
          This {(meta?.label || 'session').toLowerCase()} has been canceled
          {session.cancelReason ? ` — ${session.cancelReason}` : '.'}
        </p>
      ) : (
        <div className="mt-3">
          {spareLine && (
            <p className="mb-2 rounded-lg border border-amber-400/30 bg-amber-400/10 px-3 py-2 text-sm text-amber-100">
              {spareLine}
            </p>
          )}
          <InOutButtons value={session.myStatus} disabled={saving} onChange={onAnswer} />
          {error && <p className="mt-2 text-sm text-rose-300">{error}</p>}
        </div>
      )}
    </li>
  );
}

export default function RsvpLinkPage() {
  const { slug, token } = useParams();
  const [state, setState] = useState('loading'); // loading | ready | invalid | error
  const [data, setData] = useState(null);
  const [saving, setSaving] = useState({});
  const [errors, setErrors] = useState({});

  useEffect(() => {
    let cancelled = false;
    setState('loading');
    // POST, not GET: a query string would put the token in the request logs.
    fetch('/api/rsvp', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'lookup', club: slug || '', token: token || '' }),
    })
      .then(async (res) => {
        if (cancelled) return;
        if (res.status === 400 || res.status === 404) {
          setState('invalid');
          return;
        }
        if (!res.ok) throw new Error(String(res.status));
        setData(await res.json());
        setState('ready');
      })
      .catch(() => {
        if (!cancelled) setState('error');
      });
    return () => {
      cancelled = true;
    };
  }, [slug, token]);

  const answer = useCallback(
    async (sessionId, status) => {
      const previous = data?.sessions.find((s) => s.id === sessionId)?.myStatus || null;
      if (previous === status) return;
      // Optimistic: the button and the counts move now; a failure puts both back. The
      // lineup position is dropped until the server answers — whether a spare's In is in
      // or waitlisted depends on everyone else's answers, which only the server sees.
      const withStatus = (sessions, next) =>
        applyMyStatus(sessions, sessionId, next).map((s) =>
          s.id === sessionId ? { ...s, lineup: null, waitlistPosition: null } : s
        );
      setData((d) => ({ ...d, sessions: withStatus(d.sessions, status) }));
      setSaving((m) => ({ ...m, [sessionId]: true }));
      setErrors((m) => ({ ...m, [sessionId]: '' }));
      try {
        const res = await fetch('/api/rsvp', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'answer', club: slug, token, sessionId, status }),
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body.error || 'Could not save your answer. Try again.');
        // The server's lineup replaces the optimistic guess: confirmed counts (a waitlisted
        // In is not counted as in) and this player's place.
        setData((d) => ({
          ...d,
          sessions: d.sessions.map((s) =>
            s.id === sessionId
              ? {
                  ...s,
                  isSpare: body.isSpare ?? s.isSpare,
                  lineup: body.lineup ?? null,
                  waitlistPosition: body.waitlistPosition ?? null,
                  counts: body.counts || s.counts,
                }
              : s
          ),
        }));
      } catch (err) {
        setData((d) => ({ ...d, sessions: withStatus(d.sessions, previous) }));
        setErrors((m) => ({
          ...m,
          [sessionId]:
            err instanceof TypeError
              ? 'No connection. Check your signal and try again.'
              : err.message || 'Could not save your answer. Try again.',
        }));
      } finally {
        setSaving((m) => ({ ...m, [sessionId]: false }));
      }
    },
    [data, slug, token]
  );

  if (state === 'loading') {
    return (
      <Shell>
        <p className="p-8 text-center text-slate-400">Loading…</p>
      </Shell>
    );
  }

  if (state === 'invalid') {
    return (
      <Shell>
        <Notice title="This link is not valid">
          It may have been replaced, withdrawn, or copied incompletely. Ask the club for a new
          one.
        </Notice>
      </Shell>
    );
  }

  if (state === 'error') {
    return (
      <Shell>
        <Notice title="Could not load your sessions">
          <p>Check your connection and try again.</p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="mt-4 min-h-[44px] rounded-xl bg-amber-500 px-5 font-bold text-slate-900 hover:bg-amber-400"
          >
            Retry
          </button>
        </Notice>
      </Shell>
    );
  }

  const clubSlug = data.club?.slug || slug;
  return (
    <Shell>
      <header>
        <p className={sectionLabel}>{data.club?.name || clubSlug}</p>
        <h1 className="mt-1 font-display text-2xl font-bold text-white sm:text-3xl">
          Hi {data.player?.name || 'there'}
        </h1>
        <p className="mt-1 text-sm text-slate-400">
          Are you in? Tap In or Out for each session in the next four weeks. You can change
          your answer any time before it starts.
        </p>
      </header>

      {data.sessions.length ? (
        <ul className="space-y-3">
          {data.sessions.map((s) => (
            <SessionRow
              key={s.id}
              session={s}
              saving={!!saving[s.id]}
              error={errors[s.id]}
              onAnswer={(status) => answer(s.id, status)}
            />
          ))}
        </ul>
      ) : (
        <Notice title="Nothing scheduled">
          There are no sessions for you in the next four weeks.
        </Notice>
      )}

      <p className="pt-2 text-center text-xs text-slate-500">
        <Link to={`/c/${clubSlug}/me`} className="font-semibold text-amber-300 hover:text-amber-200">
          Sign in to see your history
        </Link>
      </p>
    </Shell>
  );
}
