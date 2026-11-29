import * as vscode from 'vscode';
import type { FontSettings } from './messages';
import { resolveLineHeight } from './placement';

export interface ScrawlConfig {
  engine: 'google' | 'windows' | 'personal';
  language: string;
  recognizeDelay: number;
  autoInsert: boolean;
  symbols: string[];
}

export function getConfig(): ScrawlConfig {
  const c = vscode.workspace.getConfiguration('scrawl');
  const rawEngine = c.get<string>('engine');
  const engine = rawEngine === 'windows' || rawEngine === 'personal' ? rawEngine : 'google';
  const symbols = (c.get<unknown[]>('symbols') ?? []).filter((s): s is string => typeof s === 'string' && s.length > 0);
  return {
    engine,
    language: c.get<string>('language') || 'en',
    recognizeDelay: Math.max(100, c.get<number>('recognizeDelay') ?? 800),
    autoInsert: c.get<boolean>('autoInsert') ?? false,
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
    tabSize: typeof e.get<unknown>('tabSize') === 'number' ? (e.get<number>('tabSize') as number) : 4,
  };
}
