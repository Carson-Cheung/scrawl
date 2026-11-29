(function () {
  'use strict';

  const vscode = acquireVsCodeApi();

  const canvas = document.getElementById('ink');
  const drawing = document.getElementById('drawing');
  const candidatesEl = document.getElementById('candidates');
  const symbolsEl = document.getElementById('symbols');
  const statusEl = document.getElementById('status');
  const engineEl = document.getElementById('engine');

  let delay = 800;
  let timer = 0;
  let requestId = 0;

  const ink = ScrawlInk.createInk(canvas, {
    toContent(e) {
      const rect = canvas.getBoundingClientRect();
      return { x: e.clientX - rect.left, y: e.clientY - rect.top };
    },
    onStrokeStart() {
      clearTimeout(timer);
      requestId++;
      candidatesEl.textContent = '';
      setStatus('');
    },
    onStrokeEnd() {
      schedule();
    },
  });

  function setStatus(message, isError) {
    statusEl.textContent = message;
    statusEl.classList.toggle('error', !!isError);
  }

  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(recognize, delay);
  }

  function recognize() {
    if (ink.isEmpty() || ink.isDrawing()) {
      return;
    }
    const size = ink.size();
    setStatus('Recognizing...');
    vscode.postMessage({
      type: 'recognize',
      requestId: ++requestId,
      strokes: ink.strokes(),
      width: size.width,
      height: size.height,
    });
  }

  function resetInk() {
    clearTimeout(timer);
    requestId++;
    ink.clear();
    candidatesEl.textContent = '';
    setStatus('');
  }

  function insert(value) {
    vscode.postMessage({ type: 'insert', text: value });
    resetInk();
  }

  function undoStroke() {
    clearTimeout(timer);
    requestId++;
    candidatesEl.textContent = '';
    setStatus('');
    ink.undo();
    if (!ink.isEmpty()) {
      schedule();
    }
  }

  function makeButton(label, onClick) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.addEventListener('click', onClick);
    return button;
  }

  function showCandidates(candidates) {
    candidatesEl.textContent = '';
    if (!candidates.length) {
      setStatus('Nothing recognized');
      return;
    }
    for (const candidate of candidates) {
      candidatesEl.appendChild(makeButton(candidate, () => insert(candidate)));
    }
  }

  function init(message) {
    delay = message.delay;
    engineEl.textContent = 'Engine: ' + (message.engine === 'windows' ? 'Windows (offline)' : 'Google (online)');
    symbolsEl.textContent = '';
    for (const symbol of message.symbols) {
      symbolsEl.appendChild(makeButton(symbol, () => vscode.postMessage({ type: 'insert', text: symbol })));
    }
  }

  new ResizeObserver(() => ink.resize(drawing.clientWidth, drawing.clientHeight)).observe(drawing);

  document.getElementById('space').addEventListener('click', () => vscode.postMessage({ type: 'key', key: 'space' }));
  document.getElementById('newline').addEventListener('click', () => vscode.postMessage({ type: 'key', key: 'newline' }));
  document.getElementById('backspace').addEventListener('click', () => vscode.postMessage({ type: 'key', key: 'backspace' }));
  document.getElementById('undo').addEventListener('click', undoStroke);
  document.getElementById('clear').addEventListener('click', resetInk);

  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      undoStroke();
    }
  });

  window.addEventListener('message', (event) => {
    const message = event.data;
    switch (message.type) {
      case 'init':
        init(message);
        break;
      case 'candidates':
        if (message.requestId === requestId) {
          setStatus('');
          showCandidates(message.candidates);
        }
        break;
      case 'cleared':
        if (message.requestId === requestId) {
          resetInk();
        }
        break;
      case 'error':
        setStatus(message.message, true);
        break;
    }
  });

  vscode.postMessage({ type: 'ready' });
})();
