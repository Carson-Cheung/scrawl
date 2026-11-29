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
  const toastEl = document.getElementById('toast');
  const newlineBtn = document.getElementById('newline');
  const backspaceBtn = document.getElementById('backspace');
  const zoomOutBtn = document.getElementById('zoom-out');
  const zoomResetBtn = document.getElementById('zoom-reset');
  const zoomInBtn = document.getElementById('zoom-in');

  const SCROLL_GUARD_MS = 150;
  const MIN_ZOOM = 0.75;
  const MAX_ZOOM = 4;
  const ZOOM_STEP = 0.25;
  const EDGE_X = 44;
  const EDGE_Y = 38;
  const HOVER_SCROLL_DELAY_MS = 320;
  const EDGE_MIN_SPEED = 180;
  const EDGE_MAX_SPEED = 560;
  const PAN_DRAG_THRESHOLD = 5;
  const DOUBLE_TAP_MS = 350;
  const DOUBLE_TAP_DIST = 12;
  let delay = 800;
  let lineHeight = 19;
  let zoom = 1.5;
  let baseFont = null;
  let lastCaretKey = '';
  let timer = 0;
  let requestId = 0;
  let pending = null;
  let guardUntil = 0;
  let lastSentLine = -1;
  let scrollFrame = 0;
  let edgeDirX = 0;
  let edgeDirY = 0;
  let edgeProxX = 0;
  let edgeProxY = 0;
  let edgeDwellTimer = 0;
  let edgeScrolling = false;
  let edgeRaf = 0;
  let edgeLastTime = 0;
  let panPointer = null;
  let panning = false;
  let lastRightTap = null;
  let suppressNextFollow = false;
  let deleteToastTimer = 0;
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
    toastEl,
    (from, to) => vscode.postMessage({ type: 'replaceInsert', from, to }),
    positionToast,
  );
  let toastBounds = null;

  function hideToast() {
    clearTimeout(deleteToastTimer);
    deleteToastTimer = 0;
    toast.hide();
  }

  function updateEdgeClasses(dirX, dirY) {
    stage.classList.toggle('edge-left', dirX < 0);
    stage.classList.toggle('edge-right', dirX > 0);
    stage.classList.toggle('edge-top', dirY < 0);
    stage.classList.toggle('edge-bottom', dirY > 0);
  }

  function stopEdgeScroll() {
    clearTimeout(edgeDwellTimer);
    edgeDwellTimer = 0;
    edgeScrolling = false;
    if (edgeRaf) {
      cancelAnimationFrame(edgeRaf);
      edgeRaf = 0;
    }
    edgeDirX = 0;
    edgeDirY = 0;
    edgeProxX = 0;
    edgeProxY = 0;
    updateEdgeClasses(0, 0);
  }

  function stepEdgeScroll(now) {
    const dt = Math.min(0.05, Math.max(0, (now - edgeLastTime) / 1000));
    edgeLastTime = now;
    if (!edgeScrolling || ink.isDrawing() || panning || !chooser.hidden) {
      stopEdgeScroll();
      return;
    }
    const maxX = Math.max(0, scroller.scrollWidth - scroller.clientWidth);
    const maxY = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    const speedX = EDGE_MIN_SPEED + (EDGE_MAX_SPEED - EDGE_MIN_SPEED) * edgeProxX * edgeProxX;
    const speedY = EDGE_MIN_SPEED + (EDGE_MAX_SPEED - EDGE_MIN_SPEED) * edgeProxY * edgeProxY;
    const canX = (edgeDirX < 0 && scroller.scrollLeft > 0) || (edgeDirX > 0 && scroller.scrollLeft < maxX - 1);
    const canY = (edgeDirY < 0 && scroller.scrollTop > 0) || (edgeDirY > 0 && scroller.scrollTop < maxY - 1);
    if (!canX && !canY) {
      stopEdgeScroll();
      return;
    }
    if (canX) {
      scroller.scrollLeft = edgeDirX < 0
        ? Math.max(0, scroller.scrollLeft - speedX * dt)
        : Math.min(maxX, scroller.scrollLeft + speedX * dt);
    }
    if (canY) {
      scroller.scrollTop = edgeDirY < 0
        ? Math.max(0, scroller.scrollTop - speedY * dt)
        : Math.min(maxY, scroller.scrollTop + speedY * dt);
    }
    const nextCanX = (edgeDirX < 0 && scroller.scrollLeft > 0) || (edgeDirX > 0 && scroller.scrollLeft < maxX - 1);
    const nextCanY = (edgeDirY < 0 && scroller.scrollTop > 0) || (edgeDirY > 0 && scroller.scrollTop < maxY - 1);
    if (!nextCanX && !nextCanY) {
      stopEdgeScroll();
      return;
    }
    updateEdgeClasses(nextCanX ? edgeDirX : 0, nextCanY ? edgeDirY : 0);
    edgeRaf = requestAnimationFrame(stepEdgeScroll);
  }

  function contentPointFromEvent(e) {
    const rect = scroller.getBoundingClientRect();
    return {
      x: e.clientX - rect.left + scroller.scrollLeft,
      y: e.clientY - rect.top + scroller.scrollTop,
    };
  }

  function cellFromPoint(pt) {
    const m = metrics();
    return {
      line: m.lineHeight > 0 ? Math.max(0, Math.floor((pt.y - m.paddingTop) / m.lineHeight)) : 0,
      column: m.charWidth > 0 ? Math.max(0, Math.round((pt.x - m.textLeft) / m.charWidth)) : 0,
    };
  }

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
    toContent: contentPointFromEvent,
    getScroll: () => ({ x: scroller.scrollLeft, y: scroller.scrollTop }),
    onStrokeStart() {
      stopEdgeScroll();
      suppressNextFollow = false;
      clearTimeout(timer);
      requestId++;
      hideChooser();
      hideToast();
      setStatus('');
      reportActivity(true, true);
    },
    onStrokeEnd() {
      reportActivity(false, true);
      schedule();
    },
  });

  inkCanvas.addEventListener('pointerdown', (e) => {
    stopEdgeScroll();
    if ((e.button !== 2 && e.button !== 1) || ink.isDrawing() || panPointer !== null) {
      return;
    }
    e.preventDefault();
    inkCanvas.setPointerCapture(e.pointerId);
    panPointer = {
      id: e.pointerId,
      button: e.button,
      startX: e.clientX,
      startY: e.clientY,
      startScrollLeft: scroller.scrollLeft,
      startScrollTop: scroller.scrollTop,
      moved: false,
    };
  });

  inkCanvas.addEventListener('pointermove', (e) => {
    if (panPointer && e.pointerId === panPointer.id) {
      const dx = e.clientX - panPointer.startX;
      const dy = e.clientY - panPointer.startY;
      if (!panPointer.moved && Math.hypot(dx, dy) > PAN_DRAG_THRESHOLD) {
        panPointer.moved = true;
        panning = true;
        inkCanvas.classList.add('panning');
        hideToast();
      }
      if (panPointer.moved) {
        scroller.scrollLeft = Math.max(0, panPointer.startScrollLeft - dx);
        scroller.scrollTop = Math.max(0, panPointer.startScrollTop - dy);
        ink.redraw();
        positionChooser();
        positionToast();
      }
      return;
    }
    if (ink.isDrawing()) {
      reportActivity(true, false);
      stopEdgeScroll();
      return;
    }
    if (panning || !chooser.hidden || e.buttons !== 0) {
      stopEdgeScroll();
      return;
    }
    const rect = scroller.getBoundingClientRect();
    const lx = e.clientX - rect.left;
    const ly = e.clientY - rect.top;
    const width = scroller.clientWidth || rect.width;
    const height = scroller.clientHeight || rect.height;
    const canLeft = scroller.scrollLeft > 0;
    const canRight = scroller.scrollLeft < Math.max(0, scroller.scrollWidth - scroller.clientWidth) - 1;
    const canTop = scroller.scrollTop > 0;
    const canBottom = scroller.scrollTop < Math.max(0, scroller.scrollHeight - scroller.clientHeight) - 1;

    let dirX = 0;
    let proxX = 0;
    if (lx < EDGE_X && canLeft) {
      dirX = -1;
      proxX = Math.max(0, Math.min(1, (EDGE_X - lx) / EDGE_X));
    } else if (width - lx < EDGE_X && canRight) {
      dirX = 1;
      proxX = Math.max(0, Math.min(1, (EDGE_X - (width - lx)) / EDGE_X));
    }

    let dirY = 0;
    let proxY = 0;
    if (ly < EDGE_Y && canTop) {
      dirY = -1;
      proxY = Math.max(0, Math.min(1, (EDGE_Y - ly) / EDGE_Y));
    } else if (height - ly < EDGE_Y && canBottom) {
      dirY = 1;
      proxY = Math.max(0, Math.min(1, (EDGE_Y - (height - ly)) / EDGE_Y));
    }

    if (dirX === 0 && dirY === 0) {
      stopEdgeScroll();
      return;
    }

    edgeDirX = dirX;
    edgeDirY = dirY;
    edgeProxX = proxX;
    edgeProxY = proxY;
    if (edgeScrolling) {
      updateEdgeClasses(dirX, dirY);
    } else if (!edgeDwellTimer) {
      edgeDwellTimer = setTimeout(() => {
        edgeDwellTimer = 0;
        if (!ink.isDrawing() && !panning && chooser.hidden && (edgeDirX !== 0 || edgeDirY !== 0)) {
          edgeScrolling = true;
          updateEdgeClasses(edgeDirX, edgeDirY);
          edgeLastTime = performance.now();
          edgeRaf = requestAnimationFrame(stepEdgeScroll);
        }
      }, HOVER_SCROLL_DELAY_MS);
    }
  });

  function finishPan(e, isUp) {
    if (!panPointer || e.pointerId !== panPointer.id) {
      return;
    }
    const state = panPointer;
    panPointer = null;
    panning = false;
    inkCanvas.classList.remove('panning');
    try {
      if (inkCanvas.hasPointerCapture(e.pointerId)) {
        inkCanvas.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore if pointer capture is already released.
    }
    if (!isUp || state.button !== 2 || state.moved) {
      return;
    }
    const { line, column } = cellFromPoint(contentPointFromEvent(e));
    hideChooser();
    hideToast();
    const now = Date.now();
    if (
      lastRightTap &&
      now - lastRightTap.time <= DOUBLE_TAP_MS &&
      Math.hypot(e.clientX - lastRightTap.clientX, e.clientY - lastRightTap.clientY) <= DOUBLE_TAP_DIST
    ) {
      lastRightTap = null;
      suppressNextFollow = false;
      vscode.postMessage({ type: 'newlineAt', line, column });
    } else {
      lastRightTap = { time: now, clientX: e.clientX, clientY: e.clientY };
      suppressNextFollow = true;
      vscode.postMessage({ type: 'setCaret', line, column });
    }
  }

  inkCanvas.addEventListener('pointerup', (e) => finishPan(e, true));
  inkCanvas.addEventListener('pointercancel', (e) => finishPan(e, false));
  inkCanvas.addEventListener('pointerleave', stopEdgeScroll);
  window.addEventListener('blur', stopEdgeScroll);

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
    followStrokeEdge();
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
      placeNear(toastEl, toastBounds);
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

  function clampZoom(v) {
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      return 1.5;
    }
    return Math.round(Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, v)) * 100) / 100;
  }

  function applyFontScale(preserveScroll) {
    if (!baseFont) {
      return;
    }
    const prevLineHeight = lineHeight;
    const oldMetrics = preserveScroll && prevLineHeight > 0 ? metrics() : null;
    const topLine = oldMetrics ? scroller.scrollTop / prevLineHeight : 0;
    const leftCol = oldMetrics ? scroller.scrollLeft / Math.max(oldMetrics.charWidth, 1) : 0;

    const scaledSize = Math.max(8, Math.round(baseFont.size * zoom));
    const scaledLine = Math.max(10, Math.round(baseFont.lineHeight * zoom));
    lineHeight = scaledLine;
    content.style.fontFamily = baseFont.family;
    content.style.fontSize = scaledSize + 'px';
    content.style.lineHeight = scaledLine + 'px';
    content.style.tabSize = String(baseFont.tabSize);
    zoomResetBtn.textContent = Math.round(zoom * 100) + '%';
    probe.textContent = 'M'.repeat(100);
    virtualCount = -1;
    updateVirtualLines();

    if (preserveScroll && oldMetrics) {
      const newMetrics = metrics();
      guardUntil = Date.now() + SCROLL_GUARD_MS;
      scroller.scrollTop = Math.max(0, topLine * lineHeight);
      scroller.scrollLeft = Math.max(0, leftCol * Math.max(newMetrics.charWidth, 1));
    }
    positionCaret();
    positionChooser();
    positionToast();
    ink.redraw();
  }

  function setZoom(nextZoom, persist) {
    if (ink.isDrawing()) {
      return;
    }
    const clamped = clampZoom(nextZoom);
    if (clamped === zoom) {
      return;
    }
    if (!ink.isEmpty()) {
      resetInk();
    }
    zoom = clamped;
    applyFontScale(true);
    if (persist) {
      vscode.postMessage({ type: 'setZoom', zoom });
    }
  }

  function followCaret() {
    if (!caret) {
      return;
    }
    const m = metrics();
    const caretX = m.textLeft + caret.column * m.charWidth;
    const caretY = m.paddingTop + caret.line * lineHeight;
    if (caretX > scroller.scrollLeft + scroller.clientWidth * 0.65) {
      scroller.scrollLeft = Math.max(0, Math.round(caretX - scroller.clientWidth * 0.3));
    } else if (caretX < scroller.scrollLeft + m.textLeft) {
      scroller.scrollLeft = caretX < scroller.clientWidth * 0.5 ? 0 : Math.max(0, Math.round(caretX - scroller.clientWidth * 0.2));
    }
    if (caretY + lineHeight * 2 > scroller.scrollTop + scroller.clientHeight || caretY < scroller.scrollTop + lineHeight) {
      scroller.scrollTop = Math.max(0, Math.round(caretY - scroller.clientHeight * 0.35));
    }
  }

  function followStrokeEdge() {
    const b = ink.bounds();
    if (Number.isFinite(b.maxX) && b.maxX > scroller.scrollLeft + scroller.clientWidth * 0.82) {
      scroller.scrollLeft += Math.round(scroller.clientWidth * 0.35);
    }
    if (Number.isFinite(b.maxY) && b.maxY > scroller.scrollTop + scroller.clientHeight * 0.85) {
      scroller.scrollTop += lineHeight * 3;
    }
  }

  function render(message) {
    const hadFont = baseFont !== null;
    baseFont = message.font;
    delay = message.delay;
    let zoomChanged = false;
    if (typeof message.zoom === 'number') {
      const nextZoom = clampZoom(message.zoom);
      if (nextZoom !== zoom) {
        zoom = nextZoom;
        zoomChanged = true;
      }
    }
    renderLines(message.lines, message.syntax);
    lineCount = message.lines.length;
    applyFontScale(hadFont && zoomChanged);
    engineEl.textContent = 'Engine: ' + ({ windows: 'Windows (offline)', personal: 'Personal (offline)', auto: 'All (auto)' }[message.engine] || 'Google (online)');
    setTurbo(!!message.turbo);
    caret = message.caret;
    positionCaret();
    const caretKey = caret ? caret.line + ':' + caret.column : '';
    if (!caret) {
      lastCaretKey = '';
      suppressNextFollow = false;
    } else if (caretKey !== lastCaretKey && !ink.isDrawing() && ink.isEmpty()) {
      if (suppressNextFollow) {
        suppressNextFollow = false;
        lastCaretKey = caretKey;
      } else {
        followCaret();
        lastCaretKey = caretKey;
      }
    }
    positionChooser();
    positionToast();
    ink.redraw();
  }

  function showInserted(message) {
    toastBounds = ink.bounds();
    resetInk();
    hideToast();
    toast.show(message.text, message.alternatives || []);
  }

  function showDeleted(message) {
    toastBounds = ink.bounds();
    resetInk();
    hideToast();
    const label = document.createElement('span');
    label.className = 'label';
    label.textContent = 'Deleted: ';
    const value = document.createElement('code');
    value.textContent = message.text || 'text';
    const undoBtn = document.createElement('button');
    undoBtn.type = 'button';
    undoBtn.className = 'chip';
    undoBtn.title = 'Undo delete';
    undoBtn.textContent = 'Undo';
    undoBtn.addEventListener('click', () => {
      hideToast();
      vscode.postMessage({ type: 'undoInsert' });
    });
    toastEl.append(label, value, undoBtn);
    toastEl.hidden = false;
    positionToast();
    deleteToastTimer = setTimeout(hideToast, 4000);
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
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        setZoom(zoom + (e.deltaY < 0 ? ZOOM_STEP : -ZOOM_STEP), true);
        return;
      }
      const factor = e.deltaMode === 1 ? lineHeight : e.deltaMode === 2 ? scroller.clientHeight : 1;
      if (e.shiftKey && e.deltaX === 0 && e.deltaY !== 0) {
        e.preventDefault();
        scroller.scrollBy(e.deltaY * factor, 0);
        return;
      }
      scroller.scrollBy(e.deltaX * factor, e.deltaY * factor);
    },
    { passive: false },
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
  newlineBtn.addEventListener('click', () => {
    suppressNextFollow = false;
    hideToast();
    vscode.postMessage({ type: 'newline' });
    newlineBtn.blur();
  });
  backspaceBtn.addEventListener('click', () => {
    suppressNextFollow = false;
    hideToast();
    vscode.postMessage({ type: 'backspace' });
    backspaceBtn.blur();
  });
  zoomOutBtn.addEventListener('click', () => {
    setZoom(zoom - ZOOM_STEP, true);
    zoomOutBtn.blur();
  });
  zoomResetBtn.addEventListener('click', () => {
    setZoom(1, true);
    zoomResetBtn.blur();
  });
  zoomInBtn.addEventListener('click', () => {
    setZoom(zoom + ZOOM_STEP, true);
    zoomInBtn.blur();
  });

  window.addEventListener('keydown', (e) => {
    const inInput = !!pending && e.target === pending.input;
    const action = ScrawlInk.historyKey(e);
    if (action) {
      if (!inInput) {
        e.preventDefault();
        (action === 'undo' ? undo : redo)();
      }
      return;
    }
    if (!inInput && (e.ctrlKey || e.metaKey) && !e.altKey) {
      if (e.key === '=' || e.key === '+') {
        e.preventDefault();
        setZoom(zoom + ZOOM_STEP, true);
        return;
      }
      if (e.key === '-') {
        e.preventDefault();
        setZoom(zoom - ZOOM_STEP, true);
        return;
      }
      if (e.key === '0') {
        e.preventDefault();
        setZoom(1, true);
        return;
      }
    }
    if (!inInput && !e.ctrlKey && !e.metaKey && !e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      const mult = e.shiftKey ? 3 : 1;
      const m = metrics();
      const dx = Math.round(Math.max(m.charWidth * 6, scroller.clientWidth * 0.15)) * mult;
      const dy = Math.round(lineHeight * 2) * mult;
      if (e.key === 'ArrowLeft') scroller.scrollBy(-dx, 0);
      else if (e.key === 'ArrowRight') scroller.scrollBy(dx, 0);
      else if (e.key === 'ArrowUp') scroller.scrollBy(0, -dy);
      else scroller.scrollBy(0, dy);
      return;
    }
    if (pending && !e.ctrlKey && !e.metaKey && !e.altKey) {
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
      suppressNextFollow = false;
      hideToast();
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
      case 'deleted':
        if (message.requestId === requestId) {
          showDeleted(message);
          setStatus(message.text ? 'Deleted: ' + message.text : 'Deleted', false);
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
