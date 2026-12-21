import {
  zonedWallTimeToDate,
  occurrencesBetween,
  sessionIdFor,
  buildSessionFromSeries,
  planSeriesSync,
  rsvpCounts,
  resolveInvitedIds,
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
