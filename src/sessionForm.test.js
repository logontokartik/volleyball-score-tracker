import {
  emptySeriesForm,
  formFromSeries,
  inviteRole,
  inviteSummary,
  searchPickLabel,
  seriesFromForm,
  spareSectionPlayers,
  withInviteRole,
} from './sessionForm';

const validForm = (over = {}) => ({ ...emptySeriesForm(), weekdays: [5], ...over });

describe('withInviteRole / inviteRole', () => {
  const form = { invite: 'custom', invitedPlayerIds: ['a', 'b'], spareIds: ['c'] };

  it('moves a regular to spare without leaving them in both lists', () => {
    const next = withInviteRole(form, 'a', 'spare');
    expect(next).toEqual({ invitedPlayerIds: ['b'], spareIds: ['c', 'a'] });
    expect(inviteRole({ ...form, ...next }, 'a')).toBe('spare');
  });

  it('moves a spare to regular, and — removes from both', () => {
    expect(withInviteRole(form, 'c', 'regular')).toEqual({ invitedPlayerIds: ['a', 'b', 'c'], spareIds: [] });
    expect(withInviteRole(form, 'b', 'none')).toEqual({ invitedPlayerIds: ['a'], spareIds: ['c'] });
  });

  it('is idempotent for the same role', () => {
    expect(withInviteRole(form, 'c', 'spare')).toEqual({ invitedPlayerIds: ['a', 'b'], spareIds: ['c'] });
  });

  it('ignores invitedPlayerIds in roster mode', () => {
    const roster = { ...form, invite: 'roster' };
    expect(inviteRole(roster, 'a')).toBe('none');
    expect(inviteRole(roster, 'c')).toBe('spare');
    expect(inviteRole(roster, 'z')).toBe('none');
  });
});

describe('searchPickLabel', () => {
  const roster = { invite: 'roster', invitedPlayerIds: [], spareIds: ['s'] };
  const custom = { invite: 'custom', invitedPlayerIds: ['r'], spareIds: ['s'] };

  it('roster mode: a regular found by search is moved, not added', () => {
    expect(searchPickLabel(roster, { id: 'r' })).toBe('Move to spares');
    expect(searchPickLabel(roster, { id: 'c', isSpare: true })).toBe('Add as spare');
    expect(searchPickLabel(roster, { id: 's' })).toBe('Spare ✓');
  });

  it('custom mode: unassigned players are added as spares; assigned ones show their role', () => {
    expect(searchPickLabel(custom, { id: 'x' })).toBe('Add as spare');
    expect(searchPickLabel(custom, { id: 'r' })).toBe('Regular');
    expect(searchPickLabel(custom, { id: 's' })).toBe('Spare ✓');
  });
});

describe('spareSectionPlayers', () => {
  const players = [
    { id: 'a', name: 'Ann' },
    { id: 'b', name: 'Bo', isSpare: true },
    { id: 'c', name: 'Cy' },
    { id: 'd', name: 'Di', isSpare: true },
  ];

  it('lists listed spares first, then the remaining club spares, no duplicates', () => {
    expect(spareSectionPlayers(players, ['c', 'd']).map((p) => p.id)).toEqual(['c', 'd', 'b']);
  });

  it('drops listed ids with no player', () => {
    expect(spareSectionPlayers(players, ['gone']).map((p) => p.id)).toEqual(['b', 'd']);
  });
});

describe('seriesFromForm', () => {
  it('writes spareIds and playersNeeded as a number, 0 when blank', () => {
    const { series, error } = seriesFromForm(validForm({ spareIds: ['x'], playersNeeded: '' }));
    expect(error).toBe('');
    expect(series.spareIds).toEqual(['x']);
    expect(series.playersNeeded).toBe(0);
    expect(seriesFromForm(validForm({ playersNeeded: '12' })).series.playersNeeded).toBe(12);
  });

  it('keeps spares in roster mode and drops custom picks', () => {
    const { series } = seriesFromForm(validForm({ invite: 'roster', invitedPlayerIds: ['a'], spareIds: ['a', 'b'] }));
    expect(series.invitedPlayerIds).toEqual([]);
    expect(series.spareIds).toEqual(['a', 'b']);
  });

  it('never writes a regular as a spare too', () => {
    const { series } = seriesFromForm(validForm({ invite: 'custom', invitedPlayerIds: ['a'], spareIds: ['a', 'b'] }));
    expect(series.spareIds).toEqual(['b']);
  });

  it('needs at least one regular in custom mode, spares alone are not enough', () => {
    expect(seriesFromForm(validForm({ invite: 'custom', spareIds: ['b'] })).error).toBe(
      'Pick at least one regular player.'
    );
  });

  it('rejects a negative or fractional cap', () => {
    expect(seriesFromForm(validForm({ playersNeeded: '-2' })).error).toMatch(/whole number/);
    expect(seriesFromForm(validForm({ playersNeeded: '2.5' })).error).toMatch(/whole number/);
  });
});

describe('formFromSeries', () => {
  it('shows a stored 0 cap as blank and copies spareIds', () => {
    const form = formFromSeries({ weekdays: [1], spareIds: ['s'], playersNeeded: 0 });
    expect(form.playersNeeded).toBe('');
    expect(form.spareIds).toEqual(['s']);
    expect(formFromSeries({ playersNeeded: 12 }).playersNeeded).toBe('12');
    expect(formFromSeries({}).spareIds).toEqual([]);
  });
});

describe('inviteSummary', () => {
  it('lists invited, spares and the cap', () => {
    expect(inviteSummary({ invite: 'custom', invitedPlayerIds: Array(9).fill('x'), spareIds: ['a', 'b', 'c'], playersNeeded: 12 })).toBe(
      ' · 9 invited · 3 spares · 12 needed'
    );
  });

  it('omits spares and cap when unset', () => {
    expect(inviteSummary({ invite: 'roster' })).toBe(' · whole roster');
    expect(inviteSummary({ invite: 'roster', spareIds: ['a'] })).toBe(' · whole roster · 1 spare');
  });
});
