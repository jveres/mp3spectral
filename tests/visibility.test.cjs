const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');

// Exercise the actual inline player code without adding a build dependency.
const html = readFileSync(`${__dirname}/../index.html`, 'utf8');
const section = (start, end) => {
  const from = html.indexOf(start);
  const to = html.indexOf(end, from);
  assert.ok(from >= 0 && to > from, `Inline script section not found: ${start}`);
  return html.slice(from, to);
};
const visibility = section('function whenTabVisible(', '// Keyboard');
const render = section('// ---------- Render Loop ----------', '</script>');
const audio = section('const VISUAL_FFT_SIZE', 'let freqData');

function setup(hidden = false) {
  const document = new EventTarget();
  document.hidden = hidden;
  let clock = 0, nextId = 0;
  const frames = new Map(), timers = new Map(), contexts = [];
  const calls = { draw: 0, fft: 0, trails: 0, resize: 0, ui: 0, capture: 0, uploads: 0 };
  const analyser = {
    frequencyBinCount: 512, fftSize: 1024, smoothingTimeConstant: 0.55,
    getByteFrequencyData(data) { calls.fft++; data.fill(32); },
    getByteTimeDomainData(data) { data.fill(128); },
    disconnect() {},
  };
  class AudioContext {
    state = 'running';
    constructor() { contexts.push(this); }
    createAnalyser() { return analyser; }
    createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
    async suspend() { this.state = 'suspended'; }
    async resume() { this.state = 'running'; }
  }
  const element = new EventTarget();
  element.paused = false;
  element.captureStream = () => {
    calls.capture++;
    return { getAudioTracks: () => [{}], getTracks: () => [] };
  };
  const context = vm.createContext({
    document, AbortController, window: Object.assign(new EventTarget(), { AudioContext }),
    performance: { now: () => clock }, console, DEBUG: false, dlog() {},
    requestAnimationFrame(fn) { frames.set(++nextId, fn); return nextId; },
    cancelAnimationFrame(id) { frames.delete(id); },
    setTimeout(fn) { timers.set(++nextId, fn); return nextId; },
    clearTimeout(id) { timers.delete(id); },
    Player: { element, currentTime: 12, duration: 120, hasBuffer: true },
    tracks: [], current: -1, curEffect: 0,
    EFFECTS: [{ name: 'Kali' }], programs: [{}],
    freqData: null, timeData: null, specBytes: new Uint8Array(256), specTex: {},
    gl: new Proxy({}, { get: (_, key) => {
      if (key === 'drawArrays') return () => calls.draw++;
      if (key === 'texSubImage2D') return () => calls.uploads++;
      return () => {};
    } }),
    canvas: { width: 800, height: 600 },
    resize() { calls.resize++; },
    seeking: false, seekEl: {},
    curEl: { set textContent(value) { calls.ui++; } }, fmtTime: String,
    visualAnalysisForTrack: () => null, beatMapPhaseAt: () => null, persistPlaybackState() {},
    trailsApi: { render() { calls.trails++; } },
  });
  const run = code => vm.runInContext(code, context);
  run(audio);
  Object.defineProperty(context.Player, 'analyser', { get: () => run('VisualAudioAnalysis.analyser') });
  run(visibility + render);
  return {
    calls, contexts, frames, timers, element, context, run,
    visible(value) {
      document.hidden = !value;
      document.dispatchEvent(new Event('visibilitychange'));
    },
    tick(time) {
      clock = time;
      const pending = [...frames.values()];
      frames.clear();
      pending.forEach(fn => fn(time));
    },
  };
}

test('hidden tabs stop rendering and analysis while native playback remains active', () => {
  const h = setup();
  h.run('VisualAudioAnalysis.attach(Player.element)');
  h.tick(17);
  assert.equal(h.calls.draw, 1);
  assert.equal(h.calls.fft, 1);
  const queued = [...h.frames.values()][0];
  h.visible(false);
  assert.equal(h.contexts[0].state, 'suspended');
  assert.equal(h.frames.size, 0);
  const before = { ...h.calls };
  queued(1000); // Even an already-dispatched callback must do no work.
  h.element.dispatchEvent(new Event('playing'));
  assert.deepEqual(h.calls, before);
  assert.equal(h.contexts[0].state, 'suspended');
  assert.equal(h.element.paused, false);
  h.context.Player.currentTime = 45;
  h.visible(true);
  h.visible(true);
  h.context.window.dispatchEvent(new Event('focus'));
  assert.equal(h.frames.size, 1);
  assert.equal(h.contexts[0].state, 'running');
  h.tick(2000);
  assert.equal(h.calls.draw, 2);
  assert.equal(h.context.seekEl.value, 375);
});

test('hidden startup and track changes do not capture audio or schedule frames', () => {
  const h = setup(true);
  h.run('VisualAudioAnalysis.attach(Player.element, true)');
  h.element.dispatchEvent(new Event('canplay'));
  assert.equal(h.frames.size, 0);
  assert.equal(h.calls.capture, 0);
  assert.equal(h.contexts.length, 0);
  h.visible(true);
  assert.equal(h.calls.capture, 1);
  assert.equal(h.frames.size, 1);
});

test('pending capture retries are cancelled while hidden and restart on return', () => {
  const h = setup();
  let ready = false;
  h.element.captureStream = () => ({ getAudioTracks: () => ready ? [{}] : [], getTracks: () => [] });
  h.run('VisualAudioAnalysis.attach(Player.element)');
  assert.equal(h.timers.size, 1);
  h.visible(false);
  assert.equal(h.timers.size, 0);
  ready = true;
  h.visible(true);
  assert.equal(h.run('VisualAudioAnalysis.mode'), 'capture-live');
});

test('audio state changes reconcile a suspend that completes after returning', () => {
  const h = setup();
  h.run('VisualAudioAnalysis.attach(Player.element)');
  h.visible(false);
  h.visible(true);
  h.contexts[0].state = 'suspended';
  h.contexts[0].onstatechange();
  assert.equal(h.contexts[0].state, 'running');
  h.visible(false);
  h.contexts[0].state = 'running';
  h.contexts[0].onstatechange();
  assert.equal(h.contexts[0].state, 'suspended');
});

for (const refreshRate of [60, 120, 144, 240]) {
  test(`${refreshRate} Hz displays render at 60 fps and update progress four times per second`, () => {
    const h = setup();
    for (let i = 0; i < refreshRate; i++) h.tick(i * 1000 / refreshRate);
    assert.equal(h.calls.draw, 60);
    assert.equal(h.calls.ui, 4);
  });
}

test('paused playback halves the frame rate, except for the photo pan', () => {
  for (const [name, frames] of [['Kali', 30], ['Photos', 60]]) {
    const h = setup();
    h.context.Player.paused = true;
    h.context.EFFECTS[0] = { name };
    h.context.Photos = { tick() {}, current: null };
    let ticks = 0;
    h.context.resize = () => { ticks++; };
    for (let i = 0; i < 60; i++) h.tick(i * 1000 / 60);
    assert.equal(ticks, frames);
  }
});

test('analysis never uses the Firefox capture method that silences playback', () => {
  const h = setup();
  let captured = 0;
  h.element.captureStream = undefined;
  h.element.mozCaptureStream = () => { captured++; };
  h.run('VisualAudioAnalysis.attach(Player.element)');
  assert.equal(captured, 0);
  assert.equal(h.run('VisualAudioAnalysis.mode'), 'offline');
});

test('Trails uses the same visibility lifecycle without duplicate render loops', () => {
  const h = setup();
  h.context.EFFECTS[0] = { external: 'trails' };
  h.tick(17);
  assert.equal(h.calls.trails, 1);
  assert.equal(h.calls.draw, 0);
  h.visible(false);
  h.tick(1000);
  assert.equal(h.calls.trails, 1);
  h.visible(true);
  h.tick(2000);
  assert.equal(h.calls.trails, 2);
  assert.equal(h.frames.size, 1);
});

test('offline decoding and analysis wait for visibility, including a hide during decoding', async () => {
  const h = setup(true);
  let decodes = 0, analyses = 0, finishDecode;
  h.context.decodeAudioBuffer = () => {
    decodes++;
    return new Promise(resolve => { finishDecode = resolve; });
  };
  h.context.makeTrackAnalysis = () => { analyses++; return { frameCount: 1 }; };
  h.run(section('let activeAnalysis =', 'function visualAnalysisForTrack('));
  const pending = h.run('ensureTrackAnalysis({}, {})');
  await new Promise(setImmediate);
  assert.equal(decodes, 0);
  h.visible(true);
  await new Promise(setImmediate);
  assert.equal(decodes, 1);
  h.visible(false);
  finishDecode({});
  await new Promise(setImmediate);
  assert.equal(analyses, 0);
  h.visible(true);
  await pending;
  assert.equal(analyses, 1);
});

test('only spectrum consumers synthesize and upload offline spectrum data', () => {
  const h = setup();
  const outputs = [];
  h.context.visualAnalysisForTrack = () => ({ sample(time, out) {
    outputs.push(out);
    return { bass: 0, mid: 0, hi: 0, level: 0, spectralFlux: 0, waveRms: 0,
      melodicPeak: 0, melodicEnergy: 0, melodicContrast: 0 };
  } });
  h.tick(0); // Kali needs only band envelopes.
  assert.equal(outputs[0], null);
  assert.equal(h.calls.uploads, 0);
  h.context.programs[0].uSpec = {};
  h.tick(17); // Spectrum shader needs both data and a texture upload.
  assert.equal(outputs[1], h.context.specBytes);
  assert.equal(h.calls.uploads, 1);
  h.context.programs[0] = null;
  h.context.EFFECTS[0] = { external: 'trails' };
  h.tick(34); // Trails needs CPU bins, but no spectrum texture.
  assert.equal(outputs[2], h.context.specBytes);
  assert.equal(h.calls.uploads, 1);
});

test('live analysis uploads spectrum only when the shader uses it', () => {
  const h = setup();
  h.run('VisualAudioAnalysis.attach(Player.element)');
  h.tick(0);
  assert.equal(h.calls.fft, 1);
  assert.equal(h.calls.uploads, 0);
  h.context.programs[0].uSpec = {};
  h.tick(17);
  assert.equal(h.calls.fft, 2);
  assert.equal(h.calls.uploads, 1);
});

test('procedural visuals respect the pixel budget while Photos keeps Retina resolution', () => {
  const h = setup();
  Object.assign(h.context.window, { innerWidth: 1920, innerHeight: 1080, devicePixelRatio: 2 });
  h.context.MAX_EFFECT_PIXELS = 2560 * 1440;
  h.run(section('function resize()', "window.addEventListener('resize', resize)"));
  h.run('resize()');
  assert.equal(h.context.canvas.width, 2560);
  assert.equal(h.context.canvas.height, 1440);
  h.context.EFFECTS[0].name = 'Photos';
  h.run('resize()');
  assert.equal(h.context.canvas.width, 3840);
  assert.equal(h.context.canvas.height, 2160);
  h.visible(false);
  h.context.window.innerWidth = 1000;
  h.run('resize()');
  assert.equal(h.context.canvas.width, 3840);
});

test('stopping analysis releases captured tracks and cannot restart on focus', () => {
  const h = setup();
  let stopped = 0;
  h.element.captureStream = () => ({
    getAudioTracks: () => [{}], getTracks: () => [{stop() { stopped++; }}],
  });
  h.run('VisualAudioAnalysis.attach(Player.element); VisualAudioAnalysis.unload()');
  h.context.window.dispatchEvent(new Event('focus'));
  h.element.dispatchEvent(new Event('playing'));
  assert.equal(stopped, 1);
  assert.equal(h.contexts[0].state, 'suspended');
  assert.equal(h.run('VisualAudioAnalysis.analyser'), null);
  assert.equal(h.timers.size, 0);
});

test('pausing playback suspends analysis until play resumes', () => {
  const h = setup();
  h.run('VisualAudioAnalysis.attach(Player.element)');
  h.element.paused = true;
  h.element.dispatchEvent(new Event('pause'));
  h.context.window.dispatchEvent(new Event('focus'));
  assert.equal(h.contexts[0].state, 'suspended');
  h.tick(17);
  assert.equal(h.calls.fft, 0);
  h.element.paused = false;
  h.element.dispatchEvent(new Event('playing'));
  h.tick(34);
  assert.equal(h.contexts[0].state, 'running');
  assert.equal(h.calls.fft, 1);
});

test('capture failures fall back without throwing and empty streams have bounded retries', () => {
  const h = setup();
  h.element.captureStream = () => { throw new Error('capture unavailable'); };
  assert.doesNotThrow(() => h.run('VisualAudioAnalysis.attach(Player.element)'));
  assert.equal(h.run('VisualAudioAnalysis.mode'), 'offline');
  h.element.captureStream = () => ({getAudioTracks: () => [], getTracks: () => []});
  h.run('VisualAudioAnalysis.attach(Player.element, true)');
  for (let i = 0; i < 10; i++) {
    const callbacks = [...h.timers.values()];
    h.timers.clear();
    callbacks.forEach(fn => fn());
  }
  assert.equal(h.timers.size, 0);
  assert.equal(h.run('VisualAudioAnalysis.mode'), 'offline');
});

test('switching tracks while hidden only decodes the final selected track', async () => {
  const h = setup(true);
  const decoded = [];
  h.context.decodeAudioBuffer = async blob => { decoded.push(blob); return {}; };
  h.context.makeTrackAnalysis = () => ({frameCount: 1});
  h.run(section('let activeAnalysis =', 'function visualAnalysisForTrack('));
  const first = h.run('ensureTrackAnalysis({name: "first"}, "first")');
  const second = h.run('ensureTrackAnalysis({name: "second"}, "second")');
  h.visible(true);
  assert.equal(await first, null);
  await second;
  assert.deepEqual(decoded, ['second']);
});

test('cancelled offline work cannot publish an analysis after decoding finishes', async () => {
  const h = setup();
  let finishDecode, analysed = 0;
  h.context.track = {name: 'cancelled'};
  h.context.decodeAudioBuffer = () => new Promise(resolve => { finishDecode = resolve; });
  h.context.makeTrackAnalysis = () => { analysed++; return {frameCount: 1}; };
  h.run(section('let activeAnalysis =', 'function visualAnalysisForTrack('));
  const pending = h.run('ensureTrackAnalysis(track, {})');
  await new Promise(setImmediate);
  h.run('cancelTrackAnalysis()');
  finishDecode({});
  assert.equal(await pending, null);
  assert.equal(analysed, 0);
  assert.equal(h.context.track.analysis, undefined);
});

test('rapid track switches never decode full audio buffers concurrently', async () => {
  const h = setup();
  const decoded = [];
  let finishFirst;
  h.context.decodeAudioBuffer = blob => {
    decoded.push(blob);
    return blob === 'first' ? new Promise(resolve => { finishFirst = resolve; }) : Promise.resolve({});
  };
  h.context.makeTrackAnalysis = () => ({frameCount: 1});
  h.run(section('let activeAnalysis =', 'function visualAnalysisForTrack('));
  const first = h.run('ensureTrackAnalysis({name:"first"}, "first")');
  await new Promise(setImmediate);
  const second = h.run('ensureTrackAnalysis({name:"second"}, "second")');
  const third = h.run('ensureTrackAnalysis({name:"third"}, "third")');
  await new Promise(setImmediate);
  assert.deepEqual(decoded, ['first']);
  finishFirst({});
  await Promise.all([first, second, third]);
  assert.deepEqual(decoded, ['first', 'third']);
});

test('hidden tabs stop capture tracks and returning creates only one fresh capture', () => {
  const h = setup();
  const captured = [];
  h.element.captureStream = () => {
    const track = { stopped: false, stop() { this.stopped = true; } };
    captured.push(track);
    return {getTracks: () => [track], getAudioTracks: () => track.stopped ? [] : [track]};
  };
  h.run('VisualAudioAnalysis.attach(Player.element)');
  for (let i = 0; i < 5; i++) {
    h.visible(false);
    assert.equal(captured.filter(track => !track.stopped).length, 0);
    assert.equal(h.run('VisualAudioAnalysis.analyser'), null);
    assert.equal(h.contexts[0].state, 'suspended');
    h.visible(true);
    h.context.window.dispatchEvent(new Event('focus'));
    assert.equal(captured.filter(track => !track.stopped).length, 1);
    assert.equal(h.contexts[0].state, 'running');
  }
  assert.equal(captured.length, 6);
  assert.equal(h.contexts.length, 1);
  h.tick(17);
  assert.equal(h.calls.fft, 1);
});
