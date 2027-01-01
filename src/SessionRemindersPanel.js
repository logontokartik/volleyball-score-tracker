// src/SessionRemindersPanel.js
//
// Session detail, admins only: get people to answer. Messaging is hybrid — email is
// automated (api/session-reminders.js, hourly cron or "Email everyone now"), while
// WhatsApp and SMS are one-tap links that open the admin's own phone with the message
// prefilled. That keeps texts coming from a number players recognise and avoids a Twilio
// account; the cost is that the admin taps send per person.
//
// Each per-player message carries that player's personal RSVP link (no sign-in needed).
// The group message carries only the public session URL: a personal link dropped in a
// group chat would let everyone there answer as that one player.
//
// Two audiences. The reminder lists (and the automatic email, and "Email everyone now")
// cover REGULARS only. Spares are never chased automatically; the "Ask spares" section,
// shown only when the session has spares, is how an admin asks them by hand when spots
// are open — with the same one-tap links, a spares' group message, and "Email spares"
// (api/session-reminders.js with audience 'spares').
import React, { useMemo, useState } from 'react';
import { useAuth } from './AuthContext';
import { ensureRsvpToken, rsvpLinkUrl, useRsvpTokens } from './rsvpLinks';
import { useRosterPlayers } from './useRosterStats';
import {
  DEFAULT_REMINDER_TZ,
  formatWhen,
  groupText,
  reminderDueAt,
  reminderText,
  smsUrl,
  spareGroupText,
  spareHeadline,
  spareText,
  whatsappUrl,
} from './reminderMessages';
import { toDate } from './sessionUtils';
import { secondaryButtonClass, sectionLabel } from './communityUi';

const rowBtn =
  'min-h-[44px] min-w-[44px] px-3 rounded-lg border border-slate-600 bg-slate-800 text-xs font-bold text-slate-200 hover:bg-slate-700 transition-colors disabled:opacity-40 disabled:pointer-events-none';

const STATUS_CHIP = {
  in: ['In', 'text-emerald-300'],
  out: ['Out', 'text-red-300'],
};

function relativeTime(date, now = Date.now()) {
  const diffSec = Math.round((date.getTime() - now) / 1000);
  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
  const abs = Math.abs(diffSec);
  if (abs < 60) return rtf.format(diffSec, 'second');
  if (abs < 3600) return rtf.format(Math.round(diffSec / 60), 'minute');
  if (abs < 86400) return rtf.format(Math.round(diffSec / 3600), 'hour');
  return rtf.format(Math.round(diffSec / 86400), 'day');
}

async function copyText(text) {
  await navigator.clipboard.writeText(text);
}

export default function SessionRemindersPanel({
  clubId,
  slug,
  clubName,
  session,
  sessionId,
  lineup,
  statusById,
}) {
  const { user } = useAuth();
  const { players, contacts } = useRosterPlayers(clubId, true);
  const tokens = useRsvpTokens(clubId, true);
  const [onlyUnanswered, setOnlyUnanswered] = useState(true);
  const [sending, setSending] = useState(false);
  const [emailResult, setEmailResult] = useState(null);
  const [sendingSpares, setSendingSpares] = useState(false);
  const [spareResult, setSpareResult] = useState(null);
  const [notice, setNotice] = useState('');
  const [busyId, setBusyId] = useState('');

  // Messages name the time in the session's own zone, the one it was created in.
  const timeZone = session.timezone || DEFAULT_REMINDER_TZ;

  const nameById = useMemo(() => new Map(players.map((p) => [p.id, p.name || ''])), [players]);
  const regularIds = lineup.regularIds;
  const spareIds = lineup.spareIds;

  const toRows = useMemo(
    () => (ids) =>
      ids
        .filter((id) => nameById.has(id))
        .map((id) => ({
          id,
          name: nameById.get(id),
          status: statusById.get(id) || null,
          phone: contacts.get(id)?.phone || '',
          email: contacts.get(id)?.email || '',
        }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    [nameById, statusById, contacts]
  );

  const rows = useMemo(() => {
    const list = toRows(regularIds);
    return onlyUnanswered ? list.filter((r) => !r.status) : list;
  }, [toRows, regularIds, onlyUnanswered]);
  const spareRows = useMemo(() => toRows(spareIds), [toRows, spareIds]);

  // A linked account counts: /api/session-reminders falls back to the account's email
  // (read server-side) for a player the club has no address for.
  const canEmail = useMemo(() => {
    const linked = new Set(players.filter((p) => p.uid).map((p) => p.id));
    return (id) => !!contacts.get(id)?.email || linked.has(id);
  }, [contacts, players]);
  const withEmail = regularIds.filter(canEmail).length;
  // "Email spares" skips spares who already said In (they are playing or waitlisted),
  // matching the server.
  const sparesToEmail = spareIds.filter((id) => statusById.get(id) !== 'in' && canEmail(id)).length;

  const start = toDate(session.startsAt);
  if (session.status !== 'scheduled' || !start || start.getTime() <= Date.now()) return null;

  const remindedAt = toDate(session.remindedAt);
  const dueAt = reminderDueAt(session);
  const sessionUrl = `${window.location.origin}/c/${slug}/s/${sessionId}`;
  const group = groupText({ clubName, session, sessionUrl, timeZone });
  const spareGroup = spareGroupText({ clubName, session, sessionUrl, timeZone, lineup });
  const full = lineup.needed > 0 && lineup.short === 0;
  const waitlistPos = new Map(lineup.waitlistIds.map((id, i) => [id, i + 1]));

  const flash = (text) => {
    setNotice(text);
    window.setTimeout(() => setNotice((n) => (n === text ? '' : n)), 2500);
  };

  // One endpoint for both audiences; `who` names them in the result line.
  const sendEmail = async ({ audience, count, noun, who, setBusy, setResult }) => {
    if (!window.confirm(`Email ${count} ${noun}${count === 1 ? '' : 's'} now?`)) return;
    setBusy(true);
    setResult(null);
    try {
      const res = await fetch('/api/session-reminders', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${await user.getIdToken()}`,
        },
        body: JSON.stringify({ club: clubId, sessionId, audience }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setResult({ ok: false, text: data.error || `Sending failed (${res.status}).` });
      } else {
        const skipped = data.noEmail ? ` ${data.noEmail} without an email were skipped.` : '';
        setResult({ ok: true, text: `Emailed ${data.emailed} of ${data.invited} ${who}.${skipped}` });
      }
    } catch {
      setResult({ ok: false, text: 'Could not reach the server. Check your connection.' });
    } finally {
      setBusy(false);
    }
  };

  const emailNow = () =>
    sendEmail({
      audience: 'regulars',
      count: withEmail,
      noun: 'a reminder to player',
      who: 'invited',
      setBusy: setSending,
      setResult: setEmailResult,
    });

  const emailSpares = () =>
    sendEmail({
      audience: 'spares',
      count: sparesToEmail,
      noun: 'spare',
      who: 'spares asked',
      setBusy: setSendingSpares,
      setResult: setSpareResult,
    });

  const regularMessage = (row, token) =>
    reminderText({
      clubName,
      playerName: row.name,
      session,
      link: rsvpLinkUrl(slug, token),
      timeZone,
    });

  const spareMessage = (row, token) =>
    spareText({
      clubName,
      playerName: row.name,
      session,
      link: rsvpLinkUrl(slug, token),
      timeZone,
      full,
    });

  // A player's first share mints their token, which is a Firestore round trip. Browsers
  // only allow a new tab from the click itself, so for WhatsApp the tab is opened blank
  // first and pointed at wa.me once the token exists.
  const openWhatsApp = async (row, messageFor) => {
    const existing = tokens.get(row.id);
    if (existing) {
      window.open(whatsappUrl(row.phone, messageFor(row, existing)), '_blank', 'noopener');
      return;
    }
    const w = window.open('', '_blank');
    setBusyId(row.id);
    try {
      const token = await ensureRsvpToken(clubId, row.id);
      const url = whatsappUrl(row.phone, messageFor(row, token));
      if (w) {
        w.opener = null;
        w.location.href = url;
      } else {
        window.location.href = url;
      }
    } catch {
      w?.close();
      flash('Could not create their link. Try again.');
    } finally {
      setBusyId('');
    }
  };

  // sms: hands off to the Messages app in place, so no tab and no popup-blocker dance.
  const openSms = async (row, messageFor) => {
    setBusyId(row.id);
    try {
      const token = tokens.get(row.id) || (await ensureRsvpToken(clubId, row.id));
      window.location.href = smsUrl(row.phone, messageFor(row, token));
    } catch {
      flash('Could not create their link. Try again.');
    } finally {
      setBusyId('');
    }
  };

  const copyLink = async (row) => {
    setBusyId(row.id);
    try {
      const token = tokens.get(row.id) || (await ensureRsvpToken(clubId, row.id));
      await copyText(rsvpLinkUrl(slug, token));
      flash(`Copied ${row.name.split(' ')[0] || 'their'}'s link.`);
    } catch {
      // Safari refuses clipboard writes that happen after an await; by now the token
      // exists, so a second tap copies straight away.
      flash('Link is ready — tap Copy link again.');
    } finally {
      setBusyId('');
    }
  };

  const noPhone = 'No phone on file';

  // One player's row: name, answer, and WhatsApp / Text / Copy link. `messageFor` picks
  // the regular's reminder or the spare's ask.
  const renderRow = (row, messageFor, [label, colour]) => {
    const busy = busyId === row.id;
    return (
      <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
        <div className="min-w-0">
          <p className="truncate text-sm text-slate-200">{row.name}</p>
          <p className={`text-[11px] font-semibold ${colour}`}>{label}</p>
        </div>
        <div className="flex shrink-0 gap-1.5">
          <span title={row.phone ? '' : noPhone}>
            <button
              type="button"
              className={rowBtn}
              disabled={!row.phone || busy}
              onClick={() => openWhatsApp(row, messageFor)}
              aria-label={`WhatsApp ${row.name}`}
            >
              WhatsApp
            </button>
          </span>
          <span title={row.phone ? '' : noPhone}>
            <button
              type="button"
              className={rowBtn}
              disabled={!row.phone || busy}
              onClick={() => openSms(row, messageFor)}
              aria-label={`Text ${row.name}`}
            >
              Text
            </button>
          </span>
          <button
            type="button"
            className={rowBtn}
            disabled={busy}
            onClick={() => copyLink(row)}
            aria-label={`Copy ${row.name}'s link`}
          >
            Copy link
          </button>
        </div>
      </li>
    );
  };

  const regularChip = (row) => STATUS_CHIP[row.status] || ['No answer', 'text-slate-500'];
  const spareChip = (row) => {
    if (waitlistPos.has(row.id)) return [`Waitlist #${waitlistPos.get(row.id)}`, 'text-amber-300'];
    return STATUS_CHIP[row.status] || ['No answer', 'text-slate-500'];
  };

  const copyGroup = (text) =>
    copyText(text).then(
      () => flash('Group message copied.'),
      () => flash('Copy failed — your browser blocked the clipboard.')
    );

  return (
    <div className="space-y-4 border-t border-slate-800 pt-4">
      <h2 className={sectionLabel}>Reminders</h2>

      <div className="space-y-2">
        <p className="text-sm font-semibold text-white">Email reminders</p>
        <p className="text-xs text-slate-400">
          {remindedAt
            ? `Sent ${relativeTime(remindedAt)}.`
            : dueAt && dueAt.getTime() > Date.now()
              ? `Scheduled for ${formatWhen(dueAt, timeZone)}.`
              : 'Due now — goes out with the next hourly run.'}{' '}
          {withEmail} of {regularIds.length} regulars can be emailed.
          {spareIds.length > 0 && ' Spares are only asked by hand, below.'}
        </p>
        <button
          type="button"
          onClick={emailNow}
          disabled={sending || !user || withEmail === 0}
          className={`${secondaryButtonClass} w-full sm:w-auto`}
        >
          {sending ? 'Sending…' : 'Email everyone now'}
        </button>
        {emailResult && (
          <p className={`text-xs ${emailResult.ok ? 'text-emerald-300' : 'text-red-300'}`} role="status">
            {emailResult.text}
          </p>
        )}
      </div>

      <div className="space-y-2">
        <p className="text-sm font-semibold text-white">Group chat</p>
        <div className="grid grid-cols-2 gap-2">
          <a
            href={whatsappUrl(null, group)}
            target="_blank"
            rel="noopener noreferrer"
            className={secondaryButtonClass}
          >
            Share to WhatsApp
          </a>
          <button type="button" className={secondaryButtonClass} onClick={() => copyGroup(group)}>
            Copy message
          </button>
        </div>
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between gap-3">
          <p className="text-sm font-semibold text-white">Players</p>
          <label className="flex min-h-[44px] cursor-pointer items-center gap-2 text-xs text-slate-300">
            <input
              type="checkbox"
              checked={onlyUnanswered}
              onChange={(e) => setOnlyUnanswered(e.target.checked)}
              className="h-4 w-4 accent-amber-500"
            />
            Only not answered
          </label>
        </div>
        {rows.length === 0 ? (
          <p className="text-sm text-slate-500">
            {onlyUnanswered ? 'Every regular has answered.' : 'No regulars are invited.'}
          </p>
        ) : (
          <ul className="divide-y divide-slate-800">
            {rows.map((row) => renderRow(row, regularMessage, regularChip(row)))}
          </ul>
        )}
      </div>

      {spareRows.length > 0 && (
        <div className="space-y-3 border-t border-slate-800 pt-4">
          <div>
            <p className="text-sm font-semibold text-white">Ask spares</p>
            <p className={`text-sm font-bold ${full ? 'text-amber-300' : 'text-emerald-300'}`}>
              {spareHeadline(lineup)}
            </p>
          </div>

          <div className="space-y-2">
            <button
              type="button"
              onClick={emailSpares}
              disabled={sendingSpares || !user || sparesToEmail === 0}
              className={`${secondaryButtonClass} w-full sm:w-auto`}
            >
              {sendingSpares ? 'Sending…' : 'Email spares'}
            </button>
            <p className="text-xs text-slate-400">
              Goes to {sparesToEmail} spare{sparesToEmail === 1 ? '' : 's'} with an email who
              {sparesToEmail === 1 ? ' has' : ' have'} not said In.
            </p>
            {spareResult && (
              <p className={`text-xs ${spareResult.ok ? 'text-emerald-300' : 'text-red-300'}`} role="status">
                {spareResult.text}
              </p>
            )}
          </div>

          <div className="grid grid-cols-2 gap-2">
            <a
              href={whatsappUrl(null, spareGroup)}
              target="_blank"
              rel="noopener noreferrer"
              className={secondaryButtonClass}
            >
              Share to WhatsApp
            </a>
            <button type="button" className={secondaryButtonClass} onClick={() => copyGroup(spareGroup)}>
              Copy message
            </button>
          </div>

          <ul className="divide-y divide-slate-800">
            {spareRows.map((row) => renderRow(row, spareMessage, spareChip(row)))}
          </ul>
        </div>
      )}

      {notice && (
        <p className="text-xs text-amber-200" role="status">
          {notice}
        </p>
      )}
    </div>
  );
}
