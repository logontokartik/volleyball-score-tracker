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
import React, { useEffect, useMemo, useState } from 'react';
import { getDoc } from 'firebase/firestore';
import { useAuth } from './AuthContext';
import { seriesDoc } from './clubPaths';
import { ensureRsvpToken, rsvpLinkUrl, useRsvpTokens } from './rsvpLinks';
import { useRosterPlayers } from './useRosterStats';
import {
  DEFAULT_REMINDER_TZ,
  formatWhen,
  groupText,
  reminderDueAt,
  reminderText,
  smsUrl,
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
  invitedIds,
  statusById,
}) {
  const { user } = useAuth();
  const { players, contacts } = useRosterPlayers(clubId, true);
  const tokens = useRsvpTokens(clubId, true);
  const [timeZone, setTimeZone] = useState(DEFAULT_REMINDER_TZ);
  const [onlyUnanswered, setOnlyUnanswered] = useState(true);
  const [sending, setSending] = useState(false);
  const [emailResult, setEmailResult] = useState(null);
  const [notice, setNotice] = useState('');
  const [busyId, setBusyId] = useState('');

  // Messages name the time in the series' zone, like the session itself was generated.
  useEffect(() => {
    if (!session.seriesId) return undefined;
    let cancelled = false;
    getDoc(seriesDoc(clubId, session.seriesId))
      .then((snap) => {
        const tz = snap.exists() ? snap.data()?.timezone : '';
        if (!cancelled && tz) setTimeZone(tz);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [clubId, session.seriesId]);

  const nameById = useMemo(() => new Map(players.map((p) => [p.id, p.name || ''])), [players]);

  const rows = useMemo(() => {
    const list = invitedIds
      .filter((id) => nameById.has(id))
      .map((id) => ({
        id,
        name: nameById.get(id),
        status: statusById.get(id) || null,
        phone: contacts.get(id)?.phone || '',
        email: contacts.get(id)?.email || '',
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
    return onlyUnanswered ? list.filter((r) => !r.status) : list;
  }, [invitedIds, nameById, statusById, contacts, onlyUnanswered]);

  const withEmail = useMemo(
    () => invitedIds.filter((id) => contacts.get(id)?.email).length,
    [invitedIds, contacts]
  );

  const start = toDate(session.startsAt);
  if (session.status !== 'scheduled' || !start || start.getTime() <= Date.now()) return null;

  const remindedAt = toDate(session.remindedAt);
  const dueAt = reminderDueAt(session);
  const sessionUrl = `${window.location.origin}/c/${slug}/s/${sessionId}`;
  const group = groupText({ clubName, session, sessionUrl, timeZone });

  const flash = (text) => {
    setNotice(text);
    window.setTimeout(() => setNotice((n) => (n === text ? '' : n)), 2500);
  };

  const emailNow = async () => {
    if (!window.confirm(`Email a reminder to ${withEmail} player${withEmail === 1 ? '' : 's'} now?`)) return;
    setSending(true);
    setEmailResult(null);
    try {
      const res = await fetch('/api/session-reminders', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${await user.getIdToken()}`,
        },
        body: JSON.stringify({ club: clubId, sessionId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setEmailResult({ ok: false, text: data.error || `Sending failed (${res.status}).` });
      } else {
        const skipped = data.noEmail ? ` ${data.noEmail} without an email were skipped.` : '';
        setEmailResult({ ok: true, text: `Emailed ${data.emailed} of ${data.invited} invited.${skipped}` });
      }
    } catch {
      setEmailResult({ ok: false, text: 'Could not reach the server. Check your connection.' });
    } finally {
      setSending(false);
    }
  };

  const messageFor = (row, token) =>
    reminderText({
      clubName,
      playerName: row.name,
      session,
      link: rsvpLinkUrl(slug, token),
      timeZone,
    });

  // A player's first share mints their token, which is a Firestore round trip. Browsers
  // only allow a new tab from the click itself, so for WhatsApp the tab is opened blank
  // first and pointed at wa.me once the token exists.
  const openWhatsApp = async (row) => {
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
  const openSms = async (row) => {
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
          {withEmail} of {invitedIds.length} invited have an email on file.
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
          <button
            type="button"
            className={secondaryButtonClass}
            onClick={() =>
              copyText(group).then(
                () => flash('Group message copied.'),
                () => flash('Copy failed — your browser blocked the clipboard.')
              )
            }
          >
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
            {onlyUnanswered ? 'Everyone invited has answered.' : 'Nobody is invited.'}
          </p>
        ) : (
          <ul className="divide-y divide-slate-800">
            {rows.map((row) => {
              const [label, colour] = STATUS_CHIP[row.status] || ['No answer', 'text-slate-500'];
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
                        onClick={() => openWhatsApp(row)}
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
                        onClick={() => openSms(row)}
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
            })}
          </ul>
        )}
      </div>

      {notice && (
        <p className="text-xs text-amber-200" role="status">
          {notice}
        </p>
      )}
    </div>
  );
}
