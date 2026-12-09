import { isoCalendarDate, monthNumber } from '../prompts/invoice_ocr_prompt.js';

// Reads the dates a reimbursement form prints for its event ("NOVEMBER 3-6, 2026 - RED ROCK RESORT & SPA") and the
// dates an AP note states for the invoice. Pure and strict: an ambiguous or incomplete date is null, never a guess,
// because the invoice number is built from the result and a wrong date would defeat the duplicate check.

const MONTH = String.raw`(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?`;
const DAY = String.raw`(\d{1,2})(?:st|nd|rd|th)?`;
const YEAR = String.raw`(\d{4})`;
const NUMERIC_YEAR = String.raw`(\d{4}|\d{2})`;
const ISO = String.raw`(\d{4})-(\d{2})-(\d{2})`;
const TO = String.raw`(?:\s*[-\u2013\u2014\u2212]\s*|\s+(?:to|through|thru|until)\s+)`;

const pattern = (source: string): RegExp => new RegExp(String.raw`\b${source}(?![\d/])`, 'i');

const NAMED_RANGE = pattern(String.raw`${MONTH}\s+${DAY}(?:,?\s*${YEAR})?${TO}${MONTH}\s+${DAY},?\s*${YEAR}`);
const NAMED_SAME_MONTH_RANGE = pattern(String.raw`${MONTH}\s+${DAY}${TO}${DAY},?\s*${YEAR}`);
const DAY_FIRST_RANGE = pattern(String.raw`${DAY}${TO}${DAY}\s+${MONTH},?\s*${YEAR}`);
const NAMED_DATE = pattern(String.raw`${MONTH}\s+${DAY},?\s*${YEAR}`);
const DAY_FIRST_DATE = pattern(String.raw`${DAY}\s+${MONTH},?\s*${YEAR}`);
const NUMERIC_RANGE = pattern(String.raw`(\d{1,2})/(\d{1,2})(?:/${NUMERIC_YEAR})?${TO}(\d{1,2})/(\d{1,2})/${NUMERIC_YEAR}`);
const NUMERIC_DATE = pattern(String.raw`(\d{1,2})/(\d{1,2})/${NUMERIC_YEAR}`);
const ISO_RANGE = pattern(String.raw`${ISO}${TO}${ISO}`);
const ISO_DATE = pattern(ISO);

// A second date left over after the first expression was cut out means the text is a list or a mix, not one event.
const STRAY_DATE = new RegExp(
  String.raw`\b${MONTH}\s+\d{1,2}\b|\b\d{1,2}(?:st|nd|rd|th)?\s+${MONTH}\b|\b\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}\b|\b\d{1,2}/\d{1,2}\b|\b\d{4}-\d{2}-\d{2}\b`,
  'i'
);

const normalized = (text: string): string => text.replace(/\s+/g, ' ').trim();
const num = (value: string): number => Number(value);
const yearOf = (value: string): number => (value.length === 2 ? 2000 + num(value) : num(value));

function named(month: string, day: string, year: number): string | null {
  const monthIndex = monthNumber(month.replace(/\.$/, ''));
  return monthIndex ? isoCalendarDate(year, monthIndex, num(day)) : null;
}

function ordered(start: string | null, end: string | null): string | null {
  return start && end && start <= end ? end : null;
}

// Each reader gets the regex groups and returns the last day of the expression (null when it is not a valid one).
const READERS: ReadonlyArray<readonly [RegExp, (m: RegExpMatchArray) => string | null]> = [
  [NAMED_RANGE, (m) => {
    const endYear = num(m[6]);
    const endMonth = monthNumber(m[4].replace(/\.$/, ''));
    const startMonth = monthNumber(m[1].replace(/\.$/, ''));
    if (!endMonth || !startMonth) return null;
    const startYear = m[3] ? num(m[3]) : startMonth > endMonth ? endYear - 1 : endYear;
    return ordered(named(m[1], m[2], startYear), named(m[4], m[5], endYear));
  }],
  [NAMED_SAME_MONTH_RANGE, (m) => ordered(named(m[1], m[2], num(m[4])), named(m[1], m[3], num(m[4])))],
  [DAY_FIRST_RANGE, (m) => ordered(named(m[3], m[1], num(m[4])), named(m[3], m[2], num(m[4])))],
  [NAMED_DATE, (m) => named(m[1], m[2], num(m[3]))],
  [DAY_FIRST_DATE, (m) => named(m[2], m[1], num(m[3]))],
  [NUMERIC_RANGE, (m) => {
    const endYear = yearOf(m[6]);
    const startYear = m[3] ? yearOf(m[3]) : num(m[1]) > num(m[4]) ? endYear - 1 : endYear;
    return ordered(isoCalendarDate(startYear, num(m[1]), num(m[2])), isoCalendarDate(endYear, num(m[4]), num(m[5])));
  }],
  [NUMERIC_DATE, (m) => isoCalendarDate(yearOf(m[3]), num(m[1]), num(m[2]))],
  [ISO_RANGE, (m) => ordered(isoCalendarDate(num(m[1]), num(m[2]), num(m[3])), isoCalendarDate(num(m[4]), num(m[5]), num(m[6])))],
  [ISO_DATE, (m) => isoCalendarDate(num(m[1]), num(m[2]), num(m[3]))],
];

/**
 * The last day of the one event date or date range in `text`, as YYYY-MM-DD, or null. A single date is its own last
 * day. Handles named months ("NOVEMBER 3-6, 2026", "Oct 30 - Nov 2, 2026", "Dec 29, 2026 - Jan 2, 2027", "3-6 November
 * 2026"), US numeric dates ("11/3/2026 - 11/6/2026") and ISO dates. A year is required, a range must not end before it
 * starts, and text that holds any other date is null. Text around the dates (a location after the range) is ignored.
 */
export function eventLastDayOf(text: string | null | undefined): string | null {
  const source = normalized(text ?? '');
  if (!source) return null;
  for (const [regex, read] of READERS) {
    const match = source.match(regex);
    if (!match || match.index === undefined) continue;
    const last = read(match);
    if (!last) return null;
    const rest = `${source.slice(0, match.index)} ${source.slice(match.index + match[0].length)}`;
    return STRAY_DATE.test(rest) ? null : last;
  }
  return null;
}

const SINGLE_DATE_READERS = [NAMED_DATE, DAY_FIRST_DATE, NUMERIC_DATE, ISO_DATE] as const;

function singleDateAtStart(text: string): { date: string; rest: string } | null {
  const source = normalized(text);
  for (const regex of SINGLE_DATE_READERS) {
    const match = source.match(regex);
    if (!match || match.index !== 0) continue;
    const reader = READERS.find(([candidate]) => candidate === regex);
    const date = reader ? reader[1](match) : null;
    return date ? { date, rest: source.slice(match[0].length) } : null;
  }
  return null;
}

const INVOICE_DATE_LABEL = /\binvoice\s+date\b/gi;
const LABEL_FILLER = /^\s*(?:is|should\s+be|to\s+be|will\s+be|=|:|-|\u2013)?\s*(?:the\s+)?/i;
const USE_AS_INVOICE_DATE = /\buse\s+(.{1,30}?)\s+as\s+the\s+invoice\s+date\b/gi;
const STATEMENT_LIMIT = 100;
const SNIPPET_LIMIT = 40;
// What a statement that is meant as a date starts with, so a note that only mentions the label adds nothing.
const DATE_LIKE_START = new RegExp(String.raw`^(?:${MONTH}\s+\d|\d{1,2}(?:st|nd|rd|th)?\s+${MONTH}\b|(?:\d{1,2}|\?{1,2})[/.-](?=[\d?])|\d{4}-\d)`, 'i');
const RANGE_CONTINUATION = new RegExp(String.raw`^\s*(?:[-\u2013\u2014\u2212]|to\b|through\b|thru\b|until\b)\s*\d`, 'i');

export interface NoteInvoiceDates {
  /** The distinct dates stated, in the order they appear. */
  dates: string[];
  /** Statements that start like a date but are a range, a date with another date beside it, or not fully readable. */
  unclear: string[];
}

/**
 * Reads one statement ("11/6/2026", "Nov 6, 2026 per Tiffany"). Only one complete date counts: a range, a second date
 * in the same statement, or a date that cannot be read in full is unclear and must go to a person.
 */
function readStatement(statement: string, found: NoteInvoiceDates): void {
  const text = normalized(statement);
  if (!DATE_LIKE_START.test(text)) return;
  const read = singleDateAtStart(text);
  if (read && !STRAY_DATE.test(read.rest) && !RANGE_CONTINUATION.test(read.rest)) {
    if (!found.dates.includes(read.date)) found.dates.push(read.date);
    return;
  }
  found.unclear.push(text.slice(0, SNIPPET_LIMIT));
}

/**
 * The invoice dates an AP note states for the invoice itself ("Invoice date: 11/6/2026", "use Nov 6, 2026 as the
 * invoice date"). Each labeled statement is read on its own, up to the next label, so two labels with two dates give
 * two dates. Only a labeled date counts; a date that merely appears in a note does not, and a note that gives no date
 * after the label ("the invoice date is blank") adds nothing. A statement that is a range, holds a second date, or
 * starts like a date that cannot be read in full is returned as unclear instead of being guessed.
 */
export function invoiceDatesStatedInNote(text: string | null | undefined): NoteInvoiceDates {
  const found: NoteInvoiceDates = { dates: [], unclear: [] };
  for (const line of (text ?? '').split('\n')) {
    const labels = [...line.matchAll(INVOICE_DATE_LABEL)];
    labels.forEach((label, index) => {
      const start = (label.index ?? 0) + label[0].length;
      const end = labels[index + 1]?.index ?? line.length;
      readStatement(line.slice(start, end).slice(0, STATEMENT_LIMIT).replace(LABEL_FILLER, ''), found);
    });
    for (const match of line.matchAll(USE_AS_INVOICE_DATE)) readStatement(match[1], found);
  }
  return found;
}
