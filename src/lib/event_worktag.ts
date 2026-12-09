import type { AppliedFallback } from './workday.js';

// The line-merge model is shown the PO lines and asked for an event worktag it finds on one. It has also returned
// the name of an event read from a PO line description, which Workday rejects as an Organization_Reference_ID.
// An event worktag is submitted only when it is a worktag the PO itself carries (a real Workday ID) or an event
// resolved from the cache by WID; any other value is dropped and reported in the Workday note.

export const OMITTED_EVENT_FALLBACK_LABEL = 'omitted Event worktag';

function idKey(value: string): string {
  return value.trim().toLowerCase();
}

export interface MergedEventCheck<T extends { eventId?: string | null }> {
  lines: T[];
  /** Event text the model returned that the PO does not carry on the line it matched, in first-seen order. */
  unresolvedEventNames: string[];
}

function canonicalIds(ids: Iterable<string>): Map<string, string> {
  const canonical = new Map<string, string>();
  for (const id of ids) if (!canonical.has(idKey(id))) canonical.set(idKey(id), id);
  return canonical;
}

/**
 * `poWorktagIds` are the event-eligible reference IDs on the PO lines; a kept event is submitted with the PO's exact
 * value. `idsForLine` narrows a line that matched a PO line to that line's own IDs, so a row never takes an event
 * that only another PO line carries; it returns undefined for a line with no PO line, which uses `poWorktagIds`.
 */
export function dropUnverifiedEventIds<T extends { eventId?: string | null }>(
  lines: readonly T[],
  poWorktagIds: Iterable<string>,
  idsForLine?: (line: T) => Iterable<string> | undefined
): MergedEventCheck<T> {
  const pooled = canonicalIds(poWorktagIds);
  const unresolved = new Map<string, string>();
  const checked = lines.map((line) => {
    if (line.eventId == null) return line;
    const eventId = line.eventId.trim();
    if (!eventId) return { ...line, eventId: null };
    const scoped = idsForLine?.(line);
    const exact = (scoped ? canonicalIds(scoped) : pooled).get(idKey(eventId));
    if (exact) return exact === line.eventId ? line : { ...line, eventId: exact };
    if (!unresolved.has(idKey(eventId))) unresolved.set(idKey(eventId), eventId);
    return { ...line, eventId: null };
  });
  return { lines: checked, unresolvedEventNames: [...unresolved.values()] };
}

const NOTE_NAME_LIMIT = 80;
const NOTE_NAME_COUNT = 3;

function cleanName(name: string): string {
  return name.replace(/[\u0000-\u001f\u007f]+|\s+/g, ' ').replace(/["\\]/g, "'").trim();
}

function quoted(names: readonly string[]): string {
  const cleaned = names.map(cleanName).filter(Boolean);
  const shown = cleaned.slice(0, NOTE_NAME_COUNT).map((clean) => `"${clean.length > NOTE_NAME_LIMIT ? `${clean.slice(0, NOTE_NAME_LIMIT)}...` : clean}"`);
  const more = cleaned.length - shown.length;
  return more > 0 ? `${shown.join(', ')} and ${more} more` : shown.join(', ');
}

/** Workday note for event text the PO does not carry as an event on the matched line, so it was not added as an event worktag. */
export function formatEventNotAppliedNotes(unresolvedEventNames: readonly string[] | undefined): string {
  const names = unresolvedEventNames?.filter((name) => cleanName(name)) ?? [];
  if (!names.length) return '';
  const single = names.length === 1;
  return `\n\nEvent not applied: ${quoted(names)} ${single ? 'is' : 'are'} not ${single ? 'an event' : 'events'} the purchase order carries on the line ${single ? 'it was' : 'they were'} matched to, so ${single ? 'it was' : 'they were'} not added as an event worktag. Add the event in Workday if this invoice needs one.`;
}

/**
 * Workday note for an event Workday rejected and the repair retry dropped. `appliedFallbacks` is what the accepted
 * payload carried, so the note is written only when the event really was left off.
 */
export function formatEventRejectedNotes(
  appliedFallbacks: readonly Pick<AppliedFallback, 'field' | 'label' | 'values'>[],
  lines: ReadonlyArray<{ eventId?: string | null; eventWid?: string | null }> | undefined
): string {
  if (!appliedFallbacks.some((fallback) => fallback.field === 'worktag:event' && fallback.label === OMITTED_EVENT_FALLBACK_LABEL)) return '';
  const rejectedValues = appliedFallbacks.find((fallback) => fallback.field === 'worktag:event')?.values;
  const submitted = rejectedValues?.length
    ? rejectedValues
    : [...new Set((lines ?? []).map((line) => [line.eventId, line.eventWid].map((value) => value?.trim()).find(Boolean)).filter((value): value is string => Boolean(value)))];
  const named = submitted.length ? ` ${quoted(submitted)}` : '';
  if (rejectedValues?.length) {
    return `\n\nEvent not applied: Workday did not accept the event${named} on this invoice, so it was left off the lines that carried it. Add the event in Workday if this invoice needs one.`;
  }
  return `\n\nEvent not applied: Workday did not accept the event${named} on this invoice, so the event coding the agent could identify was left off. Check the lines in Workday and add the event if this invoice needs one.`;
}
