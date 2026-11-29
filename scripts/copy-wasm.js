// The tokenizer's regex engine ships as WebAssembly; esbuild cannot inline it.
const fs = require('fs');
const path = require('path');

const source = require.resolve('vscode-oniguruma/release/onig.wasm');
const target = path.join(__dirname, '..', 'dist', 'onig.wasm');
fs.mkdirSync(path.dirname(target), { recursive: true });
fs.copyFileSync(source, target);
