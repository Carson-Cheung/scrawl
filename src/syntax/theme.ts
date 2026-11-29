import * as path from 'path';
import { parse as parseJsonc, ParseError } from 'jsonc-parser';
import { parseRawGrammar, type IRawTheme } from 'vscode-textmate';

export interface TokenColorRule {
  name?: string;
  scope?: string | string[];
  settings: { foreground?: string; background?: string; fontStyle?: string };
}

export interface ThemeData {
  name: string;
  colors: Record<string, string>;
  tokenColors: TokenColorRule[];
}

export type ReadFile = (file: string) => Promise<string>;

/** Theme files are JSONC: comments and trailing commas are common. */
export function parseJsoncText(text: string): unknown {
  const errors: ParseError[] = [];
  const value = parseJsonc(text, errors, { allowTrailingComma: true, disallowComments: false });
  if (value === undefined) {
    throw new Error('not valid JSON');
  }
  return value;
}

function asObject(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function isPlist(file: string): boolean {
  return !/\.json$/i.test(file);
}

function validRules(value: unknown): TokenColorRule[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((r): r is TokenColorRule => !!asObject(r) && !!asObject((r as TokenColorRule).settings));
}

async function loadTokenColorFile(file: string, read: ReadFile): Promise<TokenColorRule[]> {
  const text = await read(file);
  if (isPlist(file)) {
    return validRules((parseRawGrammar(text, file) as unknown as { settings?: unknown }).settings);
  }
  const data = parseJsoncText(text);
  return validRules(Array.isArray(data) ? data : asObject(data)?.tokenColors);
}

/**
 * Loads a color theme and the themes it includes. Included themes come first so
 * the including theme's rules and colors win, which is how the editor merges them.
 */
export async function loadTheme(file: string, read: ReadFile, seen: Set<string> = new Set()): Promise<ThemeData> {
  const key = path.resolve(file).toLowerCase();
  if (seen.has(key) || seen.size > 16) {
    throw new Error(`theme include loop at ${file}`);
  }
  seen.add(key);

  const result: ThemeData = { name: '', colors: {}, tokenColors: [] };
  const text = await read(file);
  if (isPlist(file)) {
    const plist = parseRawGrammar(text, file) as unknown as { name?: unknown; settings?: unknown };
    result.name = typeof plist.name === 'string' ? plist.name : '';
    result.tokenColors = validRules(plist.settings);
    return result;
  }

  const data = asObject(parseJsoncText(text)) ?? {};
  if (typeof data.include === 'string') {
    const base = await loadTheme(path.join(path.dirname(file), data.include), read, seen);
    result.name = base.name;
    Object.assign(result.colors, base.colors);
    result.tokenColors.push(...base.tokenColors);
  }
  const colors = asObject(data.colors);
  if (colors) {
    for (const [k, v] of Object.entries(colors)) {
      if (typeof v === 'string') {
        result.colors[k] = v;
      }
    }
  }
  if (typeof data.tokenColors === 'string') {
    result.tokenColors.push(...(await loadTokenColorFile(path.join(path.dirname(file), data.tokenColors), read)));
  } else {
    result.tokenColors.push(...validRules(data.tokenColors));
  }
  if (typeof data.name === 'string') {
    result.name = data.name;
  }
  return result;
}

/**
 * Scopes behind the shorthand keys of `editor.tokenColorCustomizations`. The
 * editor maps `keywords` to `keyword - keyword.operator`, a selector TextMate
 * themes here cannot express, so the common keyword scopes are listed instead.
 */
export const CUSTOMIZATION_SCOPES: Record<string, string[]> = {
  comments: ['comment', 'punctuation.definition.comment'],
  strings: ['string', 'meta.embedded.assembly'],
  keywords: ['keyword.control', 'keyword.other', 'keyword.declaration', 'storage', 'storage.type', 'storage.modifier'],
  numbers: ['constant.numeric'],
  types: ['entity.name.type', 'entity.name.class', 'support.type', 'support.class'],
  functions: ['entity.name.function', 'support.function'],
  variables: ['variable', 'entity.name.variable'],
};

function rulesFromBlock(block: Record<string, unknown>): TokenColorRule[] {
  const rules: TokenColorRule[] = [];
  for (const [key, scope] of Object.entries(CUSTOMIZATION_SCOPES)) {
    const value = block[key];
    if (typeof value === 'string') {
      rules.push({ scope, settings: { foreground: value } });
    } else {
      const style = asObject(value);
      if (style) {
        const settings: TokenColorRule['settings'] = {};
        if (typeof style.foreground === 'string') {
          settings.foreground = style.foreground;
        }
        if (typeof style.fontStyle === 'string') {
          settings.fontStyle = style.fontStyle;
        }
        rules.push({ scope, settings });
      }
    }
  }
  rules.push(...validRules(block.textMateRules));
  return rules;
}

function themeKeyMatches(key: string, themeNames: string[]): boolean {
  const names = [...key.matchAll(/\[([^\]]+)\]/g)].map((m) => m[1]);
  if (!names.length || names.join('').length + names.length * 2 !== key.length) {
    return false;
  }
  return names.some((pattern) => {
    const re = new RegExp(`^${pattern.split('*').map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`, 'i');
    return themeNames.some((n) => re.test(n));
  });
}

/**
 * Rules from `editor.tokenColorCustomizations`: shorthand keys, then
 * `textMateRules`, then the same for blocks scoped to this theme
 * (`"[Theme Name]": {...}`), so theme-specific settings win.
 */
export function customizationRules(customizations: unknown, themeNames: string[]): TokenColorRule[] {
  const root = asObject(customizations);
  if (!root) {
    return [];
  }
  const rules = rulesFromBlock(root);
  for (const [key, value] of Object.entries(root)) {
    const block = asObject(value);
    if (block && key.startsWith('[') && themeKeyMatches(key, themeNames)) {
      rules.push(...rulesFromBlock(block));
    }
  }
  return rules;
}

function hasScope(rule: TokenColorRule): boolean {
  return Array.isArray(rule.scope) ? rule.scope.length > 0 : typeof rule.scope === 'string' && rule.scope.trim() !== '';
}

/**
 * Builds the theme for the tokenizer. The first, scopeless setting holds the
 * default colors; the editor takes them from `editor.foreground` and
 * `editor.background` when the theme defines those.
 */
export function toRawTheme(theme: ThemeData, extra: TokenColorRule[], fallbackForeground: string): IRawTheme {
  const rules = [...theme.tokenColors, ...extra];
  const scopeless = rules.filter((r) => !hasScope(r));
  const pick = (key: 'foreground' | 'background') =>
    [...scopeless].reverse().find((r) => typeof r.settings[key] === 'string')?.settings[key];
  const foreground = theme.colors['editor.foreground'] ?? pick('foreground') ?? fallbackForeground;
  const background = theme.colors['editor.background'] ?? pick('background');
  const defaults: TokenColorRule = { settings: background ? { foreground, background } : { foreground } };
  return { name: theme.name, settings: [defaults, ...rules.filter(hasScope)] };
}
