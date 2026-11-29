import { randomBytes } from 'crypto';
import * as vscode from 'vscode';

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

export interface PageOptions {
  title: string;
  body: string;
  scripts: string[];
}

export function webviewHtml(webview: vscode.Webview, extensionUri: vscode.Uri, page: PageOptions): string {
  const nonce = randomBytes(16).toString('base64');
  const media = (file: string) => webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', file));
  const csp = [
    "default-src 'none'",
    `style-src ${webview.cspSource}`,
    `script-src 'nonce-${nonce}'`,
    `img-src ${webview.cspSource} data:`,
  ].join('; ');
  const scripts = page.scripts.map((s) => `<script nonce="${nonce}" src="${media(s)}"></script>`).join('\n');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${media('shared.css')}">
<title>${escapeHtml(page.title)}</title>
</head>
<body>
${page.body}
${scripts}
</body>
</html>`;
}

export const WRITE_ON_FILE_BODY = `
<div id="toolbar">
  <button id="undo" type="button" title="Undo (Ctrl+Z)">Undo</button>
  <button id="redo" type="button" title="Redo (Ctrl+Y)">Redo</button>
  <button id="clear" type="button">Clear</button>
  <button id="newline" type="button" title="Insert new line at cursor (Enter / double right-click)">Enter</button>
  <button id="backspace" type="button" title="Delete character before cursor">Bksp</button>
  <button id="turbo" type="button" aria-pressed="false">Turbo</button>
  <span id="zoom-controls" class="zoom-group" aria-label="Zoom">
    <button id="zoom-out" type="button" title="Zoom out (Ctrl+-)">-</button>
    <button id="zoom-reset" type="button" title="Reset zoom to 100% (Ctrl+0)">150%</button>
    <button id="zoom-in" type="button" title="Zoom in (Ctrl+=)">+</button>
  </span>
  <span id="engine"></span>
  <span id="status" role="status"></span>
</div>
<div id="stage">
  <div id="scroller">
    <div id="content">
      <pre id="gutter"></pre>
      <pre id="text"></pre>
      <span id="probe" aria-hidden="true"></span>
      <div id="caret" hidden></div>
    </div>
  </div>
  <canvas id="ink"></canvas>
  <div id="chooser" hidden></div>
  <div id="toast" class="toast" role="status" hidden></div>
</div>`;

export const PAD_BODY = `
<div id="layout">
  <div id="drawing"><canvas id="ink"></canvas></div>
  <div id="side">
    <div id="result-row" class="row" hidden>
      <input id="result" type="text" spellcheck="false" autocomplete="off" aria-label="Text to insert">
      <button id="insert" type="button" title="Insert (Enter)">Insert</button>
    </div>
    <div id="candidates" class="row" aria-label="Candidates"></div>
    <div id="symbols" class="row" aria-label="Symbols"></div>
    <div id="actions" class="row">
      <button id="space" type="button">Space</button>
      <button id="newline" type="button">Newline</button>
      <button id="backspace" type="button">Backspace</button>
      <button id="undo" type="button" title="Undo (Ctrl+Z)">Undo</button>
      <button id="redo" type="button" title="Redo (Ctrl+Y)">Redo</button>
      <button id="clear" type="button">Clear</button>
      <button id="turbo" type="button" aria-pressed="false">Turbo</button>
    </div>
    <div id="toast" class="toast" role="status" hidden></div>
    <div id="meta"><span id="engine"></span> <span id="status" role="status"></span></div>
  </div>
</div>`;
