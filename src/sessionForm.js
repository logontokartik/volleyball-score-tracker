// src/sessionForm.js
//
// The series / one-off session form's state and its conversion to a series document —
// pure, so the invite rules (regular vs spare, the players-needed cap) are unit-tested
// without rendering AdminSessionsEditor or touching Firestore.
import { SESSION_TYPES } from './sessionUtils';

export const DEFAULT_TZ = 'America/New_York';

export function todayStr() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function emptySeriesForm() {
  return {
    type: 'scrimmage',
    title: '',
    weekdays: [],
    startTime: '19:00',
    durationMin: '120',
    location: '',
    timezone: DEFAULT_TZ,
    startDate: todayStr(),
    endDate: '',
    invite: 'roster',
    invitedPlayerIds: [],
    spareIds: [],
    // A string while editing, like the other number fields; '' means no cap.
    playersNeeded: '',
    reminderHours: '24',
    active: true,
  };
}

export function formFromSeries(s) {
  return {
    ...emptySeriesForm(),
    ...s,
    weekdays: [...(s.weekdays || [])],
    invitedPlayerIds: [...(s.invitedPlayerIds || [])],
    spareIds: [...(s.spareIds || [])],
    durationMin: String(s.durationMin ?? ''),
    reminderHours: String(s.reminderHours ?? ''),
    // 0 is how "no cap" is stored; shown as a blank field, not a literal 0 that reads
    // like "nobody needed".
    playersNeeded: Number(s.playersNeeded) > 0 ? String(s.playersNeeded) : '',
  };
}

/**
 * A player's role on the form: 'regular' (in invitedPlayerIds — custom mode only; in
 * roster mode every non-spare player is a regular by default and the list is ignored),
 * 'spare' (in spareIds) or 'none'.
 */
export function inviteRole(form, id) {
  if ((form.spareIds || []).includes(id)) return 'spare';
  if (form.invite === 'custom' && (form.invitedPlayerIds || []).includes(id)) return 'regular';
  return 'none';
}

/**
 * The action label next to a roster player found by the invite editor's search; tapping
 * it makes them a spare if they are not assigned yet.
 *
 * In "Whole roster" a player who is not a club spare is a regular already — invited by
 * the roster itself, not by any list on the form — so the tap takes them OUT of the
 * regulars. "Add as spare" would read as inviting someone new; "Move to spares" says
 * what actually happens.
 */
export function searchPickLabel(form, player) {
  const role = inviteRole(form, player.id);
  if (role === 'regular') return 'Regular';
  if (role === 'spare') return 'Spare ✓';
  if (form.invite !== 'custom' && !player.isSpare) return 'Move to spares';
  return 'Add as spare';
}

/**
 * The form's `{ invitedPlayerIds, spareIds }` with `id` set to `role`. The two lists are
 * kept mutually exclusive here, at the point of the tap, so what the admin sees is what is
 * saved — resolveInvite would otherwise quietly treat a both-listed player as a regular.
 * Order is kept and a newly added id goes on the end (the editor lists spares in the
 * order they were added).
 */
export function withInviteRole(form, id, role) {
  const invited = (form.invitedPlayerIds || []).filter((x) => x !== id);
  const spares = (form.spareIds || []).filter((x) => x !== id);
  if (role === 'regular') invited.push(id);
  if (role === 'spare') spares.push(id);
  return { invitedPlayerIds: invited, spareIds: spares };
}

/**
 * Who the "Whole roster" mode's Spares section lists: the club's spares (`isSpare`, who
 * the roster invite leaves out) plus anyone already in this form's spareIds — a regular
 * roster player asked as a spare on this series, or an id whose player has since been
 * flagged. Players in spareIds come first, in their order, then the remaining club spares
 * in roster order.
 */
export function spareSectionPlayers(players, spareIds) {
  const byId = new Map((players || []).map((p) => [p.id, p]));
  const listed = (spareIds || []).map((id) => byId.get(id)).filter(Boolean);
  const listedSet = new Set(listed.map((p) => p.id));
  return [...listed, ...(players || []).filter((p) => p.isSpare === true && !listedSet.has(p.id))];
}

/** The document written for a series, from the form. `error` is '' when valid, else a message. */
export function seriesFromForm(form) {
  const custom = form.invite === 'custom';
  const invitedPlayerIds = custom ? [...new Set(form.invitedPlayerIds || [])] : [];
  const invitedSet = new Set(invitedPlayerIds);
  const neededText = String(form.playersNeeded ?? '').trim();
  const series = {
    type: SESSION_TYPES.includes(form.type) ? form.type : 'scrimmage',
    title: form.title.trim(),
    weekdays: [...new Set(form.weekdays.map(Number))].sort((a, b) => a - b),
    startTime: form.startTime,
    durationMin: Number(form.durationMin) || 0,
    location: form.location.trim(),
    timezone: form.timezone.trim() || DEFAULT_TZ,
    startDate: form.startDate,
    endDate: form.endDate || '',
    invite: custom ? 'custom' : 'roster',
    invitedPlayerIds,
    // Written in both modes (see buildSessionFromSeries). A regular is never also a spare.
    spareIds: [...new Set(form.spareIds || [])].filter((id) => !invitedSet.has(id)),
    // Always a number: 0 is "no cap", so readers never have to tell '' from null from 0.
    playersNeeded: neededText ? Number(neededText) : 0,
    reminderHours: Number(form.reminderHours) || 0,
    active: form.active !== false,
  };
  let error = '';
  if (!series.weekdays.length) error = 'Pick at least one weekday.';
  else if (!/^\d{1,2}:\d{2}$/.test(series.startTime)) error = 'Pick a start time.';
  else if (!series.startDate) error = 'Pick a start date.';
  else if (series.endDate && series.endDate < series.startDate) error = 'The end date is before the start date.';
  else if (custom && !series.invitedPlayerIds.length) error = 'Pick at least one regular player.';
  else if (!Number.isInteger(series.playersNeeded) || series.playersNeeded < 0) {
    error = 'Players needed must be a whole number, or blank for no limit.';
  } else {
    // An unknown zone makes Intl throw deep inside the recurrence engine; catch it here
    // where the message can say which field is wrong.
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: series.timezone });
    } catch {
      error = `"${series.timezone}" is not a time zone name (e.g. America/New_York).`;
    }
  }
  return { series, error };
}

/** The invite part of a series' summary line, e.g. " · 9 invited · 3 spares · 12 needed". */
export function inviteSummary(s) {
  const parts = [
    s.invite === 'custom' ? `${(s.invitedPlayerIds || []).length} invited` : 'whole roster',
  ];
  const spares = (s.spareIds || []).length;
  if (spares) parts.push(`${spares} ${spares === 1 ? 'spare' : 'spares'}`);
  if (Number(s.playersNeeded) > 0) parts.push(`${s.playersNeeded} needed`);
  return parts.map((p) => ` · ${p}`).join('');
}
