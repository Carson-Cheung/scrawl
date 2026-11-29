# Scrawl

Handwriting input for VS Code: write code with your mouse or pen. Scrawl recognizes what you draw and inserts the text into your file.

## Usage

### Write on File

Run **Scrawl: Write on File** (`Ctrl+Alt+H` while the editor is focused, or the pencil button in the editor title bar). A panel opens beside the editor showing a read-only copy of the file with the same font, line height and line numbers.

Draw on the copy with a mouse, pen or finger. After a short pause (`scrawl.recognizeDelay`) the drawing is recognized and a small chooser appears next to it:

- Click a candidate, press `Enter` for the first one, or press `1` to `5`, to insert it.
- Click **Discard** or press `Esc` to throw the drawing away.
- `Ctrl+Z` removes the last stroke. The toolbar also has **Undo stroke** and **Clear**.

The text is inserted at the line closest to the vertical center of your drawing, at the column where the drawing starts. Writing past the end of a line appends to it. The candidate is inserted exactly as recognized, with no spaces added. Scrolling is synced between the editor and the panel, and the panel follows edits to the file.

### Quick Pad

Run **Scrawl: Open Quick Pad** (`Ctrl+Alt+J`) to focus the Scrawl view in the bottom panel. It has a drawing area, candidate buttons, buttons for the symbols in `scrawl.symbols`, and Space, Newline, Backspace, Undo stroke and Clear. Everything is inserted at the cursors of the text editor you used last.

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `scrawl.engine` | `google` | `google`: accurate, needs internet, drawings are sent to Google. `windows`: offline, uses Windows handwriting recognition, Windows only. |
| `scrawl.language` | `en` | Recognition language as a BCP-47 tag. |
| `scrawl.recognizeDelay` | `800` | Pause in milliseconds after the last stroke before recognizing. |
| `scrawl.autoInsert` | `false` | Insert the top candidate without asking. |
| `scrawl.symbols` | `( ) [ ] { } , . ; : :- = _ " '` | Symbol buttons shown in the Quick Pad. |

## Privacy

The `google` engine posts your strokes to `inputtools.google.com`, an undocumented Google endpoint that may change or stop working at any time. Only stroke coordinates, timing, the drawing area size and the language are sent, and only after you stop drawing. The first time it is used, Scrawl shows a notice with a button to switch to the offline engine.

The `windows` engine runs locally through Windows handwriting recognition and sends nothing over the network.

## Building from source

```
npm install
npm run build
npm test
npm run package
```

`npm run package` writes `scrawl-0.1.0.vsix`. To debug, open the folder in VS Code and press F5 to start an Extension Development Host.

## License

MIT
