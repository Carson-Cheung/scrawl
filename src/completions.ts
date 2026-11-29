import * as vscode from 'vscode';

const MAX_HINTS = 150;
const IDENTIFIER_PREFIX = /^[A-Za-z_][A-Za-z0-9_]*/;

/**
 * Fetches identifier hints from VS Code's completion provider at `position`.
 * Fails open to `[]` on error or timeout so recognition never blocks.
 */
export async function completionHints(
  document: vscode.TextDocument,
  position: vscode.Position,
  timeoutMs = 120,
): Promise<string[]> {
  let timer: NodeJS.Timeout | undefined;
  try {
    const query = Promise.resolve(
      vscode.commands.executeCommand<vscode.CompletionList | vscode.CompletionItem[]>(
        'vscode.executeCompletionItemProvider',
        document.uri,
        position,
      ),
    );
    const timeout = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), timeoutMs);
    });
    const raw = await Promise.race([query, timeout]);
    if (!raw) {
      return [];
    }
    const items = Array.isArray(raw) ? raw : raw.items;
    if (!Array.isArray(items) || items.length === 0) {
      return [];
    }
    const out: string[] = [];
    const seen = new Set<string>();
    for (const item of items) {
      const label = typeof item.label === 'string' ? item.label : item.label?.label;
      if (!label) {
        continue;
      }
      const match = IDENTIFIER_PREFIX.exec(label.trim());
      if (!match) {
        continue;
      }
      const id = match[0];
      if (!seen.has(id)) {
        seen.add(id);
        out.push(id);
        if (out.length >= MAX_HINTS) {
          break;
        }
      }
    }
    return out;
  } catch {
    return [];
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}
