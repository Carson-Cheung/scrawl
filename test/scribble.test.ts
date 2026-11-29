import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { InkBounds, PlacementMetrics } from '../src/placement';
import type { Stroke } from '../src/recognizers/types';
import { isScribbleGesture, planScribbleDelete } from '../src/scribble';

const metrics: PlacementMetrics = { lineHeight: 20, charWidth: 10, paddingTop: 10, textLeft: 50 };

function makeStroke(pts: readonly [number, number][]): Stroke {
  const x = pts.map((p) => p[0]);
  const y = pts.map((p) => p[1]);
  const t = pts.map((_, i) => i * 20);
  return { x, y, t };
}

function boundsOf(strokes: readonly Stroke[]): InkBounds {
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
}

function horizontalScribble(x0: number, x1: number, yMid: number, passes = 5): Stroke {
  const pts: [number, number][] = [];
  for (let i = 0; i <= passes; i++) {
    const x = i % 2 === 0 ? x0 : x1;
    const y = yMid + (i % 2 === 0 ? -3 : 3);
    pts.push([x, y]);
  }
  return makeStroke(pts);
}

test('horizontal scratch-out deletes the covered word and collapses double space', () => {
  const lines = ['int target = 0;'];
  // Covers columns 4..10 ("target"): textLeft=50, charWidth=10 -> x 90..150, line 0 y 10..30
  const s = horizontalScribble(90, 150, 20);
  const plan = planScribbleDelete([s], boundsOf([s]), metrics, lines, 4);
  assert.deepEqual(plan, {
    startLine: 0,
    startCharacter: 4,
    endLine: 0,
    endCharacter: 11,
    deletedText: 'target ',
  });
});

test('diagonal looping scratch-out deletes covered text including a single punctuation mark', () => {
  const lines = ['foo();'];
  // ';' sits at column 5 (x 100..110), line 0 y 10..30
  const diag = makeStroke([
    [100, 12],
    [114, 28],
    [98, 16],
    [114, 24],
    [99, 12],
    [113, 27],
  ]);
  const plan = planScribbleDelete([diag], boundsOf([diag]), metrics, lines, 4);
  assert.deepEqual(plan, {
    startLine: 0,
    startCharacter: 5,
    endLine: 0,
    endCharacter: 6,
    deletedText: ';',
  });
});

test('tab characters map to visual columns when planning scribble deletion', () => {
  const lines = ['\treturn total;'];
  // Tab occupies cols 0..4 (x 50..90); "total" is at cols 11..16 (x 160..210)
  const s = horizontalScribble(160, 210, 20);
  const plan = planScribbleDelete([s], boundsOf([s]), metrics, lines, 4);
  assert.deepEqual(plan, {
    startLine: 0,
    startCharacter: 8,
    endLine: 0,
    endCharacter: 13,
    deletedText: 'total',
  });
});

test('scribble across multiple lines deletes from the start on first line to end on last line', () => {
  const lines = ['let a = 1;', 'let b = 2;', 'let c = 3;'];
  // Spans lines 0 and 1 (y 14..46) across columns 4..9 (x 90..140)
  const s = makeStroke([
    [90, 14],
    [140, 22],
    [88, 28],
    [140, 36],
    [90, 40],
    [140, 46],
  ]);
  const plan = planScribbleDelete([s], boundsOf([s]), metrics, lines, 4);
  assert.deepEqual(plan, {
    startLine: 0,
    startCharacter: 4,
    endLine: 1,
    endCharacter: 9,
    deletedText: 'a = 1;\nlet b = 2',
  });
});

test('a tall single-line scribble poking slightly into neighbor lines only deletes its own line', () => {
  const lines = ['above();', 'deleteMe();', 'below();'];
  // Line 1 is y 30..50; stroke pokes up to y 26 (overlap 4 < 9) and down to y 54 (overlap 4 < 9)
  const s = makeStroke([
    [50, 26],
    [150, 48],
    [52, 32],
    [148, 54],
    [54, 34],
    [148, 46],
  ]);
  const plan = planScribbleDelete([s], boundsOf([s]), metrics, lines, 4);
  assert.ok(plan);
  assert.equal(plan.startLine, 1);
  assert.equal(plan.endLine, 1);
});

test('two overlapping scratch strokes trigger delete while normal two-stroke letters do not', () => {
  const lines = ['int x = 1;'];
  const pass1 = makeStroke([
    [90, 16],
    [120, 24],
    [90, 22],
    [120, 18],
  ]);
  const pass2 = makeStroke([
    [92, 24],
    [118, 16],
    [92, 18],
    [118, 22],
  ]);
  assert.ok(isScribbleGesture([pass1, pass2], boundsOf([pass1, pass2]), metrics));

  // Two-stroke 't' or 'x' or '=' over the same area must not trigger delete.
  const crossT = [
    makeStroke([
      [105, 12],
      [105, 28],
    ]),
    makeStroke([
      [96, 18],
      [114, 18],
    ]),
  ];
  assert.equal(isScribbleGesture(crossT, boundsOf(crossT), metrics), false);

  const crossX = [
    makeStroke([
      [96, 14],
      [112, 26],
    ]),
    makeStroke([
      [112, 14],
      [96, 26],
    ]),
  ];
  assert.equal(isScribbleGesture(crossX, boundsOf(crossX), metrics), false);
  assert.equal(planScribbleDelete(crossX, boundsOf(crossX), metrics, lines, 4), undefined);
});

test('letters, cursive words, small jitter, and scribbles over blank space do not trigger delete', () => {
  // 'z'
  const letterZ = makeStroke([
    [60, 14],
    [90, 14],
    [60, 28],
    [90, 28],
  ]);
  assert.equal(isScribbleGesture([letterZ], boundsOf([letterZ]), metrics), false);

  // 'S'
  const letterS = makeStroke([
    [90, 14],
    [65, 16],
    [62, 20],
    [90, 24],
    [88, 28],
    [62, 28],
  ]);
  assert.equal(isScribbleGesture([letterS], boundsOf([letterS]), metrics), false);

  // '8'
  const digit8 = makeStroke([
    [75, 12],
    [62, 16],
    [88, 24],
    [75, 28],
    [62, 24],
    [88, 16],
    [75, 12],
  ]);
  assert.equal(isScribbleGesture([digit8], boundsOf([digit8]), metrics), false);

  // Cursive left-to-right "www" / "minimum": many y reversals, steady +x progression
  const cursive: [number, number][] = [];
  for (let i = 0; i <= 14; i++) {
    cursive.push([50 + i * 8, i % 2 === 0 ? 18 : 26]);
  }
  const cursiveStroke = makeStroke(cursive);
  assert.equal(isScribbleGesture([cursiveStroke], boundsOf([cursiveStroke]), metrics), false);

  // Tiny jitter below 12% / 4px hysteresis
  const jitter = makeStroke([
    [100, 20],
    [102, 20],
    [100, 21],
    [102, 21],
    [100, 20],
  ]);
  assert.equal(isScribbleGesture([jitter], boundsOf([jitter]), metrics), false);

  // Scribble over empty space or beyond the end of the line
  const overSpace = horizontalScribble(220, 280, 20);
  assert.equal(planScribbleDelete([overSpace], boundsOf([overSpace]), metrics, ['int x = 1;'], 4), undefined);
  const onBlankLine = horizontalScribble(55, 115, 40);
  assert.equal(planScribbleDelete([onBlankLine], boundsOf([onBlankLine]), metrics, ['int x = 1;', '    '], 4), undefined);
});

function verticalZigZag(x0: number, x1: number, yTop: number, yBot: number, legs = 6): Stroke {
  const pts: [number, number][] = [];
  for (let i = 0; i <= legs; i++) {
    const x = x0 + ((x1 - x0) * i) / legs;
    const y = i % 2 === 0 ? yBot : yTop;
    pts.push([x, y]);
  }
  return makeStroke(pts);
}

test('Apple-style vertical zig-zag over text deletes covered characters including narrow 1-char spans', () => {
  const lines = ['int target = 0;'];
  // Word "target" at cols 4..10 (x 90..150), line 0 y 10..30
  const wordZigZag = verticalZigZag(90, 150, 11, 29, 6);
  const wordPlan = planScribbleDelete([wordZigZag], boundsOf([wordZigZag]), metrics, lines, 4);
  assert.deepEqual(wordPlan, {
    startLine: 0,
    startCharacter: 4,
    endLine: 0,
    endCharacter: 11,
    deletedText: 'target ',
  });

  // Tight vertical zig-zag over a single character 'x' (width 6 < 10, cols 4..5 x 90..100)
  const narrowLines = ['int x = 0;'];
  const tightZigZag = verticalZigZag(92, 98, 12, 28, 6);
  const narrowPlan = planScribbleDelete([tightZigZag], boundsOf([tightZigZag]), metrics, narrowLines, 4);
  assert.deepEqual(narrowPlan, {
    startLine: 0,
    startCharacter: 4,
    endLine: 0,
    endCharacter: 6,
    deletedText: 'x ',
  });
});

test('3-pass wide horizontal scratch-out over a word deletes the word', () => {
  const lines = ['int target = 0;'];
  const threePass = horizontalScribble(90, 150, 20, 3);
  const plan = planScribbleDelete([threePass], boundsOf([threePass]), metrics, lines, 4);
  assert.deepEqual(plan, {
    startLine: 0,
    startCharacter: 4,
    endLine: 0,
    endCharacter: 11,
    deletedText: 'target ',
  });
});

test('3-stroke overlapping scratch-out deletes covered text', () => {
  const lines = ['int target = 0;'];
  const s1 = makeStroke([
    [90, 15],
    [150, 21],
    [90, 24],
  ]);
  const s2 = makeStroke([
    [92, 24],
    [148, 16],
    [92, 18],
  ]);
  const s3 = makeStroke([
    [91, 19],
    [149, 25],
    [91, 21],
  ]);
  const strokes = [s1, s2, s3];
  assert.ok(isScribbleGesture(strokes, boundsOf(strokes), metrics));
  const plan = planScribbleDelete(strokes, boundsOf(strokes), metrics, lines, 4);
  assert.deepEqual(plan, {
    startLine: 0,
    startCharacter: 4,
    endLine: 0,
    endCharacter: 11,
    deletedText: 'target ',
  });
});

test('letters w, m, cursive minimum, narrow single-char glyphs, 2-stroke operators, and blank vertical zig-zag do not trigger delete', () => {
  // 'w' (3 vertical reversals)
  const letterW = makeStroke([
    [60, 12],
    [65, 28],
    [70, 16],
    [75, 28],
    [80, 12],
  ]);
  assert.equal(isScribbleGesture([letterW], boundsOf([letterW]), metrics), false);

  // 'm' (4 vertical reversals: down, up, down, up, down)
  const letterM = makeStroke([
    [60, 14],
    [60, 28],
    [66, 16],
    [72, 28],
    [78, 16],
    [84, 28],
  ]);
  assert.equal(isScribbleGesture([letterM], boundsOf([letterM]), metrics), false);

  // Wide cursive "minimum" (step width > max(charWidth * 1.5, 18))
  const wideMinimum = verticalZigZag(50, 290, 14, 26, 10);
  assert.equal(isScribbleGesture([wideMinimum], boundsOf([wideMinimum]), metrics), false);

  // Narrow single-char z, Z, S, 8, i, l, |
  const narrowZ = makeStroke([
    [60, 14],
    [72, 14],
    [60, 28],
    [72, 28],
  ]);
  assert.equal(isScribbleGesture([narrowZ], boundsOf([narrowZ]), metrics), false);

  const narrowUpperZ = makeStroke([
    [60, 11],
    [74, 11],
    [60, 29],
    [74, 29],
  ]);
  assert.equal(isScribbleGesture([narrowUpperZ], boundsOf([narrowUpperZ]), metrics), false);

  const narrowS = makeStroke([
    [72, 13],
    [61, 16],
    [60, 20],
    [72, 24],
    [71, 28],
    [60, 28],
  ]);
  assert.equal(isScribbleGesture([narrowS], boundsOf([narrowS]), metrics), false);

  const narrow8 = makeStroke([
    [66, 12],
    [60, 16],
    [72, 24],
    [66, 28],
    [60, 24],
    [72, 16],
    [66, 12],
  ]);
  assert.equal(isScribbleGesture([narrow8], boundsOf([narrow8]), metrics), false);

  const narrowPipe = makeStroke([
    [65, 10],
    [66, 18],
    [65, 24],
    [66, 30],
  ]);
  assert.equal(isScribbleGesture([narrowPipe], boundsOf([narrowPipe]), metrics), false);

  const letterI = [
    makeStroke([
      [65, 16],
      [65, 28],
    ]),
    makeStroke([
      [65, 11],
      [66, 12],
    ]),
  ];
  assert.equal(isScribbleGesture(letterI, boundsOf(letterI), metrics), false);

  // 2-stroke '=' and 3-stroke '==='
  const equals2 = [
    makeStroke([
      [92, 17],
      [112, 17],
    ]),
    makeStroke([
      [92, 23],
      [112, 23],
    ]),
  ];
  assert.equal(isScribbleGesture(equals2, boundsOf(equals2), metrics), false);

  const strictEquals3 = [
    makeStroke([
      [92, 14],
      [112, 14],
    ]),
    makeStroke([
      [92, 20],
      [112, 20],
    ]),
    makeStroke([
      [92, 26],
      [112, 26],
    ]),
  ];
  assert.equal(isScribbleGesture(strictEquals3, boundsOf(strictEquals3), metrics), false);

  // Vertical zig-zag over blank/whitespace space does not delete
  const blankZigZag = verticalZigZag(200, 240, 12, 28, 6);
  assert.equal(planScribbleDelete([blankZigZag], boundsOf([blankZigZag]), metrics, ['int x = 1;'], 4), undefined);
  const whitespaceZigZag = verticalZigZag(55, 85, 32, 48, 6);
  assert.equal(
    planScribbleDelete([whitespaceZigZag], boundsOf([whitespaceZigZag]), metrics, ['int x = 1;', '        '], 4),
    undefined,
  );
});
