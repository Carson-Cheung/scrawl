/**
 * The characters the personal engine learns and the order they are prompted in.
 */

/**
 * Prompted first, grouped by what they get mistaken for, so a few minutes of
 * training already fixes the mistakes that hurt most in code.
 */
const CONFUSABLE = [
  'C', '(', 'c',
  'S', 's', '5',
  'O', 'o', '0',
  'l', 'I', '1', '|',
  ',', '.', "'",
  ':', ';',
  '[', 'L',
  ']', 'J',
  ')', '{', '}',
  '"', '`', '-', '_', '=',
  'Z', 'z', '2', '7',
];

const LOWER = 'abcdefghijklmnopqrstuvwxyz'.split('');
const UPPER = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
const DIGITS = '0123456789'.split('');
const SYMBOLS = ['(', ')', '[', ']', '{', '}', '<', '>', ',', '.', ';', ':', "'", '"', '`', '-', '_', '=', '+', '*', '/', '\\', '|', '!', '?', '%', '#', '@', '&', '^', '~', '$'];

function unique(chars: string[]): string[] {
  return [...new Set(chars)];
}

/** Every character the engine can be trained on, in prompt order. */
export const TRAINING_CHARS: readonly string[] = unique([...CONFUSABLE, ...LOWER, ...DIGITS, ...UPPER, ...SYMBOLS]);

/** Prompt tiers: each tier is filled to the target before the next one starts. */
export const TIERS: readonly (readonly string[])[] = (() => {
  const seen = new Set<string>();
  const take = (chars: string[]) => {
    const tier = chars.filter((c) => !seen.has(c));
    tier.forEach((c) => seen.add(c));
    return tier;
  };
  return [take(CONFUSABLE), take(LOWER), take(DIGITS), take(UPPER), take(SYMBOLS)];
})();

const NAMES: Record<string, string> = {
  '(': 'left parenthesis',
  ')': 'right parenthesis',
  '[': 'left bracket',
  ']': 'right bracket',
  '{': 'left brace',
  '}': 'right brace',
  '<': 'less than',
  '>': 'greater than',
  ',': 'comma',
  '.': 'period',
  ';': 'semicolon',
  ':': 'colon',
  "'": 'single quote',
  '"': 'double quote',
  '`': 'backtick',
  '-': 'minus',
  '_': 'underscore',
  '=': 'equals',
  '+': 'plus',
  '*': 'asterisk',
  '/': 'slash',
  '\\': 'backslash',
  '|': 'vertical bar',
  '!': 'exclamation mark',
  '?': 'question mark',
  '%': 'percent',
  '#': 'hash',
  '@': 'at sign',
  '&': 'ampersand',
  '^': 'caret',
  '~': 'tilde',
  '$': 'dollar',
  '0': 'digit zero',
  '1': 'digit one',
  '2': 'digit two',
  '5': 'digit five',
  '7': 'digit seven',
  l: 'lowercase L',
  I: 'capital i',
  O: 'capital o',
  o: 'lowercase o',
};

/** A spoken name, so lookalikes such as l, I, 1 and | can't be mixed up in the prompt. */
export function describeChar(char: string): string {
  if (NAMES[char]) {
    return NAMES[char];
  }
  if (/[a-z]/.test(char)) {
    return `lowercase ${char}`;
  }
  if (/[A-Z]/.test(char)) {
    return `capital ${char}`;
  }
  return `digit ${char}`;
}

export function isTrainingChar(char: string): boolean {
  return TRAINING_CHARS.includes(char);
}

export interface FocusItem {
  char: string;
  remaining: number;
}

/**
 * Picks the next character to prompt. Focus items (weak characters) come first.
 * Inside a tier the character with the fewest samples goes next, so samples of
 * lookalikes are collected side by side. Skipped characters only come back once
 * everything else has reached the target.
 */
export function nextPrompt(
  counts: ReadonlyMap<string, number>,
  target: number,
  skipped: ReadonlySet<string> = new Set(),
  focus: readonly FocusItem[] = [],
): string | undefined {
  const pending = focus.find((f) => f.remaining > 0);
  if (pending) {
    return pending.char;
  }
  const count = (c: string) => counts.get(c) ?? 0;
  for (const allowSkipped of [false, true]) {
    for (const tier of TIERS) {
      let best: string | undefined;
      for (const c of tier) {
        if (count(c) >= target || (!allowSkipped && skipped.has(c))) {
          continue;
        }
        if (best === undefined || count(c) < count(best)) {
          best = c;
        }
      }
      if (best !== undefined) {
        return best;
      }
    }
  }
  return undefined;
}
