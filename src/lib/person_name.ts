import { supplierNamesMatch } from './po_supplier.js';

/**
 * Person-name matching for a reimbursement payee. A reimbursement form is filled in by the person being paid, who
 * may print a credential after the name ("Jane Doe, PGA") or leave out a middle name the supplier record carries.
 * The rules here let those differences through while first and last name must still agree. Nothing here changes
 * `supplierNamesMatch`, which business matching keeps using.
 */

/**
 * Credentials that may follow a person's name. Deliberately small and explicit: a token that is not listed makes the
 * names differ, which stops for manual entry instead of guessing. Short tokens that are also surnames ("MD", "PE")
 * are left out for the same reason.
 */
const CREDENTIALS = new Set(['pga', 'lpga', 'cgcs', 'cpa', 'mba', 'phd', 'esq', 'cmp', 'cfa', 'pmp']);

/** Generation suffixes name a different person ("Sr" and "Jr" are often father and son), so they never count as credentials. */
const GENERATIONS = new Set(['jr', 'sr', 'ii', 'iii', 'iv']);

/**
 * Words that make a name a business, not a person: legal-entity words and common trade words. A business name
 * only ever matches under the strict rule, so "Reyes Event Productions LLC" never stands in for "Reyes Productions".
 */
const BUSINESS_WORDS = new Set([
  'inc', 'incorporated', 'llc', 'ltd', 'limited', 'co', 'corp', 'corporation', 'company', 'lp', 'llp', 'pllc', 'pc',
  'group', 'holdings', 'enterprises', 'intl', 'international', 'division', 'dba', 'mfg', 'manufacturing',
  'hotel', 'hotels', 'inn', 'suites', 'resort', 'resorts', 'lodge', 'club', 'clubs', 'golf', 'course', 'courses',
  'event', 'events', 'production', 'productions', 'studio', 'studios', 'photography', 'travel', 'tours', 'tour',
  'airline', 'airlines', 'airways', 'foundation', 'association', 'society', 'school', 'university', 'college',
  'institute', 'academy', 'league', 'service', 'services', 'supply', 'supplies', 'equipment', 'systems', 'solutions',
  'associates', 'partners', 'consulting', 'consultants', 'restaurant', 'grill', 'cafe', 'rental', 'rentals', 'sales',
  'shop', 'store', 'market', 'bank', 'insurance', 'agency', 'center', 'centre',
]);

export interface PersonName {
  first: string;
  middle: string[];
  last: string;
  /** "jr", "sr", "ii", "iii" or "iv" when the name carries one. */
  generation?: string;
}

// Hyphens and apostrophes stay inside a word, so "Smith-Jones" and "O'Brien" are each one word. A double-barrelled
// surname then never passes as a middle name, and a spelling that differs only by a hyphen stops for manual entry.
function wordsOf(part: string): string[] {
  return part
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[’`]/g, "'")
    .replace(/[^\p{L}\p{N}'-]+/gu, ' ')
    .split(' ')
    .map((word) => word.replace(/^[-']+|[-']+$/g, ''))
    .filter(Boolean);
}

function splitParts(raw: string): string[][] {
  return raw.split(',').map(wordsOf).filter((words) => words.length > 0);
}

const TRAILING_CREDENTIAL = new RegExp(`(?:\\s*,\\s*|\\s+)(?:${[...CREDENTIALS].join('|')})\\.?\\s*$`, 'i');

/**
 * The name with the credentials printed after it removed ("Jane Doe, PGA", "Jane Doe PGA" and "Jane Doe, PGA, CGCS" all
 * give "Jane Doe"). Everything else is left as printed, so a business name such as "A.B.C. Rentals" still reads the way
 * `supplierNamesMatch` expects. A credential is dropped only while at least two words remain, and generation suffixes
 * are kept because they tell people apart.
 */
export function stripNameCredentials(raw: string): string {
  let name = raw.trim();
  for (;;) {
    const shorter = name.replace(TRAILING_CREDENTIAL, '').trim();
    if (shorter === name || wordsOf(shorter).length < 2) return name;
    name = shorter;
  }
}

function takeTrailingSuffixes(words: string[], minRemaining: number): { words: string[]; generation?: string } {
  let kept = words;
  let generation: string | undefined;
  while (kept.length > minRemaining) {
    const last = kept[kept.length - 1];
    if (CREDENTIALS.has(last)) kept = kept.slice(0, -1);
    else if (GENERATIONS.has(last)) {
      generation ??= last;
      kept = kept.slice(0, -1);
    } else break;
  }
  return { words: kept, ...(generation ? { generation } : {}) };
}

/**
 * Reads a printed person name as first, middle words, and last. Understands trailing credentials and generation
 * suffixes (with or without a comma) and the reversed "Last, First Middle" form when the part before the comma is a
 * single word. Returns undefined for anything that is not plainly a person: fewer than two words, an initial as the
 * first or last name, a digit, or a business word.
 */
export function parsePersonName(raw: string): PersonName | undefined {
  const parts = splitParts(raw);
  let generation: string | undefined;
  while (parts.length > 1 && parts[parts.length - 1].every((word) => CREDENTIALS.has(word) || GENERATIONS.has(word))) {
    const popped = parts.pop() ?? [];
    generation ??= popped.find((word) => GENERATIONS.has(word));
  }

  let words: string[];
  if (parts.length === 1) {
    const taken = takeTrailingSuffixes(parts[0], 2);
    words = taken.words;
    generation ??= taken.generation;
  } else if (parts.length === 2 && parts[0].length === 1) {
    const taken = takeTrailingSuffixes(parts[1], 1);
    generation ??= taken.generation;
    words = [...taken.words, ...parts[0]];
  } else {
    return undefined;
  }

  if (words.length < 2) return undefined;
  if (words.some((word) => /\d/.test(word) || BUSINESS_WORDS.has(word))) return undefined;
  const first = words[0];
  const last = words[words.length - 1];
  if (first.length < 2 || last.length < 2) return undefined;
  return { first, middle: words.slice(1, -1), last, ...(generation ? { generation } : {}) };
}

function middleWordsAgree(left: string, right: string): boolean {
  return left === right || (left.length === 1 && right.startsWith(left)) || (right.length === 1 && left.startsWith(right));
}

// A missing middle name agrees with anything. When both carry one, each word of the shorter list must agree, in
// order, with a word of the longer one: an initial agrees with a word that starts with it, two different words do not.
function middlesAgree(left: string[], right: string[]): boolean {
  const [short, long] = left.length <= right.length ? [left, right] : [right, left];
  let at = 0;
  for (const word of short) {
    while (at < long.length && !middleWordsAgree(word, long[at])) at += 1;
    if (at >= long.length) return false;
    at += 1;
  }
  return true;
}

/**
 * The same person written two ways: equal first and last names, middle names that do not conflict (one may be missing
 * or an initial), and generation suffixes that agree when both names carry one. A nickname or a different first
 * letter is a different name. With `requireSameGeneration` a suffix on one side only is a difference too: "John Smith"
 * and "John Smith Sr" may be son and father, which a name-only lookup cannot tell apart.
 */
export function personNamesMatch(left: string, right: string, options: { requireSameGeneration?: boolean } = {}): boolean {
  const a = parsePersonName(left);
  const b = parsePersonName(right);
  if (!a || !b) return false;
  if (a.first !== b.first || a.last !== b.last) return false;
  if (options.requireSameGeneration ? a.generation !== b.generation : a.generation && b.generation && a.generation !== b.generation) return false;
  return middlesAgree(a.middle, b.middle);
}

/**
 * Whether a payee name printed on a reimbursement form is the name of a cached supplier: the strict business rule
 * (as printed, then with credentials ignored), or the person rule above.
 */
export function payeeNamesMatch(formName: string, supplierName: string, options: { requireSameGeneration?: boolean } = {}): boolean {
  return supplierNamesMatch(formName, supplierName)
    || supplierNamesMatch(stripNameCredentials(formName), stripNameCredentials(supplierName))
    || personNamesMatch(formName, supplierName, options);
}
