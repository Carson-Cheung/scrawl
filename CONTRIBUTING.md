# Contributing

1. Fork and clone the repository, then run `npm install`.
2. Press F5 in VS Code to start an Extension Development Host.
3. Run `npm run build` and `npm test` before sending a pull request. CI runs both on Linux and Windows.

Keep changes small and focused. Pure logic (placement, request building, response parsing) lives in `src/` without a `vscode` import so it can be unit tested with `node:test`. Webview code lives in `media/` and talks to the extension only through the message types in `src/messages.ts`.

Recognition engines implement the `Recognizer` interface in `src/recognizers/types.ts`.
