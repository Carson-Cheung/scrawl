import * as vscode from 'vscode';
import type { FontSettings } from './messages';
import { clampZoom, IndentStyle, resolveLineHeight } from './placement';
import { resolveTurbo } from './turbo';

export interface ScrawlConfig {
  engine: 'google' | 'windows' | 'personal' | 'auto';
  language: string;
  recognizeDelay: number;
  turbo: boolean;
  writeZoom: number;
  symbols: string[];
}

export function getConfig(): ScrawlConfig {
  const c = vscode.workspace.getConfiguration('scrawl');
  const rawEngine = c.get<string>('engine');
  const engine =
    rawEngine === 'windows' || rawEngine === 'personal' || rawEngine === 'auto' ? rawEngine : 'google';
  const symbols = (c.get<unknown[]>('symbols') ?? []).filter((s): s is string => typeof s === 'string' && s.length > 0);
  return {
    engine,
    language: c.get<string>('language') || 'en',
    recognizeDelay: Math.max(100, c.get<number>('recognizeDelay') ?? 800),
    turbo: isTurbo(),
    writeZoom: clampZoom(c.get<number>('writeZoom')),
    symbols,
  };
}

export function getEditorFont(document: vscode.TextDocument): FontSettings {
  const e = vscode.workspace.getConfiguration('editor', document);
  const size = e.get<number>('fontSize') ?? 14;
  return {
    family: e.get<string>('fontFamily') || 'monospace',
    size,
    lineHeight: resolveLineHeight(size, e.get<number>('lineHeight') ?? 0),
    tabSize: getIndentStyle(document).tabSize,
  };
}

function explicitBoolean(section: vscode.WorkspaceConfiguration, key: string): boolean | undefined {
  const i = section.inspect<boolean>(key);
  const value = i?.workspaceFolderValue ?? i?.workspaceValue ?? i?.globalValue;
  return typeof value === 'boolean' ? value : undefined;
}

export function isTurbo(): boolean {
  const c = vscode.workspace.getConfiguration('scrawl');
  return resolveTurbo(explicitBoolean(c, 'turbo'), explicitBoolean(c, 'autoInsert'));
}

/** Flips Turbo in the user settings, and in the workspace too if it overrides them there. */
export async function toggleTurbo(): Promise<boolean> {
  const next = !isTurbo();
  const c = vscode.workspace.getConfiguration('scrawl');
  await c.update('turbo', next, vscode.ConfigurationTarget.Global);
  const i = c.inspect<boolean>('turbo');
  if (i?.workspaceValue !== undefined || c.inspect<boolean>('autoInsert')?.workspaceValue !== undefined) {
    await c.update('turbo', next, vscode.ConfigurationTarget.Workspace);
  }
  return next;
}

/** Saves the Write on File zoom factor in user settings (and workspace if overridden there). */
export async function setWriteZoom(zoom: number): Promise<number> {
  const clamped = clampZoom(zoom);
  const c = vscode.workspace.getConfiguration('scrawl');
  await c.update('writeZoom', clamped, vscode.ConfigurationTarget.Global);
  if (c.inspect<number>('writeZoom')?.workspaceValue !== undefined) {
    await c.update('writeZoom', clamped, vscode.ConfigurationTarget.Workspace);
  }
  return clamped;
}

/** Indentation for a document: the visible editor's options (which reflect detected indentation), else settings. */
export function getIndentStyle(document: vscode.TextDocument): IndentStyle {
  const editor = vscode.window.visibleTextEditors.find((e) => e.document === document);
  const c = vscode.workspace.getConfiguration('editor', document);
  const positive = (v: unknown): number | undefined => (typeof v === 'number' && v > 0 ? v : undefined);
  const tabSize = positive(editor?.options.tabSize) ?? positive(c.get('tabSize')) ?? 4;
  const insertSpaces =
    typeof editor?.options.insertSpaces === 'boolean' ? editor.options.insertSpaces : (c.get<boolean>('insertSpaces') ?? true);
  const indentSize = positive(editor?.options.indentSize) ?? positive(c.get('indentSize')) ?? tabSize;
  return { insertSpaces, tabSize, indentSize };
}
