import { isTrainingChar } from './charset';

/** Practice lines used when no document is open, chosen for lookalike characters. */
export const BUILTIN_SNIPPETS = [
  'cash(OldC, S),',
  'X is Y + 1.',
  'foo(Bar) :- baz.',
  '[H|T]',
  'if (a < b) {',
  'x = y * 2;',
  'print("ok")',
  'l1 = I0 + O1;',
  'f(5, S, s).',
  'a[i] = {};',
  "c = 'C';",
  'n % 2 == 0',
  'list[0:5]',
  'x->y = &z;',
  'return !done;',
  'Sum is S0 + 5,',
];

const MIN_LENGTH = 3;
const MAX_LENGTH = 22;

/** Short pieces of real code from a document, limited to characters the engine can learn. */
export function snippetsFromText(text: string, limit = 200): string[] {
  const out = new Set<string>();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\s+/g, ' ').trim();
    if (line.length < MIN_LENGTH || ![...line].every((c) => c === ' ' || isTrainingChar(c))) {
      continue;
    }
    if (line.length <= MAX_LENGTH) {
      out.add(line);
    } else {
      // Cut long lines at spaces so no snippet starts or ends mid-word.
      const words = line.split(' ');
      let piece = '';
      for (const w of words) {
        const next = piece ? `${piece} ${w}` : w;
        if (next.length > MAX_LENGTH) {
          if (piece.length >= MIN_LENGTH) out.add(piece);
          piece = w.length <= MAX_LENGTH ? w : '';
        } else {
          piece = next;
        }
      }
      if (piece.length >= MIN_LENGTH) out.add(piece);
    }
    if (out.size >= limit) {
      break;
    }
  }
  return [...out];
}

/** A random snippet, avoiding the ones shown most recently. */
export function pickSnippet(pool: readonly string[], recent: readonly string[], random: () => number = Math.random): string {
  const source = pool.length > 0 ? pool : BUILTIN_SNIPPETS;
  const fresh = source.filter((s) => !recent.includes(s));
  const from = fresh.length > 0 ? fresh : source;
  return from[Math.floor(random() * from.length)];
}
