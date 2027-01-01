// src/AdminSessionsEditor.js
//
// Admin › Sessions: recurring series and one-off sessions.
//
// A series is only the rule; players see the dated session documents it materialises.
// The daily cron (api/sync-sessions.js) keeps those topped up, but waiting up to a day
// after "Save" for anything to appear would look broken, so every save here runs the same
// planSeriesSync immediately and commits the series and its session changes in ONE batch —
// the rule and its occurrences can never be observed out of step.
//
// Styled for the admin page's light surface, like the other Admin* editors.
import React, { useEffect, useMemo, useState } from 'react';
import {
  Timestamp,
  doc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { db } from './firebase';
import { useAuth } from './AuthContext';
import { useClub } from './ClubContext';
import { rsvpsCol, seriesCol, seriesDoc, sessionDoc, sessionsCol } from './clubPaths';
import { SESSION_TYPES, TYPE_META, buildSessionFromSeries, planSeriesSync } from './sessionUtils';
import { useClubPlayerList, useClubSeries } from './useClubSessions';
import ConfirmDialog from './components/ConfirmDialog';
import SessionInviteFields from './SessionInviteFields';
import { emptySeriesForm, formFromSeries, inviteSummary, seriesFromForm, todayStr } from './sessionForm';

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const WEEKDAYS_LONG = ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'];
// The zones a New England club might plausibly need; the field still accepts any IANA name.
const ZONE_SUGGESTIONS = ['America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles'];

const inputCls = 'border border-gray-300 p-2 rounded w-full min-h-[44px] bg-white';
const labelCls = 'block text-sm font-medium text-gray-700 mb-1';
const btnCls =
  'text-sm bg-white border px-3 py-2 rounded-lg min-h-[44px] hover:bg-gray-50 disabled:opacity-50';
const primaryCls =
  'text-sm bg-gray-900 text-white px-4 py-2 rounded-lg min-h-[44px] font-semibold hover:bg-gray-800 disabled:opacity-50';

/** Queue a planSeriesSync result onto a batch, converting Dates to client Timestamps. */
function applyPlan(batch, clubId, plan) {
  for (const { id, data } of plan.create) {
    batch.set(sessionDoc(clubId, id), {
      ...data,
      startsAt: Timestamp.fromDate(data.startsAt),
      createdAt: serverTimestamp(),
    });
  }
  for (const { id, data } of plan.update) {
    batch.update(
      sessionDoc(clubId, id),
      data.startsAt ? { ...data, startsAt: Timestamp.fromDate(data.startsAt) } : data
    );
  }
  for (const id of plan.delete) batch.delete(sessionDoc(clubId, id));
}

// Comfortably under Firestore's 500-writes-per-batch cap.
const MAX_BATCH_OPS = 450;

/**
 * Delete the `rsvps` of sessions that a plan just deleted. Session ids are deterministic
 * (`${seriesId}_YYYYMMDD`), so answers left behind would reappear the moment the same date
 * is recreated — pause then resume, or a weekday removed and re-added — showing players
 * "In" for a session they never answered. Firestore does not cascade deletes, hence this.
 *
 * Run AFTER the main batch has committed: if it fails, the worst case is orphans under
 * sessions that no longer exist (the old behaviour), never answers wiped from sessions
 * that are still on. Separate batches because a roster's worth of answers on eight dates
 * can exceed one batch's cap.
 */
async function deleteRsvpsOf(clubId, sessionIds) {
  const snaps = await Promise.all(sessionIds.map((id) => getDocs(rsvpsCol(clubId, id))));
  const refs = snaps.flatMap((snap) => snap.docs.map((d) => d.ref));
  for (let i = 0; i < refs.length; i += MAX_BATCH_OPS) {
    const batch = writeBatch(db);
    for (const ref of refs.slice(i, i + MAX_BATCH_OPS)) batch.delete(ref);
    await batch.commit();
  }
}

async function existingSessionsOf(clubId, seriesId) {
  const snap = await getDocs(query(sessionsCol(clubId), where('seriesId', '==', seriesId)));
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

function errorText(err) {
  return err?.code === 'permission-denied'
    ? 'Firestore refused that change. Writing sessions needs an admin membership in this club.'
    : err?.message || 'Request failed.';
}

function describeSeries(s) {
  const days = (s.weekdays || []).map((d) => WEEKDAYS_LONG[d]).join(', ');
  const [h, m] = String(s.startTime || '').split(':').map(Number);
  const time = Number.isFinite(h)
    ? `${((h + 11) % 12) + 1}:${String(m || 0).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`
    : '';
  return [days, time, s.location].filter(Boolean).join(' · ');
}

/** Fields both forms share: type, title, time, duration, location, invites, reminder. */
function CommonFields({ form, setField, update, players, idPrefix }) {
  return (
    <>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label className={labelCls} htmlFor={`${idPrefix}-type`}>Type</label>
          <select
            id={`${idPrefix}-type`}
            className={inputCls}
            value={form.type}
            onChange={(e) => setField('type', e.target.value)}
          >
            {SESSION_TYPES.map((t) => (
              <option key={t} value={t}>
                {TYPE_META[t].label}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className={labelCls} htmlFor={`${idPrefix}-title`}>Title</label>
          <input
            id={`${idPrefix}-title`}
            className={inputCls}
            value={form.title}
            placeholder={TYPE_META[form.type]?.label}
            onChange={(e) => setField('title', e.target.value)}
          />
        </div>
        <div>
          <label className={labelCls} htmlFor={`${idPrefix}-time`}>Start time</label>
          <input
            id={`${idPrefix}-time`}
            type="time"
            className={inputCls}
            value={form.startTime}
            onChange={(e) => setField('startTime', e.target.value)}
          />
        </div>
        <div>
          <label className={labelCls} htmlFor={`${idPrefix}-duration`}>Duration (minutes)</label>
          <input
            id={`${idPrefix}-duration`}
            type="number"
            min={0}
            className={inputCls}
            value={form.durationMin}
            onChange={(e) => setField('durationMin', e.target.value)}
          />
        </div>
        <div>
          <label className={labelCls} htmlFor={`${idPrefix}-location`}>Location</label>
          <input
            id={`${idPrefix}-location`}
            className={inputCls}
            value={form.location}
            onChange={(e) => setField('location', e.target.value)}
          />
        </div>
        <div>
          <label className={labelCls} htmlFor={`${idPrefix}-tz`}>Time zone</label>
          <input
            id={`${idPrefix}-tz`}
            className={inputCls}
            list="session-zone-suggestions"
            value={form.timezone}
            onChange={(e) => setField('timezone', e.target.value)}
          />
        </div>
        <div>
          <label className={labelCls} htmlFor={`${idPrefix}-reminder`}>Reminder (hours before)</label>
          <input
            id={`${idPrefix}-reminder`}
            type="number"
            min={0}
            className={inputCls}
            value={form.reminderHours}
            onChange={(e) => setField('reminderHours', e.target.value)}
          />
        </div>
      </div>
      <SessionInviteFields
        form={form}
        setField={setField}
        update={update}
        players={players}
        idPrefix={idPrefix}
      />
    </>
  );
}

function SeriesForm({ initial, seriesId, players, onSaved, onCancel }) {
  const { clubId } = useClub();
  const { user } = useAuth();
  const [form, setForm] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const setField = (key, value) => setForm((f) => ({ ...f, [key]: value }));
  const update = (fn) => setForm((f) => ({ ...f, ...fn(f) }));

  const toggleDay = (d) =>
    setField('weekdays', form.weekdays.includes(d) ? form.weekdays.filter((x) => x !== d) : [...form.weekdays, d]);

  const save = async () => {
    const { series, error: invalid } = seriesFromForm(form);
    if (invalid) {
      setError(invalid);
      return;
    }
    setBusy(true);
    setError('');
    try {
      const ref = seriesId ? seriesDoc(clubId, seriesId) : doc(seriesCol(clubId));
      const existing = seriesId ? await existingSessionsOf(clubId, ref.id) : [];
      const plan = planSeriesSync({ series, seriesId: ref.id, existingSessions: existing, now: new Date() });
      const batch = writeBatch(db);
      batch.set(
        ref,
        seriesId ? series : { ...series, createdAt: serverTimestamp(), createdBy: user?.uid || '' },
        { merge: true }
      );
      applyPlan(batch, clubId, plan);
      await batch.commit();
      await deleteRsvpsOf(clubId, plan.delete);
      onSaved(
        `Saved. ${plan.create.length} session${plan.create.length === 1 ? '' : 's'} added, ${plan.update.length} updated, ${plan.delete.length} removed.`
      );
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-3 space-y-4 rounded-lg border border-gray-200 bg-gray-50 p-3">
      <fieldset>
        <legend className={labelCls}>Weekdays</legend>
        <div className="flex flex-wrap gap-1.5">
          {WEEKDAYS.map((label, d) => {
            const on = form.weekdays.includes(d);
            return (
              <button
                key={label}
                type="button"
                aria-pressed={on}
                onClick={() => toggleDay(d)}
                className={`min-h-[44px] min-w-[52px] px-2 rounded-lg border text-sm font-semibold ${
                  on ? 'bg-gray-900 text-white border-gray-900' : 'bg-white border-gray-300 text-gray-700'
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>
      </fieldset>
      <CommonFields form={form} setField={setField} update={update} players={players} idPrefix="series" />
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label className={labelCls} htmlFor="series-start">Start date</label>
          <input
            id="series-start"
            type="date"
            className={inputCls}
            value={form.startDate}
            onChange={(e) => setField('startDate', e.target.value)}
          />
        </div>
        <div>
          <label className={labelCls} htmlFor="series-end">End date (optional)</label>
          <input
            id="series-end"
            type="date"
            className={inputCls}
            value={form.endDate}
            onChange={(e) => setField('endDate', e.target.value)}
          />
        </div>
      </div>
      <p className="text-xs text-gray-500">
        Sessions are created eight weeks ahead and topped up daily. Changing the series updates
        future dates, except any you edited individually; past dates are never changed.
      </p>
      {error && <p className="text-sm text-red-700">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={save} disabled={busy} className={primaryCls}>
          {busy ? 'Saving…' : seriesId ? 'Save series' : 'Create series'}
        </button>
        <button type="button" onClick={onCancel} disabled={busy} className={btnCls}>
          Cancel
        </button>
      </div>
    </div>
  );
}

function OneOffForm({ players, onSaved, onCancel }) {
  const { clubId } = useClub();
  const [form, setForm] = useState(() => ({ ...emptySeriesForm(), date: todayStr() }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const setField = (key, value) => setForm((f) => ({ ...f, [key]: value }));
  const update = (fn) => setForm((f) => ({ ...f, ...fn(f) }));

  const save = async () => {
    // The series validator with a stand-in weekday: the date field replaces the
    // recurrence, and everything else (time, invites, the cap, the zone) is checked the
    // same way for both forms.
    const { series, error: invalid } = seriesFromForm({ ...form, weekdays: [0] });
    if (!form.date) {
      setError('Pick a date.');
      return;
    }
    if (invalid) {
      setError(invalid);
      return;
    }
    let data;
    try {
      // Reuses the series builder with no series id, so a one-off has exactly the shape
      // of a series occurrence. `seriesId: ''` is what keeps every sync away from it.
      data = buildSessionFromSeries(series, '', form.date);
    } catch {
      data = null;
    }
    if (!data?.startsAt) {
      setError('Check the date, time and time zone.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await setDoc(doc(sessionsCol(clubId)), {
        ...data,
        startsAt: Timestamp.fromDate(data.startsAt),
        createdAt: serverTimestamp(),
      });
      onSaved('Session added.');
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-3 space-y-4 rounded-lg border border-gray-200 bg-gray-50 p-3">
      <div className="sm:w-1/2">
        <label className={labelCls} htmlFor="oneoff-date">Date</label>
        <input
          id="oneoff-date"
          type="date"
          className={inputCls}
          value={form.date}
          onChange={(e) => setField('date', e.target.value)}
        />
      </div>
      <CommonFields form={form} setField={setField} update={update} players={players} idPrefix="oneoff" />
      {error && <p className="text-sm text-red-700">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={save} disabled={busy} className={primaryCls}>
          {busy ? 'Saving…' : 'Add session'}
        </button>
        <button type="button" onClick={onCancel} disabled={busy} className={btnCls}>
          Cancel
        </button>
      </div>
    </div>
  );
}

export default function AdminSessionsEditor() {
  const { clubId, isClubAdmin } = useClub();
  const { series, loading, error: listError } = useClubSeries(clubId);
  const { players } = useClubPlayerList(clubId);
  // 'new' | 'oneoff' | a series id | null
  const [open, setOpen] = useState(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState('');
  const [pendingDelete, setPendingDelete] = useState(null);

  const seriesById = useMemo(() => new Map(series.map((s) => [s.id, s])), [series]);

  // The Schedule's "Manage sessions" link lands on /admin#sessions. The router does not
  // scroll to hashes, and this section sits below the tournament forms.
  useEffect(() => {
    if (window.location.hash === '#sessions') {
      document.getElementById('sessions')?.scrollIntoView({ block: 'start' });
    }
  }, []);

  const done = (message) => {
    setOpen(null);
    setNotice(message);
  };

  // Pause and resume are a series save with only `active` flipped, so they go through the
  // same sync: pausing takes down every future non-edited date, resuming recreates them.
  const setActive = async (s, active) => {
    setBusyId(s.id);
    setError('');
    setNotice('');
    try {
      const { id, createdAt, createdBy, ...rule } = s;
      const next = { ...rule, active };
      const existing = await existingSessionsOf(clubId, id);
      const plan = planSeriesSync({ series: next, seriesId: id, existingSessions: existing, now: new Date() });
      const batch = writeBatch(db);
      batch.update(seriesDoc(clubId, id), { active });
      applyPlan(batch, clubId, plan);
      await batch.commit();
      await deleteRsvpsOf(clubId, plan.delete);
      setNotice(active ? `Resumed — ${plan.create.length} sessions added.` : `Paused — ${plan.delete.length} upcoming sessions removed.`);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusyId('');
    }
  };

  // Deleting a series takes its future non-edited sessions with it — exactly what a
  // paused series' sync removes — and leaves past and hand-edited dates, which are
  // history (scores, attendance) or deliberate one-off changes, as standalone sessions.
  const deleteSeries = async () => {
    const s = pendingDelete;
    if (!s) return;
    setBusyId(s.id);
    setError('');
    try {
      const existing = await existingSessionsOf(clubId, s.id);
      const plan = planSeriesSync({
        series: { ...s, active: false },
        seriesId: s.id,
        existingSessions: existing,
        now: new Date(),
      });
      const batch = writeBatch(db);
      for (const id of plan.delete) batch.delete(sessionDoc(clubId, id));
      batch.delete(seriesDoc(clubId, s.id));
      await batch.commit();
      await deleteRsvpsOf(clubId, plan.delete);
      setPendingDelete(null);
      setNotice(`Deleted "${s.title || TYPE_META[s.type]?.label}" and ${plan.delete.length} upcoming sessions.`);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusyId('');
    }
  };

  return (
    <div id="sessions" className="p-4 border rounded-lg bg-white shadow-sm scroll-mt-20">
      <datalist id="session-zone-suggestions">
        {ZONE_SUGGESTIONS.map((z) => (
          <option key={z} value={z} />
        ))}
      </datalist>
      <ConfirmDialog
        open={!!pendingDelete}
        title={`Delete "${pendingDelete?.title || TYPE_META[pendingDelete?.type]?.label || 'series'}"?`}
        busy={busyId === pendingDelete?.id}
        onConfirm={deleteSeries}
        onCancel={() => setPendingDelete(null)}
      >
        <p>Upcoming dates from this series are removed, along with the answers players gave for them.</p>
        <p>Past dates and any date you edited individually are kept.</p>
      </ConfirmDialog>

      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2 mb-3">
        <div>
          <h3 className="text-lg font-bold">Sessions</h3>
          <p className="text-sm text-gray-600">
            Recurring scrimmages, practices and drop-ins, plus one-off dates. Players see them on
            the Schedule tab.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setOpen((cur) => (cur === 'new' ? null : 'new'))}
            disabled={!isClubAdmin}
            className={btnCls}
          >
            New series
          </button>
          <button
            type="button"
            onClick={() => setOpen((cur) => (cur === 'oneoff' ? null : 'oneoff'))}
            disabled={!isClubAdmin}
            className={btnCls}
          >
            Add one-off session
          </button>
        </div>
      </div>

      {notice && <p className="mb-3 text-sm text-green-700">{notice}</p>}
      {(error || listError) && <p className="mb-3 text-sm text-red-700">{error || listError}</p>}

      {open === 'new' && (
        <SeriesForm
          initial={emptySeriesForm()}
          players={players}
          onSaved={done}
          onCancel={() => setOpen(null)}
        />
      )}
      {open === 'oneoff' && <OneOffForm players={players} onSaved={done} onCancel={() => setOpen(null)} />}

      {loading ? (
        <p className="text-sm text-gray-600">Loading…</p>
      ) : series.length === 0 ? (
        <p className="mt-3 text-sm text-gray-600">No recurring series yet.</p>
      ) : (
        <ul className="mt-3 divide-y">
          {series.map((s) => (
            <li key={s.id} className="py-3">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                <div>
                  <div className="font-medium">
                    {s.title || TYPE_META[s.type]?.label}
                    <span className="ml-2 text-xs text-gray-500">{TYPE_META[s.type]?.label}</span>
                    {s.active === false && (
                      <span className="ml-2 text-xs font-semibold text-amber-700">Paused</span>
                    )}
                  </div>
                  <div className="text-xs text-gray-500">
                    {describeSeries(s)}
                    {s.endDate ? ` · until ${s.endDate}` : ''}
                    {inviteSummary(s)}
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => setOpen((cur) => (cur === s.id ? null : s.id))}
                    disabled={!isClubAdmin}
                    className={btnCls}
                  >
                    {open === s.id ? 'Close' : 'Edit'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setActive(s, s.active === false)}
                    disabled={!isClubAdmin || busyId === s.id}
                    className={btnCls}
                  >
                    {s.active === false ? 'Resume' : 'Pause'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setPendingDelete(s)}
                    disabled={!isClubAdmin || busyId === s.id}
                    className="text-sm bg-white border border-red-300 text-red-700 px-3 py-2 rounded-lg min-h-[44px] hover:bg-red-50 disabled:opacity-50"
                  >
                    Delete
                  </button>
                </div>
              </div>
              {open === s.id && seriesById.get(s.id) && (
                <SeriesForm
                  key={s.id}
                  initial={formFromSeries(seriesById.get(s.id))}
                  seriesId={s.id}
                  players={players}
                  onSaved={done}
                  onCancel={() => setOpen(null)}
                />
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
