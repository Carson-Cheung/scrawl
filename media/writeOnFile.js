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
  const caretEl = document.getElementById('caret');
  const inkCanvas = document.getElementById('ink');

  const SCROLL_GUARD_MS = 150;
  let delay = 800;
  let lineHeight = 19;
  let timer = 0;
  let requestId = 0;
  let pending = null;
  let guardUntil = 0;
  let lastSentLine = -1;
  let scrollFrame = 0;
  // One element per document line, so an edit only rebuilds the lines it touched.
  let lineNodes = [];
  let lineKeys = [];
  let colorsKey = '';
  let virtualCount = 0;
  let caret = null;
  const virtualNode = document.createTextNode('');
  text.appendChild(virtualNode);
  // Room below the end of the file to scroll to and write in.
  const EXTRA_VIRTUAL_LINES = 20;

  const setTurbo = ScrawlInk.setupTurbo(document.getElementById('turbo'), vscode);
  ScrawlInk.reportInputFocus(vscode);
  const toast = ScrawlInk.createToast(
    document.getElementById('toast'),
    (from, to) => vscode.postMessage({ type: 'replaceInsert', from, to }),
    positionToast,
  );
  let toastBounds = null;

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
      toast.hide();
      setStatus('');
      reportActivity(true, true);
    },
    onStrokeEnd() {
      reportActivity(false, true);
      schedule();
    },
  });

  inkCanvas.addEventListener('pointermove', () => {
    if (ink.isDrawing()) {
      reportActivity(true, false);
    }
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
    if (pending) {
      placeNear(chooser, pending.bounds);
    }
  }

  function positionToast() {
    if (toast.isVisible() && toastBounds) {
      placeNear(document.getElementById('toast'), toastBounds);
    }
  }

  function placeNear(el, b) {
    const width = stage.clientWidth;
    const height = stage.clientHeight;
    const left = Math.max(4, Math.min(b.minX - scroller.scrollLeft, width - el.offsetWidth - 4));
    let top = b.maxY - scroller.scrollTop + 8;
    if (top + el.offsetHeight > height - 4) {
      top = b.minY - scroller.scrollTop - el.offsetHeight - 8;
    }
    el.style.left = left + 'px';
    el.style.top = Math.max(4, top) + 'px';
  }

  function choose(value) {
    if (!pending) {
      return;
    }
    vscode.postMessage({ type: 'insert', text: value, line: pending.line, column: pending.column, requestId: pending.requestId });
    resetInk();
  }

  function insertResult() {
    if (pending && pending.input.value) {
      choose(pending.input.value);
    }
  }

  function showChooser(candidates, line, column, forRequest) {
    chooser.textContent = '';
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'result';
    input.spellcheck = false;
    input.autocomplete = 'off';
    input.setAttribute('aria-label', 'Text to insert');
    input.value = candidates.length ? candidates[0] : '';
    chooser.appendChild(input);
    pending = { candidates, line, column, bounds: ink.bounds(), input, requestId: forRequest };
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

  // Document text only ever goes into text nodes; colors are set through the CSSOM.
  function buildLine(lineText, tokens, syntax) {
    const node = document.createElement('span');
    if (!syntax || !tokens || !tokens.length) {
      node.textContent = lineText + '\n';
      return node;
    }
    let pos = 0;
    for (let i = 0; i + 2 < tokens.length; i += 3) {
      const piece = lineText.slice(pos, pos + tokens[i]);
      pos += tokens[i];
      const color = tokens[i + 1];
      const style = tokens[i + 2];
      if (color === syntax.defaultColor && !style) {
        node.appendChild(document.createTextNode(piece));
        continue;
      }
      const span = document.createElement('span');
      span.textContent = piece;
      if (color !== syntax.defaultColor && typeof syntax.colors[color] === 'string') {
        span.style.color = syntax.colors[color];
      }
      if (style & 1) {
        span.style.fontStyle = 'italic';
      }
      if (style & 2) {
        span.style.fontWeight = 'bold';
      }
      const decoration = (style & 4 ? 'underline ' : '') + (style & 8 ? 'line-through' : '');
      if (decoration) {
        span.style.textDecoration = decoration.trim();
      }
      node.appendChild(span);
    }
    node.appendChild(document.createTextNode(lineText.slice(pos) + '\n'));
    return node;
  }

  function renderLines(lines, syntax) {
    const key = syntax ? syntax.colors.join(',') : '';
    if (key !== colorsKey) {
      colorsKey = key;
      lineKeys = lineKeys.map(() => null);
    }
    for (let i = 0; i < lines.length; i++) {
      const tokens = syntax ? syntax.tokens[i] : null;
      const lineKey = lines[i] + '\u0000' + (tokens && tokens.length ? tokens.join(',') : '');
      if (i < lineNodes.length) {
        if (lineKeys[i] !== lineKey) {
          const node = buildLine(lines[i], tokens, syntax);
          text.replaceChild(node, lineNodes[i]);
          lineNodes[i] = node;
          lineKeys[i] = lineKey;
        }
      } else {
        const node = buildLine(lines[i], tokens, syntax);
        text.insertBefore(node, virtualNode);
        lineNodes.push(node);
        lineKeys.push(lineKey);
      }
    }
    while (lineNodes.length > lines.length) {
      text.removeChild(lineNodes.pop());
      lineKeys.pop();
    }
  }

  function updateVirtualLines() {
    const count = Math.ceil(scroller.clientHeight / Math.max(lineHeight, 1)) + EXTRA_VIRTUAL_LINES;
    if (count !== virtualCount) {
      virtualCount = count;
      virtualNode.data = '\n'.repeat(count);
      renderGutter();
    }
  }

  let lineCount = 0;
  function renderGutter() {
    const numbers = [];
    for (let i = 1; i <= lineCount; i++) {
      numbers.push(i);
    }
    gutter.textContent = numbers.join('\n') + '\n' + '\n'.repeat(virtualCount);
  }

  function positionCaret() {
    caretEl.hidden = !caret;
    if (!caret) {
      return;
    }
    const m = metrics();
    caretEl.style.top = m.paddingTop + caret.line * lineHeight + 'px';
    caretEl.style.left = m.textLeft + caret.column * m.charWidth + 'px';
    caretEl.style.height = lineHeight + 'px';
  }

  function render(message) {
    const font = message.font;
    delay = message.delay;
    lineHeight = font.lineHeight;
    content.style.fontFamily = font.family;
    content.style.fontSize = font.size + 'px';
    content.style.lineHeight = font.lineHeight + 'px';
    content.style.tabSize = String(font.tabSize);
    renderLines(message.lines, message.syntax);
    lineCount = message.lines.length;
    virtualCount = -1;
    updateVirtualLines();
    probe.textContent = 'M'.repeat(100);
    engineEl.textContent = 'Engine: ' + ({ windows: 'Windows (offline)', personal: 'Personal (offline)' }[message.engine] || 'Google (online)');
    setTurbo(!!message.turbo);
    caret = message.caret;
    positionCaret();
    positionChooser();
    positionToast();
    ink.redraw();
  }

  function showInserted(message) {
    toastBounds = ink.bounds();
    resetInk();
    toast.show(message.text, message.alternatives || []);
  }

  function applyEditorScroll(line) {
    guardUntil = Date.now() + SCROLL_GUARD_MS;
    lastSentLine = line;
    scroller.scrollTop = line * lineHeight;
  }

  scroller.addEventListener('scroll', () => {
    ink.redraw();
    positionChooser();
    positionToast();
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

  inkCanvas.addEventListener(
    'wheel',
    (e) => {
      const factor = e.deltaMode === 1 ? lineHeight : e.deltaMode === 2 ? scroller.clientHeight : 1;
      scroller.scrollBy(e.deltaX * factor, e.deltaY * factor);
    },
    { passive: true },
  );

  new ResizeObserver(() => {
    ink.resize(scroller.clientWidth, scroller.clientHeight);
    updateVirtualLines();
    positionChooser();
    positionToast();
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
    } else if (
      e.key === 'Enter' &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      !e.shiftKey &&
      ink.isEmpty() &&
      !ink.isDrawing() &&
      e.target.tagName !== 'BUTTON' &&
      e.target.tagName !== 'INPUT'
    ) {
      e.preventDefault();
      toast.hide();
      vscode.postMessage({ type: 'newline' });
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
          showChooser(message.candidates, message.line, message.column, message.requestId);
        }
        break;
      case 'inserted':
        if (message.requestId === requestId) {
          setStatus('');
          showInserted(message);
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
