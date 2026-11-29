import { promises as fs } from 'fs';
import * as path from 'path';
import * as oniguruma from 'vscode-oniguruma';
import { parseRawGrammar, Registry, type IGrammar, type IOnigLib, type IRawTheme } from 'vscode-textmate';
import * as vscode from 'vscode';
import { customizationRules, loadTheme, toRawTheme } from './theme';
import { LineTokenizer } from './tokens';

interface GrammarIndex {
  /** scopeName -> grammar file */
  scopes: Map<string, string>;
  /** languageId -> scopeName */
  languages: Map<string, string>;
  /** target scopeName -> injected scopeNames */
  injections: Map<string, string[]>;
}

interface GrammarContribution {
  language?: unknown;
  scopeName?: unknown;
  path?: unknown;
  injectTo?: unknown;
}

interface ThemeContribution {
  id?: unknown;
  label?: unknown;
  uiTheme?: unknown;
  path?: unknown;
}

const BUILTIN_PREFIX = 'vscode.';

function indexGrammars(): GrammarIndex {
  const index: GrammarIndex = { scopes: new Map(), languages: new Map(), injections: new Map() };
  const languageOwners = new Map<string, boolean>();
  for (const ext of vscode.extensions.all) {
    const grammars = ext.packageJSON?.contributes?.grammars;
    if (!Array.isArray(grammars)) {
      continue;
    }
    const builtin = ext.id.startsWith(BUILTIN_PREFIX);
    for (const g of grammars as GrammarContribution[]) {
      if (typeof g?.scopeName !== 'string' || typeof g.path !== 'string') {
        continue;
      }
      const file = path.join(ext.extensionPath, g.path);
      if (!index.scopes.has(g.scopeName) || !builtin) {
        index.scopes.set(g.scopeName, file);
      }
      // An installed extension's grammar replaces the built-in one for its language.
      if (typeof g.language === 'string' && (!index.languages.has(g.language) || (!builtin && languageOwners.get(g.language)))) {
        index.languages.set(g.language, g.scopeName);
        languageOwners.set(g.language, builtin);
      }
      if (Array.isArray(g.injectTo)) {
        for (const target of g.injectTo) {
          if (typeof target === 'string') {
            const list = index.injections.get(target) ?? [];
            list.push(g.scopeName);
            index.injections.set(target, list);
          }
        }
      }
    }
  }
  return index;
}

const FALLBACK_THEMES: Record<number, string> = {
  [vscode.ColorThemeKind.Light]: 'Light Modern',
  [vscode.ColorThemeKind.Dark]: 'Dark Modern',
  [vscode.ColorThemeKind.HighContrast]: 'Default High Contrast',
  [vscode.ColorThemeKind.HighContrastLight]: 'Default High Contrast Light',
};

function configuredThemeName(): string {
  const workbench = vscode.workspace.getConfiguration('workbench');
  const kind = vscode.window.activeColorTheme.kind;
  if (vscode.workspace.getConfiguration('window').get<boolean>('autoDetectColorScheme')) {
    const key =
      kind === vscode.ColorThemeKind.Light || kind === vscode.ColorThemeKind.HighContrastLight
        ? 'preferredLightColorTheme'
        : 'preferredDarkColorTheme';
    const preferred = workbench.get<string>(key);
    if (preferred) {
      return preferred;
    }
  }
  return workbench.get<string>('colorTheme') || FALLBACK_THEMES[kind] || 'Dark Modern';
}

function findTheme(name: string): { file: string; dark: boolean; names: string[] } | undefined {
  const wanted = [name, name.replace(/^Default /, '')];
  for (const candidate of wanted) {
    for (const ext of vscode.extensions.all) {
      const themes = ext.packageJSON?.contributes?.themes;
      if (!Array.isArray(themes)) {
        continue;
      }
      for (const t of themes as ThemeContribution[]) {
        if (typeof t?.path === 'string' && (t.id === candidate || t.label === candidate)) {
          const names = [t.id, t.label, name].filter((s): s is string => typeof s === 'string');
          return { file: path.join(ext.extensionPath, t.path), dark: t.uiTheme !== 'vs' && t.uiTheme !== 'hc-light', names };
        }
      }
    }
  }
  return undefined;
}

/**
 * Colors the document copy with the user's own grammars and color theme, both
 * read from installed extensions (built-in languages and themes are extensions
 * too), so it works offline for whatever the user has.
 */
export class SyntaxHighlighter implements vscode.Disposable {
  private readonly output: vscode.OutputChannel;
  private readonly emitter = new vscode.EventEmitter<void>();
  private readonly disposables: vscode.Disposable[] = [];
  private index: GrammarIndex | undefined;
  private onig: Promise<IOnigLib> | undefined;
  private registry: Promise<Registry | undefined> | undefined;
  private readonly grammars = new Map<string, Promise<IGrammar | null>>();
  private readonly loaded = new Map<string, IGrammar | null>();
  private colorMap: string[] = [];
  private themeLoad = 0;
  /** Bumped whenever tokens from earlier tokenizers are stale. */
  version = 0;
  readonly onDidChange = this.emitter.event;

  constructor(private readonly extensionPath: string) {
    this.output = vscode.window.createOutputChannel('Scrawl');
    this.disposables.push(
      this.output,
      this.emitter,
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (
          e.affectsConfiguration('workbench.colorTheme') ||
          e.affectsConfiguration('workbench.preferredDarkColorTheme') ||
          e.affectsConfiguration('workbench.preferredLightColorTheme') ||
          e.affectsConfiguration('window.autoDetectColorScheme') ||
          e.affectsConfiguration('editor.tokenColorCustomizations')
        ) {
          void this.reloadTheme();
        }
      }),
      vscode.window.onDidChangeActiveColorTheme(() => void this.reloadTheme()),
      vscode.extensions.onDidChange(() => {
        this.index = undefined;
        this.grammars.clear();
        this.loaded.clear();
        this.registry = undefined;
        this.version++;
        this.emitter.fire();
      }),
    );
  }

  dispose(): void {
    this.disposables.forEach((d) => d.dispose());
  }

  log(message: string, error?: unknown): void {
    const detail = error instanceof Error ? error.stack || error.message : error === undefined ? '' : String(error);
    this.output.appendLine(`[syntax] ${message}${detail ? `: ${detail}` : ''}`);
  }

  /** Colors indexed by the color numbers in the token arrays. */
  colors(): string[] {
    return this.colorMap;
  }

  /** Loads what is needed to color `languageId`. Resolves false when that is not possible. */
  async prepare(languageId: string): Promise<boolean> {
    try {
      const registry = await this.getRegistry();
      if (!registry) {
        return false;
      }
      let pending = this.grammars.get(languageId);
      if (!pending) {
        const scope = this.getIndex().languages.get(languageId);
        if (!scope) {
          this.log(`no grammar for language "${languageId}"`);
          pending = Promise.resolve(null);
        } else {
          pending = registry.loadGrammar(scope).catch((err: unknown) => {
            this.log(`could not load grammar ${scope}`, err);
            return null;
          });
        }
        this.grammars.set(languageId, pending);
      }
      const grammar = await pending;
      this.loaded.set(languageId, grammar);
      return !!grammar;
    } catch (err) {
      this.log(`could not prepare highlighting for "${languageId}"`, err);
      return false;
    }
  }

  /** A fresh tokenizer, or undefined until `prepare` succeeded for this language. */
  createTokenizer(languageId: string): LineTokenizer | undefined {
    const grammar = this.loaded.get(languageId);
    return grammar && this.colorMap.length ? new LineTokenizer(grammar) : undefined;
  }

  private getIndex(): GrammarIndex {
    if (!this.index) {
      this.index = indexGrammars();
    }
    return this.index;
  }

  private getOnig(): Promise<IOnigLib> {
    if (!this.onig) {
      this.onig = (async () => {
        const wasm = await fs.readFile(path.join(this.extensionPath, 'dist', 'onig.wasm'));
        await oniguruma.loadWASM(wasm);
        return {
          createOnigScanner: (patterns: string[]) => new oniguruma.OnigScanner(patterns),
          createOnigString: (s: string) => new oniguruma.OnigString(s),
        };
      })();
      this.onig.catch(() => {
        // Allow another attempt on the next call.
        this.onig = undefined;
      });
    }
    return this.onig;
  }

  private getRegistry(): Promise<Registry | undefined> {
    if (!this.registry) {
      this.registry = (async () => {
        const theme = await this.loadRawTheme();
        if (!theme) {
          return undefined;
        }
        const registry = new Registry({
          onigLib: this.getOnig(),
          loadGrammar: async (scopeName) => {
            const file = this.getIndex().scopes.get(scopeName);
            if (!file) {
              return null;
            }
            try {
              return parseRawGrammar(await fs.readFile(file, 'utf8'), file);
            } catch (err) {
              this.log(`could not read grammar ${file}`, err);
              return null;
            }
          },
          getInjections: (scopeName) => this.getIndex().injections.get(scopeName),
          theme,
        });
        this.colorMap = registry.getColorMap();
        return registry;
      })().catch((err: unknown) => {
        this.log('could not start the tokenizer', err);
        this.registry = undefined;
        return undefined;
      });
    }
    return this.registry;
  }

  private async loadRawTheme(): Promise<IRawTheme | undefined> {
    const name = configuredThemeName();
    const found = findTheme(name) ?? findTheme(FALLBACK_THEMES[vscode.window.activeColorTheme.kind] ?? 'Dark Modern');
    if (!found) {
      this.log(`color theme "${name}" not found`);
      return undefined;
    }
    try {
      const theme = await loadTheme(found.file, (f) => fs.readFile(f, 'utf8'));
      const custom = customizationRules(
        vscode.workspace.getConfiguration('editor').get('tokenColorCustomizations'),
        [...found.names, theme.name],
      );
      return toRawTheme(theme, custom, found.dark ? '#D4D4D4' : '#000000');
    } catch (err) {
      this.log(`could not load color theme ${found.file}`, err);
      return undefined;
    }
  }

  private async reloadTheme(): Promise<void> {
    const load = ++this.themeLoad;
    const pending = this.registry;
    if (!pending) {
      return;
    }
    const theme = await this.loadRawTheme();
    const registry = await pending;
    if (load !== this.themeLoad || !registry || !theme) {
      return;
    }
    try {
      registry.setTheme(theme);
      this.colorMap = registry.getColorMap();
      this.version++;
      this.emitter.fire();
    } catch (err) {
      this.log('could not apply the color theme', err);
    }
  }
}
