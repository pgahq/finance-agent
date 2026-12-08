jest.mock('@pga/logger', () => ({ debug: jest.fn() }));

import { dropUnverifiedEventIds, formatEventNotAppliedNotes, formatEventRejectedNotes } from '../lib/event_worktag.js';
import { invalidIdValuesIn } from '../lib/invoice_validation_failures.js';

describe('dropUnverifiedEventIds', () => {
  it('keeps an event that is a PO worktag, submitting the PO value for a case or spacing difference', () => {
    const { lines, unresolvedEventNames } = dropUnverifiedEventIds([{ eventId: ' 2026-demo_open ' }, { eventId: '2026-Demo_Open' }], ['2026-Demo_Open']);
    expect(lines).toEqual([{ eventId: '2026-Demo_Open' }, { eventId: '2026-Demo_Open' }]);
    expect(unresolvedEventNames).toEqual([]);
  });

  it('clears event text that is on no PO worktag and lists each name once', () => {
    const { lines, unresolvedEventNames } = dropUnverifiedEventIds(
      [{ eventId: '2026 Spring Demo Summit', note: 'a' }, { eventId: '2026 spring demo summit', note: 'b' }, { eventId: null, note: 'c' }],
      ['LOB-Facilities'],
    );
    expect(lines.map((line) => line.eventId)).toEqual([null, null, null]);
    expect(lines.map((line) => line.note)).toEqual(['a', 'b', 'c']);
    expect(unresolvedEventNames).toEqual(['2026 Spring Demo Summit']);
  });
});

describe('dropUnverifiedEventIds blank values', () => {
  it('clears a blank event without calling it unresolved', () => {
    const { lines, unresolvedEventNames } = dropUnverifiedEventIds([{ eventId: '   ' }, { eventId: '' }], ['EVT-1']);
    expect(lines.map((line) => line.eventId)).toEqual([null, null]);
    expect(unresolvedEventNames).toEqual([]);
  });
});

describe('formatEventNotAppliedNotes', () => {
  it('says nothing without unresolved events', () => {
    expect(formatEventNotAppliedNotes(undefined)).toBe('');
    expect(formatEventNotAppliedNotes([])).toBe('');
    expect(formatEventNotAppliedNotes(['', '  \n '])).toBe('');
  });

  it('names the event and tells AP to add it in Workday', () => {
    expect(formatEventNotAppliedNotes(['2026 Spring Demo Summit'])).toBe(
      '\n\nEvent not applied: "2026 Spring Demo Summit" is not an event the purchase order carries on the line it was matched to, so it was not added as an event worktag. Add the event in Workday if this invoice needs one.'
    );
  });

  it('bounds the note: long names are cut, extra names are counted, and quotes and line breaks are flattened', () => {
    const note = formatEventNotAppliedNotes(['x'.repeat(500), 'a\n"b"\u0007', 'c', 'd', 'e']);
    expect(note).toContain(`"${'x'.repeat(80)}..."`);
    expect(note).toContain(`"a 'b'"`);
    expect(note).not.toMatch(/[\u0000-\u0009\u000b-\u001f]/);
    expect(note).toContain('and 2 more are not events the purchase order carries on the line they were matched to');
    expect(note).not.toContain('"d"');
  });
});

describe('formatEventRejectedNotes', () => {
  const omitted = [{ field: 'worktag:event' as const, label: 'omitted Event worktag' }];

  it('reports only when the accepted payload left the event off', () => {
    expect(formatEventRejectedNotes([], [{ eventId: 'EVT-1' }])).toBe('');
    expect(formatEventRejectedNotes(omitted, [{ eventId: 'EVT-1' }])).toContain('Workday did not accept the event "EVT-1"');
  });

  it('skips a blank eventId in favor of the WID', () => {
    expect(formatEventRejectedNotes(omitted, [{ eventId: '  ', eventWid: 'wid-2' }])).toContain('"wid-2"');
  });

  it('names an event carried as a WID', () => {
    expect(formatEventRejectedNotes(omitted, [{ eventWid: 'wid-1' }])).toContain('"wid-1"');
  });

  it('does not name an event when the lines carry none', () => {
    expect(formatEventRejectedNotes(omitted, [{ eventId: null }])).toContain('Workday did not accept the event on this invoice');
  });
});

describe('invalidIdValuesIn', () => {
  it('reads the rejected value and its ID type', () => {
    expect(invalidIdValuesIn("Invalid ID value. '2026 Spring Demo Summit' is not a valid ID value for type = 'Organization_Reference_ID'")).toEqual([
      { value: '2026 Spring Demo Summit', type: 'Organization_Reference_ID' },
    ]);
  });

  it('keeps an apostrophe inside the value and finds several faults', () => {
    expect(invalidIdValuesIn("Invalid ID value 'O'Neil Open' is not a valid ID value for type = 'Organization_Reference_ID' Invalid ID value 'X' is not a valid ID value for type = 'Fund_ID'")).toEqual([
      { value: "O'Neil Open", type: 'Organization_Reference_ID' },
      { value: 'X', type: 'Fund_ID' },
    ]);
  });

  it('returns nothing for other faults', () => {
    expect(invalidIdValuesIn('Something else failed')).toEqual([]);
    expect(invalidIdValuesIn(undefined)).toEqual([]);
  });
});

describe('formatEventRejectedNotes for a partial omission', () => {
  it('names only the rejected events and says other events were applied', () => {
    const note = formatEventRejectedNotes(
      [{ field: 'worktag:event', label: 'omitted Event worktag', values: ['EVT-Rejected'] }],
      [{ eventId: 'EVT-Rejected' }, { eventId: 'EVT-Kept' }],
    );
    expect(note).toContain('"EVT-Rejected"');
    expect(note).not.toContain('EVT-Kept');
    expect(note).toContain('left off the lines that carried it');
    expect(note).not.toContain('rest of the coding');
  });
});
