# Changelog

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
