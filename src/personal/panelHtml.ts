/** Markup of the training panel; media/train.js drives it. */
export function panelBody(stylesheet: string): string {
  return `
<link rel="stylesheet" href="${stylesheet}">
<div id="tabs" role="tablist">
  <button type="button" role="tab" data-view="chars" aria-selected="true">Characters</button>
  <button type="button" role="tab" data-view="practice" aria-selected="false">Practice</button>
  <button type="button" role="tab" data-view="accuracy" aria-selected="false">Accuracy</button>
  <span id="training" role="status"></span>
</div>
<div id="suggest" hidden>
  <p id="suggest-text"></p>
  <button id="useEngine" type="button" class="primary">Use Personal Engine</button>
</div>
<main>
  <section id="view-chars" class="view">
    <div id="prompt">
      <div id="prompt-line">Write: <span id="glyph" class="glyph"></span> <span id="count"></span></div>
      <div id="prompt-name"></div>
    </div>
    <div id="paused" hidden>
      <p id="paused-text"></p>
      <button id="resume" type="button" class="primary">Resume</button>
    </div>
    <div id="done" hidden>
      <p>Every character has reached the target. Try the Practice tab, or raise <code>scrawl.personal.samplesPerChar</code> to keep going.</p>
    </div>
    <div id="box" class="writing"><canvas id="guides" aria-hidden="true"></canvas><canvas id="ink"></canvas></div>
    <div class="row">
      <button id="next" type="button" class="primary" title="Save this sample now (Enter)">Next</button>
      <button id="clear" type="button" title="Start this character again (Esc)">Clear</button>
      <button id="redo" type="button" title="Delete the last saved sample and write it again">Redo last</button>
      <button id="skip" type="button" title="Leave this character for later">Skip</button>
      <button id="pause" type="button" title="Save and train now">Pause/Save</button>
    </div>
    <p class="hint">Write the character the way you write it in code, sitting on the solid baseline; small letters reach the dashed line. A sample is saved shortly after you stop writing. Progress is kept, so you can stop at any time.</p>
  </section>
  <section id="view-practice" class="view" hidden>
    <div id="snippet-line">Write: <span id="snippet" class="glyph-small"></span></div>
    <div id="snippet-source" class="hint"></div>
    <div id="pbox" class="writing"><canvas id="pguides" aria-hidden="true"></canvas><canvas id="pink"></canvas></div>
    <div class="row practice-controls">
      <button id="psave" type="button" class="primary" title="Save the drawing with the text in the box (Enter)">Save</button>
      <button id="pclear" type="button">Clear</button>
      <button id="pnext" type="button">Next snippet</button>
      <input id="ptext" type="text" spellcheck="false" autocomplete="off" aria-label="What the drawing says">
    </div>
    <div id="pcands" class="row" aria-label="Recognized"></div>
    <p class="hint">Write the snippet in one go, sitting on the solid baseline with small letters reaching the dashed line. The box shows what the engine read; if it is wrong, type the correct text and press Save. Saved lines teach the engine your letter and word spacing.</p>
  </section>
  <section id="view-accuracy" class="view" hidden>
    <div class="row">
      <button id="trainNow" type="button">Train now</button>
      <button id="weak" type="button" class="primary">Train weak characters</button>
      <span id="overall"></span>
    </div>
    <p class="hint">Accuracy on samples held out of training. Characters need at least 5 samples, from any source, to be checked. Characters learned only from use are marked. Train weak characters asks for more samples of the worst ones, including those learned only from use.</p>
    <table id="acc">
      <thead><tr><th>Char</th><th>Name</th><th>Samples (by source)</th><th>Held-out</th></tr></thead>
      <tbody></tbody>
    </table>
  </section>
</main>
<div id="footer"><span id="progress"></span> <span id="status" role="status"></span></div>`;
}
