# Scrawl

Handwriting input for VS Code: write code with your mouse or pen. Scrawl recognizes what you draw and inserts the text into your file.

## Usage

### Write on File

Run **Scrawl: Write on File** (`Ctrl+Alt+H` while the editor is focused, or the pencil button in the editor title bar). A panel opens beside the editor showing a read-only copy of the file with the same font, line height, line numbers and syntax colors as the editor. The colors come from your current color theme (including `editor.tokenColorCustomizations`) and the grammar that the installed extensions provide for the file's language, so any language you have installed works, offline. Files over 5000 lines, and languages without a grammar, are shown in plain text. Problems loading a grammar or theme are logged to the **Scrawl** output channel.

Draw on the copy with a mouse, pen or finger. After a short pause (`scrawl.recognizeDelay`) the drawing is recognized and a small chooser appears next to it:

- The text box at the top of the chooser holds the best candidate. Edit it if needed and press `Enter` to insert it.
- Click a candidate to copy it into the text box, or press `1` to `5` (when the text box is not focused) to insert that candidate directly.
- Click **Discard** or press `Esc` to throw the drawing away.
- The toolbar has **Undo**, **Redo**, **Clear**, **Enter**, **Bksp**, **Turbo** and zoom controls (**-**, percentage/reset to 100%, **+**). See [Undo and redo](#undo-and-redo) and [Turbo mode](#turbo-mode).

Write large; the text goes on the line centered vertically under your strokes, at the column of the left edge of the drawing, so you can write big and let the ink span across neighboring lines. The view opens zoomed in (`scrawl.writeZoom`, 150% by default, up to 400%) so writing comfortably is easier: zoom with the toolbar buttons, `Ctrl+=` / `Ctrl+-` / `Ctrl+0`, or `Ctrl+wheel`, and left-click or pen-drag to draw. Right-click hold-and-drag (or middle-click drag) pans the canvas, `Shift+wheel` or the **Arrow** keys (`Shift+Arrow` for larger jumps) scroll around, and hovering near any edge of the panel smoothly auto-scrolls after a short pause. Automatic stroke auto-scroll waits for `scrawl.recognizeDelay` before following your writing, vertical scrolling is synced between the editor and the panel, and the panel follows edits to the file.

Where the text lands:

- Inside a line's text: at the column where you started writing.
- Past the end of a line: appended. If you started writing more than two columns past the end and the line does not already end in whitespace, a single space goes in first.
- On an empty line: indented to the column where you started writing, rounded to the nearest indent step (`editor.tabSize` or `editor.indentSize`, with tabs when `editor.insertSpaces` is off, following the editor's detected indentation).
- Below the end of the file: the panel shows blank space after the last line, so you can scroll down and write there. Scrawl adds the line breaks needed to reach that line, then indents as for an empty line.

The line breaks, indentation or space are part of the same insertion, so one `Ctrl+Z` removes them along with the text. Otherwise the candidate is inserted exactly as recognized.

Single right-click places the cursor at any spot in the file, and double right-click inserts a new indented line there directly. You can also press `Enter` in the panel (with no chooser open and nothing drawn) or use the toolbar **Enter** and **Bksp** buttons to add an indented line or delete the character before the cursor; each counts as an edit you can undo.

To delete existing text directly on the canvas, scribble back and forth horizontally or tightly up and down over the characters you want to remove. Scrawl deletes the covered range and shows a brief toast with an **Undo** button (`Ctrl+Z` also restores the deleted text).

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

The **Accuracy** tab shows, per character, how many samples held out of training were recognized, how many samples came from deliberate training, practice lines and everyday use, and marks characters learned only from use. Characters need at least 5 samples from any source to be checked; the rest are listed as not enough samples yet. **Train weak characters** asks for 5 more samples of each of the worst ones, including those learned only from use.

If the engine is selected before it has been trained, recognition fails with a message and a button that opens the training panel.

### Learning from everyday use

You don't have to sit through a training session. While you write with any engine (`google`, `windows` or `personal`), every drawing you insert in Write on File or the Quick Pad is kept together with the text you accepted for it, and the personal engine learns from it:

- The text is what actually went into the file: the candidate you picked, your own edits in the text box, or what Turbo inserted. If you pick a Turbo alternative, the alternative is learned instead.
- A sample is only kept once it has settled. If you undo the insertion, or edit inside the inserted text, within about 10 seconds, it is dropped. Symbol buttons, Space, Newline and Backspace in the Quick Pad are not drawings and are never kept, and neither are discarded drawings.
- Drawings that would teach the wrong thing are skipped: text longer than 60 characters, more than 200 strokes, a stroke count that doesn't fit the length of the text, and the same drawing stored again within a minute.
- Text you edited, or a candidate other than the first, counts fully in training. The engine's first guess accepted unchanged counts half, since it may be wrong without you noticing.
- Each line is matched to its text to learn your letter and word spacing and to cut out extra character samples. Lines that don't match well enough give no character samples. Before there is any model, a line is used when its strokes fall into exactly one cluster per character, so the engine can learn from use alone, starting from nothing.
- Retraining runs in the background after 25 new samples, or after 10 minutes without drawing when there are new ones, and never while you are drawing. The status bar shows "Scrawl: learning (N new)" while it runs.
- The training panel shows how much was learned ("Learned from use: 312 lines, 1,904 characters"). Once the personal engine recognizes at least 90% of your 30 most common characters on held-out samples, the panel shows a card with a button to switch `scrawl.engine` to `personal`, and Scrawl suggests it once in a notification.

The 3000 most recent lines are kept (`scrawl.personal.maxUseSamples`). Turn learning off with `scrawl.personal.learnFromUse`, and delete what was collected with **Scrawl: Clear Learned-From-Use Samples**.

### How it works

The strokes are grouped into candidate characters by how much they overlap horizontally, with alternative groupings considered (and wide connected strokes cut at their valleys for joined-up letters). Each candidate is classified by a small neural network, plus a nearest-neighbour comparison while there are few samples, using its shape and its size and position relative to the baseline, which is what separates `,` from `'` and `c` from `C`. A beam search combines groupings, characters and spaces into the 8 best readings, which then go through the same code-aware correction as the other engines.

### Your samples

Samples, lines learned from use and the trained model are stored on your machine only, in VS Code's global storage for Scrawl (`personal/samples.json` and `personal/model.json`). Nothing is sent anywhere.

- **Scrawl: Export Handwriting Samples** saves your samples, practice lines and lines learned from use to a JSON file, as a backup or to move them to another machine.
- **Scrawl: Import Handwriting Samples** reads such a file and merges it with your samples or replaces them.
- **Scrawl: Clear Learned-From-Use Samples** deletes only the lines learned from everyday writing, after asking, and retrains on the rest.
- **Scrawl: Reset Personal Handwriting** deletes all samples, including the ones learned from use, and the model, after asking.

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `scrawl.engine` | `google` | `google`: accurate, needs internet, drawings are sent to Google. `windows`: offline, uses Windows handwriting recognition, Windows only. `personal`: offline, trained on your handwriting (see [Personal engine](#personal-engine)). `auto`: runs `personal`, `google`, and `windows` together and ranks combined suggestions by confidence and agreement. |
| `scrawl.personal.samplesPerChar` | `10` | How many samples of each character the personal training asks for. |
| `scrawl.personal.learnFromUse` | `true` | Learn your handwriting from the drawings you insert with any engine. Samples stay on this machine. |
| `scrawl.personal.maxUseSamples` | `3000` | How many drawings learned from use are kept, newest first. `0` stops collecting them. |
| `scrawl.language` | `en` | Recognition language as a BCP-47 tag. |
| `scrawl.recognizeDelay` | `800` | Pause in milliseconds after the last stroke before recognizing. |
| `scrawl.writeZoom` | `1.5` | Zoom factor for the Write on File canvas (`0.75` to `4`). |
| `scrawl.turbo` | `false` | Turbo mode: insert the top candidate without asking. Replaces `scrawl.autoInsert`, which is still read when `scrawl.turbo` is not set. |
| `scrawl.symbols` | `( ) [ ] { } , . ; : :- = _ " '` | Symbol buttons shown in the Quick Pad. |

## Recognition accuracy

Handwriting engines are tuned for prose, so Scrawl adjusts what they return for code:

- Each candidate is reread with characters that engines confuse in code swapped in: `(` and `C`, `,` and `.`, `5` and `S`, `0` and `O`, `1`, `l`, `I` and `|`, `[` and `L`, `]` and `J`, `:` and `;`, `<` and `>`, and similar. Readings are scored using text on both sides of the insertion point (pre-context and post-context), VS Code completion hints, operator-vs-letter rules for spaced operators and identifiers, personal-engine confidence scores, punctuation fit, and bracket matching. For example, `old(.5).` written after `cash(` becomes `OldC, S),` when the file uses `OldC` and `S`.
- The best readings are listed before the engine's own candidates. Commas get a following space when the file mostly writes them that way. A lone `l`, `I` or `1` between brackets is left as written, and a number on its own is only turned into a letter with strong evidence. The text around the insertion point used for this stays on your machine.
- The Google engine also receives the roughly 20 characters before the insertion point, and is asked for up to 10 candidates. The Windows engine ignores the context. The `auto` engine runs `personal`, `google`, and `windows` together and ranks candidates by confidence, reliability, and agreement.

## Privacy

The `google` engine posts your strokes to `inputtools.google.com`, an undocumented Google endpoint that may change or stop working at any time. Only stroke coordinates, timing, the drawing area size, the language and the last 20 characters of text before the insertion point are sent, and only after you stop drawing. The first time it is used, Scrawl shows a notice with a button to switch to the offline engine.

The `windows` engine runs locally through Windows handwriting recognition and sends nothing over the network.

The `personal` engine runs inside the extension and sends nothing over the network. Your samples and model stay in VS Code's global storage on this machine.

The `auto` engine runs whichever engines are available, so strokes and surrounding context are sent to Google whenever `google` is included.

Learning from use (on by default) keeps the strokes of each drawing you insert and the text you accepted, whichever engine recognized it, in that same local storage. They are never uploaded; the `google` engine only ever receives what it already received to recognize the drawing. Turn it off with `scrawl.personal.learnFromUse`, delete what was collected with **Scrawl: Clear Learned-From-Use Samples**, or delete everything with **Scrawl: Reset Personal Handwriting**.

## Building from source

```
npm install
npm run build
npm test
npm run package
```

`npm run package` writes `scrawl-0.6.0.vsix`. To debug, open the folder in VS Code and press F5 to start an Extension Development Host.

## Credits

This project was built with Gemini and Claude.

## License

MIT
