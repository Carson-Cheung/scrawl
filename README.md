# Scrawl

Handwriting input for VS Code: write code with your mouse or pen. Scrawl recognizes what you draw and inserts the text into your file.

## Usage

### Write on File

Run **Scrawl: Write on File** (`Ctrl+Alt+H` while the editor is focused, or the pencil button in the editor title bar). A panel opens beside the editor showing a read-only copy of the file with the same font, line height, line numbers and syntax colors as the editor. The colors come from your current color theme (including `editor.tokenColorCustomizations`) and the grammar that the installed extensions provide for the file's language, so any language you have installed works, offline. Files over 5000 lines, and languages without a grammar, are shown in plain text. Problems loading a grammar or theme are logged to the **Scrawl** output channel.

Draw on the copy with a mouse, pen or finger. After a short pause (`scrawl.recognizeDelay`) the drawing is recognized and a small chooser appears next to it:

- The text box at the top of the chooser holds the best candidate. Edit it if needed and press `Enter` to insert it.
- Click a candidate to copy it into the text box, or press `1` to `5` (when the text box is not focused) to insert that candidate directly.
- Click **Discard** or press `Esc` to throw the drawing away.
- The toolbar has **Undo**, **Redo**, **Clear** and **Turbo**. See [Undo and redo](#undo-and-redo) and [Turbo mode](#turbo-mode).

Write large; the text goes on the line where you start writing. The text is inserted on the line under the starting point of your first stroke, at the column of the left edge of the drawing, so you can write big and let the ink cover the lines below. Scrolling is synced between the editor and the panel, and the panel follows edits to the file.

Where the text lands:

- Inside a line's text: at the column where you started writing.
- Past the end of a line: appended. If you started writing more than two columns past the end and the line does not already end in whitespace, a single space goes in first.
- On an empty line: indented to the column where you started writing, rounded to the nearest indent step (`editor.tabSize` or `editor.indentSize`, with tabs when `editor.insertSpaces` is off, following the editor's detected indentation).
- Below the end of the file: the panel shows blank space after the last line, so you can scroll down and write there. Scrawl adds the line breaks needed to reach that line, then indents as for an empty line.

The line breaks, indentation or space are part of the same insertion, so one `Ctrl+Z` removes them along with the text. Otherwise the candidate is inserted exactly as recognized.

Press `Enter` in the panel (with no chooser open and nothing drawn) to start a new line right after the last text Scrawl inserted, with the same indentation. A faint caret in the panel marks that spot. Each `Enter` can be undone like an insertion.

### Quick Pad

Run **Scrawl: Open Quick Pad** (`Ctrl+Alt+J`) to focus the Scrawl view in the bottom panel. It has a drawing area, an editable text box with the best candidate (`Enter` inserts it, `Esc` discards), candidate buttons that fill the text box (`1` to `5` insert directly when the box is not focused), buttons for the symbols in `scrawl.symbols`, and Space, Newline, Backspace, Undo, Redo, Clear and Turbo. Everything is inserted at the cursors of the text editor you used last.

### Undo and redo

The panel and the Quick Pad keep keyboard focus while you write, so the editor's own undo never sees what Scrawl inserted. They handle these keys themselves (`Cmd` instead of `Ctrl` on macOS), and the **Undo** and **Redo** buttons do the same:

| Key | Action |
| --- | --- |
| `Ctrl+Z` | If a candidate chooser is open, discard it and keep the ink. Otherwise, if there is ink, remove the last stroke. If the canvas is empty, undo the last text Scrawl inserted into the document. |
| `Ctrl+Y`, `Ctrl+Shift+Z` | Redo the last undone stroke, or, when no stroke was undone, redo the last undone insertion. |

Quick Pad symbols, Space, Newline and Backspace count as insertions, and so do Turbo insertions and a new line added with `Enter`. Undoing a Backspace restores the deleted text. Scrawl remembers the last 100 insertions per file. The keys are left alone while the text box in the chooser has focus, so its own undo works there.

An insertion is only undone or redone when the text at that spot is still exactly what Scrawl put there. Edits made elsewhere in the file are accounted for; if you changed the inserted text itself, the toolbar shows "Can't undo: the text was changed since" and the file is left as it is.

### Turbo mode

Turbo inserts the top candidate as soon as the drawing is recognized and corrected, with no chooser and no `Enter`. Turn it on or off with the **Turbo** button in the toolbar of the Write on File panel or the Quick Pad (highlighted while on), with `Ctrl+T` (`Cmd+T` on macOS) while either has focus and no text box is focused, or with **Scrawl: Toggle Turbo Mode**. The state is the `scrawl.turbo` setting, saved in your user settings, and both views update when it changes.

After each Turbo insertion a note shows what was inserted and up to three alternatives for about four seconds (longer while the pointer is over it). Click an alternative to replace the inserted text with it; this counts as a single insertion, so `Ctrl+Z` afterwards removes the replacement entirely. `Ctrl+Z` right after a Turbo insertion undoes it as usual.

## Personal engine

Handwriting engines are trained on prose, so code written with a mouse trips them up: `C` and `(`, `,` and `.`, `S` and `5`. The `personal` engine learns your own handwriting instead. It runs entirely offline, in the extension itself, with no downloads.

### Training

1. Run **Scrawl: Train Personal Handwriting**. A panel opens with a writing box.
2. Write the character shown (for example "Write: C  (3/10)"), sitting on the solid baseline; small letters reach the dashed line. The sample is saved shortly after you stop writing, or press `Enter`. **Redo last** deletes the last sample and asks for it again, **Skip** leaves a character for later, and **Pause/Save** saves and trains right away.
3. Characters that are easy to confuse in code come first (`C ( c`, `S s 5`, `O o 0`, `l I 1 |`, `, . '`, `: ;`, `[ L`, `] J` and more), so the engine is useful after a few minutes. Then come the rest of the letters, the digits and the code symbols. Each character is asked for `scrawl.personal.samplesPerChar` times (10 by default). Progress is saved after every sample, so you can train in several sittings.
4. Set `scrawl.engine` to `personal`.

The engine retrains in the background a few seconds after new samples come in, with progress in the status bar. Training takes a few seconds for about 1000 samples.

The **Practice** tab asks you to write short snippets taken from the file you were editing (or built-in examples such as `cash(OldC, S),`) and shows what the engine reads. Correct the text if needed and press **Save**. Saved lines teach the engine your letter and word spacing and add more character samples.

The **Accuracy** tab shows, per character, how many samples held out of training were recognized. Characters need at least 5 samples to be checked. **Train weak characters** asks for 5 more samples of each of the worst ones.

If the engine is selected before it has been trained, recognition fails with a message and a button that opens the training panel.

### How it works

The strokes are grouped into candidate characters by how much they overlap horizontally, with alternative groupings considered (and wide connected strokes cut at their valleys for joined-up letters). Each candidate is classified by a small neural network, plus a nearest-neighbour comparison while there are few samples, using its shape and its size and position relative to the baseline, which is what separates `,` from `'` and `c` from `C`. A beam search combines groupings, characters and spaces into the 8 best readings, which then go through the same code-aware correction as the other engines.

### Your samples

Samples and the trained model are stored on your machine only, in VS Code's global storage for Scrawl (`personal/samples.json` and `personal/model.json`). Nothing is sent anywhere.

- **Scrawl: Export Handwriting Samples** saves your samples and practice lines to a JSON file, as a backup or to move them to another machine.
- **Scrawl: Import Handwriting Samples** reads such a file and merges it with your samples or replaces them.
- **Scrawl: Reset Personal Handwriting** deletes all samples and the model, after asking.

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `scrawl.engine` | `google` | `google`: accurate, needs internet, drawings are sent to Google. `windows`: offline, uses Windows handwriting recognition, Windows only. `personal`: offline, trained on your handwriting (see [Personal engine](#personal-engine)). |
| `scrawl.personal.samplesPerChar` | `10` | How many samples of each character the personal training asks for. |
| `scrawl.language` | `en` | Recognition language as a BCP-47 tag. |
| `scrawl.recognizeDelay` | `800` | Pause in milliseconds after the last stroke before recognizing. |
| `scrawl.turbo` | `false` | Turbo mode: insert the top candidate without asking. Replaces `scrawl.autoInsert`, which is still read when `scrawl.turbo` is not set. |
| `scrawl.symbols` | `( ) [ ] { } , . ; : :- = _ " '` | Symbol buttons shown in the Quick Pad. |

## Recognition accuracy

Handwriting engines are tuned for prose, so Scrawl adjusts what they return for code:

- Each candidate is reread with characters that engines confuse in code swapped in: `(` and `C`, `,` and `.`, `5` and `S`, `0` and `O`, `1`, `l`, `I` and `|`, `[` and `L`, `]` and `J`, `:` and `;`, and similar. Readings are scored by how many of their words appear in the file you are writing into (exact spelling counts most, wrong case or a near miss less), by how well their punctuation fits the rest of the file, and by whether their brackets match the ones left open before the insertion point. For example, `old(.5).` written after `cash(` becomes `OldC, S),` when the file uses `OldC` and `S`.
- The best readings are listed before the engine's own candidates. Commas get a following space when the file mostly writes them that way. A lone `l`, `I` or `1` between brackets is left as written, and a number on its own is only turned into a letter with strong evidence. The text before the insertion point used for this stays on your machine.
- The Google engine also receives the roughly 20 characters before the insertion point, and is asked for up to 10 candidates. The Windows engine ignores the context.

## Privacy

The `google` engine posts your strokes to `inputtools.google.com`, an undocumented Google endpoint that may change or stop working at any time. Only stroke coordinates, timing, the drawing area size, the language and the last 20 characters of text before the insertion point are sent, and only after you stop drawing. The first time it is used, Scrawl shows a notice with a button to switch to the offline engine.

The `windows` engine runs locally through Windows handwriting recognition and sends nothing over the network.

The `personal` engine runs inside the extension and sends nothing over the network. Your samples and model stay in VS Code's global storage on this machine.

## Building from source

```
npm install
npm run build
npm test
npm run package
```

`npm run package` writes `scrawl-0.5.0.vsix`. To debug, open the folder in VS Code and press F5 to start an Extension Development Host.

## License

MIT
