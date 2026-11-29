(function () {
  'use strict';

  const vscode = acquireVsCodeApi();

  const canvas = document.getElementById('ink');
  const drawing = document.getElementById('drawing');
  const resultRow = document.getElementById('result-row');
  const resultEl = document.getElementById('result');
  const candidatesEl = document.getElementById('candidates');
  const symbolsEl = document.getElementById('symbols');
  const statusEl = document.getElementById('status');
  const engineEl = document.getElementById('engine');

  let delay = 800;
  let timer = 0;
  let requestId = 0;
  let current = [];
  let currentRequest = 0;

  const setTurbo = ScrawlInk.setupTurbo(document.getElementById('turbo'), vscode);
  ScrawlInk.reportInputFocus(vscode);
  const toast = ScrawlInk.createToast(document.getElementById('toast'), (from, to) =>
    vscode.postMessage({ type: 'replaceInsert', from, to }),
  );

  const ACTIVITY_THROTTLE_MS = 1000;
  let lastActivity = 0;

  function reportActivity(drawing, force) {
    const now = Date.now();
    if (!force && now - lastActivity < ACTIVITY_THROTTLE_MS) {
      return;
    }
    lastActivity = now;
    vscode.postMessage({ type: 'activity', drawing });
  }

  const ink = ScrawlInk.createInk(canvas, {
    toContent(e) {
      const rect = canvas.getBoundingClientRect();
      return { x: e.clientX - rect.left, y: e.clientY - rect.top };
    },
    onStrokeStart() {
      clearTimeout(timer);
      requestId++;
      hideCandidates();
      toast.hide();
      setStatus('');
      reportActivity(true, true);
    },
    onStrokeEnd() {
      reportActivity(false, true);
      schedule();
    },
  });

  canvas.addEventListener('pointermove', () => {
    if (ink.isDrawing()) {
      reportActivity(true, false);
    }
  });

  function setStatus(message, isError) {
    statusEl.textContent = message;
    statusEl.classList.toggle('error', !!isError);
  }

  function hideCandidates() {
    current = [];
    currentRequest = 0;
    candidatesEl.textContent = '';
    resultEl.value = '';
    resultRow.hidden = true;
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
    hideCandidates();
    setStatus('');
  }

  function insert(value) {
    if (!value) {
      return;
    }
    vscode.postMessage({ type: 'insert', text: value, requestId: currentRequest });
    resetInk();
  }

  function undo() {
    if (ink.isDrawing()) {
      return;
    }
    clearTimeout(timer);
    requestId++;
    setStatus('');
    if (current.length) {
      // Drop only the candidates; the next stroke recognizes all the ink again.
      hideCandidates();
    } else if (!ink.isEmpty()) {
      ink.undo();
      if (!ink.isEmpty()) {
        schedule();
      }
    } else {
      // A stroke redo would otherwise win over the insertion redo that follows.
      ink.clearRedo();
      vscode.postMessage({ type: 'undoInsert' });
    }
  }

  function redo() {
    if (ink.isDrawing()) {
      return;
    }
    setStatus('');
    if (ink.canRedo()) {
      clearTimeout(timer);
      requestId++;
      hideCandidates();
      ink.redo();
      schedule();
    } else {
      vscode.postMessage({ type: 'redoInsert' });
    }
  }

  function makeButton(label, onClick) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.addEventListener('click', onClick);
    return button;
  }

  function showCandidates(candidates, forRequest) {
    hideCandidates();
    if (!candidates.length) {
      setStatus('Nothing recognized');
      return;
    }
    current = candidates;
    currentRequest = forRequest;
    resultEl.value = candidates[0];
    resultRow.hidden = false;
    for (const candidate of candidates) {
      candidatesEl.appendChild(
        makeButton(candidate, () => {
          resultEl.value = candidate;
          resultEl.focus();
        }),
      );
    }
  }

  function init(message) {
    delay = message.delay;
    setTurbo(!!message.turbo);
    engineEl.textContent = 'Engine: ' + ({ windows: 'Windows (offline)', personal: 'Personal (offline)', auto: 'All (auto)' }[message.engine] || 'Google (online)');
    symbolsEl.textContent = '';
    for (const symbol of message.symbols) {
      symbolsEl.appendChild(makeButton(symbol, () => vscode.postMessage({ type: 'insert', text: symbol })));
    }
  }

  new ResizeObserver(() => ink.resize(drawing.clientWidth, drawing.clientHeight)).observe(drawing);

  document.getElementById('space').addEventListener('click', () => vscode.postMessage({ type: 'key', key: 'space' }));
  document.getElementById('newline').addEventListener('click', () => vscode.postMessage({ type: 'key', key: 'newline' }));
  document.getElementById('backspace').addEventListener('click', () => vscode.postMessage({ type: 'key', key: 'backspace' }));
  document.getElementById('insert').addEventListener('click', () => insert(resultEl.value));
  ScrawlInk.labelHistoryButtons(document.getElementById('undo'), document.getElementById('redo'));
  document.getElementById('undo').addEventListener('click', undo);
  document.getElementById('redo').addEventListener('click', redo);
  document.getElementById('clear').addEventListener('click', resetInk);

  window.addEventListener('keydown', (e) => {
    const inInput = e.target === resultEl;
    const action = ScrawlInk.historyKey(e);
    if (action) {
      if (!inInput) {
        e.preventDefault();
        (action === 'undo' ? undo : redo)();
      }
    } else if (current.length && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (e.key === 'Escape') {
        e.preventDefault();
        resetInk();
      } else if (e.key === 'Enter' && (inInput || e.target === document.body)) {
        e.preventDefault();
        insert(resultEl.value);
      } else if (!inInput && /^[1-5]$/.test(e.key) && current[Number(e.key) - 1] !== undefined) {
        e.preventDefault();
        insert(current[Number(e.key) - 1]);
      }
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
          showCandidates(message.candidates, message.requestId);
        }
        break;
      case 'inserted':
        if (message.requestId === requestId) {
          resetInk();
          toast.show(message.text, message.alternatives || []);
        }
        break;
      case 'status':
        setStatus(message.message, message.error);
        break;
      case 'error':
        setStatus(message.message, true);
        break;
    }
  });

  vscode.postMessage({ type: 'ready' });
})();
