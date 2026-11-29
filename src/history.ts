/**
 * Insertion history, kept in the extension host because the webviews hold
 * keyboard focus and the editor's own undo never sees Scrawl's edits.
 *
 * An entry is one Scrawl edit (possibly several ranges, one per cursor).
 * Offsets always describe the current document: where `after` sits while the
 * entry is on the undo stack, and where `before` sits while it is on the redo
 * stack. Other edits shift them or invalidate the entry.
 */

export interface Change {
  offset: number;
  before: string;
  after: string;
}

/** A content change reported by the editor, in pre-change coordinates. */
export interface DocChange {
  offset: number;
  length: number;
  text: string;
}

export interface Entry {
  changes: Change[];
  label: string;
  valid: boolean;
}

export type Direction = 'undo' | 'redo';

export const HISTORY_LIMIT = 100;
const LABEL_LIMIT = 24;

function present(change: Change, dir: Direction): string {
  return dir === 'undo' ? change.after : change.before;
}

function replacement(change: Change, dir: Direction): string {
  return dir === 'undo' ? change.before : change.after;
}

/** Per change: the range's offset, the text it must still hold, and the text to put there. */
export function steps(entry: Entry, dir: Direction): { offset: number; expected: string; text: string }[] {
  return entry.changes.map((c) => ({ offset: c.offset, expected: present(c, dir), text: replacement(c, dir) }));
}

/** Offsets of the entry once it has been applied in the given direction. */
export function flip(entry: Entry, dir: Direction): Entry {
  let shift = 0;
  const changes = entry.changes.map((c) => {
    const moved = { ...c, offset: c.offset + shift };
    shift += replacement(c, dir).length - present(c, dir).length;
    return moved;
  });
  return { ...entry, changes };
}

function shiftEntry(entry: Entry, dir: Direction, doc: DocChange[]): Entry {
  if (!entry.valid) {
    return entry;
  }
  const changes: Change[] = [];
  for (const c of entry.changes) {
    const end = c.offset + present(c, dir).length;
    let shift = 0;
    for (const d of doc) {
      if (d.offset + d.length <= c.offset) {
        shift += d.text.length - d.length;
      } else if (d.offset < end) {
        return { ...entry, valid: false };
      }
    }
    changes.push({ ...c, offset: c.offset + shift });
  }
  return { ...entry, changes };
}

export function labelFor(changes: Change[]): string {
  const inserted = changes.find((c) => c.after)?.after;
  const raw = inserted === undefined ? 'Backspace' : inserted.trim() || inserted;
  const text = raw.replace(/\r?\n/g, '\\n').replace(/\t/g, '\\t');
  return text.length > LABEL_LIMIT ? `${text.slice(0, LABEL_LIMIT)}...` : text;
}

/**
 * Plans swapping the end of an entry's inserted text, `from`, for `to`: the
 * document edits to make now, and the changes to record in place of the entry
 * so a single undo goes back to the text before the original insertion.
 */
export function replaceTail(
  entry: Entry,
  from: string,
  to: string,
): { steps: { offset: number; expected: string; text: string }[]; changes: Change[] } | undefined {
  if (!entry.valid || !from || !entry.changes.length || entry.changes.some((c) => !c.after.endsWith(from))) {
    return undefined;
  }
  const edits = entry.changes.map((c) => ({ offset: c.offset + c.after.length - from.length, expected: from, text: to }));
  const changes = flip(entry, 'undo').changes.map((c) => ({
    offset: c.offset,
    before: c.before,
    after: c.after.slice(0, c.after.length - from.length) + to,
  }));
  return { steps: edits, changes };
}

interface Stacks {
  undo: Entry[];
  redo: Entry[];
}

export class InsertionHistory {
  private readonly documents = new Map<string, Stacks>();

  constructor(private readonly limit = HISTORY_LIMIT) {}

  private stacks(uri: string): Stacks {
    let s = this.documents.get(uri);
    if (!s) {
      s = { undo: [], redo: [] };
      this.documents.set(uri, s);
    }
    return s;
  }

  private push(stack: Entry[], entry: Entry): void {
    stack.push(entry);
    if (stack.length > this.limit) {
      stack.splice(0, stack.length - this.limit);
    }
  }

  /** Record an edit that was just applied. `edits` use pre-edit offsets, ascending and non-overlapping. */
  record(uri: string, edits: Change[]): void {
    const changes = edits.filter((c) => c.before !== c.after);
    if (!changes.length) {
      return;
    }
    const entry = flip({ changes, label: labelFor(changes), valid: true }, 'redo');
    const s = this.stacks(uri);
    s.redo.length = 0;
    this.push(s.undo, entry);
  }

  /** Keep stored offsets in step with an edit made by anyone else. */
  onDocumentChange(uri: string, changes: DocChange[]): void {
    const s = this.documents.get(uri);
    if (!s || !changes.length) {
      return;
    }
    s.undo = s.undo.map((e) => shiftEntry(e, 'undo', changes));
    s.redo = s.redo.map((e) => shiftEntry(e, 'redo', changes));
  }

  /** Remove and return the entry to undo or redo next. */
  take(uri: string, dir: Direction): Entry | undefined {
    const s = this.documents.get(uri);
    return (dir === 'undo' ? s?.undo : s?.redo)?.pop();
  }

  /** Put an entry back after a failed attempt that did not change the document. */
  restore(uri: string, entry: Entry, dir: Direction): void {
    const s = this.stacks(uri);
    this.push(dir === 'undo' ? s.undo : s.redo, entry);
  }

  /** File an entry on the opposite stack after it was applied in `dir`. */
  complete(uri: string, entry: Entry, dir: Direction): void {
    const s = this.stacks(uri);
    this.push(dir === 'undo' ? s.redo : s.undo, flip(entry, dir));
  }

  forget(uri: string): void {
    this.documents.delete(uri);
  }
}
