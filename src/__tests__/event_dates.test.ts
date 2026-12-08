import { eventLastDayOf, invoiceDatesStatedInNote } from '../lib/event_dates.js';

describe('eventLastDayOf', () => {
  it.each([
    ['NOVEMBER 3-6, 2026', '2026-11-06'],
    ['NOVEMBER 3-6, 2026 - RED ROCK RESORT & SPA, LAS VEGAS, NV', '2026-11-06'],
    ['November 3 - 6, 2026', '2026-11-06'],
    ['Nov. 3\u20136, 2026', '2026-11-06'],
    ['Nov 3 through 6, 2026', '2026-11-06'],
    ['Nov 3rd to 6th, 2026', '2026-11-06'],
    ['3-6 November 2026', '2026-11-06'],
    ['OCTOBER 30 - NOVEMBER 2, 2026', '2026-11-02'],
    ['Oct 30, 2026 - Nov 2, 2026', '2026-11-02'],
    ['DEC 29, 2026 - JAN 2, 2027', '2027-01-02'],
    ['DEC 29 - JAN 2, 2027', '2027-01-02'],
    ['Sept 28-30, 2026', '2026-09-30'],
    ['NOVEMBER 6, 2026', '2026-11-06'],
    ['6th November 2026', '2026-11-06'],
    ['11/3/2026 - 11/6/2026', '2026-11-06'],
    ['11/3-11/6/26', '2026-11-06'],
    ['12/29-1/2/2027', '2027-01-02'],
    ['11/6/2026', '2026-11-06'],
    ['2026-11-03 to 2026-11-06', '2026-11-06'],
    ['2026-11-06', '2026-11-06'],
    ['Feb 27 - 28, 2028', '2028-02-28'],
    ['Feb 27 - 29, 2028', '2028-02-29'],
  ])('reads %s as %s', (text, expected) => {
    expect(eventLastDayOf(text)).toBe(expected);
  });

  it.each([
    ['no year', 'NOVEMBER 3-6'],
    ['no year on a single date', 'November 6'],
    ['only a day', '6'],
    ['a range that ends before it starts', 'NOVEMBER 6-3, 2026'],
    ['a cross-month range that ends before it starts', 'NOVEMBER 6, 2026 - OCTOBER 30, 2026'],
    ['an impossible day', 'FEBRUARY 29-30, 2027'],
    ['an impossible month', 'NOVEMBR 3-6, 2026'],
    ['a list of separate dates', 'NOVEMBER 3, 2026 and NOVEMBER 6, 2026, with a stop on NOVEMBER 9'],
    ['a second date after the range', 'NOVEMBER 3-6, 2026 (hotel check-in 11/2)'],
    ['a hyphenated numeric date beside a range', 'November 3\u20136, 2026 or 11-09-2026'],
    ['a hyphenated two-digit-year date beside a range', 'NOVEMBER 3-6, 2026 / 11-09-26'],
    ['a dotted numeric date beside a range', 'NOVEMBER 3-6, 2026 and 09.11.2026'],
    ['a slashed date beside a numeric range', '11/3/2026 - 11/6/2026 and 11-09-2026'],
    ['a named date beside an ISO date', 'November 6, 2026 and 2026-11-09'],
    ['an end date with no year', 'NOVEMBER 3, 2026 - NOVEMBER 6'],
    ['no date at all', 'RED ROCK RESORT & SPA, LAS VEGAS, NV'],
    ['blank text', '   '],
  ])('is null for %s', (_name, text) => {
    expect(eventLastDayOf(text)).toBeNull();
  });

  it('is null for missing text', () => {
    expect(eventLastDayOf(null)).toBeNull();
    expect(eventLastDayOf(undefined)).toBeNull();
  });
});

describe('invoiceDatesStatedInNote', () => {
  it.each([
    ['Invoice date: 11/6/2026', ['2026-11-06']],
    ['Invoice date is Nov 6, 2026 per the requester.', ['2026-11-06']],
    ['The invoice date should be November 6, 2026', ['2026-11-06']],
    ['Please use 11/06/2026 as the invoice date.', ['2026-11-06']],
    ['Invoice Date - 2026-11-06', ['2026-11-06']],
    ['Invoice date: 11/6/2026\nUse Nov 6, 2026 as the invoice date', ['2026-11-06']],
    ['Invoice date: 11/6/2026\nInvoice date: 11/9/2026', ['2026-11-06', '2026-11-09']],
    ['Invoice date: 11/06/2026; invoice date: 11/09/2026', ['2026-11-06', '2026-11-09']],
    ['Invoice date: 11/06/2026 invoice date: 11/09/2026', ['2026-11-06', '2026-11-09']],
  ])('reads %s', (text, expected) => {
    expect(invoiceDatesStatedInNote(text)).toEqual({ dates: expected, unclear: [] });
  });

  it.each([
    ['a numeric range', 'Invoice date: 11/06/2026\u201311/09/2026'],
    ['a spaced range', 'Invoice date: 11/06/2026 - 11/09/2026'],
    ['a named range', 'Invoice date: Nov 6, 2026 to Nov 9, 2026'],
    ['a range of days', 'Invoice date: Nov 6-9, 2026'],
    ['a range used as the date', 'Use 11/06/2026\u201311/09/2026 as the invoice date'],
    ['a second date beside the first', 'Invoice date: 11/06/2026 or 11-09-2026'],
    ['a date with no year', 'Invoice date: Nov 6'],
    ['a day with no readable month', 'Invoice date: 11/6'],
    ['a day marked with a question mark', 'Invoice date: 11/?/2026'],
    ['a month marked with a question mark', 'Invoice date: ?/6/2026'],
    ['a date used as the invoice date, with a missing day', 'Use 11/?/2026 as the invoice date'],
  ])('flags %s as unclear', (_name, text) => {
    const stated = invoiceDatesStatedInNote(text);
    expect(stated.dates).toEqual([]);
    expect(stated.unclear).toHaveLength(1);
  });

  it('still reads a labeled date that is followed by an ordinary comment', () => {
    expect(invoiceDatesStatedInNote('Invoice date: 11/06/2026 per Tiffany')).toEqual({ dates: ['2026-11-06'], unclear: [] });
  });

  it.each([
    'The invoice date is blank on the form.',
    'The invoice date? Not sure yet.',
    'Event was NOVEMBER 3-6, 2026',
    'Paid 11/6/2026',
    'Invoice date: soon',
    '',
  ])('finds nothing in %p', (text) => {
    expect(invoiceDatesStatedInNote(text)).toEqual({ dates: [], unclear: [] });
  });

  it('finds nothing in missing text', () => {
    expect(invoiceDatesStatedInNote(null)).toEqual({ dates: [], unclear: [] });
    expect(invoiceDatesStatedInNote(undefined)).toEqual({ dates: [], unclear: [] });
  });
});
