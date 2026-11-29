(function () {
  'use strict';

  /**
   * Pointer-driven ink canvas. Strokes are stored in content coordinates;
   * `toContent` maps a pointer event to them and `getScroll` says how far the
   * content is scrolled so the canvas can stay viewport sized.
   */
  function createInk(canvas, options) {
    const ctx = canvas.getContext('2d');
    const strokes = [];
    // Strokes removed by undo, cleared as soon as a new stroke starts.
    const undone = [];
    const getScroll = options.getScroll || (() => ({ x: 0, y: 0 }));
    let current = null;
    let activePointer = null;
    let origin = null;
    let dpr = 1;
    let cssWidth = 0;
    let cssHeight = 0;
    let frame = 0;

    function schedule() {
      if (!frame) {
        frame = requestAnimationFrame(() => {
          frame = 0;
          draw();
        });
      }
    }

    function drawStroke(s) {
      const n = s.x.length;
      ctx.beginPath();
      ctx.moveTo(s.x[0], s.y[0]);
      for (let i = 1; i < n - 1; i++) {
        const mx = (s.x[i] + s.x[i + 1]) / 2;
        const my = (s.y[i] + s.y[i + 1]) / 2;
        ctx.quadraticCurveTo(s.x[i], s.y[i], mx, my);
      }
      ctx.lineTo(s.x[n - 1], s.y[n - 1]);
      ctx.stroke();
    }

    function draw() {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      const scroll = getScroll();
      ctx.setTransform(dpr, 0, 0, dpr, -scroll.x * dpr, -scroll.y * dpr);
      ctx.strokeStyle =
        getComputedStyle(document.body).getPropertyValue('--vscode-textLink-foreground').trim() || '#3794ff';
      ctx.lineWidth = 2.5;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (const s of strokes) {
        drawStroke(s);
      }
    }

    function addPoint(e) {
      const p = options.toContent(e);
      const x = Math.round(p.x * 10) / 10;
      const y = Math.round(p.y * 10) / 10;
      const last = current.x.length - 1;
      if (last >= 0 && current.x[last] === x && current.y[last] === y) {
        return;
      }
      current.x.push(x);
      current.y.push(y);
      current.t.push(Math.max(0, Math.round(e.timeStamp - origin)));
    }

    function finish() {
      if (!current) {
        return;
      }
      if (current.x.length === 1) {
        current.x.push(current.x[0]);
        current.y.push(current.y[0]);
        current.t.push(current.t[0] + 1);
      }
      current = null;
      activePointer = null;
      schedule();
      if (options.onStrokeEnd) {
        options.onStrokeEnd();
      }
    }

    canvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || activePointer !== null) {
        return;
      }
      e.preventDefault();
      canvas.setPointerCapture(e.pointerId);
      activePointer = e.pointerId;
      if (origin === null) {
        origin = e.timeStamp;
      }
      current = { x: [], y: [], t: [] };
      undone.length = 0;
      strokes.push(current);
      addPoint(e);
      schedule();
      if (options.onStrokeStart) {
        options.onStrokeStart();
      }
    });

    canvas.addEventListener('pointermove', (e) => {
      if (e.pointerId !== activePointer || !current) {
        return;
      }
      e.preventDefault();
      const events = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
      for (const ev of events.length ? events : [e]) {
        addPoint(ev);
      }
      schedule();
    });

    canvas.addEventListener('pointerup', (e) => {
      if (e.pointerId === activePointer && current) {
        addPoint(e);
        finish();
      }
    });
    canvas.addEventListener('pointercancel', (e) => {
      if (e.pointerId === activePointer) {
        finish();
      }
    });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());

    return {
      resize(width, height) {
        const ratio = window.devicePixelRatio || 1;
        if (width === cssWidth && height === cssHeight && ratio === dpr) {
          return;
        }
        cssWidth = width;
        cssHeight = height;
        dpr = ratio;
        canvas.style.width = width + 'px';
        canvas.style.height = height + 'px';
        canvas.width = Math.max(1, Math.round(width * dpr));
        canvas.height = Math.max(1, Math.round(height * dpr));
        schedule();
      },
      size() {
        return { width: cssWidth, height: cssHeight };
      },
      redraw: schedule,
      undo() {
        const stroke = strokes.pop();
        if (stroke) {
          undone.push(stroke);
        }
        if (!strokes.length) {
          origin = null;
        }
        schedule();
      },
      redo() {
        const stroke = undone.pop();
        if (stroke) {
          strokes.push(stroke);
          schedule();
        }
      },
      canRedo() {
        return undone.length > 0;
      },
      clearRedo() {
        undone.length = 0;
      },
      clear() {
        strokes.length = 0;
        undone.length = 0;
        origin = null;
        schedule();
      },
      isEmpty() {
        return strokes.length === 0;
      },
      isDrawing() {
        return current !== null;
      },
      strokes() {
        return strokes.map((s) => ({ x: s.x.slice(), y: s.y.slice(), t: s.t.slice() }));
      },
      start() {
        const first = strokes[0];
        return first ? { x: first.x[0], y: first.y[0] } : { x: 0, y: 0 };
      },
      bounds() {
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        for (const s of strokes) {
          for (let i = 0; i < s.x.length; i++) {
            minX = Math.min(minX, s.x[i]);
            maxX = Math.max(maxX, s.x[i]);
            minY = Math.min(minY, s.y[i]);
            maxY = Math.max(maxY, s.y[i]);
          }
        }
        return { minX, minY, maxX, maxY };
      },
    };
  }

  /** Maps a keydown to 'undo', 'redo' or null. Ctrl or Cmd, never Alt. */
  function historyKey(e) {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) {
      return null;
    }
    const key = e.key.toLowerCase();
    if (key === 'z') {
      return e.shiftKey ? 'redo' : 'undo';
    }
    return key === 'y' && !e.shiftKey ? 'redo' : null;
  }

  /** Puts the shortcut for this platform into the toolbar button titles. */
  function labelHistoryButtons(undoButton, redoButton) {
    const mac = /Mac|iPhone|iPad/.test(navigator.platform || '');
    undoButton.title = 'Undo (' + (mac ? 'Cmd+Z' : 'Ctrl+Z') + ')';
    redoButton.title = 'Redo (' + (mac ? 'Cmd+Shift+Z' : 'Ctrl+Y or Ctrl+Shift+Z') + ')';
  }

  /** Wires the Turbo toggle; returns a function that shows the current state. */
  function setupTurbo(button, vscode) {
    const mac = /Mac|iPhone|iPad/.test(navigator.platform || '');
    button.addEventListener('click', () => vscode.postMessage({ type: 'toggleTurbo' }));
    return function setTurbo(on) {
      button.setAttribute('aria-pressed', on ? 'true' : 'false');
      button.title =
        'Turbo is ' +
        (on ? 'on: the best candidate is inserted right away' : 'off: pick from the candidates') +
        ' (' +
        (mac ? 'Cmd+T' : 'Ctrl+T') +
        ')';
    };
  }

  /**
   * The Ctrl+T keybinding lives in the workbench, which cannot see focus inside
   * the webview, so tell it whether a text box has focus.
   */
  function reportInputFocus(vscode) {
    let last = null;
    const send = () => {
      const el = document.activeElement;
      const focused = !!el && el.tagName === 'INPUT';
      if (focused !== last) {
        last = focused;
        vscode.postMessage({ type: 'inputFocus', focused });
      }
    };
    document.addEventListener('focusin', send);
    document.addEventListener('focusout', () => setTimeout(send, 0));
    window.addEventListener('focus', () => {
      last = null;
      send();
    });
  }

  const TOAST_MS = 4000;

  /** Transient "Inserted: ..." note with alternatives that replace the insertion when clicked. */
  function createToast(el, onReplace, onLayout) {
    let timer = 0;
    let hovered = false;

    function hide() {
      clearTimeout(timer);
      el.hidden = true;
      el.textContent = '';
    }

    function arm() {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (!hovered) {
          hide();
        }
      }, TOAST_MS);
    }

    el.addEventListener('pointerenter', () => {
      hovered = true;
      clearTimeout(timer);
    });
    el.addEventListener('pointerleave', () => {
      hovered = false;
      arm();
    });

    function show(text, alternatives) {
      el.textContent = '';
      const label = document.createElement('span');
      label.className = 'label';
      label.textContent = 'Inserted: ';
      const value = document.createElement('code');
      value.textContent = text;
      el.append(label, value);
      for (const alt of alternatives) {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'chip';
        chip.title = 'Replace with this';
        chip.textContent = alt;
        chip.addEventListener('click', () => {
          onReplace(text, alt);
          hide();
        });
        el.appendChild(chip);
      }
      el.hidden = false;
      hovered = false;
      if (onLayout) {
        onLayout();
      }
      arm();
    }

    return { show, hide, isVisible: () => !el.hidden };
  }

  window.ScrawlInk = { createInk, historyKey, labelHistoryButtons, setupTurbo, reportInputFocus, createToast };
})();
