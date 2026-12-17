/* ============================================================
   Do You Remember Your Voice?  — v2
   Cara Kwon

   How it works, in one breath:
   hold the circle -> a tone plays -> you speak -> let go.
   Tap to listen. Every listen is a "recall", and every recall
   is built from the last one, so whatever is lost stays lost.
   After six recalls the machine erases the message.

   Plain Web Audio + Canvas, no libraries.
   ============================================================ */
{
const $ = id => document.getElementById(id);
const cv = $('cv'), g = cv.getContext('2d');
const hit = $('hit'), ask = $('ask'), words = $('words');
const say = $('say'), sub = $('sub'), statusEl = $('status'), statusText = $('statusText');
const fileRow = $('fileRow'), fileIn = $('file'), capNote = $('capNote');

const MAX_SEC = 30;        // longest message
const HOLD_MS = 320;       // a press longer than this means "record", shorter means "tap"
const RESET_MS = 120000;   // installation mode: forget an abandoned message after 2 minutes
const PROMPT = words.textContent;

// What the machine asks you during each recall (shown inside the ring).
const QUESTIONS = [
  'This is you.',
  'This is you, right?',
  'It sounds a little like you.',
  'Who is this?',
  'Hello?',
  'Do you remember your voice?'
];

/* The six recalls, from "almost clean" to "almost gone".
   Think of it like a photocopy of a photocopy: each one is made from the last.
   - drop / rev / swap / stutter / muffle change the memory itself (they add up)
   - everything else is how the memory sounds when you play it this time   */
const STAGES = [
  { rate: 1.00, wow: .003, lp: 12000, hp: 60,  layers: 1, spread: 0,   jitter: 0,   dry: 1,   wet: .05, tail: 1.6, hiss: .003, crackle: 0,   drop: 0,   rev: 0,   swap: 0,   stutter: 0,   muffle: 0   },
  { rate: .99,  wow: .008, lp: 7000,  hp: 90,  layers: 2, spread: .25, jitter: .02, dry: .95, wet: .14, tail: 2.2, hiss: .007, crackle: 0,   drop: .06, rev: 0,   swap: 0,   stutter: .03, muffle: .15 },
  { rate: .97,  wow: .015, lp: 4200,  hp: 150, layers: 3, spread: .5,  jitter: .04, dry: .85, wet: .26, tail: 2.8, hiss: .012, crackle: .3,  drop: .1,  rev: .05, swap: .08, stutter: .06, muffle: .25 },
  { rate: .94,  wow: .025, lp: 2800,  hp: 220, layers: 4, spread: .8,  jitter: .07, dry: .7,  wet: .42, tail: 3.4, hiss: .02,  crackle: .6,  drop: .15, rev: .1,  swap: .12, stutter: .08, muffle: .35 },
  { rate: .88,  wow: .035, lp: 1800,  hp: 300, layers: 5, spread: 1.1, jitter: .1,  dry: .5,  wet: .6,  tail: 4.2, hiss: .03,  crackle: 1,   drop: .22, rev: .15, swap: .15, stutter: .06, muffle: .45 },
  { rate: .80,  wow: .05,  lp: 1100,  hp: 350, layers: 6, spread: 1.5, jitter: .14, dry: .25, wet: .82, tail: 5,   hiss: .045, crackle: 1.4, drop: .3,  rev: .2,  swap: .2,  stutter: .04, muffle: .55 }
];

// How the written words fall apart on each recall (fractions of words / letters).
const WORD_LOSS   = [0, .1,  .25, .45, .7,  .97];
const WORD_BLUR   = [0, .15, .3,  .5,  .75, 1];
const LETTER_LOSS = [0, 0,   .04, .12, .25, .4];

// How the ring falls apart: gaps in the line, colour draining, trails smearing.
const GAPS  = [0, .12, .22, .32, .42, .52];
const INK   = ['237,237,237', '226,226,226', '205,205,205', '180,180,182', '150,150,154', '120,120,124'];
const TRAIL = [1, .55, .32, .2, .13, .08];

const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
const touch = matchMedia('(pointer: coarse)').matches;
let micBlocked = !(navigator.mediaDevices && navigator.mediaDevices.getUserMedia) ||
  !!(document.featurePolicy && !document.featurePolicy.allowsFeature('microphone'));

/* ---------- state ---------- */
// idle | wait | beep | rec | saved | render | play | gone
let state = 'idle';
let ctx = null, stream = null, micAn = null, proc = null;
let message = null;   // { orig, mem, sr, plays, words }
let player = null;    // the recall that is playing right now
let next = null;      // the next recall, prepared in advance
let chunks = [], recStart = 0, lastSec = -1;
let recTimer = 0, beepTimer = 0, holdTimer = 0;
let holding = false, armed = false, hover = false;
let ghosts = [], lastAct = Date.now(), goneAt = 0;
let recog = null, heard = '', hearing = '';
let shown = '';

const N = 160;                                   // points around the ring
const wave = new Float32Array(1024);
const disp = new Float32Array(N + 1);
let holes = makeHoles();

/* ---------- little helpers ---------- */
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const times = n => n === 1 ? 'once' : n === 2 ? 'twice' : n + ' times';
function tell(main, small = '') { say.textContent = main; sub.textContent = small; }
function setStatus(t, rec = false) { statusText.textContent = t; statusEl.classList.toggle('rec', rec); }
function center(t, kind = '') { ask.textContent = t; ask.className = kind; }
function bump() { lastAct = Date.now(); }

// A wobbly, fixed pattern that decides where the ring breaks first.
// The same spots keep breaking, and the gaps only grow, like a line being forgotten.
function makeHoles() {
  const p = [Math.random() * 6.3, Math.random() * 6.3, Math.random() * 6.3];
  return Array.from({ length: N + 1 }, (_, i) => {
    const t = i / N * Math.PI * 2;
    return .5 + .22 * Math.sin(t * 3 + p[0]) + .17 * Math.sin(t * 7 + p[1]) + .11 * Math.sin(t * 13 + p[2]);
  });
}

/* ---------- screens ---------- */
function idle() {
  state = 'idle'; message = null; next = null; ghosts = []; holes = makeHoles();
  setStatus('No messages');
  words.className = 'note'; words.textContent = PROMPT; shown = '';
  if (micBlocked) {
    center('Tap to choose a recording');
    tell('The microphone is blocked in this window.', 'Choose a voice memo instead, and it will be treated like a voicemail.');
    fileRow.hidden = false;
    hit.setAttribute('aria-label', 'Choose a voice memo');
  } else {
    center('Hold to speak');
    tell('Hold the circle to leave a voicemail. Speak after the tone.',
         touch ? 'Let go when you\u2019re done.' : 'Let go when you\u2019re done. You can also hold the space bar.');
    fileRow.hidden = true;
    hit.setAttribute('aria-label', 'Hold to record a voicemail');
  }
}

function showSaved() {
  const n = message.plays;
  setStatus(n ? '1 saved message, played ' + times(n) : '1 new message');
  center(n ? 'Tap to listen again' : 'Tap to listen');
  tell(n ? 'Tap the circle to listen again.' : 'Message saved. Tap the circle to listen.',
       micBlocked ? '' : 'Hold the circle to record over it.');
  hit.setAttribute('aria-label', 'Play message');
}

function rest() {
  setStatus('');
  if (message) { state = 'saved'; showSaved(); } else idle();
}

/* ---------- sound basics ---------- */
function audio() {
  if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)();
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}

function tone(freq, at, len, vol) {
  const t = ctx.currentTime + at, o = ctx.createOscillator(), v = ctx.createGain();
  o.frequency.value = freq;
  v.gain.setValueAtTime(0, t);
  v.gain.linearRampToValueAtTime(vol, t + .01);
  v.gain.setValueAtTime(vol, t + len - .03);
  v.gain.linearRampToValueAtTime(0, t + len);
  o.connect(v); v.connect(ctx.destination);
  o.start(t); o.stop(t + len + .02);
}

async function openMic() {
  if (stream && stream.active) return true;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: true, autoGainControl: true } });
  } catch (e) {
    micBlocked = true;
    return false;
  }
  const src = ctx.createMediaStreamSource(stream);
  micAn = ctx.createAnalyser(); micAn.fftSize = 1024;
  src.connect(micAn);
  // a tiny tape recorder: while we're recording, keep every slice of sound
  proc = ctx.createScriptProcessor(4096, 1, 1);
  const mute = ctx.createGain(); mute.gain.value = 0;
  src.connect(proc); proc.connect(mute); mute.connect(ctx.destination);
  proc.onaudioprocess = e => { if (state === 'rec') chunks.push(new Float32Array(e.inputBuffer.getChannelData(0))); };
  if (SpeechRec) capNote.hidden = false;
  return true;
}

/* ---------- press, hold, tap ---------- */
function press() {
  if (holding) return;
  holding = true; bump(); audio();
  if (micBlocked || state === 'play' || state === 'render' || state === 'wait') return;
  armed = true;
  holdTimer = setTimeout(arm, HOLD_MS);
}

function release() {
  if (!holding) return;
  holding = false; bump();
  if (armed) { clearTimeout(holdTimer); armed = false; return tap(); }
  if (state === 'rec') return stopRec();
  if (state === 'beep') {
    clearTimeout(beepTimer);
    rest();
    return tell('Keep holding until after the tone, then speak.', 'Let go when you\u2019re done.');
  }
  if (state === 'play' || micBlocked) tap();
}

function tap() {
  bump();
  if (state === 'play') return stopPlay();
  if (state === 'saved' && message) return play();
  if (state === 'render' || state === 'wait') return;
  if (micBlocked) return fileIn.click();
  tell('Keep holding the circle.', 'Speak after the tone, then let go.');
}

async function arm() {
  armed = false;
  state = 'wait';
  center('\u2026');
  const ok = await openMic();
  if (!ok) {
    rest();
    fileRow.hidden = false;
    return tell('The microphone is blocked.', 'Allow microphone access in your browser, or choose a voice memo below.');
  }
  if (!holding) { rest(); return tell('The microphone is ready.', 'Hold the circle again and speak after the tone.'); }
  stopPlay(true);
  state = 'beep';
  center('');
  tell('Wait for the tone\u2026');
  tone(1000, 0, .42, .18);
  beepTimer = setTimeout(startRec, 480);
}

/* ---------- recording ---------- */
function startRec() {
  if (!holding) return rest();
  message = null; next = null; ghosts = []; holes = makeHoles();
  chunks = []; lastSec = -1;
  state = 'rec'; recStart = performance.now();
  setStatus('Recording', true);
  tell('Speak now. Let go when you\u2019re done.', MAX_SEC + ' seconds left');
  words.className = ''; words.textContent = ''; shown = '';
  listen();
  recTimer = setTimeout(() => { if (state === 'rec') { holding = false; stopRec(); } }, MAX_SEC * 1000);
}

function stopRec() {
  clearTimeout(recTimer);
  const secs = (performance.now() - recStart) / 1000;
  setStatus('');
  if (secs < 1) {
    idle(); unlisten();
    return tell('That was too short.', 'Hold the circle the whole time you speak.');
  }
  let data = join(chunks); chunks = [];
  data = trim(data, ctx.sampleRate);
  if (!data) {
    idle(); unlisten();
    return tell('No voice came through.', 'Check the microphone and try again, a little closer.');
  }
  keep(data, ctx.sampleRate);
  unlisten();
}

function join(list) {
  let n = 0; for (const c of list) n += c.length;
  const out = new Float32Array(n); let o = 0;
  for (const c of list) { out.set(c, o); o += c.length; }
  return out;
}

// cut the silence at both ends and turn the voice up to a steady level
function trim(d, sr) {
  let peak = 0;
  for (let i = 0; i < d.length; i++) { const v = Math.abs(d[i]); if (v > peak) peak = v; }
  if (peak < .01) return null;
  const win = Math.floor(sr * .02), th = peak * .08;
  let a = -1, b = -1;
  for (let i = 0; i < d.length; i += win) {
    let m = 0;
    for (let j = i; j < Math.min(d.length, i + win); j++) m = Math.max(m, Math.abs(d[j]));
    if (m > th) { if (a < 0) a = i; b = i + win; }
  }
  if (a < 0) return null;
  a = Math.max(0, a - Math.floor(sr * .15));
  b = Math.min(d.length, b + Math.floor(sr * .3));
  const out = d.slice(a, b), k = .9 / peak, f = Math.floor(sr * .01);
  for (let i = 0; i < out.length; i++) out[i] *= k * Math.min(1, i / f, (out.length - 1 - i) / f);
  return out;
}

function keep(data, sr) {
  message = { orig: data, mem: data.slice(), sr, plays: 0, words: [] };
  state = 'saved';
  words.className = ''; words.textContent = ''; shown = '';
  showSaved();
  tone(880, 0, .08, .1); tone(880, .14, .08, .1);
  prefetch();
}

/* ---------- live captions (your words, written down) ---------- */
function listen() {
  heard = ''; hearing = '';
  let base = '';
  if (!SpeechRec) return;
  try {
    recog = new SpeechRec();
    recog.continuous = true;
    recog.interimResults = true;
    recog.lang = navigator.language || 'en-US';
    recog.onresult = e => {
      let f = '', n = '';
      for (let i = 0; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) f += r[0].transcript + ' '; else n += r[0].transcript + ' ';
      }
      heard = base + f; hearing = n;
      if (state === 'rec') words.innerHTML = esc(heard) + '<span class="int">' + esc(hearing) + '</span>';
    };
    recog.onerror = () => {};
    recog.onend = () => {
      // browsers sometimes stop listening after a pause; keep going while still recording
      if (state === 'rec' && recog) {
        base = heard + hearing; heard = base; hearing = '';
        try { recog.start(); return; } catch (e) {}
      }
      recog = null; settleWords();
    };
    recog.start();
  } catch (e) { recog = null; }
}

function unlisten() {
  if (recog) { try { recog.stop(); } catch (e) { recog = null; settleWords(); } }
  else settleWords();
}

function settleWords() {
  if (!message || message.plays || message.words.length) return;
  const text = (heard + ' ' + hearing).replace(/\s+/g, ' ').trim();
  message.words = text ? text.split(' ').map(w => ({ w, r: Math.random(), l: [...w].map(() => Math.random()) })) : [];
  shown = '';
  drawWords(-1, 0);
}

// s = which recall (-1 = not played yet), prog = how far through it we are (0..1)
function drawWords(s, prog) {
  if (!message) return;
  const W = message.words, n = W.length;
  if (!n) { words.textContent = ''; return; }
  const k = Math.min(n, Math.ceil(prog * n)), key = s + ':' + k;
  if (key === shown) return;
  shown = key;
  const st = Math.max(0, s);
  words.innerHTML = W.map((o, i) => {
    const lost = s >= 0 && o.r < WORD_LOSS[st];
    const txt = [...o.w].map((c, j) => (s >= 0 && o.l[j] < LETTER_LOSS[st]) ? '\u00a0' : esc(c)).join('');
    const blur = s >= 0 && o.r < WORD_BLUR[st] ? (.6 + st * .7).toFixed(1) : 0;
    const op = lost ? 0 : i < k ? 1 : .3;
    return '<span style="opacity:' + op + ';filter:blur(' + blur + 'px)">' + txt + '</span>';
  }).join(' ');
}

/* ---------- forgetting ---------- */
// Changes the remembered sound itself. Cuts it into little pieces (about a syllable long),
// then loses some, flips some backwards, swaps neighbours, repeats a few, and muffles it all.
function forget(src, sr, P) {
  const out = new Float32Array(src.length), fade = Math.floor(sr * .008), f = [];
  for (let i = 0; i < src.length;) {
    const L = Math.floor(sr * (.14 + Math.random() * .2));
    f.push([i, Math.min(src.length, i + L)]);
    i += L;
  }
  for (let k = 0; k < f.length - 1; k++) {
    if (Math.random() < P.swap) { const t = f[k]; f[k] = f[k + 1]; f[k + 1] = t; k++; }
  }
  let w = 0, echo = null;
  for (let k = 0; k < f.length; k++) {
    const slot = f[k][1] - f[k][0];
    let a = f[k][0], b = f[k][1], rev = Math.random() < P.rev;
    if (echo) { a = echo[0]; b = echo[1]; rev = echo[2]; echo = null; }
    else if (Math.random() < P.stutter) echo = [a, b, rev];
    const L = Math.min(b - a, slot, out.length - w);
    if (Math.random() >= P.drop) {
      for (let j = 0; j < L; j++) {
        const e = Math.min(1, j / fade, (L - 1 - j) / fade);
        out[w + j] = src[rev ? a + L - 1 - j : a + j] * e;
      }
    }
    w += slot;
  }
  const c = 1 - P.muffle * .6;
  let y = 0;
  for (let i = 0; i < out.length; i++) { y += c * (out[i] - y); out[i] = y; }
  return out;
}

// a made-up empty room for the voice to echo in
function room(c, secs) {
  const n = Math.floor(c.sampleRate * secs), b = c.createBuffer(2, n, c.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = b.getChannelData(ch); let y = 0;
    for (let i = 0; i < n; i++) { y += .4 * ((Math.random() * 2 - 1) - y); d[i] = y * Math.pow(1 - i / n, 3); }
  }
  return b;
}

// Builds one recall offline (faster than real time), like mixing a track before pressing play:
// the memory is layered over itself, slowed, wobbled, filtered, echoed and covered in static.
function render(m, s) {
  const P = STAGES[s], sr = m.sr;
  if (s > 0) m.mem = forget(m.mem, sr, P);
  const mem = m.mem, secs = mem.length / sr;
  const total = secs / (P.rate * (1 - P.jitter - P.wow)) + P.spread + P.tail + .3;
  const off = new OfflineAudioContext(2, Math.ceil(total * sr), sr);

  const fwd = off.createBuffer(1, mem.length, sr);
  fwd.getChannelData(0).set(mem);
  let bwd = null;
  if (s >= 3) {
    bwd = off.createBuffer(1, mem.length, sr);
    const d = bwd.getChannelData(0);
    for (let i = 0; i < mem.length; i++) d[i] = mem[mem.length - 1 - i];
  }

  const hp = off.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = P.hp;
  const lp = off.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = P.lp;
  hp.connect(lp);
  const dry = off.createGain(); dry.gain.value = P.dry;
  lp.connect(dry); dry.connect(off.destination);
  const verb = off.createConvolver(); verb.buffer = room(off, P.tail);
  const wet = off.createGain(); wet.gain.value = P.wet;
  lp.connect(verb); verb.connect(wet); wet.connect(off.destination);

  for (let k = 0; k < P.layers; k++) {
    const src = off.createBufferSource();
    src.buffer = (k && bwd && Math.random() < .4) ? bwd : fwd;
    const rate = P.rate * (1 + (k ? (Math.random() * 2 - 1) * P.jitter : 0));
    src.playbackRate.value = rate;
    // tape wobble: the speed drifts slowly up and down
    const lfo = off.createOscillator(), depth = off.createGain();
    lfo.frequency.value = .3 + Math.random() * .9;
    depth.gain.value = rate * P.wow;
    lfo.connect(depth); depth.connect(src.playbackRate); lfo.start(0);
    const v = off.createGain(); v.gain.value = k ? .55 * Math.pow(.8, k - 1) : 1;
    src.connect(v);
    if (off.createStereoPanner) {
      const pan = off.createStereoPanner(); pan.pan.value = k ? (Math.random() * 2 - 1) * .7 : 0;
      v.connect(pan); pan.connect(hp);
    } else v.connect(hp);
    src.start(k ? .05 + Math.random() * P.spread : 0);
  }

  // static: soft hiss plus little crackles
  const n = Math.ceil(total * sr), nb = off.createBuffer(1, n, sr), d = nb.getChannelData(0);
  let y = 0;
  for (let i = 0; i < n; i++) { y += .25 * ((Math.random() * 2 - 1) - y); d[i] = y * P.hiss * 3; }
  const pops = Math.floor(P.crackle * total * 3);
  for (let c = 0; c < pops; c++) {
    const at = Math.floor(Math.random() * (n - 200)), a = (.05 + Math.random() * .25) * (Math.random() < .5 ? -1 : 1);
    for (let j = 0; j < 120; j++) d[at + j] += a * Math.exp(-j / 18) * (Math.random() * 2 - 1);
  }
  const hiss = off.createBufferSource(); hiss.buffer = nb; hiss.connect(off.destination); hiss.start(0);

  return off.startRendering().then(buf => {
    let peak = 0;
    for (let ch = 0; ch < buf.numberOfChannels; ch++) {
      const x = buf.getChannelData(ch);
      for (let i = 0; i < x.length; i++) { const v = Math.abs(x[i]); if (v > peak) peak = v; }
    }
    if (peak > 0) {
      const k = .88 / peak;
      for (let ch = 0; ch < buf.numberOfChannels; ch++) {
        const x = buf.getChannelData(ch);
        for (let i = 0; i < x.length; i++) x[i] *= k;
      }
    }
    return buf;
  });
}

function prefetch() {
  if (!message || message.plays >= 6) return;
  const m = message, s = m.plays;
  next = { m, s, p: render(m, s) };
}

/* ---------- listening back ---------- */
async function play() {
  if (!message || message.plays >= 6) return;
  const m = message, s = m.plays;
  state = 'render';
  center('\u2026');
  tell('Remembering\u2026');
  const p = (next && next.m === m && next.s === s) ? next.p : render(m, s);
  next = null;
  let buf;
  try { buf = await p; } catch (e) { rest(); return tell('That recall couldn\u2019t be played.', 'Tap the circle to try again.'); }
  if (message !== m || state !== 'render') return;
  m.plays++;
  const src = ctx.createBufferSource(); src.buffer = buf;
  const an = ctx.createAnalyser(); an.fftSize = 1024;
  const out = ctx.createGain();
  src.connect(an); an.connect(out); out.connect(ctx.destination);
  src.start();
  player = { src, an, out, s, t0: ctx.currentTime, voice: m.mem.length / m.sr / STAGES[s].rate + .3, best: 0, snap: null };
  src.onended = () => { if (player && player.src === src) finish(); };
  state = 'play';
  center(QUESTIONS[s], 'hand');
  setStatus('1 saved message, played ' + times(m.plays));
  tell('Tap the circle to stop.');
  hit.setAttribute('aria-label', 'Stop');
  words.className = ''; shown = '';
  if (m.plays < 6) prefetch();
}

function stopPlay(quiet) {
  if (!player) return;
  const p = player; player = null;
  const t = ctx.currentTime;
  p.out.gain.setValueAtTime(p.out.gain.value, t);
  p.out.gain.linearRampToValueAtTime(0, t + .25);
  try { p.src.stop(t + .3); } catch (e) {}
  keepGhost(p);
  if (!quiet) after(p.s);
}

function finish() {
  const p = player; player = null;
  keepGhost(p);
  after(p.s);
}

// the shape your voice made stays behind, faintly, in red
function keepGhost(p) {
  if (!p.snap) return;
  const k = p.s + 1;
  ghosts.push({ pts: p.snap, s: p.s, dx: (Math.random() - .5) * k * 9, dy: (Math.random() - .5) * k * 9, rot: (Math.random() - .5) * k * .05 });
}

function after(s) {
  if (!message) return;
  shown = '';
  drawWords(s, 1);
  words.className = 'rest';
  if (message.plays >= 6) erase();
  else { state = 'saved'; showSaved(); }
}

function erase() {
  message = null; next = null;
  state = 'gone'; goneAt = performance.now();
  setStatus('Message erased');
  center('');
  tell('Your message is gone.', 'Hold the circle to leave a new one.');
  words.className = 'fade';
  hit.setAttribute('aria-label', 'Hold to record a voicemail');
}

/* ---------- using a file instead of the microphone ---------- */
fileIn.addEventListener('change', async () => {
  const f = fileIn.files[0];
  fileIn.value = '';
  if (!f) return;
  audio(); stopPlay(true); bump();
  tell('Opening your recording\u2026');
  try {
    const b = await ctx.decodeAudioData(await f.arrayBuffer());
    let d = new Float32Array(b.length);
    for (let c = 0; c < b.numberOfChannels; c++) {
      const x = b.getChannelData(c);
      for (let i = 0; i < d.length; i++) d[i] += x[i] / b.numberOfChannels;
    }
    d = trim(d, b.sampleRate);
    if (!d) throw new Error('silent');
    if (d.length > b.sampleRate * MAX_SEC) d = d.slice(0, b.sampleRate * MAX_SEC);
    ghosts = []; holes = makeHoles();
    keep(d, b.sampleRate);
  } catch (e) {
    idle();
    tell('That file couldn\u2019t be opened.', 'Try an MP3, WAV or M4A voice memo with someone speaking.');
  }
});

/* ---------- drawing ---------- */
function ring(cx, cy, R, d, gap, rot, color, width) {
  g.strokeStyle = color; g.lineWidth = width;
  g.lineJoin = 'round'; g.lineCap = 'round';
  g.beginPath();
  let pen = false;
  for (let i = 0; i <= N; i++) {
    if (gap > 0 && holes[i] < gap) { pen = false; continue; }
    const t = -Math.PI / 2 + rot + i / N * Math.PI * 2, rr = R + d[i];
    const x = cx + Math.cos(t) * rr, y = cy + Math.sin(t) * rr;
    if (pen) g.lineTo(x, y); else g.moveTo(x, y);
    pen = true;
  }
  g.stroke();
}

function arc(cx, cy, r, frac, color, width) {
  g.strokeStyle = color; g.lineWidth = width; g.lineCap = 'round';
  g.beginPath();
  g.arc(cx, cy, r, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.min(1, frac));
  g.stroke();
}

function frame(now) {
  const dpr = Math.min(2, window.devicePixelRatio || 1), W = innerWidth, H = innerHeight;
  if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) {
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
  }
  g.setTransform(dpr, 0, 0, dpr, 0, 0);

  const box = hit.getBoundingClientRect();
  let cx = box.left + box.width / 2, cy = box.top + box.height / 2, R = box.width / 2;
  const s = player ? player.s : -1;

  // later recalls don't wipe the screen clean, so the lines smear like a fading memory
  const clear = (player && !reduce) ? TRAIL[s] : state === 'gone' ? .12 : 1;
  g.fillStyle = 'rgba(40,40,43,' + clear + ')';
  g.fillRect(0, 0, W, H);

  // red ghosts of earlier recalls
  const fadeOut = state === 'gone' ? Math.max(0, 1 - (now - goneAt) / 7000) : 1;
  for (let i = 0; i < ghosts.length; i++) {
    const gh = ghosts[i];
    const a = (.13 + .04 * i) * fadeOut;
    if (a > 0) ring(cx + gh.dx, cy + gh.dy, R, gh.pts, GAPS[gh.s], gh.rot, 'rgba(255,49,49,' + a + ')', 1.25);
  }

  // where the live line's sound comes from
  let an = null, gain = 0;
  if (state === 'rec' || state === 'beep') { an = micAn; gain = .9; }
  else if (player) { an = player.an; gain = .75; }
  if (an) an.getFloatTimeDomainData(wave);

  // the sound pushes the ring outwards; both halves mirror each other, like a face
  let energy = 0;
  for (let i = 0; i <= N; i++) {
    const j = i <= N / 2 ? i : N - i;
    const v = an ? wave[Math.floor(j / (N / 2) * (wave.length - 1))] : 0;
    disp[i] += (v * R * gain - disp[i]) * .5;
    energy += Math.abs(disp[i]);
  }
  if (player && energy > player.best) { player.best = energy; player.snap = disp.map(v => v * .8); }

  // the resting ring: breathes when idle, flinches when pressed
  if (state === 'idle' && !reduce) R *= 1 + .012 * Math.sin(now / 1100);
  if (armed || state === 'wait') R *= .965;
  if (state === 'beep') R *= .95;

  let gap = 0, color = 'rgb(' + INK[0] + ')', width = hover || holding ? 3 : 2, rot = 0;
  if (player) {
    gap = GAPS[s]; color = 'rgb(' + INK[s] + ')';
    if (!reduce) {
      cx += (Math.random() - .5) * s * 1.2; cy += (Math.random() - .5) * s * 1.2;
      rot = s * .02 * Math.sin(now / 900);
    }
  } else if (message && message.plays) {
    gap = GAPS[message.plays - 1] * .8;
  }
  if (state === 'beep') color = 'rgb(255,49,49)';
  ring(cx, cy, R, disp, gap, rot, color, width);

  // static around the ring on later recalls
  if (player && s >= 2) {
    g.fillStyle = 'rgba(237,237,237,.28)';
    const count = (s - 1) * (s - 1) * 25;
    for (let i = 0; i < count; i++) {
      const t = Math.random() * Math.PI * 2, rr = R * (.7 + Math.random() * .6);
      g.fillRect(cx + Math.cos(t) * rr, cy + Math.sin(t) * rr, 1.3, 1.3);
    }
  }

  // time: red while recording, faint while playing
  if (state === 'rec') {
    const e = (performance.now() - recStart) / 1000, sec = Math.floor(e);
    arc(cx, cy, R + 16, e / MAX_SEC, 'rgb(255,49,49)', 3);
    if (sec !== lastSec) {
      lastSec = sec;
      center('0:' + String(sec).padStart(2, '0'), 'time');
      sub.textContent = (MAX_SEC - sec) + ' seconds left';
    }
  } else if (player) {
    const e = ctx.currentTime - player.t0;
    arc(cx, cy, R + 16, e / player.src.buffer.duration, 'rgba(237,237,237,.3)', 1.5);
    drawWords(player.s, e / player.voice);
  }

  // installation mode: get ready for the next person
  if (state === 'gone' && now - goneAt > 12000) idle();
  if (state === 'saved' && Date.now() - lastAct > RESET_MS) idle();

  requestAnimationFrame(frame);
}

/* ---------- wiring ---------- */
hit.addEventListener('pointerdown', e => {
  if (e.button > 0) return;
  if (hit.setPointerCapture) { try { hit.setPointerCapture(e.pointerId); } catch (err) {} }
  press();
});
hit.addEventListener('pointerup', release);
hit.addEventListener('pointercancel', release);
hit.addEventListener('pointerenter', () => { hover = true; });
hit.addEventListener('pointerleave', () => { hover = false; });
hit.addEventListener('contextmenu', e => e.preventDefault());
hit.addEventListener('click', e => e.preventDefault());

addEventListener('keydown', e => {
  if (e.target === fileIn) return;
  if (e.code === 'Space') { e.preventDefault(); if (!e.repeat) press(); }
  else if (e.key === 'Enter' && !e.repeat) { e.preventDefault(); audio(); tap(); }
  else if (e.key === 'Escape') { stopPlay(true); idle(); }
});
addEventListener('keyup', e => { if (e.code === 'Space') { e.preventDefault(); release(); } });

// if the page is hidden mid-message, finish the recording instead of losing it
document.addEventListener('visibilitychange', () => {
  if (document.hidden && state === 'rec') { holding = false; stopRec(); }
});

idle();
requestAnimationFrame(frame);
}
