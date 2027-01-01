// src/reminderMessages.js
//
// The words of a session reminder, in every channel: the WhatsApp/SMS text an admin sends
// from their own phone, the group-chat message, and the automated email.
//
// Pure, and its only import is the import-free sessionUtils, by explicit `.js` path: the
// admin panel builds share links with these in the browser, and api/session-reminders.js
// builds the emails with them on Node. One definition means the email and the WhatsApp
// message can never describe the same session differently.
//
// Times are always formatted in an explicit zone (the series' zone when the caller knows
// it), never the host's: the cron runs in UTC on Vercel, and "7:15 PM" must mean the same
// thing in the email as on the court.
import { TYPE_META, toDate } from './sessionUtils.js';

export const DEFAULT_REMINDER_TZ = 'America/New_York';
export const DEFAULT_REMINDER_HOURS = 24;
const HOUR_MS = 60 * 60 * 1000;

function title(session) {
  return session?.title || TYPE_META[session?.type]?.label || 'Session';
}

function firstName(name) {
  return String(name || '').trim().split(/\s+/)[0] || 'there';
}

/**
 * "Tue Dec 22 at 7:15 PM" in `timeZone`. Built from parts rather than one format string
 * so the shape is fixed across engines (en-US would otherwise add a comma after the
 * weekday). Newer ICU puts a narrow no-break space before AM/PM; that is normalised to a
 * plain space because some SMS apps render it as a box.
 */
export function formatWhen(date, timeZone = DEFAULT_REMINDER_TZ) {
  const d = toDate(date);
  if (!d || Number.isNaN(d.getTime())) return '';
  const tz = timeZone || DEFAULT_REMINDER_TZ;
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  }).formatToParts(d);
  const get = (type) => parts.find((p) => p.type === type)?.value || '';
  const time = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' })
    .format(d)
    .replace(/[  ]/g, ' ');
  return `${get('weekday')} ${get('month')} ${get('day')} at ${time}`;
}

/** "Scrimmage, Tue Dec 22 at 7:15 PM (Westford HS)" — the shared middle of every message. */
function describe(session, timeZone) {
  const when = formatWhen(session?.startsAt, timeZone);
  const where = session?.location ? ` (${session.location})` : '';
  return `${title(session)}, ${when}${where}`;
}

/** One player's WhatsApp/SMS text, carrying their personal RSVP link. */
export function reminderText({ clubName, playerName, session, link, timeZone }) {
  const sign = clubName ? `\n— ${clubName}` : '';
  return `Hi ${firstName(playerName)} — ${describe(session, timeZone)}. Are you in? Tap to answer: ${link}${sign}`;
}

/**
 * The group-chat message. It links the public session page, not anyone's magic link: a
 * personal link pasted into a group would let everyone in the chat answer as that one
 * player.
 */
export function groupText({ clubName, session, sessionUrl, timeZone }) {
  const prefix = clubName ? `${clubName}: ` : '';
  return `${prefix}${describe(session, timeZone)}. Who's in? See the list: ${sessionUrl}\nCheck your personal link to answer In or Out.`;
}

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * The one email layout every session email shares: brand line, heading, lead, a session
 * card, one button carrying the personal link, and the do-not-forward footer. Every
 * argument is plain text and escaped here.
 */
function emailHtml({ heading, lead, what, when, where, button, link, club }) {
  const e = escapeHtml;
  return `<!doctype html>
<html><body style="margin:0;padding:24px;background:#0f172a;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
  <table role="presentation" cellpadding="0" cellspacing="0" style="max-width:520px;margin:0 auto;background:#ffffff;border-radius:16px;overflow:hidden;">
    <tr><td style="padding:28px 28px 8px;">
      <p style="margin:0 0 4px;font-size:20px;font-weight:800;color:#0f172a;">Volley<span style="color:#f59e0b;">Scores</span></p>
      <h1 style="margin:16px 0 8px;font-size:22px;line-height:1.3;color:#0f172a;">
        ${e(heading)}
      </h1>
      <p style="margin:0 0 16px;font-size:15px;line-height:1.6;color:#334155;">${e(lead)}</p>
      <table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 24px;width:100%;background:#f1f5f9;border-radius:12px;">
        <tr><td style="padding:14px 16px;">
          <p style="margin:0;font-size:16px;font-weight:700;color:#0f172a;">${e(what)}</p>
          <p style="margin:4px 0 0;font-size:14px;color:#334155;">${e(when)}</p>
          ${where ? `<p style="margin:2px 0 0;font-size:14px;color:#64748b;">${e(where)}</p>` : ''}
        </td></tr>
      </table>
      <p style="margin:0 0 24px;">
        <a href="${e(link)}" style="display:inline-block;background:#f59e0b;color:#0f172a;font-weight:700;font-size:15px;text-decoration:none;padding:14px 24px;border-radius:12px;">
          ${e(button)}
        </a>
      </p>
      <p style="margin:0 0 24px;font-size:13px;line-height:1.6;color:#64748b;">
        This link is personal to you and needs no sign-in — please do not forward it.
        Sent on behalf of <strong>${e(club)}</strong>.
      </p>
    </td></tr>
    <tr><td style="padding:16px 28px 24px;border-top:1px solid #e2e8f0;">
      <p style="margin:0;font-size:12px;color:#94a3b8;word-break:break-all;">${e(link)}</p>
    </td></tr>
  </table>
</body></html>`;
}

/** The plain-text twin of emailHtml. */
function emailText({ playerName, lead, what, when, where, button, link, club }) {
  return (
    `Hi ${firstName(playerName)},\n\n${lead}\n\n` +
    `${what}\n${when}${where ? `\n${where}` : ''}\n\n` +
    `${button}: ${link}\n\n` +
    `This link is personal to you — please do not forward it.\n— ${club}`
  );
}

/**
 * The automated reminder email: `{ subject, html, text }`.
 *
 * `alreadyAnswered` is the player's current answer ('in' | 'out') or falsy. Everyone
 * invited gets the email — someone who said In a week ago benefits from the nudge as
 * much as anyone — but the copy differs: an unanswered player is asked, an answered one
 * is reminded what they said and told the same link changes it.
 */
export function reminderEmail({ clubName, playerName, session, link, timeZone, alreadyAnswered }) {
  const what = title(session);
  const when = formatWhen(session?.startsAt, timeZone);
  const where = session?.location || '';
  const club = clubName || 'your club';
  const answered = alreadyAnswered === 'in' || alreadyAnswered === 'out' ? alreadyAnswered : null;
  const answeredLabel = answered === 'in' ? 'In' : 'Out';

  const subject = answered
    ? `Reminder: ${what}, ${when} — you said ${answeredLabel}`
    : `Are you in? ${what}, ${when}`;
  const lead = answered
    ? `You said you are ${answeredLabel} for ${what}. If your plans have changed, update your answer so the teams come out even.`
    : `${club} has ${what} coming up. Let everyone know whether you are coming — it takes one tap.`;
  const button = answered ? 'Change my answer' : 'Answer In or Out';

  const text = emailText({ playerName, lead, what, when, where, button, link, club });

  const html = emailHtml({
    heading: `Hi ${firstName(playerName)}, ${answered ? 'a quick reminder' : 'are you in?'}`,
    lead,
    what,
    when,
    where,
    button,
    link,
    club,
  });

  return { subject, html, text };
}

// ---- Spares ----
//
// Spares are never reminded automatically (the cron and "Email everyone now" go to
// regulars only). An admin asks them by hand from the "Ask spares" panel, and the cron
// sends exactly one email when the lineup promotes a waitlisted spare. What the ask says
// depends on the lineup (sessionLineup in src/sessionUtils.js): `needed` is the cap (0 =
// none) and `short` how many more Ins it still wants.

function capped(session) {
  return Number(session?.playersNeeded) > 0;
}

/** The "Ask spares" panel headline for a lineup. */
export function spareHeadline(lineup) {
  if (!lineup?.needed) return 'No player cap — every spare who says In plays';
  if (lineup.short > 0) return `${lineup.short} spot${lineup.short === 1 ? '' : 's'} open`;
  return 'Session full — spares who say In go on the waitlist';
}

/**
 * One spare's WhatsApp/SMS text, with their personal link. `full` (the cap is reached)
 * changes the ask from "claim a spot" to "join the waitlist", so nobody taps In expecting
 * to play and finds themselves waiting.
 */
export function spareText({ clubName, playerName, session, link, timeZone, full }) {
  const sign = clubName ? `\n— ${clubName}` : '';
  const body = full
    ? `${describe(session, timeZone)} is full right now, but say In and you go on the waitlist — you'll get an email if a spot opens: ${link}`
    : `a spot may be open at ${describe(session, timeZone)}. Tap In to claim it: ${link}`;
  return `Hi ${firstName(playerName)} — ${body}${sign}`;
}

/**
 * The spares' group message. Like groupText it links the public session page only: a
 * personal link pasted in a group would let the whole chat answer as one player.
 */
export function spareGroupText({ clubName, session, sessionUrl, timeZone, lineup }) {
  const prefix = clubName ? `${clubName}: ` : '';
  const status = !lineup?.needed
    ? 'Spares welcome.'
    : lineup.short > 0
      ? `${lineup.short} spot${lineup.short === 1 ? '' : 's'} open for spares.`
      : 'Full right now — spares who say In go on the waitlist.';
  return `${prefix}${describe(session, timeZone)}. ${status} See the list: ${sessionUrl}\nSpares: answer In on your personal link to claim a spot.`;
}

/**
 * The "Email spares" email: `{ subject, html, text }`. On a capped session it also says
 * what happens if the spots go first, since spots go in the order spares answer.
 */
export function spareAskEmail({ clubName, playerName, session, link, timeZone }) {
  const what = title(session);
  const when = formatWhen(session?.startsAt, timeZone);
  const where = session?.location || '';
  const club = clubName || 'your club';
  const subject = `A spot may be open: ${what}, ${when}`;
  const lead =
    `A spot may be open at ${what}, ${when} — tap In to claim it.` +
    (capped(session)
      ? ' Spots go to spares in the order they answer; if they are gone, you go on the waitlist and get an email if one opens.'
      : '');
  const button = 'Answer In or Out';
  return {
    subject,
    text: emailText({ playerName, lead, what, when, where, button, link, club }),
    html: emailHtml({
      heading: `Hi ${firstName(playerName)}, a spot may be open`,
      lead,
      what,
      when,
      where,
      button,
      link,
      club,
    }),
  };
}

/**
 * The promotion email, sent once by the cron when a waitlisted spare moves into the
 * lineup: `{ subject, html, text }`. The link is there to drop out, so the spot passes on
 * to the next spare rather than going unfilled.
 */
export function promotionEmail({ clubName, playerName, session, link, timeZone }) {
  const what = title(session);
  const when = formatWhen(session?.startsAt, timeZone);
  const where = session?.location || '';
  const club = clubName || 'your club';
  const subject = `A spot opened — you're in for ${what}, ${when}`;
  const lead =
    `A spot opened — you're in for ${what}, ${when}. You were next on the waitlist, so there is nothing else to do. ` +
    "If you can't make it any more, say Out with your link so the next spare gets the spot.";
  const button = 'Change my answer';
  return {
    subject,
    text: emailText({ playerName, lead, what, when, where, button, link, club }),
    html: emailHtml({
      heading: `Hi ${firstName(playerName)}, you're in`,
      lead,
      what,
      when,
      where,
      button,
      link,
      club,
    }),
  };
}

/**
 * WhatsApp click-to-chat. wa.me wants the full international number as bare digits (no
 * '+', spaces or dashes); without a number it opens WhatsApp's contact picker with the
 * text prefilled, which is what the group-chat share uses.
 */
export function whatsappUrl(phone, text) {
  const digits = String(phone || '').replace(/\D/g, '');
  return `https://wa.me/${digits}?text=${encodeURIComponent(text || '')}`;
}

/**
 * An SMS compose link. `?&body=` rather than `?body=` or `&body=`: iOS and Android
 * disagree about the separator, and both accept this form. The leading '+' is kept so an
 * international number still dials.
 */
export function smsUrl(phone, text) {
  const cleaned = String(phone || '').replace(/[^\d+]/g, '');
  return `sms:${cleaned}?&body=${encodeURIComponent(text || '')}`;
}

/**
 * Whether the reminder cron should email this session now: scheduled, not yet reminded,
 * and inside [startsAt - reminderHours, startsAt).
 *
 * reminderHours of 0 or missing means the default rather than "never": the series editor
 * stores a blank field as 0, and an hourly cron with a zero-width window would never fire
 * anyway, so 0 could only ever mean "silently off".
 */
export function dueForReminder(session, now) {
  if (!session || session.status !== 'scheduled' || session.remindedAt) return false;
  const start = toDate(session.startsAt);
  if (!start || Number.isNaN(start.getTime())) return false;
  const nowMs = toDate(now).getTime();
  return reminderDueAt(session).getTime() <= nowMs && nowMs < start.getTime();
}

/** When the automated email goes out for this session, as a Date (for the admin panel). */
export function reminderDueAt(session) {
  const start = toDate(session?.startsAt);
  if (!start) return null;
  const hours = Number(session.reminderHours) > 0 ? Number(session.reminderHours) : DEFAULT_REMINDER_HOURS;
  return new Date(start.getTime() - hours * HOUR_MS);
}
