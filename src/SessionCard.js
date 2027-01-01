// src/SessionCard.js
//
// The one card every session list uses — the Live tab's "Up next", the Schedule, and the
// recent-results column — so a session looks the same wherever a player meets it.
//
// Two variants because the question changes once a session is over: before it, "who is
// coming?" (In / Out / Unknown); after it, "who won?" (Light vs Dark + FINAL).
import React from 'react';
import { Link } from 'react-router-dom';
import { TYPE_META, sessionLineup, toDate } from './sessionUtils';
import { capHint } from './rsvpHelpers';
import { useSessionRsvps } from './useClubSessions';

// TYPE_META.accent names a Tailwind colour family. Tailwind only keeps classes it can see
// as literal strings in the source, so each family is spelled out in full here rather
// than assembled as `bg-${accent}-500` (which would be purged from the production CSS).
const ACCENT_CLASSES = {
  sky: 'border-sky-400/30 bg-sky-500/15 text-sky-300',
  emerald: 'border-emerald-400/30 bg-emerald-500/15 text-emerald-300',
  violet: 'border-violet-400/30 bg-violet-500/15 text-violet-300',
  rose: 'border-rose-400/30 bg-rose-500/15 text-rose-300',
};

export function typeMeta(type) {
  return TYPE_META[type] || { label: 'Session', plural: 'Sessions', accent: 'sky' };
}

export function TypeChip({ type }) {
  const meta = typeMeta(type);
  return (
    <span
      className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-bold uppercase tracking-wider ${
        ACCENT_CLASSES[meta.accent] || ACCENT_CLASSES.sky
      }`}
    >
      {meta.label}
    </span>
  );
}

// Formatting is in the VIEWER's zone, as every calendar app does. A series is defined in
// its own zone (that is what keeps 7:15 PM at 7:15 PM across DST), but someone reading the
// schedule wants to know when to leave the house where they are.
const dayFmt = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
const timeFmt = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });
const monthFmt = new Intl.DateTimeFormat('en-US', { month: 'long' });
const monthYearFmt = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric' });

/** "Tue, Dec 22" */
export const formatSessionDay = (date) => (date ? dayFmt.format(date) : '');
/** "7:15 PM" */
export const formatSessionTime = (date) => (date ? timeFmt.format(date) : '');
/** "December", or "January 2027" when it is not this year — a list spanning New Year needs it. */
export function formatMonthHeading(date, now = new Date()) {
  if (!date) return '';
  return date.getFullYear() === now.getFullYear() ? monthFmt.format(date) : monthYearFmt.format(date);
}

export function sessionTitle(session) {
  return session?.title || typeMeta(session?.type).label;
}

/** "Light Team" / "Dark Team" won, from `score`, or null for no score or a tie. */
export function sessionWinner(session) {
  const light = Number(session?.score?.light);
  const dark = Number(session?.score?.dark);
  if (!session?.score || !Number.isFinite(light) || !Number.isFinite(dark) || light === dark) return null;
  return light > dark ? 'light' : 'dark';
}

function CancelledBanner({ type }) {
  return (
    <div className="flex items-center gap-2 rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm font-semibold text-red-300">
      <span
        aria-hidden="true"
        className="shrink-0 h-5 w-5 rounded-full bg-red-500 text-slate-950 text-xs font-black flex items-center justify-center"
      >
        !
      </span>
      This {typeMeta(type).label.toLowerCase()} has been canceled
    </div>
  );
}

/**
 * sessionLineup, with the "who hasn't answered" lists trimmed to people still on the
 * roster. resolveInvite deliberately does not filter (see its note), so a player deleted
 * after being picked, or listed as a spare, would otherwise sit in No reply forever with
 * no name to show. Anyone who DID answer stays, removed or not: an In or Out is a record
 * of the session, and the cap counts it.
 */
export function rosterLineup({ session, players, rsvps }) {
  const lineup = sessionLineup({ session, players, rsvps });
  const onRoster = new Set((players || []).map((p) => p.id));
  const keep = (ids) => ids.filter((id) => onRoster.has(id));
  return {
    ...lineup,
    unknownIds: keep(lineup.unknownIds),
    spareUnknownIds: keep(lineup.spareUnknownIds),
    regularIds: keep(lineup.regularIds),
    spareIds: keep(lineup.spareIds),
  };
}

/**
 * The three big numbers, from a lineup (rosterLineup). Exported for the session page,
 * which shows the same row.
 *
 * In is the confirmed lineup, so a spare waiting behind the cap is not counted; with a cap
 * it reads "9 / 12" and a line below says how many short, or Full (plus the waitlist).
 * No reply is regulars only: spares are asked by hand, and counting their silence would
 * make every session with a long spares list look badly under-answered.
 */
export function RsvpCountsRow({ lineup, struck = false }) {
  const cell = (value, label, colour, suffix = '') => (
    <div className="flex-1 flex flex-col items-center py-1">
      <span className={`text-3xl font-black tabular-nums leading-none ${struck ? 'text-red-400/70' : colour}`}>
        {value}
        {suffix && <span className="text-lg font-bold text-slate-400"> / {suffix}</span>}
      </span>
      <span className="mt-1 text-xs font-semibold text-slate-400">{label}</span>
    </div>
  );
  const hint = struck ? null : capHint({ needed: lineup.needed, short: lineup.short, waitlist: lineup.waitlistIds.length });
  const regulars = lineup.regularIds.length;
  const spares = lineup.spareIds.length;
  return (
    <div>
      <div className={`flex divide-x divide-slate-700/80 ${struck ? 'line-through' : ''}`}>
        {cell(lineup.inIds.length, 'In', 'text-emerald-400', lineup.needed ? String(lineup.needed) : '')}
        {cell(lineup.outIds.length, 'Out', 'text-red-400')}
        {cell(lineup.unknownIds.length, 'No reply', 'text-slate-300')}
      </div>
      <p className="mt-2 text-center text-xs text-slate-500">
        {hint && (
          <span className={`font-semibold ${hint.full ? 'text-emerald-300' : 'text-amber-300'}`}>{hint.text} · </span>
        )}
        {regulars} player{regulars === 1 ? '' : 's'}
        {spares > 0 ? ` · ${spares} spare${spares === 1 ? '' : 's'}` : ''}
      </p>
    </div>
  );
}

function UpcomingBody({ session, clubId, players }) {
  const rsvps = useSessionRsvps(clubId, session.id);
  const lineup = rosterLineup({ session, players, rsvps });
  const start = toDate(session.startsAt);
  const cancelled = session.status === 'cancelled';

  return (
    <div className="p-4 space-y-3">
      <div className={`flex items-start justify-between gap-3 ${cancelled ? 'line-through text-red-400' : ''}`}>
        <div className="min-w-0">
          <h3 className={`text-lg font-bold truncate ${cancelled ? '' : 'text-white'}`}>
            {sessionTitle(session)}
          </h3>
          {session.location && (
            <p className={`text-sm truncate ${cancelled ? '' : 'text-slate-400'}`}>{session.location}</p>
          )}
        </div>
        <div className={`shrink-0 text-right text-sm leading-tight ${cancelled ? '' : 'text-slate-200'}`}>
          <div className="font-semibold">{formatSessionDay(start)}</div>
          <div>{formatSessionTime(start)}</div>
        </div>
      </div>
      {cancelled && <CancelledBanner type={session.type} />}
      <RsvpCountsRow lineup={lineup} struck={cancelled} />
    </div>
  );
}

function PastBody({ session, myPlayerId }) {
  const start = toDate(session.startsAt);
  const cancelled = session.status === 'cancelled';
  const hasScore = !!session.score && !cancelled;
  const winner = sessionWinner(session);
  const myTeam = myPlayerId
    ? (session.lightPlayerIds || []).includes(myPlayerId)
      ? 'light'
      : (session.darkPlayerIds || []).includes(myPlayerId)
        ? 'dark'
        : null
    : null;

  // Win / loss only means something from someone's point of view, so the bar is coloured
  // only for the signed-in player who was on a team. Everyone else gets neutral grey and
  // the winning side in bold, which reads fine without taking a side.
  let bar = 'bg-slate-600';
  if (cancelled) bar = 'bg-red-500/70';
  else if (hasScore && myTeam && winner) bar = winner === myTeam ? 'bg-emerald-500' : 'bg-red-500';

  const teamRow = (key, label) => {
    const value = hasScore ? session.score?.[key] ?? 0 : '–';
    const bold = winner === key;
    return (
      <div className="flex items-center justify-between gap-3">
        <span className={bold ? 'font-bold text-white' : 'text-slate-300'}>{label}</span>
        <span className={`tabular-nums ${bold ? 'font-bold text-white' : 'text-slate-300'}`}>{value}</span>
      </div>
    );
  };

  return (
    <div className="relative pl-5 pr-4 py-3 space-y-2">
      <span aria-hidden="true" className={`absolute left-0 inset-y-0 w-1.5 ${bar}`} />
      <div className={`flex items-center justify-between gap-3 ${cancelled ? 'line-through text-red-400' : ''}`}>
        <p className={`text-[11px] font-bold tracking-wider ${cancelled ? '' : 'text-slate-400'}`}>
          <span className="uppercase">{formatSessionDay(start)}</span> at {formatSessionTime(start)}
        </p>
        <TypeChip type={session.type} />
      </div>
      <div className={`flex items-center gap-4 ${cancelled ? 'line-through text-red-400' : ''}`}>
        <div className="flex-1 min-w-0 space-y-0.5 text-sm">
          {teamRow('light', 'Light Team')}
          {teamRow('dark', 'Dark Team')}
        </div>
        <span
          className={`shrink-0 text-xs font-black tracking-widest ${
            cancelled ? '' : hasScore ? 'text-slate-200' : 'text-slate-500'
          }`}
        >
          {hasScore ? 'FINAL' : 'NO SCORE'}
        </span>
      </div>
      {cancelled && <CancelledBanner type={session.type} />}
    </div>
  );
}

/**
 * `players` is the club's current player docs (with `isSpare`), needed to resolve who a
 * whole-roster session invites and who is a spare (see resolveInvite). Docs, not bare
 * ids: with ids alone every club spare would be counted as invited with the roster. `myPlayerId` is the signed-in account's linked
 * roster entry, if any, for the win/loss colouring on past cards.
 */
export default function SessionCard({ session, slug, clubId, players, variant = 'upcoming', myPlayerId }) {
  return (
    <Link
      to={`/c/${slug}/s/${session.id}`}
      className="block overflow-hidden rounded-2xl border border-slate-700/60 bg-slate-900/80 shadow-lg shadow-black/20 transition-colors hover:border-amber-500/40 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400/60"
    >
      {variant === 'past' ? (
        <PastBody session={session} myPlayerId={myPlayerId} />
      ) : (
        <UpcomingBody session={session} clubId={clubId} players={players} />
      )}
    </Link>
  );
}
