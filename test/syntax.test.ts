import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import * as oniguruma from 'vscode-oniguruma';
import { INITIAL, Registry, type IRawGrammar, type IRawTheme } from 'vscode-textmate';
import { customizationRules, loadTheme, parseJsoncText, toRawTheme } from '../src/syntax/theme';
import { DEFAULT_COLOR, encodeLine, FONT_BOLD, FONT_ITALIC, LineTokenizer } from '../src/syntax/tokens';

function memoryFs(files: Record<string, string>) {
  return async (file: string) => {
    const key = path.normalize(file);
    const hit = Object.entries(files).find(([name]) => path.normalize(name) === key);
    if (!hit) {
      throw new Error(`missing ${file}`);
    }
    return hit[1];
  };
}

test('JSONC with comments and trailing commas parses', () => {
  assert.deepEqual(parseJsoncText('{ // note\n "a": [1, 2,], /* x */ }'), { a: [1, 2] });
});

test('theme includes are merged with the including theme winning', async () => {
  const read = memoryFs({
    '/t/modern.json': `{
      // like Dark Modern
      "name": "Modern",
      "include": "./plus.json",
      "colors": { "editor.foreground": "#CCCCCC", },
    }`,
    '/t/plus.json': `{
      "name": "Plus",
      "include": "./base.json",
      "tokenColors": [ { "scope": "keyword", "settings": { "foreground": "#C586C0" } }, ],
    }`,
    '/t/base.json': `{
      "colors": { "editor.foreground": "#D4D4D4", "editor.background": "#1E1E1E" },
      "tokenColors": [
        { "scope": "keyword", "settings": { "foreground": "#569CD6" } },
        { "scope": "comment", "settings": { "foreground": "#6A9955" } }
      ]
    }`,
  });
  const theme = await loadTheme('/t/modern.json', read);
  assert.equal(theme.name, 'Modern');
  assert.deepEqual(theme.colors, { 'editor.foreground': '#CCCCCC', 'editor.background': '#1E1E1E' });
  assert.deepEqual(
    theme.tokenColors.map((r) => r.settings.foreground),
    ['#569CD6', '#6A9955', '#C586C0'],
  );
});

test('an include loop is reported instead of recursing forever', async () => {
  const read = memoryFs({ '/t/a.json': '{"include": "./b.json"}', '/t/b.json': '{"include": "./a.json"}' });
  await assert.rejects(loadTheme('/t/a.json', read), /loop/);
});

test('tokenColors may point at a separate file', async () => {
  const read = memoryFs({
    '/t/theme.json': '{"tokenColors": "./colors.json"}',
    '/t/colors.json': '{"tokenColors": [{"scope": "string", "settings": {"foreground": "#CE9178"}}]}',
  });
  assert.equal((await loadTheme('/t/theme.json', read)).tokenColors[0].settings.foreground, '#CE9178');
});

test('tokenColorCustomizations: shorthand keys, textMateRules, then theme blocks', () => {
  const rules = customizationRules(
    {
      comments: '#FF0000',
      strings: { foreground: '#00FF00', fontStyle: 'italic' },
      textMateRules: [{ scope: 'variable.other', settings: { foreground: '#0000FF' } }],
      '[Dark Modern]': { numbers: '#123456' },
      '[Other Theme]': { numbers: '#654321' },
      '[Dark*][Light*]': { functions: '#ABCDEF' },
      bogus: 3,
    },
    ['Dark Modern'],
  );
  assert.deepEqual(rules[0], { scope: ['comment', 'punctuation.definition.comment'], settings: { foreground: '#FF0000' } });
  assert.deepEqual(rules[1].settings, { foreground: '#00FF00', fontStyle: 'italic' });
  assert.equal(rules[2].scope, 'variable.other');
  const rest = rules.slice(3).map((r) => r.settings.foreground);
  assert.deepEqual(rest, ['#123456', '#ABCDEF']);
  assert.deepEqual(customizationRules(undefined, ['x']), []);
});

test('toRawTheme puts the editor colors first and drops other scopeless rules', () => {
  const raw = toRawTheme(
    {
      name: 'T',
      colors: { 'editor.foreground': '#CCCCCC' },
      tokenColors: [{ settings: { foreground: '#111111', background: '#222222' } }, { scope: 'comment', settings: { foreground: '#6A9955' } }],
    },
    [{ scope: 'string', settings: { foreground: '#CE9178' } }],
    '#D4D4D4',
  );
  assert.deepEqual(raw.settings[0], { settings: { foreground: '#CCCCCC', background: '#222222' } });
  assert.deepEqual(
    raw.settings.slice(1).map((r) => r.scope),
    ['comment', 'string'],
  );
  assert.equal(toRawTheme({ name: '', colors: {}, tokenColors: [] }, [], '#D4D4D4').settings[0].settings.foreground, '#D4D4D4');
});

const meta = (color: number, style = 0) => (color << 15) | (style << 11);

test('encodeLine merges equal neighbours and drops empty tokens', () => {
  const tokens = [0, meta(2), 3, meta(2), 5, meta(3, FONT_ITALIC), 5, meta(4), 9, meta(DEFAULT_COLOR)];
  assert.deepEqual(encodeLine(tokens, 10), [5, 2, 0, 4, 4, 0, 1, DEFAULT_COLOR, 0]);
});

test('encodeLine returns nothing for a line in the default style', () => {
  assert.deepEqual(encodeLine([0, meta(DEFAULT_COLOR)], 7), []);
  assert.deepEqual(encodeLine([0, meta(DEFAULT_COLOR)], 0), []);
  assert.deepEqual(encodeLine([0, meta(DEFAULT_COLOR, FONT_BOLD)], 2), [2, DEFAULT_COLOR, FONT_BOLD]);
});

const grammar = {
  scopeName: 'source.mini',
  patterns: [
    { match: '%.*$', name: 'comment.line.percent' },
    { begin: '/\\*', end: '\\*/', name: 'comment.block' },
    { match: '\\b[A-Z_][A-Za-z0-9_]*', name: 'variable.parameter' },
    { match: '\\b[a-z][A-Za-z0-9_]*(?=\\()', name: 'entity.name.function' },
    { match: ':-|\\bis\\b', name: 'keyword.operator' },
  ],
} as unknown as IRawGrammar;

const theme: IRawTheme = {
  name: 'mini',
  settings: [
    { settings: { foreground: '#CCCCCC' } },
    { scope: 'comment', settings: { foreground: '#6A9955', fontStyle: 'italic' } },
    { scope: 'variable', settings: { foreground: '#9CDCFE' } },
    { scope: 'entity.name.function', settings: { foreground: '#DCDCAA' } },
    { scope: 'keyword', settings: { foreground: '#C586C0' } },
  ],
};

async function miniGrammar() {
  const wasm = readFileSync(require.resolve('vscode-oniguruma/release/onig.wasm'));
  await oniguruma.loadWASM(wasm);
  const registry = new Registry({
    onigLib: Promise.resolve({
      createOnigScanner: (p: string[]) => new oniguruma.OnigScanner(p),
      createOnigString: (s: string) => new oniguruma.OnigString(s),
    }),
    loadGrammar: async (scope) => (scope === 'source.mini' ? grammar : null),
    theme,
  });
  const g = await registry.loadGrammar('source.mini');
  assert.ok(g);
  return { grammar: g, colors: registry.getColorMap() };
}

const grammarReady = miniGrammar();

function colored(line: string, spans: number[], colors: string[]): string[] {
  const out: string[] = [];
  let pos = 0;
  for (let i = 0; i < spans.length; i += 3) {
    const piece = line.slice(pos, pos + spans[i]);
    pos += spans[i];
    if (spans[i + 1] !== DEFAULT_COLOR || spans[i + 2]) {
      out.push(`${piece.trim()}=${colors[spans[i + 1]]}${spans[i + 2] & FONT_ITALIC ? '/i' : ''}`);
    }
  }
  return out;
}

test('a real grammar and theme produce colored spans', async () => {
  const { grammar: g, colors } = await grammarReady;
  assert.equal(colors[DEFAULT_COLOR], '#CCCCCC');
  const line = 'cash(Cash) :- C is Old + 1. % done';
  const r = g.tokenizeLine2(line, INITIAL);
  assert.deepEqual(colored(line, encodeLine(r.tokens, line.length), colors), [
    'cash=#DCDCAA',
    'Cash=#9CDCFE',
    ':-=#C586C0',
    'C=#9CDCFE',
    'is=#C586C0',
    'Old=#9CDCFE',
    '% done=#6A9955/i',
  ]);
});

test('LineTokenizer retokenizes only from the change until the state settles', async () => {
  const { grammar: g, colors } = await grammarReady;
  const t = new LineTokenizer(g);
  const lines = ['a(X).', 'b(Y).', 'c(Z).', 'd(W).'];
  const first = t.update(lines);
  assert.equal(t.lastTokenized, 4);
  assert.equal(first.length, 4);

  t.update(['a(X).', 'b(Q).', 'c(Z).', 'd(W).']);
  assert.equal(t.lastTokenized, 1);

  // Opening a block comment changes the state, so the following lines are redone.
  const opened = t.update(['a(X).', '/* b(Q).', 'c(Z).', 'd(W).']);
  assert.equal(t.lastTokenized, 3);
  assert.deepEqual(colored('c(Z).', opened[2], colors), ['c(Z).=#6A9955/i']);

  const closed = t.update(['a(X).', 'b(Q).', 'c(Z).', 'd(W).']);
  assert.equal(t.lastTokenized, 3);
  assert.deepEqual(colored('c(Z).', closed[2], colors), ['c=#DCDCAA', 'Z=#9CDCFE']);

  const inserted = t.update(['a(X).', 'new(N).', 'b(Q).', 'c(Z).', 'd(W).']);
  assert.equal(t.lastTokenized, 1);
  assert.deepEqual(colored('d(W).', inserted[4], colors), ['d=#DCDCAA', 'W=#9CDCFE']);

  const removed = t.update(['a(X).', 'd(W).']);
  assert.equal(t.lastTokenized, 0);
  assert.equal(removed.length, 2);
  assert.deepEqual(colored('d(W).', removed[1], colors), ['d=#DCDCAA', 'W=#9CDCFE']);
});
