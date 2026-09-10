const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');

const html = readFileSync(`${__dirname}/../index.html`, 'utf8');
function section(start, end) {
  const from = html.indexOf(start), to = html.indexOf(end, from);
  assert.ok(from >= 0 && to > from, `Inline script section not found: ${start}`);
  return html.slice(from, to);
}
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const flush = () => new Promise(setImmediate);
const quietConsole = { warn() {}, error() {} };

function playerHarness() {
  let element, serial = 0;
  const revoked = [];
  class Audio extends EventTarget {
    duration = NaN;
    paused = true;
    src = '';
    constructor() { super(); element = this; }
    pause() { this.paused = true; }
    load() { this.duration = NaN; }
    removeAttribute(name) { this[name] = ''; }
  }
  const context = vm.createContext({ Audio, console: quietConsole, dlog() {},
    URL: { createObjectURL: () => `blob:${++serial}`, revokeObjectURL: url => revoked.push(url) },
    VisualAudioAnalysis: { unload() {} },
  });
  vm.runInContext(section('const Player =', 'const VISUAL_FFT_SIZE'), context);
  return { player: vm.runInContext('Player', context), element, revoked };
}

test('replacing or stopping a pending media load settles it and releases its URL', async () => {
  const { player, element, revoked } = playerHarness();
  const first = player.loadBlob({});
  const second = player.loadBlob({});
  assert.equal(await first, null);
  assert.deepEqual(revoked, ['blob:1']);
  player.stop();
  assert.equal(await second, null);
  assert.deepEqual(revoked, ['blob:1', 'blob:2']);
  const third = player.loadBlob({});
  element.duration = 123;
  element.dispatchEvent(new Event('loadedmetadata'));
  assert.equal(await third, 123);
});

test('media load ignores a zero duration until valid metadata arrives', async () => {
  const { player, element } = playerHarness();
  let settled = false;
  const pending = player.loadBlob({}).then(result => { settled = true; return result; });
  element.duration = 0;
  element.dispatchEvent(new Event('durationchange'));
  await flush();
  assert.equal(settled, false);
  element.duration = 42;
  element.dispatchEvent(new Event('loadedmetadata'));
  assert.equal(await pending, 42);
});

function playbackHarness() {
  const loads = [], seeks = [];
  const context = vm.createContext({
    tracks: [{name: 'a', blob: {}}, {name: 'b', blob: {}}],
    current: -1, playbackRequest: 0, autoSwitchFx: false,
    nowEl: {}, durEl: {}, beatT: 0, beatEnv: 0, beatConfidence: 0,
    renderPlaylist() {}, persistMeta() {}, persistPlaybackState() {}, ensurePreviewAnalysis() {},
    primeTrackReactivity() {}, ensureTrackAnalysis() {}, fmtTime: String,
    Player: { loadBlob() { const load = deferred(); loads.push(load); return load.promise; },
      play() {}, seek(time) { seeks.push(time); }, duration: 60 },
    VisualAudioAnalysis: { attach() {} },
  });
  vm.runInContext(section('async function playIndex(', 'function togglePlay()'), context);
  return { context, loads, seeks };
}

test('reordering during a load preserves metadata for the playing track', async () => {
  const { context, loads } = playbackHarness();
  const track = context.tracks[0];
  const pending = context.playIndex(0);
  context.tracks.reverse();
  context.current = 1;
  loads[0].resolve(60);
  await pending;
  assert.equal(track.dur, 60);
  assert.equal(context.tracks[0].dur, undefined);
});

test('an earlier request for the same track cannot seek a newer playback request', async () => {
  const { context, loads, seeks } = playbackHarness();
  const first = context.playIndex(0, {resumeAt: 30});
  const second = context.playIndex(0);
  loads[1].resolve(60);
  await second;
  loads[0].resolve(60);
  await first;
  assert.deepEqual(seeks, []);
});

test('removing a track before its insert finishes also removes the persisted record', async () => {
  const inserted = deferred(), deleted = [];
  const context = vm.createContext({
    tracks: [], current: 0, welcome: {classList: {add() {}}},
    renderPlaylist() {}, persistMeta() {}, console: quietConsole,
    idb: { add: () => inserted.promise, del: id => { deleted.push(id); return Promise.resolve(); } },
  });
  vm.runInContext(section('function addFiles(', 'function toggleLike('), context);
  context.addFiles([{name: 'test.mp3', type: 'audio/mpeg'}]);
  context.tracks.splice(0, 1);
  inserted.resolve(7);
  await flush();
  assert.deepEqual(deleted, [7]);
});

function photoHarness() {
  const images = [], revoked = [], deleted = [];
  const context = vm.createContext({
    console: quietConsole,
    Image: class { constructor() { images.push(this); } },
    URL: { createObjectURL: () => `blob:${images.length}`, revokeObjectURL: url => revoked.push(url) },
    idb: { clearImg: async () => {}, delImg: async id => deleted.push(id) },
    gl: new Proxy({}, {get: () => () => {}}),
  });
  vm.runInContext(section('const Photos =', '// Deferred so that'), context);
  return { photos: vm.runInContext('Photos', context), images, revoked, deleted, context };
}

test('photo URLs are revoked after both successful and failed image decoding', async () => {
  const { photos, images, revoked } = photoHarness();
  const success = photos.makeImage({});
  images[0].onload();
  assert.equal(await success, images[0]);
  const failure = photos.makeImage({});
  const rejection = assert.rejects(failure, /invalid image/);
  images[1].onerror(new Error('invalid image'));
  await rejection;
  assert.deepEqual(revoked, ['blob:1', 'blob:2']);
});

test('clearing photos prevents an in-flight image from repopulating the slideshow', async () => {
  const { photos, images } = photoHarness();
  const pending = photos.addOne({name: 'old', blob: {}});
  await photos.clear();
  images[0].onload();
  assert.equal(await pending, false);
  assert.equal(photos.list.length, 0);
});

test('clearing photos cancels a pending restore before it decodes images', async () => {
  const { photos, images, context } = photoHarness();
  const records = deferred();
  context.idb.allImg = () => records.promise;
  const restoring = photos.restore();
  await photos.clear();
  records.resolve([{id: 1, name: 'old', blob: {}}]);
  await restoring;
  assert.equal(images.length, 0);
  assert.equal(photos.list.length, 0);
});

test('replacing photos cancels pending inserts without restoring the old directory', async () => {
  const { photos, context, deleted } = photoHarness();
  const insert = deferred();
  context.idb.addImg = () => insert.promise;
  const first = photos.replaceFiles([{name: 'old.jpg'}]);
  await flush();
  const second = photos.replaceFiles([]);
  insert.resolve(9);
  assert.equal(await first, 0);
  assert.equal(await second, 0);
  assert.deepEqual(deleted, [9]);
  assert.equal(photos.list.length, 0);
});

test('a failed Trails initialization falls back and can be retried', async () => {
  const context = vm.createContext({ console: quietConsole,
    EFFECTS: [{external: 'trails'}], curEffect: 0,
    useEffect: () => { context.fallbacks++; }, fallbacks: 0,
    createTrails: async () => { throw new Error('CDN failure'); },
  });
  vm.runInContext(section('let trailsApi =', 'async function createTrails()'), context);
  await context.initTrails();
  assert.equal(context.fallbacks, 1);
  assert.equal(vm.runInContext('trailsLoading', context), false);
  const api = {render() {}};
  context.createTrails = async () => api;
  await context.initTrails();
  assert.equal(vm.runInContext('trailsApi', context), api);
});

test('blocked storage does not prevent preference reads or writes', () => {
  const context = vm.createContext({ dlog() {} });
  Object.defineProperty(context, 'localStorage', {get() { throw new Error('storage blocked'); }});
  vm.runInContext(section('const preferences =', '// ---------- WebGL Visualizer'), context);
  assert.equal(vm.runInContext('preferences.getItem("mv.fx")', context), null);
  assert.doesNotThrow(() => vm.runInContext('preferences.setItem("mv.fx", "3"); preferences.removeItem("mv.fx")', context));
});

test('failed blob reads do not allocate an audio context', async () => {
  let contexts = 0;
  const context = vm.createContext({window: { AudioContext: class { constructor() { contexts++; } } }});
  vm.runInContext(section('async function decodeAudioBuffer(', 'function estimateBeatMap('), context);
  await assert.rejects(context.decodeAudioBuffer({arrayBuffer: async () => { throw new Error('read failed'); }}), /read failed/);
  assert.equal(contexts, 0);
});

test('failed audio decoding releases the context and handles a rejected close', async () => {
  let closed = 0;
  const context = vm.createContext({window: { AudioContext: class {
    decodeAudioData(buffer, done, fail) { fail(); return Promise.reject(new Error('invalid audio')); }
    async close() { closed++; throw new Error('already closed'); }
  } }});
  vm.runInContext(section('async function decodeAudioBuffer(', 'function estimateBeatMap('), context);
  assert.equal(await context.decodeAudioBuffer({arrayBuffer: async () => new ArrayBuffer(0)}), null);
  assert.equal(closed, 1);
});

test('metadata requests cannot overwrite a newer dialog or publish after close', async () => {
  const pending = [], elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, Object.assign(new EventTarget(), {
      classList: { add() {}, remove() {}, contains() { return true; } }, innerHTML: '',
    }));
    return elements.get(id);
  };
  const document = Object.assign(new EventTarget(), {getElementById: element});
  const context = vm.createContext({ document, console: quietConsole,
    tracks: [{name: 'old', blob: {}}, {name: 'new', blob: {}}],
    parseMp3Metadata() { const request = deferred(); pending.push(request); return request.promise; },
    fmtBytes: String, renderInfoRows: JSON.stringify, escapeHtml: String,
  });
  vm.runInContext(section('const infoModalEl =', 'function lowerBound('), context);
  const first = context.showTrackInfo(0), second = context.showTrackInfo(1);
  pending[1].resolve({fileSize: 2});
  await second;
  const latest = element('infoBody').innerHTML;
  assert.match(latest, /new/);
  pending[0].reject(new Error('old read failed'));
  await first;
  assert.equal(element('infoBody').innerHTML, latest);
  const third = context.showTrackInfo(0);
  context.closeInfoModal();
  pending[2].resolve({fileSize: 3});
  await third;
  assert.equal(element('infoBody').innerHTML, '<div class="info-empty">Reading…</div>');
});

function metadataHarness() {
  const context = vm.createContext({ TextDecoder, console: quietConsole });
  vm.runInContext(section('const MP3_BITRATES_V1L3', 'function fmtBytes('), context);
  return context;
}

test('MP3 header parsing accepts an exact four-byte header and rejects other MPEG layers', () => {
  const parser = metadataHarness();
  assert.equal(parser.parseMpegFrame(new Uint8Array([0xff, 0xfb, 0x90, 0]), 0).bitrate, 128000);
  assert.equal(parser.parseMpegFrameHeaderAt(new Uint8Array([0xff, 0xfd, 0x90, 0]), 0), null);
});

test('Xing fields are unsigned and truncated payloads are rejected', () => {
  const parser = metadataHarness();
  const data = new Uint8Array(48);
  data.set(Buffer.from('Xing'), 36);
  const view = new DataView(data.buffer);
  view.setUint32(40, 2);
  view.setUint32(44, 0x80000000);
  const frame = {offset: 0, channels: 2, mpegVersionId: 3};
  assert.equal(parser.parseXingLame(data, frame).bytes, 0x80000000);
  assert.equal(parser.parseXingLame(data.subarray(0, 46), frame), null);
});

test('large ID3 tags do not hide the first audio frame from the metadata reader', async () => {
  const parser = metadataHarness();
  const tagSize = 300000, offset = tagSize + 10;
  const data = new Uint8Array(offset + 1000);
  data.set([0x49, 0x44, 0x33, 4, 0, 0,
    (tagSize >>> 21) & 0x7f, (tagSize >>> 14) & 0x7f,
    (tagSize >>> 7) & 0x7f, tagSize & 0x7f]);
  data.set([0xff, 0xfb, 0x90, 0], offset);
  const result = await parser.parseMp3Metadata(new Blob([data]));
  assert.equal(result.frame.offset, offset);
  assert.equal(result.frame.bitrate, 128000);
});

test('a failed IndexedDB open can be retried', async () => {
  const requests = [];
  const context = vm.createContext({ indexedDB: { open() { const request = {}; requests.push(request); return request; } } });
  vm.runInContext(section('const idb =', 'let current ='), context);
  const first = vm.runInContext('idb.all()', context);
  const failed = assert.rejects(first, /temporary failure/);
  requests[0].error = new Error('temporary failure');
  requests[0].onerror();
  await failed;
  const second = vm.runInContext('idb.all()', context);
  assert.equal(requests.length, 2);
  const failedAgain = assert.rejects(second, /second failure/);
  requests[1].error = new Error('second failure');
  requests[1].onerror();
  await failedAgain;
});

function playbackPersistenceHarness() {
  const storage = new Map();
  const restored = [];
  const context = vm.createContext({
    current: -1, pendingPlaybackPosition: null,
    tracks: [{id: 10}, {id: 20}], Player: {currentTime: 47.25},
    preferences: {getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key)},
    playIndex: async (index, options) => restored.push({index, ...options}),
  });
  vm.runInContext(section('function readPlaybackState()', 'function fmtTime('), context);
  return { context, storage, restored };
}

test('reload state uses a stable track id and preserves the playback position', async () => {
  const { context, restored } = playbackPersistenceHarness();
  context.current = 1;
  context.persistPlaybackState();
  context.tracks.reverse();
  context.current = -1;
  await context.restorePlaybackState(context.readPlaybackState());
  assert.deepEqual(restored, [{index: 0, resumeAt: 47.25, autoplay: false, restore: true}]);
});

test('reload restoration does not override a track the user already selected', async () => {
  const { context, restored } = playbackPersistenceHarness();
  context.current = 0;
  await context.restorePlaybackState({trackId: 20, position: 30});
  assert.deepEqual(restored, []);
});

test('missing tracks and invalid persisted values are handled without breaking playback', async () => {
  const { context, storage, restored } = playbackPersistenceHarness();
  for (const value of ['broken json', 'null', '{"trackId":"20"}', '{"trackId":-1}']) {
    storage.set('mv.playback', value);
    assert.equal(context.readPlaybackState(), null);
  }
  storage.set('mv.playback', '{"trackId":20,"position":-5}');
  assert.equal(context.readPlaybackState().position, 0);
  storage.set('mv.playback', '{"trackId":99,"position":12}');
  await context.restorePlaybackState(context.readPlaybackState());
  assert.deepEqual(restored, []);
  assert.equal(storage.has('mv.playback'), false);
});

test('restoring a track loads and seeks it without autoplay or switching effects', async () => {
  const { context, loads, seeks } = playbackHarness();
  let plays = 0;
  context.autoSwitchFx = true;
  context.Player.play = () => { plays++; };
  const restored = context.playIndex(1, {resumeAt: 30, autoplay: false, restore: true});
  loads[0].resolve(60);
  await restored;
  assert.equal(plays, 0);
  assert.deepEqual(seeks, [30]);
  assert.equal(context.current, 1);
  assert.equal(context.nowEl.textContent, 'b');
});

test('reloading again during metadata loading preserves the pending resume position', () => {
  const { context } = playbackPersistenceHarness();
  context.current = 1;
  context.Player.currentTime = 0;
  context.pendingPlaybackPosition = 120;
  context.persistPlaybackState();
  assert.equal(context.readPlaybackState().position, 120);
});
