# WebGL MP3 Visualizer

A single-file, near-zero-build, fully-local browser app: drop MP3 files onto
the page, get a playlist plus six audio-reactive WebGL effects. Playback uses
a native HTML audio element, while separate client-side analysis drives the
visuals. Optionally point it at a folder of images and the **Photos** effect
runs them as a beat-aware slideshow. Audio analysis and image rendering all
happen client-side; nothing is uploaded.

Just open `index.html`. The page loads [Three.js](https://threejs.org/) from
a CDN for the Trails Stream effect; no build step otherwise.

The app branding (page title, header label, favicon) lives inline near the
top of `index.html` — change it there to make it your own.

## Deployment

The app is a single static `index.html` with no build step, so any static
host works (GitHub Pages, Netlify, Vercel, an S3 bucket, …). A `wrangler.toml`
is included for [Cloudflare Pages](https://pages.cloudflare.com/):

```sh
npx wrangler login                                   # one-time auth
npx wrangler pages deploy . --project-name=<project> # first deploy
pnpm deploy:prod                                     # run the tests, then deploy
```

The script deploys to the `mp3spectral` project; change the name in
`package.json` for your own. It is not called `deploy` because `pnpm deploy` is
a built-in command.

Attach a custom domain in the Cloudflare dashboard (Workers & Pages → your
project → Custom domains).

## Development

```sh
pnpm test                # unit tests (Node 22+, no dependencies)
pnpm version minor       # release: major | minor | patch
```

Versions follow [semantic versioning](https://semver.org/). `package.json`
holds the version; `pnpm version` runs the tests, bumps it, copies it into the
about panel in `index.html`, commits, and tags the commit `vX.Y.Z`. A test
fails if the two files disagree.

## Audio

Drag MP3 files anywhere on the page (or click "Choose MP3 files" on the welcome
card / the "Drop .mp3 files anywhere" hint in the header).

Playback is handled by a native `HTMLAudioElement`. The audible path never
routes through Web Audio, so browser-level `AudioContext` output failures
cannot silence playback. When the browser supports `captureStream()`, a
separate analyser reads a captured stream from the native element for live
visuals without connecting that graph to speakers. If live capture is not
available (Safari, and Firefox versions with only `mozCaptureStream()`, which
mutes the element), visuals start from a quiet preview signal immediately, then
switch to decoded time-domain analysis when it is ready.

### Controls

| Action            | Mouse / Click            | Keyboard          |
|-------------------|--------------------------|-------------------|
| Play / pause      | Play button              | `Space`           |
| Seek ±5s          | Scrub bar                | `Left` / `Right`  |
| Prev / next track | Prev / Next buttons      | `Shift+Left/Right`|
| Switch effect     | Effect button (header)   | `E` / `Shift+E`   |
| Fullscreen        | Fullscreen button        | `F`               |

### Toggles (header pills, persist in `localStorage`)

- **Shuffle** — random next track on Next / Prev / song end.
- **Loop** — wrap around at the end of the playlist.
- **Auto FX** — pick a random different effect when each new track starts
  (Photos only once a folder is loaded).

### Per-track

- **♡ / ♥** — like a track (persisted).
- **ⓘ** — open an info modal with the file's stored MP3 metadata: MPEG
  frame header (version, layer, bitrate, sample rate, channels, encoder
  string, frame count, CBR vs. VBR), ID3v2 frames (title / artist / album /
  year / track / genre / BPM / comment …) with embedded APIC cover art if
  present, and the trailing ID3v1 tag. Parsed in-browser from the stored
  Blob — no extra dependencies.
- **✕** — remove from playlist.
- Click anywhere on the row to play.
- **⠿ grip** — drag the handle to reorder tracks.

### Playlist order

- **Sort A–Z** button in the playlist header sorts by name (case-insensitive,
  natural numeric ordering).
- Drag the **⠿** grip on any row to reorder manually (rows are only draggable
  while the grip is held, so a click-to-play is never hijacked into a drag).
- The order — whether changed by sort, drag, add, or remove — is persisted to
  `localStorage` and restored on reload.

## Effects

Cycle with the labelled effect button or `E` (`Shift+E` reverses). The active
effect index is persisted in `localStorage`.

| Name          | Description                                                  |
|---------------|--------------------------------------------------------------|
| Nebula        | FBM nebula clouds with a radial spectrum ring                |
| Star Nest     | Port of Pablo Román Andrioli's classic Shadertoy fractal     |
| Synthwave     | Retro grid + sun + green/yellow/red VU bars; palette cycles  |
| Kali          | Kali-set IFS fractal with orbit-trap glow                    |
| Trails Stream | Three.js scene: light streams down a tunnel under a Milky Way background |
| Photos        | Slideshow of user-loaded images with animated transitions    |

All shader effects react to bass / mids / highs and a beat detector (transient
detection on the bass band with a velocity-based pulse clock that surges on
each kick). A comb-filter tempo tracker runs over a rolling spectral-flux
buffer to lock onto the dominant beat period and predict beats between hits;
the Trails Stream effect also reacts to a sustained-melody envelope so violin
and other transient-poor content keeps the streams flowing.

### Photos effect

- **Photos…** button in the header opens a directory picker
  (`webkitdirectory`). All `jpg / png / webp / gif / bmp / avif` files in the
  chosen folder are persisted to IndexedDB. Only the visible photo and the
  next one are decoded, scaled to the screen, and held as WebGL textures.
- Picking a new directory replaces the previous set. Shift-click the button to
  clear all loaded photos.
- Each slide is shown for ~8s with a smooth **Ken Burns auto-pan**: the cover
  window drifts (eased) along a randomized direction, revealing portions that
  were initially cropped off. Movement is bounded by the cover budget so the
  edges of the image never appear — wide images pan horizontally, tall ones
  vertically, and screen-aspect images barely move. Each slide gets a fresh
  pan direction.
- Slide change is a 1.6s transition picking one of six styles at random:
  crossfade, diagonal wipe, chunky pixel dissolve, radial sweep, dual zoom,
  ripple distortion. Beats add a subtle brightness flash.
- Header HUD shows the current image's relative path while Photos is active;
  the previously-loaded directory name is shown on the button label.

## Welcome dialog

On first visit a welcome dialog gives a brief overview. **Don't show this
again** stores an opt-out in `localStorage`; **Skip for now** dismisses it for
the session only. The **ⓘ** button next to the brand reopens it any time as an
about panel (the opt-out checkbox is hidden in that mode). Both show the app
version. To avoid a flash before the IndexedDB playlist restore resolves, the dialog is
suppressed synchronously when a saved playlist exists.

## Idle UI

The cursor and UI panels fade out after ~2.5s of no input (mouse, keys, wheel,
touch). Any movement or keypress brings them back. The fade-out is suspended
while dragging a playlist row so the HUD stays visible mid-reorder.

## Resource use

- Rendering and analysis stop while the tab is hidden, and run at 30 fps while
  playback is paused (Photos stays at 60 fps).
- Shaders compile, and the Trails Stream scene is built, the first time an
  effect is shown. Leaving Trails Stream or Photos frees its large GPU buffers.
- Decoded analysis runs at 22 kHz. Files over 24 MB skip it when live capture
  is available, since it only refines beat timing there.

## Persistence

- **Playlist audio** — the `mvDB.tracks` IndexedDB store holds write-once
  `{name, blob}` records: a track record is only ever added, never re-written.
  Re-writing a record that carries an IDB-backed `Blob` corrupts the blob on
  Safari (`WebKitBlobResource error 1`), which breaks playback.
- **Playlist metadata** — order, per-track liked state, and durations live in
  `localStorage` (`mv.trackMeta`: `{ order: [ids…], meta: { id: {liked, dur} } }`).
  Keeping mutable metadata out of the blob records is what makes reorders and
  likes safe. On restore the write-once blob records are merged with this.
- **Playback** — the current track and position are in `localStorage`
  (`mv.playback`) and restored, paused, on reload.
- **Photos** — image Blobs and relative paths live in IndexedDB
  (`mvDB.images`). Survives reloads. Last-picked directory name is in
  `localStorage` (`mv.imgDir`).
- **Toggles and effect selection** — `localStorage` keys (`mv.shuf`,
  `mv.loop`, `mv.autofx`, `mv.fx`).
- **Welcome dialog opt-out, playlist hint** — `localStorage` keys
  (`mv.hideWelcome`, `mv.hasPlaylist`).
- DB schema is at version 2; the upgrade path adds the `images` store
  alongside the existing `tracks` store.

## Implementation notes

Everything (apart from the Three.js CDN load used by Trails Stream) is in
`index.html` — vanilla JS modules, no build, no other deps.

- A 2D fragment shader pipeline driven by a 256-bin spectrum texture. In normal
  operation that texture comes from a live capture analyser attached to the
  native audio element. The Trails Stream effect is the one exception: it's a
  Three.js scene with its own EffectComposer pipeline (bloom + selective bottom
  blur) loaded lazily on first activation.
- Playback and visuals are intentionally decoupled. The native audio element
  owns sound output; Web Audio only analyzes captured or decoded data and is
  never connected to the audible output path. When live capture is not
  available, a quiet procedural preview avoids a frozen screen while a decoded
  envelope pass estimates bands, RMS, flux, and beats from the real waveform.
- Per-frame shader uniforms include `uBass`, `uMid`, `uHi`, `uLevel` (smoothed
  bands), plus `uBeat` (transient envelope), `uBeatT` (seconds since last
  beat) and `uPulse` — a velocity-based clock that surges on beats, used by
  effects that want motion locked to the beat rather than wall-clock time.
- For the Photos effect the shader has additional uniforms `uTexA / uTexB`
  (current and next slide), `uMix / uTransType / uAspectA / uAspectB`, plus
  `uPhotoT / uSlideDur / uKenSeed` driving the auto-pan. The render loop
  binds image textures to `TEXTURE1 / TEXTURE2` and restores `TEXTURE0` for
  the spectrum sampler so the other shaders keep working unchanged.
- Loading the page with `?debug=1` enables verbose `[audio]` console logging
  for playback and analysis; it is silent otherwise.

## Credits

- [Three.js](https://threejs.org/) — MIT.
- [Star Nest](https://www.shadertoy.com/view/XlfGRj) by Pablo Román Andrioli
  ("Kali") — MIT.
- The Trails Stream's Milky Way background adapts a community Shadertoy
  (metaDiamond stars + domain-warped fbm nebula).

## License

MIT.
