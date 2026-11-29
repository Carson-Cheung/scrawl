# Changelog

## Unreleased - personal engine

- New `personal` engine: an offline recognizer trained on your own handwriting, written in TypeScript with no native parts or downloads.
- **Scrawl: Train Personal Handwriting** opens a training panel that prompts one character at a time, lookalikes such as `C ( c`, `S s 5` and `, . '` first, and keeps progress between sittings. A Practice tab collects labelled snippets to learn your spacing, and an Accuracy tab shows held-out accuracy per character with a button to train the weak ones.
- The engine retrains in the background when samples change and reports progress in the status bar.
- **Scrawl: Export Handwriting Samples**, **Scrawl: Import Handwriting Samples** and **Scrawl: Reset Personal Handwriting** manage the samples.
- New setting `scrawl.personal.samplesPerChar`.
- Recognition errors can carry a button, used to open training when the personal engine is not trained yet.

## 0.4.0

- Correction rereads whole candidates, not just single words: punctuation and digits that the engine took for letters (or the reverse) are swapped back, so `old(.5).` can become `OldC, S),`.
- Readings are ranked by document words, the file's own punctuation habits and the brackets still open before the insertion point.
- Commas follow the file's spacing style in corrected candidates.

## 0.3.0

- Ctrl+Z (Cmd+Z) works in the Write on File panel and the Quick Pad: it discards an open chooser, then removes ink strokes, and once the canvas is empty it undoes the last text Scrawl inserted into the document.
- Ctrl+Y and Ctrl+Shift+Z redo a stroke or an insertion.
- Quick Pad symbols, Space, Newline and Backspace can be undone too.
- Undo and redo skip text that was edited since, and report it in the toolbar instead of changing the file.
- The toolbar has Undo and Redo buttons (replacing Undo stroke) and shows what was undone or redone.

## 0.2.0

- Recognized identifiers are corrected against words in the target file (case and lookalike characters such as 0/O and 1/l).
- Google requests include the text before the insertion point and ask for up to 10 candidates.
- The chooser and the Quick Pad have an editable text box pre-filled with the best candidate; Enter inserts it, Esc discards, and 1-5 still insert a candidate directly.
- Write on File places the text on the line where the first stroke starts, so large writing works.

## 0.1.0

- Initial release.
- Write on File: draw over a read-only copy of the active file and insert the recognized text at that spot.
- Quick Pad: a panel view with a drawing canvas, candidate buttons and symbol buttons.
- Google (online) and Windows (offline) recognition engines.
