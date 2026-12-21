import {
  findSameEmail,
  findSameName,
  groupNameSearch,
  initialsFor,
  normalizePlayerInput,
  normalizePlayerPhone,
  parseBulkPlayers,
  playerFromProfile,
  playerMatchesName,
  validatePlayerInput,
} from './playerUtils';

describe('normalizePlayerPhone', () => {
  it('keeps digits only', () => {
    expect(normalizePlayerPhone('(617) 555-0100')).toBe('6175550100');
    expect(normalizePlayerPhone('617.555.0100')).toBe('6175550100');
  });
  it('keeps a leading plus', () => {
    expect(normalizePlayerPhone(' +1 617 555 0100 ')).toBe('+16175550100');
  });
  it('is empty for nothing', () => {
    expect(normalizePlayerPhone('')).toBe('');
    expect(normalizePlayerPhone(undefined)).toBe('');
    expect(normalizePlayerPhone('n/a')).toBe('');
  });
});

describe('normalizePlayerInput', () => {
  it('adds phone and isManager', () => {
    const p = normalizePlayerInput({ name: ' Priya ', phone: '617-555-0100', isManager: true });
    expect(p).toMatchObject({ name: 'Priya', nameLower: 'priya', phone: '6175550100', isManager: true });
  });
  it('isManager is strictly boolean', () => {
    expect(normalizePlayerInput({ name: 'A', isManager: 'yes' }).isManager).toBe(false);
    expect(normalizePlayerInput({ name: 'A' }).isManager).toBe(false);
  });
});

describe('validatePlayerInput', () => {
  it('accepts no phone', () => {
    expect(validatePlayerInput({ name: 'A' })).toBe('');
  });
  it('accepts 7 to 15 digits', () => {
    expect(validatePlayerInput({ name: 'A', phone: '555-0100' })).toBe('');
    expect(validatePlayerInput({ name: 'A', phone: '+123456789012345' })).toBe('');
  });
  it('rejects too short or too long', () => {
    expect(validatePlayerInput({ name: 'A', phone: '12345' })).toMatch(/phone/);
    expect(validatePlayerInput({ name: 'A', phone: '1234567890123456' })).toMatch(/phone/);
  });
  it('still requires a name and a sane email', () => {
    expect(validatePlayerInput({ name: '', phone: '6175550100' })).toMatch(/name/);
    expect(validatePlayerInput({ name: 'A', email: 'nope' })).toMatch(/email/);
  });
});

describe('initialsFor', () => {
  it('uses first and last initials', () => {
    expect(initialsFor('Priya Rama Krishnan')).toBe('PK');
  });
  it('uses two letters of a single name', () => {
    expect(initialsFor('cher')).toBe('CH');
  });
  it('never returns empty', () => {
    expect(initialsFor('  ')).toBe('?');
  });
});

describe('parseBulkPlayers', () => {
  it('parses the documented order', () => {
    expect(parseBulkPlayers('Priya Rama, Priya@X.com, (617) 555-0100')).toEqual([
      { name: 'Priya Rama', email: 'priya@x.com', phone: '6175550100' },
    ]);
  });
  it('detects email and phone in any order', () => {
    expect(parseBulkPlayers('Sam Lee, +1 617 555 0101, sam@y.org')).toEqual([
      { name: 'Sam Lee', email: 'sam@y.org', phone: '+16175550101' },
    ]);
  });
  it('allows name-only and partial lines, and skips blanks', () => {
    expect(parseBulkPlayers('Alex\n\n  \nJo, jo@z.com\nKim, 6175550102\n')).toEqual([
      { name: 'Alex', email: '', phone: '' },
      { name: 'Jo', email: 'jo@z.com', phone: '' },
      { name: 'Kim', email: '', phone: '6175550102' },
    ]);
  });
  it('accepts tab- and semicolon-separated input', () => {
    expect(parseBulkPlayers('A B\ta@b.co\t6175550103\r\nC D; c@d.co')).toEqual([
      { name: 'A B', email: 'a@b.co', phone: '6175550103' },
      { name: 'C D', email: 'c@d.co', phone: '' },
    ]);
  });
  it('skips a header row', () => {
    expect(parseBulkPlayers('Name, Email, Phone\nAlex, a@b.co')).toEqual([
      { name: 'Alex', email: 'a@b.co', phone: '' },
    ]);
  });
  it('keeps a line with no name so the preview can flag it', () => {
    const rows = parseBulkPlayers('x@y.co, 6175550104');
    expect(rows).toEqual([{ name: '', email: 'x@y.co', phone: '6175550104' }]);
    expect(validatePlayerInput(rows[0])).toMatch(/name/);
  });
  it('does not mistake a short number for a phone', () => {
    expect(parseBulkPlayers('Team 7, a@b.co')[0].name).toBe('Team 7');
  });
});

describe('findSameName', () => {
  const players = [
    { id: 'a', name: 'Sam Lee', nameLower: 'sam lee' },
    { id: 'b', name: 'Priya Rama' },
  ];
  it('matches case- and space-insensitively', () => {
    expect(findSameName(players, '  SAM lee ')?.id).toBe('a');
    expect(findSameName(players, 'priya rama')?.id).toBe('b');
  });
  it('skips the player being edited', () => {
    expect(findSameName(players, 'Sam Lee', 'a')).toBeNull();
  });
  it('is null for no match or no name', () => {
    expect(findSameName(players, 'Sam')).toBeNull();
    expect(findSameName(players, '')).toBeNull();
  });
});

describe('findSameEmail', () => {
  const contacts = new Map([
    ['a', { email: 'sam@example.com', phone: '' }],
    ['b', { email: '', phone: '6175550100' }],
  ]);
  it('finds another player on the same address', () => {
    expect(findSameEmail(contacts, ' SAM@example.com ')).toBe('a');
  });
  it('skips the player being edited', () => {
    expect(findSameEmail(contacts, 'sam@example.com', 'a')).toBeNull();
  });
  it('never matches an empty address', () => {
    expect(findSameEmail(contacts, '')).toBeNull();
  });
});

describe('playerMatchesName', () => {
  it('matches a prefix of the name or of any word', () => {
    expect(playerMatchesName({ name: 'Sam Lee' }, 'sa')).toBe(true);
    expect(playerMatchesName({ name: 'Sam Lee' }, 'Lee')).toBe(true);
    expect(playerMatchesName({ name: 'Sam Lee' }, 'am')).toBe(false);
  });
});

describe('groupNameSearch', () => {
  const players = [
    { id: 'p1', name: 'Sam Lee', nameLower: 'sam lee' },
    { id: 'p2', name: 'Samira Khan', nameLower: 'samira khan', uid: 'u2' },
    { id: 'p3', name: 'Priya Rama', nameLower: 'priya rama', uid: 'u3' },
  ];
  const profiles = [
    { id: 'u3', displayName: 'Sam Rama' }, // already linked to p3 under another name
    { id: 'u9', displayName: 'Sam Lee' }, // same name as unlinked p1
    { id: 'u8', displayName: 'Sammy Ortiz' },
  ];

  it('needs two characters', () => {
    expect(groupNameSearch({ query: ' s ', players, profiles })).toEqual({
      onRoster: [],
      profiles: [],
      newName: 's',
    });
  });

  it('puts a profile whose account is on the roster under the roster, not as an add', () => {
    const g = groupNameSearch({ query: 'sam', players, profiles });
    expect(g.onRoster.map((r) => r.player.id)).toEqual(['p3', 'p1', 'p2']);
    expect(g.onRoster[0].profile.id).toBe('u3');
    expect(g.onRoster[1].profile).toBeNull();
    expect(g.profiles.map((r) => r.profile.id)).toEqual(['u9', 'u8']);
  });

  it('flags a profile with the same name as an unlinked roster player', () => {
    const g = groupNameSearch({ query: 'sam', players, profiles });
    expect(g.profiles[0].sameName?.id).toBe('p1');
    expect(g.profiles[1].sameName).toBeNull();
  });

  it('does not flag a same-name player who is already linked to another account', () => {
    const g = groupNameSearch({
      query: 'sam',
      players,
      profiles: [{ id: 'u7', displayName: 'Samira Khan' }],
    });
    expect(g.profiles[0].sameName).toBeNull();
  });

  it('lists each roster player once', () => {
    const g = groupNameSearch({ query: 'samira', players, profiles: [{ id: 'u2', displayName: 'Samira K' }] });
    expect(g.onRoster.map((r) => r.player.id)).toEqual(['p2']);
    expect(g.profiles).toEqual([]);
  });
});

describe('playerFromProfile', () => {
  it('links the account and takes the first valid position', () => {
    expect(
      playerFromProfile({
        id: 'u1',
        displayName: ' Priya Rama ',
        positions: ['Coach', 'Libero', 'Setter'],
        photoURL: 'https://x/p.jpg',
        city: 'Boston',
      })
    ).toEqual({
      name: 'Priya Rama',
      nameLower: 'priya rama',
      position: 'Libero',
      uid: 'u1',
      photoURL: 'https://x/p.jpg',
      profileLinked: true,
      isManager: false,
    });
  });
  it('copes with no positions or photo', () => {
    expect(playerFromProfile({ id: 'u1', displayName: 'Al' })).toMatchObject({ position: '', photoURL: null });
  });
});
