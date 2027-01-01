import {
  zonedWallTimeToDate,
  occurrencesBetween,
  sessionIdFor,
  buildSessionFromSeries,
  planSeriesSync,
  rsvpCounts,
  resolveInvitedIds,
  resolveInvite,
  sessionLineup,
  waitlistResets,
  spareAnswerWaitlisted,
  answerRespondedAt,
  lineupWithAnswer,
  lineupPosition,
  weekdayOf,
  TYPE_META,
  DEFAULT_TIMEZONE,
} from './sessionUtils';

const NY = 'America/New_York';

const localTime = (date) =>
  new Intl.DateTimeFormat('en-US', { timeZone: NY, hourCycle: 'h23', hour: '2-digit', minute: '2-digit' }).format(date);

const baseSeries = {
  type: 'scrimmage',
  title: 'Tuesday Scrimmage',
  weekdays: [2],
  startTime: '19:15',
  durationMin: 120,
  location: 'Main Gym',
  timezone: NY,
  startDate: '2026-12-01',
  endDate: '',
  invite: 'roster',
  invitedPlayerIds: [],
  reminderHours: 24,
  active: true,
};

// Turn a plan's creates into stored sessions, the way a caller would after committing.
const materialise = (plan) => plan.create.map(({ id, data }) => ({ id, ...data }));

describe('zonedWallTimeToDate', () => {
  test('converts EST and EDT wall times to the right instants', () => {
    expect(zonedWallTimeToDate('2026-12-22', '19:15', NY).toISOString()).toBe('2026-12-23T00:15:00.000Z');
    expect(zonedWallTimeToDate('2027-06-15', '19:15', NY).toISOString()).toBe('2027-06-15T23:15:00.000Z');
  });

  test('spring-forward day (2027-03-14) keeps 19:15 local', () => {
    const d = zonedWallTimeToDate('2027-03-14', '19:15', NY);
    expect(d.toISOString()).toBe('2027-03-14T23:15:00.000Z');
    expect(localTime(d)).toBe('19:15');
    // The day before is still EST.
    expect(zonedWallTimeToDate('2027-03-13', '19:15', NY).toISOString()).toBe('2027-03-14T00:15:00.000Z');
  });

  test('fall-back day (2026-11-01) keeps 19:15 local', () => {
    const d = zonedWallTimeToDate('2026-11-01', '19:15', NY);
    expect(d.toISOString()).toBe('2026-11-02T00:15:00.000Z');
    expect(localTime(d)).toBe('19:15');
    expect(zonedWallTimeToDate('2026-10-31', '19:15', NY).toISOString()).toBe('2026-10-31T23:15:00.000Z');
  });

  test('a weekly series stays at 19:15 local across both transitions', () => {
    const sundays = { ...baseSeries, weekdays: [0], startDate: '2026-10-01' };
    for (const date of occurrencesBetween(sundays, '2026-10-18', '2027-03-28')) {
      expect(localTime(zonedWallTimeToDate(date, '19:15', NY))).toBe('19:15');
    }
  });
});

describe('occurrencesBetween', () => {
  test('weekday is taken from the calendar date', () => {
    expect(weekdayOf('2026-12-22')).toBe(2);
    expect(weekdayOf('2027-03-14')).toBe(0);
  });

  test('multiple weekdays, in date order', () => {
    const s = { ...baseSeries, weekdays: [2, 4] };
    expect(occurrencesBetween(s, '2026-12-20', '2026-12-31')).toEqual([
      '2026-12-22',
      '2026-12-24',
      '2026-12-29',
      '2026-12-31',
    ]);
  });

  test('endDate is inclusive', () => {
    const s = { ...baseSeries, endDate: '2026-12-29' };
    expect(occurrencesBetween(s, '2026-12-20', '2027-01-31')).toEqual(['2026-12-22', '2026-12-29']);
  });

  test('startDate in the future clips the range', () => {
    const s = { ...baseSeries, startDate: '2027-01-12' };
    expect(occurrencesBetween(s, '2026-12-20', '2027-01-20')).toEqual(['2027-01-12', '2027-01-19']);
  });

  test('no weekdays, or an inverted range, yields nothing', () => {
    expect(occurrencesBetween({ ...baseSeries, weekdays: [] }, '2026-12-20', '2027-01-20')).toEqual([]);
    expect(occurrencesBetween(baseSeries, '2027-01-20', '2026-12-20')).toEqual([]);
  });
});

describe('session building', () => {
  test('deterministic id', () => {
    expect(sessionIdFor('abc', '2026-12-22')).toBe('abc_20261222');
  });

  test('roster series stores invite roster and resolves against current players', () => {
    const s = buildSessionFromSeries(baseSeries, 'ser1', '2026-12-22');
    expect(s).toMatchObject({
      seriesId: 'ser1',
      occurrenceDate: '2026-12-22',
      type: 'scrimmage',
      title: 'Tuesday Scrimmage',
      status: 'scheduled',
      edited: false,
      score: null,
      remindedAt: null,
      invite: 'roster',
      invitedPlayerIds: [],
      lightPlayerIds: [],
      darkPlayerIds: [],
    });
    expect(s.startsAt.toISOString()).toBe('2026-12-23T00:15:00.000Z');
    expect(resolveInvitedIds(s, ['p1', 'p2'])).toEqual(['p1', 'p2']);
  });

  test('every session stores the zone its start time was set in', () => {
    const chicago = buildSessionFromSeries({ ...baseSeries, timezone: 'America/Chicago' }, 'ser1', '2026-12-22');
    expect(chicago.timezone).toBe('America/Chicago');
    expect(chicago.startsAt.toISOString()).toBe('2026-12-23T01:15:00.000Z');
  });

  test('a series with no timezone defaults to New York, never the host zone', () => {
    const { timezone, ...noZone } = baseSeries;
    const s = buildSessionFromSeries(noZone, 'ser1', '2026-12-22');
    expect(DEFAULT_TIMEZONE).toBe(NY);
    expect(s.timezone).toBe(NY);
    expect(s.startsAt.toISOString()).toBe('2026-12-23T00:15:00.000Z');
    expect(zonedWallTimeToDate('2026-12-22', '19:15', undefined).toISOString()).toBe('2026-12-23T00:15:00.000Z');
  });

  test('custom series copies the picked players', () => {
    const s = buildSessionFromSeries({ ...baseSeries, invite: 'custom', invitedPlayerIds: ['p3'] }, 'ser1', '2026-12-22');
    expect(s.invite).toBe('custom');
    expect(resolveInvitedIds(s, ['p1', 'p2'])).toEqual(['p3']);
  });

  test('TYPE_META covers every type', () => {
    for (const t of ['scrimmage', 'practice', 'dropin', 'event']) {
      expect(TYPE_META[t]).toEqual(expect.objectContaining({ label: expect.any(String), plural: expect.any(String), accent: expect.any(String) }));
    }
  });
});

describe('planSeriesSync', () => {
  // Sunday 2026-12-20, 15:00 New York.
  const now = new Date('2026-12-20T20:00:00Z');

  test('creates 8 weeks of occurrences from today in the series zone', () => {
    const plan = planSeriesSync({ series: baseSeries, seriesId: 'ser1', existingSessions: [], now });
    expect(plan.create.map((c) => c.id)).toEqual([
      'ser1_20261222',
      'ser1_20261229',
      'ser1_20270105',
      'ser1_20270112',
      'ser1_20270119',
      'ser1_20270126',
      'ser1_20270202',
      'ser1_20270209',
    ]);
    expect(plan.update).toEqual([]);
    expect(plan.delete).toEqual([]);
  });

  test('skips an occurrence today whose start time has passed', () => {
    const sunday = { ...baseSeries, weekdays: [0], startTime: '10:00' };
    const plan = planSeriesSync({ series: sunday, seriesId: 's', existingSessions: [], now, weeksAhead: 1 });
    expect(plan.create.map((c) => c.id)).toEqual(['s_20261227']);
  });

  test('is idempotent: re-running on its own output changes nothing', () => {
    const first = planSeriesSync({ series: baseSeries, seriesId: 'ser1', existingSessions: [], now });
    const again = planSeriesSync({ series: baseSeries, seriesId: 'ser1', existingSessions: materialise(first), now });
    expect(again).toEqual({ create: [], update: [], delete: [] });
  });

  test('accepts Timestamp-like startsAt values from Firestore', () => {
    const first = planSeriesSync({ series: baseSeries, seriesId: 'ser1', existingSessions: [], now });
    const stored = materialise(first).map((s) => {
      const d = s.startsAt;
      return { ...s, startsAt: { toDate: () => d } };
    });
    expect(planSeriesSync({ series: baseSeries, seriesId: 'ser1', existingSessions: stored, now })).toEqual({
      create: [],
      update: [],
      delete: [],
    });
  });

  test('protects past and edited sessions, and ignores other series', () => {
    const past = {
      ...buildSessionFromSeries(baseSeries, 'ser1', '2026-12-15'),
      id: 'ser1_20261215',
      score: { light: 25, dark: 20 },
    };
    const edited = {
      ...buildSessionFromSeries(baseSeries, 'ser1', '2026-12-22'),
      id: 'ser1_20261222',
      edited: true,
      location: 'Annex',
    };
    const other = { ...buildSessionFromSeries(baseSeries, 'ser2', '2026-12-24'), id: 'ser2_20261224' };
    const changed = { ...baseSeries, title: 'Renamed', weekdays: [3] };
    const plan = planSeriesSync({ series: changed, seriesId: 'ser1', existingSessions: [past, edited, other], now });
    const touched = [...plan.create.map((c) => c.id), ...plan.update.map((u) => u.id), ...plan.delete];
    expect(touched).not.toContain('ser1_20261215');
    expect(touched).not.toContain('ser1_20261222');
    expect(touched).not.toContain('ser2_20261224');
  });

  test('does not recreate over an edited session with the same id', () => {
    const edited = { ...buildSessionFromSeries(baseSeries, 'ser1', '2026-12-22'), id: 'ser1_20261222', edited: true };
    const plan = planSeriesSync({ series: baseSeries, seriesId: 'ser1', existingSessions: [edited], now });
    expect(plan.create.map((c) => c.id)).not.toContain('ser1_20261222');
  });

  test('deletes future sessions on a removed weekday and creates the new ones', () => {
    const twoDays = { ...baseSeries, weekdays: [2, 4] };
    const existing = materialise(planSeriesSync({ series: twoDays, seriesId: 'ser1', existingSessions: [], now }));
    const plan = planSeriesSync({ series: baseSeries, seriesId: 'ser1', existingSessions: existing, now });
    expect(plan.create).toEqual([]);
    expect(plan.update).toEqual([]);
    expect(plan.delete).toHaveLength(8);
    expect(plan.delete.every((id) => weekdayOf(existing.find((s) => s.id === id).occurrenceDate) === 4)).toBe(true);
  });

  test('inactive series deletes every future non-edited session', () => {
    const existing = materialise(planSeriesSync({ series: baseSeries, seriesId: 'ser1', existingSessions: [], now }));
    existing[1] = { ...existing[1], edited: true };
    const plan = planSeriesSync({ series: { ...baseSeries, active: false }, seriesId: 'ser1', existingSessions: existing, now });
    expect(plan.create).toEqual([]);
    expect(plan.delete).toHaveLength(7);
    expect(plan.delete).not.toContain(existing[1].id);
  });

  test('a title change updates only the title on future sessions', () => {
    const existing = materialise(planSeriesSync({ series: baseSeries, seriesId: 'ser1', existingSessions: [], now }));
    const plan = planSeriesSync({ series: { ...baseSeries, title: 'Open Scrimmage' }, seriesId: 'ser1', existingSessions: existing, now });
    expect(plan.create).toEqual([]);
    expect(plan.delete).toEqual([]);
    expect(plan.update).toHaveLength(8);
    expect(plan.update.every((u) => JSON.stringify(u.data) === JSON.stringify({ title: 'Open Scrimmage' }))).toBe(true);
  });

  test('a time change moves startsAt; switching to custom invite updates invite fields', () => {
    const existing = materialise(planSeriesSync({ series: baseSeries, seriesId: 'ser1', existingSessions: [], now }));
    const changed = { ...baseSeries, startTime: '18:00', invite: 'custom', invitedPlayerIds: ['p1'] };
    const plan = planSeriesSync({ series: changed, seriesId: 'ser1', existingSessions: existing, now });
    expect(plan.update[0].data.startsAt.toISOString()).toBe('2026-12-22T23:00:00.000Z');
    expect(plan.update[0].data).toMatchObject({ invite: 'custom', invitedPlayerIds: ['p1'] });
  });

  test('endDate shortening deletes occurrences after it', () => {
    const existing = materialise(planSeriesSync({ series: baseSeries, seriesId: 'ser1', existingSessions: [], now }));
    const plan = planSeriesSync({ series: { ...baseSeries, endDate: '2026-12-29' }, seriesId: 'ser1', existingSessions: existing, now });
    expect(plan.delete).toHaveLength(6);
    expect(plan.delete).not.toContain('ser1_20261229');
  });

  test('a zone change updates timezone and startsAt on future sessions', () => {
    const existing = materialise(planSeriesSync({ series: baseSeries, seriesId: 'ser1', existingSessions: [], now }));
    const plan = planSeriesSync({ series: { ...baseSeries, timezone: 'America/Denver' }, seriesId: 'ser1', existingSessions: existing, now });
    expect(plan.update).toHaveLength(8);
    expect(plan.update[0].data.timezone).toBe('America/Denver');
    expect(plan.update[0].data.startsAt.toISOString()).toBe('2026-12-23T02:15:00.000Z');
  });

  test('a session stored without a timezone gets it backfilled', () => {
    const existing = materialise(planSeriesSync({ series: baseSeries, seriesId: 'ser1', existingSessions: [], now })).map(
      ({ timezone, ...rest }) => rest
    );
    const plan = planSeriesSync({ series: baseSeries, seriesId: 'ser1', existingSessions: existing, now });
    expect(plan.update.every((u) => JSON.stringify(u.data) === JSON.stringify({ timezone: NY }))).toBe(true);
  });

  test('keeps valid occurrences beyond a shrunken window', () => {
    const existing = materialise(planSeriesSync({ series: baseSeries, seriesId: 'ser1', existingSessions: [], now }));
    const plan = planSeriesSync({ series: baseSeries, seriesId: 'ser1', existingSessions: existing, now, weeksAhead: 2 });
    expect(plan).toEqual({ create: [], update: [], delete: [] });
  });
});

describe('rsvpCounts', () => {
  test('counts in/out from all rsvps and unknown from invited only', () => {
    const c = rsvpCounts({
      invitedIds: ['a', 'b', 'c', 'd'],
      rsvps: [
        { playerId: 'a', status: 'in' },
        { playerId: 'b', status: 'out' },
        { playerId: 'x', status: 'in' },
      ],
    });
    expect(c).toEqual({
      in: 2,
      out: 1,
      unknown: 2,
      inIds: ['a', 'x'],
      outIds: ['b'],
      unknownIds: ['c', 'd'],
    });
  });
});

describe('spare fields on sessions', () => {
  test('spareIds (deduped, order kept) and playersNeeded are copied in both invite modes', () => {
    const roster = buildSessionFromSeries({ ...baseSeries, spareIds: ['s2', 's1', 's2', ''], playersNeeded: 12 }, 'ser1', '2026-12-22');
    expect(roster).toMatchObject({ invite: 'roster', invitedPlayerIds: [], spareIds: ['s2', 's1'], playersNeeded: 12 });
    const custom = buildSessionFromSeries(
      { ...baseSeries, invite: 'custom', invitedPlayerIds: ['p1'], spareIds: ['s1'], playersNeeded: 6 },
      'ser1',
      '2026-12-22'
    );
    expect(custom).toMatchObject({ invite: 'custom', invitedPlayerIds: ['p1'], spareIds: ['s1'], playersNeeded: 6 });
  });

  test('missing or junk playersNeeded means no cap (0)', () => {
    for (const v of [undefined, '', -3, 'abc', null]) {
      expect(buildSessionFromSeries({ ...baseSeries, playersNeeded: v }, 'ser1', '2026-12-22').playersNeeded).toBe(0);
    }
    expect(buildSessionFromSeries({ ...baseSeries, playersNeeded: '10' }, 'ser1', '2026-12-22').playersNeeded).toBe(10);
    expect(buildSessionFromSeries(baseSeries, 'ser1', '2026-12-22').spareIds).toEqual([]);
  });
});

describe('resolveInvite', () => {
  const roster = { invite: 'roster', invitedPlayerIds: [], spareIds: [] };
  const players = [{ id: 'a' }, { id: 'b' }, { id: 'c', isSpare: true }, { id: 'd' }];

  test('roster mode: listed spares are spares, not regulars', () => {
    expect(resolveInvite({ ...roster, spareIds: ['b'] }, players)).toEqual({ regularIds: ['a', 'd'], spareIds: ['b'] });
  });

  test('roster mode: a club spare is left out unless listed in spareIds', () => {
    expect(resolveInvite(roster, players)).toEqual({ regularIds: ['a', 'b', 'd'], spareIds: [] });
    expect(resolveInvite({ ...roster, spareIds: ['c'] }, players)).toEqual({ regularIds: ['a', 'b', 'd'], spareIds: ['c'] });
  });

  test('custom mode: regulars are the picked list; someone picked and listed as spare is a regular', () => {
    const s = { invite: 'custom', invitedPlayerIds: ['a', 'x'], spareIds: ['a', 'c'] };
    expect(resolveInvite(s, players)).toEqual({ regularIds: ['a', 'x'], spareIds: ['c'] });
  });

  test('a session with no invite field uses its stored list', () => {
    expect(resolveInvite({ invitedPlayerIds: ['a'], spareIds: ['b'] }, players)).toEqual({ regularIds: ['a'], spareIds: ['b'] });
  });

  test('spares are not filtered against the players given', () => {
    expect(resolveInvite({ ...roster, spareIds: ['gone'] }, players).spareIds).toEqual(['gone']);
  });
});

describe('resolveInvitedIds with bare ids (existing callers)', () => {
  test('roster mode with no spares is unchanged', () => {
    expect(resolveInvitedIds({ invite: 'roster' }, ['p1', 'p2'])).toEqual(['p1', 'p2']);
  });

  test('a single bare id stands in for the roster, as MySessionsView and /api/rsvp do', () => {
    expect(resolveInvitedIds({ invite: 'roster', spareIds: [] }, ['p1']).includes('p1')).toBe(true);
  });

  test('listed spares are still invited, after the regulars', () => {
    expect(resolveInvitedIds({ invite: 'roster', spareIds: ['p2', 's9'] }, ['p1', 'p2'])).toEqual(['p1', 'p2', 's9']);
    expect(resolveInvitedIds({ invite: 'custom', invitedPlayerIds: ['p1'], spareIds: ['s9'] }, [])).toEqual(['p1', 's9']);
  });

  test('player objects: a club spare is not invited to a roster session unless listed', () => {
    const players = [{ id: 'a' }, { id: 'c', isSpare: true }];
    expect(resolveInvitedIds({ invite: 'roster' }, players)).toEqual(['a']);
    expect(resolveInvitedIds({ invite: 'roster', spareIds: ['c'] }, players)).toEqual(['a', 'c']);
  });
});

describe('sessionLineup', () => {
  const t = (min) => new Date(Date.UTC(2027, 0, 1, 12, min));
  const session = { invite: 'custom', invitedPlayerIds: ['r1', 'r2', 'r3'], spareIds: ['s1', 's2', 's3'], playersNeeded: 4 };
  const rsvp = (playerId, status, min) => ({ playerId, status, respondedAt: min == null ? undefined : t(min) });

  test('spares fill the room left by regulars in respondedAt order; the rest wait', () => {
    const l = sessionLineup({
      session,
      rsvps: [rsvp('r1', 'in', 0), rsvp('r2', 'in', 1), rsvp('s2', 'in', 5), rsvp('s3', 'in', 7), rsvp('s1', 'in', 9)],
    });
    expect(l.inIds).toEqual(['r1', 'r2', 's2', 's3']);
    expect(l.waitlistIds).toEqual(['s1']);
    expect(l.unknownIds).toEqual(['r3']);
    expect(l.spareUnknownIds).toEqual([]);
    expect(l.regularIds).toEqual(['r1', 'r2', 'r3']);
    expect(l.spareIds).toEqual(['s1', 's2', 's3']);
    expect(l.needed).toBe(4);
    expect(l.short).toBe(0);
  });

  test('regulars are never capped and push spares onto the waitlist', () => {
    const l = sessionLineup({
      session: { ...session, playersNeeded: 2 },
      rsvps: [rsvp('s1', 'in', 0), rsvp('r1', 'in', 1), rsvp('r2', 'in', 2), rsvp('r3', 'in', 3)],
    });
    expect(l.inIds).toEqual(['r1', 'r2', 'r3']);
    expect(l.waitlistIds).toEqual(['s1']);
    expect(l.short).toBe(0);
  });

  test('a regular going Out promotes the first waitlisted spare', () => {
    const before = [rsvp('r1', 'in', 0), rsvp('r2', 'in', 1), rsvp('r3', 'in', 2), rsvp('s1', 'in', 3), rsvp('s2', 'in', 4)];
    expect(sessionLineup({ session, rsvps: before }).waitlistIds).toEqual(['s2']);
    const after = before.map((r) => (r.playerId === 'r2' ? rsvp('r2', 'out', 1) : r));
    const l = sessionLineup({ session, rsvps: after });
    expect(l.inIds).toEqual(['r1', 'r3', 's1', 's2']);
    expect(l.waitlistIds).toEqual([]);
    expect(l.outIds).toEqual(['r2']);
  });

  test('no cap: every spare In is confirmed and short is 0', () => {
    const l = sessionLineup({
      session: { ...session, playersNeeded: 0 },
      rsvps: [rsvp('r1', 'in', 0), rsvp('s1', 'in', 1), rsvp('s2', 'in', 2), rsvp('s3', 'in', 3)],
    });
    expect(l.inIds).toEqual(['r1', 's1', 's2', 's3']);
    expect(l.waitlistIds).toEqual([]);
    expect(l.needed).toBe(0);
    expect(l.short).toBe(0);
  });

  test('an admin-marked In for someone not invited counts toward the cap', () => {
    const l = sessionLineup({
      session: { ...session, playersNeeded: 3 },
      rsvps: [rsvp('r1', 'in', 0), { ...rsvp('guest', 'in', 1), via: 'admin' }, rsvp('s1', 'in', 2), rsvp('s2', 'in', 3)],
    });
    expect(l.inIds).toEqual(['r1', 'guest', 's1']);
    expect(l.waitlistIds).toEqual(['s2']);
  });

  test('a stale self-answered In from someone no longer invited is ignored, not uncapped', () => {
    // s9 said In as a spare, then was taken off spareIds; their answer says via 'app'.
    const l = sessionLineup({
      session: { ...session, playersNeeded: 3 },
      rsvps: [rsvp('r1', 'in', 0), { ...rsvp('s9', 'in', 1), via: 'app' }, rsvp('s1', 'in', 2), rsvp('s2', 'in', 3)],
    });
    expect(l.inIds).toEqual(['r1', 's1', 's2']);
    expect(l.waitlistIds).toEqual([]);
    expect(l.outIds).toEqual([]);
  });

  test('roster mode: an In from a newly ticked club spare is dropped, an Out still listed', () => {
    const players = [{ id: 'a' }, { id: 'b', isSpare: true }, { id: 'c', isSpare: true }, { id: 's1', isSpare: true }];
    const l = sessionLineup({
      session: { invite: 'roster', spareIds: ['s1'], playersNeeded: 2 },
      players,
      rsvps: [rsvp('a', 'in', 0), { ...rsvp('b', 'in', 1), via: 'link' }, rsvp('c', 'out', 2), rsvp('s1', 'in', 3)],
    });
    expect(l.inIds).toEqual(['a', 's1']);
    expect(l.waitlistIds).toEqual([]);
    expect(l.outIds).toEqual(['c']);
  });

  test('roster mode with only one player doc (My sessions, /api/rsvp): other Ins still count', () => {
    const l = sessionLineup({
      session: { invite: 'roster', spareIds: ['s1'], playersNeeded: 2 },
      players: [{ id: 's1', isSpare: true }],
      rsvps: [rsvp('a', 'in', 0), rsvp('b', 'in', 1), rsvp('s1', 'in', 2)],
    });
    expect(l.inIds).toEqual(['a', 'b']);
    expect(l.waitlistIds).toEqual(['s1']);
  });

  test('short counts the Ins still wanted; spares with no answer are listed separately', () => {
    const l = sessionLineup({ session, rsvps: [rsvp('r1', 'in', 0), rsvp('r2', 'out', 1), rsvp('s1', 'out', 2)] });
    expect(l.inIds).toEqual(['r1']);
    expect(l.short).toBe(3);
    expect(l.outIds).toEqual(['r2', 's1']);
    expect(l.unknownIds).toEqual(['r3']);
    expect(l.spareUnknownIds).toEqual(['s2', 's3']);
  });

  test('Timestamp-like and ms respondedAt sort together; missing sorts last; ties by playerId', () => {
    const l = sessionLineup({
      session: { invite: 'custom', invitedPlayerIds: [], spareIds: ['s1', 's2', 's3', 's4', 's5'], playersNeeded: 1 },
      rsvps: [
        { playerId: 's5', status: 'in' },
        { playerId: 's4', status: 'in', respondedAt: t(3).getTime() },
        { playerId: 's3', status: 'in', respondedAt: { toDate: () => t(2) } },
        { playerId: 's2', status: 'in', respondedAt: t(3) },
        { playerId: 's1', status: 'in', respondedAt: null },
      ],
    });
    expect(l.inIds).toEqual(['s3']);
    expect(l.waitlistIds).toEqual(['s2', 's4', 's1', 's5']);
  });

  test('roster mode uses player docs: club spares only count as spares when listed', () => {
    const players = [{ id: 'a' }, { id: 'b' }, { id: 'c', isSpare: true }, { id: 'd', isSpare: true }];
    const l = sessionLineup({
      session: { invite: 'roster', spareIds: ['c'], playersNeeded: 2 },
      players,
      rsvps: [rsvp('a', 'in', 0), rsvp('c', 'in', 1), rsvp('b', 'in', 2)],
    });
    expect(l.regularIds).toEqual(['a', 'b']);
    expect(l.inIds).toEqual(['a', 'b']);
    expect(l.waitlistIds).toEqual(['c']);
  });
});

describe('waitlistResets', () => {
  const t = (min) => new Date(Date.UTC(2027, 0, 1, 12, min));
  const session = { invite: 'custom', invitedPlayerIds: ['r1', 'r2'], spareIds: ['s1', 's2'], playersNeeded: 2 };
  const rsvp = (playerId, min, extra = {}) => ({ playerId, status: 'in', respondedAt: t(min), ...extra });

  test('a confirmed spare bumped by a later regular In is reset', () => {
    const rsvps = [rsvp('r1', 0), rsvp('s1', 1, { waitlisted: false }), rsvp('r2', 2)];
    expect(waitlistResets({ session, rsvps })).toEqual(['s1']);
  });

  test('a spare notified before is reset even when already stamped waitlisted', () => {
    const rsvps = [rsvp('r1', 0), rsvp('r2', 1), rsvp('s1', 2, { waitlisted: true })];
    expect(waitlistResets({ session: { ...session, waitlistNotifiedIds: ['s1'] }, rsvps })).toEqual(['s1']);
  });

  test('nothing to do once reset, or for spares who are In', () => {
    const bumped = [rsvp('r1', 0), rsvp('r2', 1), rsvp('s1', 2, { waitlisted: true })];
    expect(waitlistResets({ session, rsvps: bumped })).toEqual([]);
    const room = [rsvp('r1', 0), rsvp('s1', 1, { waitlisted: false })];
    expect(waitlistResets({ session: { ...session, waitlistNotifiedIds: ['s1'] }, rsvps: room })).toEqual([]);
  });
});

describe('spareAnswerWaitlisted', () => {
  const t = (min) => new Date(Date.UTC(2027, 0, 1, 12, min));
  const session = { invite: 'custom', invitedPlayerIds: ['r1', 'r2'], spareIds: ['s1', 's2'], playersNeeded: 3 };
  const now = t(30);

  test('true once the cap is reached, false while there is room', () => {
    const rsvps = [
      { playerId: 'r1', status: 'in', respondedAt: t(0) },
      { playerId: 'r2', status: 'in', respondedAt: t(1) },
    ];
    expect(spareAnswerWaitlisted({ session, rsvps, playerId: 's1', now })).toBe(false);
    const full = [...rsvps, { playerId: 's1', status: 'in', respondedAt: t(2) }];
    expect(spareAnswerWaitlisted({ session, rsvps: full, playerId: 's2', now })).toBe(true);
  });

  test('only spares are ever waitlisted', () => {
    const rsvps = [
      { playerId: 's1', status: 'in', respondedAt: t(0) },
      { playerId: 's2', status: 'in', respondedAt: t(1) },
      { playerId: 'r1', status: 'in', respondedAt: t(2) },
    ];
    expect(spareAnswerWaitlisted({ session, rsvps, playerId: 'r2', now })).toBe(false);
    expect(spareAnswerWaitlisted({ session, rsvps, playerId: 'guest', now })).toBe(false);
  });

  test('a spare re-answering In keeps their place; one switching from Out goes to the back', () => {
    const rsvps = [
      { playerId: 's1', status: 'in', respondedAt: t(0) },
      { playerId: 'r1', status: 'in', respondedAt: t(1) },
      { playerId: 'r2', status: 'in', respondedAt: t(2) },
      { playerId: 's2', status: 'in', respondedAt: t(3) },
    ];
    expect(spareAnswerWaitlisted({ session, rsvps, playerId: 's1', now })).toBe(false);
    const s1Out = rsvps.map((r) => (r.playerId === 's1' ? { ...r, status: 'out' } : r));
    expect(spareAnswerWaitlisted({ session, rsvps: s1Out, playerId: 's1', now })).toBe(true);
  });

  test('no cap: never waitlisted', () => {
    expect(spareAnswerWaitlisted({ session: { ...session, playersNeeded: 0 }, rsvps: [], playerId: 's1', now })).toBe(false);
  });
});

describe('planSeriesSync with spares', () => {
  const now = new Date('2026-12-20T20:00:00Z');
  const withSpares = { ...baseSeries, spareIds: ['s1'], playersNeeded: 12 };

  test('is idempotent with spare fields set', () => {
    const existing = materialise(planSeriesSync({ series: withSpares, seriesId: 'ser1', existingSessions: [], now }));
    expect(planSeriesSync({ series: withSpares, seriesId: 'ser1', existingSessions: existing, now })).toEqual({
      create: [],
      update: [],
      delete: [],
    });
  });

  test('spareIds and playersNeeded edits reach future unedited sessions only', () => {
    const past = { ...buildSessionFromSeries(withSpares, 'ser1', '2026-12-15'), id: 'ser1_20261215' };
    const future = materialise(planSeriesSync({ series: withSpares, seriesId: 'ser1', existingSessions: [], now }));
    future[0] = { ...future[0], edited: true };
    const changed = { ...withSpares, spareIds: ['s1', 's2'], playersNeeded: 10 };
    const plan = planSeriesSync({ series: changed, seriesId: 'ser1', existingSessions: [past, ...future], now });
    expect(plan.create).toEqual([]);
    expect(plan.delete).toEqual([]);
    expect(plan.update).toHaveLength(7);
    expect(plan.update.map((u) => u.id)).not.toContain(past.id);
    expect(plan.update.map((u) => u.id)).not.toContain(future[0].id);
    expect(plan.update.every((u) => JSON.stringify(u.data) === JSON.stringify({ spareIds: ['s1', 's2'], playersNeeded: 10 }))).toBe(true);
  });

  test('clearing the cap and the spares propagates too', () => {
    const existing = materialise(planSeriesSync({ series: withSpares, seriesId: 'ser1', existingSessions: [], now }));
    const plan = planSeriesSync({ series: baseSeries, seriesId: 'ser1', existingSessions: existing, now });
    expect(plan.update).toHaveLength(8);
    expect(plan.update.every((u) => JSON.stringify(u.data) === JSON.stringify({ spareIds: [], playersNeeded: 0 }))).toBe(true);
  });
});

describe('answerRespondedAt', () => {
  const old = new Date(Date.UTC(2027, 0, 1));
  const fresh = 'SERVER_TS';
  test('same status keeps the old stamp (it is the waitlist order)', () => {
    expect(answerRespondedAt({ status: 'in', respondedAt: old }, 'in', fresh)).toBe(old);
  });
  test('a changed status, no previous answer, or no stamp to keep all get the fresh one', () => {
    expect(answerRespondedAt({ status: 'out', respondedAt: old }, 'in', fresh)).toBe(fresh);
    expect(answerRespondedAt(null, 'in', fresh)).toBe(fresh);
    expect(answerRespondedAt({ status: 'in', respondedAt: null }, 'in', fresh)).toBe(fresh);
    expect(answerRespondedAt({ status: 'in' }, 'in', fresh)).toBe(fresh);
  });
});

describe('lineupWithAnswer and lineupPosition', () => {
  const t = (min) => new Date(Date.UTC(2027, 0, 1, 12, min));
  const session = { invite: 'custom', invitedPlayerIds: ['r1'], spareIds: ['s1', 's2', 's3'], playersNeeded: 2 };
  const rsvps = [
    { playerId: 'r1', status: 'in', respondedAt: t(0) },
    { playerId: 's1', status: 'in', respondedAt: t(1) },
    { playerId: 's2', status: 'in', respondedAt: t(2) },
  ];
  const now = t(30);

  test('a new In from a spare lands at the back of the waitlist', () => {
    const l = lineupWithAnswer({ session, rsvps, playerId: 's3', status: 'in', now });
    expect(l.waitlistIds).toEqual(['s2', 's3']);
    expect(lineupPosition(l, 's3')).toEqual({ lineup: 'waitlist', waitlistPosition: 2 });
    expect(lineupPosition(l, 's1')).toEqual({ lineup: 'in', waitlistPosition: null });
  });

  test('re-answering In keeps the place; Out and clearing free it', () => {
    expect(lineupWithAnswer({ session, rsvps, playerId: 's2', status: 'in', now }).waitlistIds).toEqual(['s2']);
    const out = lineupWithAnswer({ session, rsvps, playerId: 's1', status: 'out', now });
    expect(out.inIds).toEqual(['r1', 's2']);
    expect(lineupPosition(out, 's1')).toEqual({ lineup: 'out', waitlistPosition: null });
    const cleared = lineupWithAnswer({ session, rsvps, playerId: 's1', status: null, now });
    expect(cleared.inIds).toEqual(['r1', 's2']);
    expect(lineupPosition(cleared, 's1')).toEqual({ lineup: null, waitlistPosition: null });
  });

  test('a roster-mode spare gets the same answer from one player doc as from the whole roster', () => {
    const roster = { invite: 'roster', spareIds: ['c'], playersNeeded: 2 };
    const all = [{ id: 'a' }, { id: 'b' }, { id: 'c', isSpare: true }];
    const rs = [
      { playerId: 'a', status: 'in', respondedAt: t(0) },
      { playerId: 'b', status: 'in', respondedAt: t(1) },
    ];
    const whole = lineupWithAnswer({ session: roster, players: all, rsvps: rs, playerId: 'c', status: 'in', now });
    const one = lineupWithAnswer({ session: roster, players: [all[2]], rsvps: rs, playerId: 'c', status: 'in', now });
    expect(one.inIds).toEqual(whole.inIds);
    expect(one.waitlistIds).toEqual(['c']);
    expect(whole.waitlistIds).toEqual(['c']);
  });
});
