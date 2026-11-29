(function () {
  'use strict';

  const vscode = acquireVsCodeApi();
  document.body.classList.add('file');

  const scroller = document.getElementById('scroller');
  const content = document.getElementById('content');
  const gutter = document.getElementById('gutter');
  const text = document.getElementById('text');
  const probe = document.getElementById('probe');
  const stage = document.getElementById('stage');
  const chooser = document.getElementById('chooser');
  const statusEl = document.getElementById('status');
  const engineEl = document.getElementById('engine');

  const SCROLL_GUARD_MS = 150;
  let delay = 800;
  let lineHeight = 19;
  let timer = 0;
  let requestId = 0;
  let pending = null;
  let guardUntil = 0;
  let lastSentLine = -1;
  let scrollFrame = 0;

  const ink = ScrawlInk.createInk(document.getElementById('ink'), {
    toContent(e) {
      const rect = scroller.getBoundingClientRect();
      return {
        x: e.clientX - rect.left + scroller.scrollLeft,
        y: e.clientY - rect.top + scroller.scrollTop,
      };
    },
    getScroll: () => ({ x: scroller.scrollLeft, y: scroller.scrollTop }),
    onStrokeStart() {
      clearTimeout(timer);
      requestId++;
      hideChooser();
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

  function metrics() {
    return {
      lineHeight,
      charWidth: probe.getBoundingClientRect().width / 100,
      paddingTop: text.offsetTop,
      textLeft: text.offsetLeft,
    };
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
      bounds: ink.bounds(),
      start: ink.start(),
      metrics: metrics(),
    });
  }

  function resetInk() {
    clearTimeout(timer);
    requestId++;
    ink.clear();
    hideChooser();
    setStatus('');
  }

  function hideChooser() {
    pending = null;
    chooser.hidden = true;
    chooser.textContent = '';
  }

  function positionChooser() {
    if (!pending) {
      return;
    }
    const b = pending.bounds;
    const width = stage.clientWidth;
    const height = stage.clientHeight;
    const left = Math.max(4, Math.min(b.minX - scroller.scrollLeft, width - chooser.offsetWidth - 4));
    let top = b.maxY - scroller.scrollTop + 8;
    if (top + chooser.offsetHeight > height - 4) {
      top = b.minY - scroller.scrollTop - chooser.offsetHeight - 8;
    }
    chooser.style.left = left + 'px';
    chooser.style.top = Math.max(4, top) + 'px';
  }

  function choose(value) {
    if (!pending) {
      return;
    }
    vscode.postMessage({ type: 'insert', text: value, line: pending.line, column: pending.column });
    resetInk();
  }

  function insertResult() {
    if (pending && pending.input.value) {
      choose(pending.input.value);
    }
  }

  function showChooser(candidates, line, column) {
    chooser.textContent = '';
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'result';
    input.spellcheck = false;
    input.autocomplete = 'off';
    input.setAttribute('aria-label', 'Text to insert');
    input.value = candidates.length ? candidates[0] : '';
    chooser.appendChild(input);
    pending = { candidates, line, column, bounds: ink.bounds(), input };
    if (candidates.length === 0) {
      const note = document.createElement('div');
      note.className = 'note';
      note.textContent = 'Nothing recognized';
      chooser.appendChild(note);
    }
    candidates.forEach((candidate, i) => {
      const button = document.createElement('button');
      button.type = 'button';
      const index = document.createElement('span');
      index.className = 'index';
      index.textContent = String(i + 1);
      const label = document.createElement('span');
      label.textContent = candidate;
      button.append(index, label);
      button.addEventListener('click', () => {
        input.value = candidate;
        input.focus();
      });
      chooser.appendChild(button);
    });
    const discard = document.createElement('button');
    discard.type = 'button';
    discard.className = 'discard';
    discard.textContent = 'Discard (Esc)';
    discard.addEventListener('click', resetInk);
    chooser.appendChild(discard);
    chooser.hidden = false;
    positionChooser();
  }

  function undo() {
    if (ink.isDrawing()) {
      return;
    }
    clearTimeout(timer);
    requestId++;
    setStatus('');
    if (pending) {
      // Drop only the chooser; the next stroke recognizes all the ink again.
      hideChooser();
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
      hideChooser();
      ink.redo();
      schedule();
    } else {
      vscode.postMessage({ type: 'redoInsert' });
    }
  }

  function render(message) {
    const font = message.font;
    delay = message.delay;
    lineHeight = font.lineHeight;
    content.style.fontFamily = font.family;
    content.style.fontSize = font.size + 'px';
    content.style.lineHeight = font.lineHeight + 'px';
    content.style.tabSize = String(font.tabSize);
    const numbers = [];
    for (let i = 1; i <= message.lines.length; i++) {
      numbers.push(i);
    }
    gutter.textContent = numbers.join('\n') + '\n';
    text.textContent = message.lines.join('\n') + '\n';
    probe.textContent = 'M'.repeat(100);
    engineEl.textContent = 'Engine: ' + (message.engine === 'windows' ? 'Windows (offline)' : 'Google (online)');
    positionChooser();
    ink.redraw();
  }

  function applyEditorScroll(line) {
    guardUntil = Date.now() + SCROLL_GUARD_MS;
    lastSentLine = line;
    scroller.scrollTop = line * lineHeight;
  }

  scroller.addEventListener('scroll', () => {
    ink.redraw();
    positionChooser();
    if (Date.now() < guardUntil || scrollFrame) {
      return;
    }
    scrollFrame = requestAnimationFrame(() => {
      scrollFrame = 0;
      const line = Math.max(0, Math.round(scroller.scrollTop / lineHeight));
      if (line !== lastSentLine) {
        lastSentLine = line;
        vscode.postMessage({ type: 'scroll', line });
      }
    });
  });

  document.getElementById('ink').addEventListener(
    'wheel',
    (e) => {
      const factor = e.deltaMode === 1 ? lineHeight : e.deltaMode === 2 ? scroller.clientHeight : 1;
      scroller.scrollBy(e.deltaX * factor, e.deltaY * factor);
    },
    { passive: true },
  );

  new ResizeObserver(() => {
    ink.resize(scroller.clientWidth, scroller.clientHeight);
    positionChooser();
  }).observe(scroller);

  ScrawlInk.labelHistoryButtons(document.getElementById('undo'), document.getElementById('redo'));
  document.getElementById('undo').addEventListener('click', undo);
  document.getElementById('redo').addEventListener('click', redo);
  document.getElementById('clear').addEventListener('click', resetInk);

  window.addEventListener('keydown', (e) => {
    const inInput = !!pending && e.target === pending.input;
    const action = ScrawlInk.historyKey(e);
    if (action) {
      if (!inInput) {
        e.preventDefault();
        (action === 'undo' ? undo : redo)();
      }
    } else if (pending && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (e.key === 'Escape') {
        e.preventDefault();
        resetInk();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        insertResult();
      } else if (!inInput && /^[1-5]$/.test(e.key) && pending.candidates[Number(e.key) - 1] !== undefined) {
        e.preventDefault();
        choose(pending.candidates[Number(e.key) - 1]);
      }
    }
  });

  window.addEventListener('message', (event) => {
    const message = event.data;
    switch (message.type) {
      case 'render':
        render(message);
        break;
      case 'scroll':
        applyEditorScroll(message.line);
        break;
      case 'candidates':
        if (message.requestId === requestId) {
          setStatus('');
          showChooser(message.candidates, message.line, message.column);
        }
        break;
      case 'cleared':
        if (message.requestId === requestId) {
          resetInk();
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
