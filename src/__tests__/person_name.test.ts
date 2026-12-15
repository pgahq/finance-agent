import { parsePersonName, payeeNamesMatch, personNamesMatch, stripNameCredentials } from '../lib/person_name.js';

// Every name here is fictional.
describe('stripNameCredentials', () => {
  it.each([
    ['Quinn Hartwell, PGA', 'Quinn Hartwell'],
    ['Quinn Hartwell PGA', 'Quinn Hartwell'],
    ['QUINN HARTWELL, PGA, CGCS', 'QUINN HARTWELL'],
    ['Quinn M. Hartwell, LPGA', 'Quinn M. Hartwell'],
    ['Quinn Hartwell', 'Quinn Hartwell'],
    ['Quinn Hartwell, Jr', 'Quinn Hartwell, Jr'],
    ['A.B.C. Rentals', 'A.B.C. Rentals'],
  ])('turns %s into %s', (raw, expected) => {
    expect(stripNameCredentials(raw)).toBe(expected);
  });

  it('never strips below two words, so a surname that is also a credential survives', () => {
    expect(stripNameCredentials('Quinn PGA')).toBe('Quinn PGA');
  });

  it('keeps a token that is not on the explicit list', () => {
    expect(stripNameCredentials('Quinn Hartwell, Director')).toBe('Quinn Hartwell, Director');
  });
});

describe('parsePersonName', () => {
  it.each([
    ['Quinn Hartwell', { first: 'quinn', middle: [], last: 'hartwell' }],
    ['Quinn Marlowe Hartwell, PGA', { first: 'quinn', middle: ['marlowe'], last: 'hartwell' }],
    ['Quinn M. Hartwell', { first: 'quinn', middle: ['m'], last: 'hartwell' }],
    ['QUINN HARTWELL JR', { first: 'quinn', middle: [], last: 'hartwell', generation: 'jr' }],
    ['Quinn Hartwell, III', { first: 'quinn', middle: [], last: 'hartwell', generation: 'iii' }],
    ['Hartwell, Quinn', { first: 'quinn', middle: [], last: 'hartwell' }],
    ['Hartwell, Quinn Marlowe', { first: 'quinn', middle: ['marlowe'], last: 'hartwell' }],
    ['Hartwell, Quinn M., PGA', { first: 'quinn', middle: ['m'], last: 'hartwell' }],
    ['Hartwell, Quinn Jr', { first: 'quinn', middle: [], last: 'hartwell', generation: 'jr' }],
    ["Quinn O’Rourke", { first: 'quinn', middle: [], last: "o'rourke" }],
    ['Quinn Ashby-Hartwell', { first: 'quinn', middle: [], last: 'ashby-hartwell' }],
    ['Renée Hartwell', { first: 'renee', middle: [], last: 'hartwell' }],
  ])('reads %s', (raw, expected) => {
    expect(parsePersonName(raw)).toEqual(expected);
  });

  it.each([
    ['one word', 'Quinn'],
    ['a first initial only', 'Q. Hartwell'],
    ['a last initial only', 'Quinn H.'],
    ['a business word', 'Hartwell Event Productions'],
    ['a legal suffix', 'Quinn Hartwell LLC'],
    ['digits', 'Quinn Hartwell 2'],
    ['a multi-word part before the comma', 'De La Cruz, Maria'],
    ['three comma parts', 'Hartwell, Quinn, Marlowe'],
    ['empty text', '  '],
  ])('does not read %s as a person', (_label, raw) => {
    expect(parsePersonName(raw)).toBeUndefined();
  });
});

describe('personNamesMatch', () => {
  it.each([
    ['a credential after the name', 'Quinn Hartwell, PGA', 'QUINN HARTWELL'],
    ['a credential on the supplier side', 'Quinn Hartwell', 'Quinn Hartwell PGA'],
    ['a credential and a full middle name on the supplier', 'Quinn Hartwell, PGA', 'Quinn Marlowe Hartwell'],
    ['an initial against a full middle name', 'Quinn M. Hartwell, PGA', 'QUINN MARLOWE HARTWELL'],
    ['a full middle name against a missing one', 'Quinn Marlowe Hartwell', 'Quinn Hartwell'],
    ['an initial against a missing middle name', 'Quinn M Hartwell', 'Quinn Hartwell'],
    ['the same two middle words with one only an initial', 'Quinn Marlowe J Hartwell', 'Quinn M Jay Hartwell'],
    ['reversed order', 'Hartwell, Quinn', 'Quinn Marlowe Hartwell'],
    ['reversed order with a middle initial and credential', 'Hartwell, Quinn M., PGA', 'Quinn Marlowe Hartwell'],
    ['case and punctuation', 'quinn m. hartwell', 'QUINN M HARTWELL'],
    ['an accent', 'Renée Hartwell', 'RENEE HARTWELL'],
    ['a generation suffix on one side only', 'Quinn Hartwell Jr', 'Quinn Hartwell'],
    ['the same generation suffix on both sides', 'Quinn Hartwell, III', 'QUINN HARTWELL III'],
    ['a curly apostrophe', 'Quinn O’Rourke', "Quinn O'Rourke"],
  ])('matches %s', (_label, left, right) => {
    expect(personNamesMatch(left, right)).toBe(true);
    expect(personNamesMatch(right, left)).toBe(true);
  });

  it.each([
    ['a different first name', 'Quinn Hartwell', 'Quincy Hartwell'],
    ['a nickname', 'Sam Okafor', 'Samuel Okafor'],
    ['a different last name', 'Quinn Hartwell', 'Quinn Hartley'],
    ['a first initial in place of the name', 'Q. Hartwell', 'Quinn Hartwell'],
    ['conflicting middle initials', 'Quinn M. Hartwell', 'Quinn R. Hartwell'],
    ['an initial that does not start the middle name', 'Quinn R. Hartwell', 'Quinn Marlowe Hartwell'],
    ['two different middle names', 'Quinn Marlowe Hartwell', 'Quinn Avery Hartwell'],
    ['different generation suffixes', 'Quinn Hartwell Sr', 'Quinn Hartwell Jr'],
    ['a hyphenated surname against its last half', 'Quinn Ashby-Hartwell', 'Quinn Hartwell'],
    ['a first name only', 'Quinn', 'Quinn Hartwell'],
    ['a business that adds a word between the two', 'Hartwell Productions', 'Hartwell Event Productions LLC'],
    ['a credential-only difference on a different person', 'Quinn Hartwell, PGA', 'Quinn Hartley'],
    ['names in the wrong order without a comma', 'Hartwell Quinn', 'Quinn Hartwell'],
  ])('does not match %s', (_label, left, right) => {
    expect(personNamesMatch(left, right)).toBe(false);
  });
});

describe('personNamesMatch with requireSameGeneration', () => {
  it('stops a suffix on one side only, which may be father and son', () => {
    expect(personNamesMatch('Quinn Hartwell', 'Quinn Hartwell Sr', { requireSameGeneration: true })).toBe(false);
    expect(personNamesMatch('Quinn Hartwell Jr', 'Quinn Hartwell', { requireSameGeneration: true })).toBe(false);
  });

  it('still matches the same suffix on both sides and no suffix on both', () => {
    expect(personNamesMatch('Quinn Hartwell, Sr', 'QUINN MARLOWE HARTWELL SR', { requireSameGeneration: true })).toBe(true);
    expect(personNamesMatch('Quinn Hartwell, PGA', 'Quinn Marlowe Hartwell', { requireSameGeneration: true })).toBe(true);
  });
});

describe('payeeNamesMatch', () => {
  it('still matches a business name with dots the way supplierNamesMatch does', () => {
    expect(payeeNamesMatch('A.B.C. Rentals', 'ABC RENTALS')).toBe(true);
  });

  it('keeps the strict business rule, with a credential ignored', () => {
    expect(payeeNamesMatch('Harbor View Hotel LLC', 'HARBOR VIEW HOTEL')).toBe(true);
    expect(payeeNamesMatch('Harbor View Hotel LLC, PGA', 'HARBOR VIEW HOTEL')).toBe(true);
  });

  it('never lets a business absorb an extra word', () => {
    expect(payeeNamesMatch('Harbor Hotel', 'Harbor View Hotel')).toBe(false);
  });

  it('matches a person the strict rule would reject', () => {
    expect(payeeNamesMatch('Quinn Hartwell, PGA', 'Quinn Marlowe Hartwell')).toBe(true);
  });
});
