(function () {
  'use strict';

  const vscode = acquireVsCodeApi();
  const $ = (id) => document.getElementById(id);

  let xHeight = 24;
  let delay = 800;
  let view = 'chars';
  let prompt = null;
  let paused = false;
  let charTimer = 0;
  let practiceTimer = 0;
  let requestId = 0;
  let snippet = '';

  function setStatus(message, isError) {
    $('status').textContent = message || '';
    $('status').classList.toggle('error', !!isError);
  }

  // Guide lines in x-heights from the top of the box: cap line, x-height line, baseline, descender.
  const BASELINE = 3;
  const BOX_HEIGHT = 4.4;

  function drawGuides(canvas, width, height, full) {
    const dpr = window.devicePixelRatio || 1;
    canvas.style.width = width + 'px';
    canvas.style.height = height + 'px';
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const color = getComputedStyle(document.body).getPropertyValue('--vscode-descriptionForeground').trim() || '#888';
    const line = (y, dash, alpha) => {
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.setLineDash(dash);
      ctx.beginPath();
      ctx.moveTo(0, Math.round(y) + 0.5);
      ctx.lineTo(width, Math.round(y) + 0.5);
      ctx.stroke();
    };
    const base = BASELINE * xHeight;
    line(base, [], 0.7);
    if (full) {
      line(base - xHeight, [6, 4], 0.5);
      line(base - 1.7 * xHeight, [2, 4], 0.35);
      line(base + 0.8 * xHeight, [2, 4], 0.35);
    }
  }

  function createBox(boxId, inkId, guidesId, full, onStrokeStart, onStrokeEnd) {
    const box = $(boxId);
    const canvas = $(inkId);
    const ink = ScrawlInk.createInk(canvas, {
      toContent(e) {
        const rect = canvas.getBoundingClientRect();
        return { x: e.clientX - rect.left, y: e.clientY - rect.top };
      },
      onStrokeStart,
      onStrokeEnd,
    });
    return {
      ink,
      layout(width) {
        const height = Math.round(BOX_HEIGHT * xHeight);
        box.style.width = width + 'px';
        box.style.height = height + 'px';
        ink.resize(width, height);
        drawGuides($(guidesId), width, height, full);
      },
    };
  }

  const chars = createBox('box', 'ink', 'guides', true, () => clearTimeout(charTimer), () => {
    clearTimeout(charTimer);
    charTimer = setTimeout(submitSample, delay);
  });

  const practice = createBox('pbox', 'pink', 'pguides', true, () => {
    clearTimeout(practiceTimer);
    requestId++;
  }, () => {
    clearTimeout(practiceTimer);
    practiceTimer = setTimeout(recognizePractice, delay);
  });

  function layout() {
    const available = Math.max(200, document.body.clientWidth - 32);
    chars.layout(Math.min(available, Math.round(8 * xHeight)));
    practice.layout(Math.min(available, Math.round(24 * xHeight)));
  }

  function submitSample() {
    clearTimeout(charTimer);
    if (!prompt || paused || chars.ink.isEmpty() || chars.ink.isDrawing()) {
      return;
    }
    vscode.postMessage({
      type: 'sample',
      char: prompt,
      strokes: chars.ink.strokes(),
      guide: { baseline: BASELINE * xHeight, xHeight },
    });
    chars.ink.clear();
  }

  function recognizePractice() {
    if (practice.ink.isEmpty() || practice.ink.isDrawing()) {
      return;
    }
    setStatus('Recognizing...');
    vscode.postMessage({ type: 'practiceRecognize', requestId: ++requestId, strokes: practice.ink.strokes() });
  }

  function savePractice() {
    clearTimeout(practiceTimer);
    const text = $('ptext').value.trim();
    if (practice.ink.isEmpty()) {
      setStatus('Write the snippet first.', true);
      return;
    }
    if (!text) {
      setStatus('Type what you wrote first.', true);
      return;
    }
    vscode.postMessage({ type: 'practiceSave', text, strokes: practice.ink.strokes() });
    practice.ink.clear();
    $('pcands').textContent = '';
  }

  function show(name) {
    view = name;
    for (const tab of document.querySelectorAll('#tabs [role=tab]')) {
      tab.setAttribute('aria-selected', String(tab.dataset.view === name));
    }
    for (const v of ['chars', 'practice', 'accuracy']) {
      $('view-' + v).hidden = v !== name;
    }
    if (name === 'practice' && !snippet) {
      vscode.postMessage({ type: 'practiceNext' });
    }
    layout();
  }

  function renderPrompt(message) {
    prompt = message.char;
    const done = prompt === null;
    $('done').hidden = !done;
    $('prompt').hidden = done;
    $('box').hidden = done;
    $('glyph').textContent = done ? '' : prompt;
    $('count').textContent = done ? '' : '(' + message.index + '/' + message.target + ')';
    $('prompt-name').textContent = done ? '' : message.name;
    chars.ink.clear();
  }

  function renderAccuracy(message) {
    const body = document.querySelector('#acc tbody');
    body.textContent = '';
    // Rows arrive sorted: evaluated characters worst first, then those without enough samples.
    for (const r of message.rows) {
      const tr = document.createElement('tr');
      const rate = r.evaluated ? r.correct / r.total : null;
      if (rate !== null && rate < 0.9) {
        tr.className = 'weak';
      } else if (rate === null) {
        tr.className = 'unchecked';
      }
      const parts = [];
      if (r.deliberate) parts.push(r.deliberate + ' trained');
      if (r.practice) parts.push(r.practice + ' from practice');
      if (r.use) parts.push(r.use + ' from use');
      const cells = [
        r.char,
        r.name,
        r.samples + (parts.length ? ' (' + parts.join(', ') + ')' : ''),
        rate === null ? 'not enough samples yet (' + r.samples + ')' : Math.round(rate * 100) + '% (' + r.correct + '/' + r.total + ')',
      ];
      cells.forEach((text, i) => {
        const td = document.createElement('td');
        td.textContent = text;
        if (i === 0) td.className = 'glyph-cell';
        if (i === 1 && r.useOnly) {
          const badge = document.createElement('span');
          badge.className = 'badge';
          badge.textContent = 'from use';
          td.appendChild(badge);
        }
        tr.appendChild(td);
      });
      body.appendChild(tr);
    }
    $('overall').textContent =
      message.heldOut === null
        ? message.trainedAt
          ? 'Trained; not enough samples for an accuracy check yet.'
          : 'Not trained yet.'
        : 'Overall: ' + Math.round(message.heldOut * 100) + '% on held-out samples.';
  }

  function renderPracticeResult(message) {
    if (message.requestId !== requestId) {
      return;
    }
    const box = $('pcands');
    box.textContent = '';
    if (message.error) {
      setStatus(message.error, true);
      return;
    }
    setStatus('');
    const top = message.candidates[0];
    const label = document.createElement('span');
    label.className = 'note';
    label.textContent = top === undefined ? 'Nothing recognized.' : top === snippet ? 'Read correctly:' : 'Engine read:';
    box.appendChild(label);
    for (const c of message.candidates) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'cand';
      b.textContent = c;
      b.title = 'Use this text';
      b.addEventListener('click', () => {
        $('ptext').value = c;
        $('ptext').focus();
      });
      box.appendChild(b);
    }
  }

  window.addEventListener('message', (event) => {
    const m = event.data;
    switch (m && m.type) {
      case 'init':
        xHeight = m.xHeight;
        delay = m.delay;
        layout();
        break;
      case 'prompt':
        paused = false;
        $('paused').hidden = true;
        renderPrompt(m);
        break;
      case 'paused':
        paused = true;
        clearTimeout(charTimer);
        chars.ink.clear();
        $('paused-text').textContent = 'Saved ' + m.samples + ' samples. Training now; you can close this panel or resume.';
        $('paused').hidden = false;
        $('prompt').hidden = true;
        $('box').hidden = true;
        break;
      case 'progress':
        $('progress').textContent =
          'Samples: ' + m.done + ' of ' + m.total + ' (' + Math.round((100 * m.done) / Math.max(1, m.total)) + '%)' +
          (m.samples > m.done ? ', ' + m.samples + ' in all' : '') +
          '. Practice lines: ' + m.practice + '.' +
          (m.useLines > 0
            ? ' Learned from use: ' + m.useLines.toLocaleString('en-US') + ' lines, ' + m.useChars.toLocaleString('en-US') + ' characters.'
            : '');
        break;
      case 'training':
        $('training').textContent = m.active ? 'Training ' + Math.round(m.fraction * 100) + '%' : m.message;
        break;
      case 'accuracy':
        renderAccuracy(m);
        $('suggest').hidden = m.suggest === null || m.suggest === undefined;
        $('suggest-text').textContent =
          m.suggest === null || m.suggest === undefined
            ? ''
            : 'The personal engine reads ' + m.suggest + '% of your most common characters correctly on held-out samples. Switch scrawl.engine to personal to use it.';
        break;
      case 'snippet':
        snippet = m.text;
        $('snippet').textContent = m.text;
        $('snippet-source').textContent = m.fromDocument ? 'From the file you were editing.' : 'A built-in example.';
        $('ptext').value = m.text;
        $('pcands').textContent = '';
        practice.ink.clear();
        break;
      case 'practiceResult':
        renderPracticeResult(m);
        break;
      case 'show':
        show(m.view);
        break;
      case 'status':
        setStatus(m.message, m.error);
        break;
    }
  });

  for (const tab of document.querySelectorAll('#tabs [role=tab]')) {
    tab.addEventListener('click', () => show(tab.dataset.view));
  }
  $('next').addEventListener('click', submitSample);
  $('clear').addEventListener('click', () => {
    clearTimeout(charTimer);
    chars.ink.clear();
  });
  $('redo').addEventListener('click', () => {
    clearTimeout(charTimer);
    chars.ink.clear();
    vscode.postMessage({ type: 'redo' });
  });
  $('skip').addEventListener('click', () => {
    clearTimeout(charTimer);
    chars.ink.clear();
    vscode.postMessage({ type: 'skip' });
  });
  $('pause').addEventListener('click', () => {
    submitSample();
    vscode.postMessage({ type: 'pause' });
  });
  $('resume').addEventListener('click', () => vscode.postMessage({ type: 'resume' }));
  $('trainNow').addEventListener('click', () => vscode.postMessage({ type: 'trainNow' }));
  $('weak').addEventListener('click', () => vscode.postMessage({ type: 'trainWeak' }));
  $('useEngine').addEventListener('click', () => vscode.postMessage({ type: 'useEngine' }));
  $('psave').addEventListener('click', savePractice);
  $('pclear').addEventListener('click', () => {
    clearTimeout(practiceTimer);
    requestId++;
    practice.ink.clear();
    $('pcands').textContent = '';
  });
  $('pnext').addEventListener('click', () => vscode.postMessage({ type: 'practiceNext' }));
  $('ptext').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      savePractice();
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.target instanceof HTMLInputElement) {
      return;
    }
    const history = ScrawlInk.historyKey(e);
    const ink = view === 'practice' ? practice.ink : chars.ink;
    if (history === 'undo') {
      e.preventDefault();
      clearTimeout(charTimer);
      clearTimeout(practiceTimer);
      ink.undo();
    } else if (history === 'redo') {
      e.preventDefault();
      ink.redo();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (view === 'chars') submitSample();
      else if (view === 'practice') savePractice();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      ink.clear();
    }
  });

  window.addEventListener('resize', layout);
  vscode.postMessage({ type: 'ready' });
})();
