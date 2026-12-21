import {
  initialsFor,
  normalizePlayerInput,
  normalizePlayerPhone,
  parseBulkPlayers,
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
