# Scrawl

Handwriting input for VS Code: write code with your mouse or pen. Scrawl recognizes what you draw and inserts the text into your file.

## Usage

### Write on File

Run **Scrawl: Write on File** (`Ctrl+Alt+H` while the editor is focused, or the pencil button in the editor title bar). A panel opens beside the editor showing a read-only copy of the file with the same font, line height and line numbers.

Draw on the copy with a mouse, pen or finger. After a short pause (`scrawl.recognizeDelay`) the drawing is recognized and a small chooser appears next to it:

- The text box at the top of the chooser holds the best candidate. Edit it if needed and press `Enter` to insert it.
- Click a candidate to copy it into the text box, or press `1` to `5` (when the text box is not focused) to insert that candidate directly.
- Click **Discard** or press `Esc` to throw the drawing away.
- The toolbar has **Undo**, **Redo** and **Clear**. See [Undo and redo](#undo-and-redo).

Write large; the text goes on the line where you start writing. The text is inserted on the line under the starting point of your first stroke, at the column of the left edge of the drawing, so you can write big and let the ink cover the lines below. Writing past the end of a line appends to it. The candidate is inserted exactly as recognized, with no spaces added. Scrolling is synced between the editor and the panel, and the panel follows edits to the file.

### Quick Pad

Run **Scrawl: Open Quick Pad** (`Ctrl+Alt+J`) to focus the Scrawl view in the bottom panel. It has a drawing area, an editable text box with the best candidate (`Enter` inserts it, `Esc` discards), candidate buttons that fill the text box (`1` to `5` insert directly when the box is not focused), buttons for the symbols in `scrawl.symbols`, and Space, Newline, Backspace, Undo, Redo and Clear. Everything is inserted at the cursors of the text editor you used last.

### Undo and redo

The panel and the Quick Pad keep keyboard focus while you write, so the editor's own undo never sees what Scrawl inserted. They handle these keys themselves (`Cmd` instead of `Ctrl` on macOS), and the **Undo** and **Redo** buttons do the same:

| Key | Action |
| --- | --- |
| `Ctrl+Z` | If a candidate chooser is open, discard it and keep the ink. Otherwise, if there is ink, remove the last stroke. If the canvas is empty, undo the last text Scrawl inserted into the document. |
| `Ctrl+Y`, `Ctrl+Shift+Z` | Redo the last undone stroke, or, when no stroke was undone, redo the last undone insertion. |

Quick Pad symbols, Space, Newline and Backspace count as insertions. Undoing a Backspace restores the deleted text. Scrawl remembers the last 100 insertions per file. The keys are left alone while the text box in the chooser has focus, so its own undo works there.

An insertion is only undone or redone when the text at that spot is still exactly what Scrawl put there. Edits made elsewhere in the file are accounted for; if you changed the inserted text itself, the toolbar shows "Can't undo: the text was changed since" and the file is left as it is.

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `scrawl.engine` | `google` | `google`: accurate, needs internet, drawings are sent to Google. `windows`: offline, uses Windows handwriting recognition, Windows only. |
| `scrawl.language` | `en` | Recognition language as a BCP-47 tag. |
| `scrawl.recognizeDelay` | `800` | Pause in milliseconds after the last stroke before recognizing. |
| `scrawl.autoInsert` | `false` | Insert the top candidate without asking. |
| `scrawl.symbols` | `( ) [ ] { } , . ; : :- = _ " '` | Symbol buttons shown in the Quick Pad. |

## Recognition accuracy

Handwriting engines are tuned for prose, so Scrawl adjusts what they return for code:

- Each candidate is reread with characters that engines confuse in code swapped in: `(` and `C`, `,` and `.`, `5` and `S`, `0` and `O`, `1`, `l`, `I` and `|`, `[` and `L`, `]` and `J`, `:` and `;`, and similar. Readings are scored by how many of their words appear in the file you are writing into (exact spelling counts most, wrong case or a near miss less), by how well their punctuation fits the rest of the file, and by whether their brackets match the ones left open before the insertion point. For example, `old(.5).` written after `cash(` becomes `OldC, S),` when the file uses `OldC` and `S`.
- The best readings are listed before the engine's own candidates. Commas get a following space when the file mostly writes them that way. A lone `l`, `I` or `1` between brackets is left as written, and a number on its own is only turned into a letter with strong evidence. The text before the insertion point used for this stays on your machine.
- The Google engine also receives the roughly 20 characters before the insertion point, and is asked for up to 10 candidates. The Windows engine ignores the context.

## Privacy

The `google` engine posts your strokes to `inputtools.google.com`, an undocumented Google endpoint that may change or stop working at any time. Only stroke coordinates, timing, the drawing area size, the language and the last 20 characters of text before the insertion point are sent, and only after you stop drawing. The first time it is used, Scrawl shows a notice with a button to switch to the offline engine.

The `windows` engine runs locally through Windows handwriting recognition and sends nothing over the network.

## Building from source

```
npm install
npm run build
npm test
npm run package
```

`npm run package` writes `scrawl-0.3.0.vsix`. To debug, open the folder in VS Code and press F5 to start an Extension Development Host.

## License

MIT
