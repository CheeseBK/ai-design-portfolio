// Room Tone 3D — final project build (DSC 494, Fall 2026)
// The Week 3 game, rebuilt as a room you stand in.
//
// What is new compared with the 2D build (play.js):
//   - The top-down plan becomes a 3D live room drawn in the same line style.
//     You stand where the vocal mic is, facing the control-room glass.
//   - Every sound is placed with an HRTF PannerNode, so it comes from left,
//     right, in front or BEHIND you. Locating a sound now means turning toward it.
//   - Drag (or arrow keys) to look; a click without dragging is "listening there".
//   - Sound check: left, right, and behind.
//   - With sound off, off-screen sounds are marked at the screen edge.
// The game logic (stages, the song, the clean-take meter, the ending) is the
// same as the Week 3 build, so the two versions can be compared directly.
//
// Build: npx esbuild src/room-tone-3d.js --bundle --minify --format=iife --outfile=play3d.js
import {
  Scene, PerspectiveCamera, WebGLRenderer, Color, Fog, Group, Mesh, LineSegments, Line, LineLoop,
  BufferGeometry, Float32BufferAttribute, EdgesGeometry, BoxGeometry, CylinderGeometry, PlaneGeometry,
  ShapeGeometry, ExtrudeGeometry, Shape, Path, MeshBasicMaterial, LineBasicMaterial, LineDashedMaterial,
  DoubleSide, Raycaster, Vector2, Vector3, MathUtils
} from 'three';

(() => {
  'use strict';
  const $ = s => document.querySelector(s);
  const cv = $('#room'), fx = $('#fx'), fctx = fx.getContext('2d');
  const recEl = $('#rec'), takeEl = $('#take'), clockEl = $('#clock');
  const meterEl = $('#meter'), meterBar = meterEl.querySelector('b');
  const lineEl = $('#line'), sndBtn = $('#snd'), xhair = $('#xhair');
  const titleEl = $('#title'), creditsEl = $('#credits');

  const C = { line: 0x2a3340, obj: 0x6f7b8c, real: 0x8fc2ff, ph: 0xff3d7f, fill: 0x0a0d12, warm: 0xb89060 };
  const CSS = { obj: '#6f7b8c', real: '#8fc2ff', ph: '#ff3d7f', ink: '#dcebff', line: '#2a3340' };
  const A = 1.6;                                   // room aspect, long side / short side (as in 2D)
  const RL = 9.6, RS = 6, RH = 3.3;                 // live room in metres: long side (x), short side (z), height
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const Q = new URLSearchParams(location.search);
  const SPEED = Math.max(.25, Math.min(20, parseFloat(Q.get('speed')) || 1)); // testing only
  const rand = (a, b) => a + Math.random() * (b - a);
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
  const pick = a => a[Math.floor(Math.random() * a.length)];
  const wx = u => (u - .5) * RL, wz = v => (v - .5) * RS;
  const toUV = (x, z) => ({ u: x / RL + .5, v: z / RS + .5 });
  const dist = (a, b) => Math.hypot((a.u - b.u) * A, a.v - b.v); // short-side units (1 = 6 m)
  const wrapA = a => Math.atan2(Math.sin(a), Math.cos(a));

  // ------------------------------------------------------------------ the room (same plan as 2D)
  const SRC = [
    { id: 'cym', u: .905, v: .215, h: 1.05, snd: 'cym' },
    { id: 'chair', u: .135, v: .79, h: .5, snd: 'chair' },
    { id: 'ac', u: .585, v: .975, h: 2.55, snd: 'ac' },
    { id: 'stand', u: .37, v: .62, h: 1.1, snd: 'stand' }
  ];
  const MIC = { u: .53, v: .52 };
  const EAR = { u: .52, v: .75 }, EAR_H = 1.55;     // you stand behind the vocal mic
  const EARW = new Vector3(wx(EAR.u), EAR_H, wz(EAR.v));
  const BLOCK = [
    { u0: .02, v0: .06, u1: .40, v1: .46 },   // piano + bench
    { u0: .61, v0: .05, u1: .98, v1: .47 },   // drum kit
    { u0: .50, v0: .92, u1: .67, v1: 1 }      // AC vent
  ];
  const POINTS = [MIC, SRC[1], SRC[3], { u: .985, v: .7 }];
  const bearing = p => Math.atan2(-(wx(p.u) - EARW.x), -(wz(p.v) - EARW.z));
  function freeFloor(near, radius, cone) {
    for (let i = 0; i < 120; i++) {
      let p;
      if (near && i < 60) { const a = rand(0, Math.PI * 2), r = rand(.06, radius); p = { u: near.u + Math.cos(a) * r / A, v: near.v + Math.sin(a) * r }; }
      else p = { u: rand(.07, .93), v: rand(.1, .9) };
      if (p.u < .06 || p.u > .94 || p.v < .08 || p.v > .91) continue;
      if (BLOCK.some(b => p.u > b.u0 && p.u < b.u1 && p.v > b.v0 && p.v < b.v1)) continue;
      if (POINTS.some(q => dist(p, q) < .085)) continue;
      if (dist(p, EAR) < .16) continue;
      if (ghosts.some(g => dist(p, g) < .07)) continue;
      if (cone && i < 90 && Math.abs(wrapA(bearing(p) - yaw)) > cone) continue;
      return p;
    }
    return { u: rand(.42, .58), v: rand(.3, .42) };
  }

  // ------------------------------------------------------------------ audio
  let ac = null, out, dry, conv, fbGain, droneG, humG, noiseBuf, soundOn = false;
  function makeIR(sec) {
    const n = Math.floor(ac.sampleRate * sec), b = ac.createBuffer(2, n, ac.sampleRate);
    for (let c = 0; c < 2; c++) {
      const d = b.getChannelData(c); let y = 0;
      for (let i = 0; i < n; i++) {
        const k = i / n, a = .85 - .7 * k;
        y += a * ((Math.random() * 2 - 1) - y);
        d[i] = y * Math.pow(1 - k, 2.4);
      }
    }
    return b;
  }
  function initAudio() {
    if (ac) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    ac = new AC();
    out = ac.createGain(); out.gain.value = soundOn ? .9 : 0;
    const comp = ac.createDynamicsCompressor();
    comp.threshold.value = -18; comp.knee.value = 8; comp.ratio.value = 6; comp.attack.value = .004; comp.release.value = .3;
    comp.connect(out).connect(ac.destination);
    dry = ac.createGain(); dry.connect(comp);
    conv = ac.createConvolver(); conv.buffer = makeIR(3.8);
    const wet = ac.createGain(); wet.gain.value = .6; conv.connect(wet).connect(comp);
    const fd = ac.createDelay(1); fd.delayTime.value = .13;
    const flp = ac.createBiquadFilter(); flp.type = 'lowpass'; flp.frequency.value = 1500;
    fbGain = ac.createGain(); fbGain.gain.value = 0;
    conv.connect(fd); fd.connect(flp).connect(fbGain).connect(conv);

    const n = ac.sampleRate * 4; noiseBuf = ac.createBuffer(1, n, ac.sampleRate);
    const nd = noiseBuf.getChannelData(0); for (let i = 0; i < n; i++) nd[i] = Math.random() * 2 - 1;

    humG = ac.createGain(); humG.gain.value = 0; humG.connect(dry);
    const hn = loopNoise(), hlp = ac.createBiquadFilter(); hlp.type = 'lowpass'; hlp.frequency.value = 170; hlp.Q.value = .7;
    const hng = ac.createGain(); hng.gain.value = .07; hn.connect(hlp).connect(hng).connect(humG);
    [[60, .014], [120, .008], [180, .003]].forEach(([f, g]) => { const o = ac.createOscillator(); o.frequency.value = f; const og = ac.createGain(); og.gain.value = g; o.connect(og).connect(humG); o.start(); });

    droneG = ac.createGain(); droneG.gain.value = 0;
    const dn = loopNoise();
    [113, 169.5, 226, 339].forEach((f, i) => { const bp = ac.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = f; bp.Q.value = 28; const g = ac.createGain(); g.gain.value = [1, .8, .7, .4][i]; dn.connect(bp).connect(g).connect(droneG); });
    const dd = ac.createGain(); dd.gain.value = .35; droneG.connect(dd).connect(dry);
    const dw = ac.createGain(); dw.gain.value = .8; droneG.connect(dw).connect(conv);

    const L = ac.listener;
    if (L.positionX) { L.positionX.value = EARW.x; L.positionY.value = EARW.y; L.positionZ.value = EARW.z; }
    else if (L.setPosition) L.setPosition(EARW.x, EARW.y, EARW.z);
  }
  function loopNoise() { const s = ac.createBufferSource(); s.buffer = noiseBuf; s.loop = true; s.start(0, Math.random() * 3); return s; }
  function noise(t, dur) { const s = ac.createBufferSource(); s.buffer = noiseBuf; s.loop = true; s.start(t, Math.random() * 3); s.stop(t + dur); return s; }
  function osc(type, f, t, dur) { const o = ac.createOscillator(); o.type = type; o.frequency.value = f; o.start(t); o.stop(t + dur); return o; }
  function filt(type, f, q) { const b = ac.createBiquadFilter(); b.type = type; b.frequency.value = f; if (q != null) b.Q.value = q; return b; }
  function gain(v) { const g = ac.createGain(); g.gain.value = v; return g; }
  function setSound(on) {
    soundOn = on;
    sndBtn.setAttribute('aria-pressed', on);
    sndBtn.querySelector('span').textContent = on ? 'Sound on' : 'Sound off';
    if (on) { initAudio(); if (ac && ac.state !== 'running') ac.resume(); }
    if (ac) out.gain.setTargetAtTime(on ? .9 : 0, ac.currentTime, .05);
  }
  function setTarget(param, v, tc) { if (ac) param.setTargetAtTime(v, ac.currentTime, tc); }
  function panner(x, y, z) {
    const p = ac.createPanner();
    p.panningModel = 'HRTF'; p.distanceModel = 'inverse'; p.refDistance = 1.4; p.rolloffFactor = .55; p.maxDistance = 40;
    if (p.positionX) { p.positionX.value = x; p.positionY.value = y; p.positionZ.value = z; } else p.setPosition(x, y, z);
    return p;
  }
  // place a sound in the room: HRTF position + a little low-pass with distance (air, absorption)
  function place(u, v, o) {
    const h = o.h ?? 1.5, x = wx(u), z = wz(v);
    const dm = Math.hypot(x - EARW.x, h - EARW.y, z - EARW.z);
    const d = clamp(dm / 4.8, 0, 1.1);
    const inp = ac.createGain();
    const lp = filt('lowpass', Math.min(o.lpMax || 16000, 700 + 15000 * Math.pow(Math.max(0, 1 - d * .8), 1.6)), .5);
    const g = gain((o.gain ?? 1) * 1.15);
    inp.connect(lp).connect(panner(x, h, z)).connect(g);
    g.connect(gain(o.dry ?? 1)).connect(dry);
    if (o.wet) g.connect(gain(o.wet)).connect(conv);
    return inp;
  }
  const _f = new Vector3(), _up = new Vector3();
  function updateListener() {
    if (!ac) return;
    const L = ac.listener, t = ac.currentTime;
    _f.set(0, 0, -1).applyQuaternion(cam.quaternion); _up.set(0, 1, 0).applyQuaternion(cam.quaternion);
    if (L.forwardX) {
      L.forwardX.setTargetAtTime(_f.x, t, .015); L.forwardY.setTargetAtTime(_f.y, t, .015); L.forwardZ.setTargetAtTime(_f.z, t, .015);
      L.upX.setTargetAtTime(_up.x, t, .015); L.upY.setTargetAtTime(_up.y, t, .015); L.upZ.setTargetAtTime(_up.z, t, .015);
    } else if (L.setOrientation) L.setOrientation(_f.x, _f.y, _f.z, _up.x, _up.y, _up.z);
  }

  // ---- real sounds (unchanged from the 2D build)
  function creak(dst, t, base, dur, amp) {
    const o = ac.createOscillator(); o.type = 'sawtooth';
    const n = 24, f = new Float32Array(n), a = new Float32Array(n); let x = rand(18, 40);
    for (let i = 0; i < n; i++) { x = clamp(x + rand(-9, 9), 12, 60); f[i] = x; a[i] = rand(.25, 1); }
    o.frequency.setValueCurveAtTime(f, t, dur); o.start(t); o.stop(t + dur + .05);
    const jit = gain(0); jit.gain.setValueCurveAtTime(a, t, dur);
    const g = gain(0);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(amp, t + .06); g.gain.setValueAtTime(amp, t + dur - .1); g.gain.linearRampToValueAtTime(0, t + dur);
    [[base, 7, 3.2], [base * 2.37, 9, 2], [base * .52, 5, 1.4]].forEach(([fr, q, k]) => o.connect(filt('bandpass', fr, q)).connect(gain(k)).connect(jit));
    jit.connect(g).connect(dst);
  }
  const SND = {
    cym(dst, t) {
      const hp = filt('highpass', 5200), bp = filt('bandpass', 9000, .6), g = gain(0), tg = gain(.65);
      [205.3, 304.4, 369.6, 522.7, 540, 800].forEach(f => osc('square', f * 1.47, t, 3.3).connect(hp));
      hp.connect(bp).connect(g);
      noise(t, 3.3).connect(filt('highpass', 7000)).connect(gain(.6)).connect(g);
      const l = osc('sine', rand(3.6, 4.8), t, 3.3), lg = gain(.35); l.connect(lg).connect(tg.gain);
      g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(.075, t + .03); g.gain.exponentialRampToValueAtTime(.0004, t + 3.1);
      g.connect(tg).connect(dst);
    },
    stand(dst, t) { creak(dst, t, rand(880, 1050), .85, .5); },
    chair(dst, t) {
      creak(dst, t, rand(420, 520), .5, .55);
      const o = osc('sine', 120, t + .42, .4), g = gain(0);
      o.frequency.setValueAtTime(120, t + .42); o.frequency.exponentialRampToValueAtTime(48, t + .7);
      g.gain.setValueAtTime(0, t + .42); g.gain.linearRampToValueAtTime(.55, t + .43); g.gain.exponentialRampToValueAtTime(.001, t + .75);
      o.connect(g).connect(dst);
      noise(t + .42, .05).connect(filt('bandpass', 900, 1.5)).connect(gain(.15)).connect(dst);
    },
    ac(dst, t) {
      const c = gain(0); noise(t, .02).connect(filt('highpass', 1500)).connect(c).connect(dst);
      c.gain.setValueAtTime(.5, t); c.gain.exponentialRampToValueAtTime(.001, t + .012);
      const lp = filt('lowpass', 2400, .7), g = gain(0);
      lp.frequency.setValueAtTime(2400, t); lp.frequency.exponentialRampToValueAtTime(110, t + 2.1);
      noise(t, 2.3).connect(lp).connect(g).connect(dst);
      g.gain.setValueAtTime(.16, t); g.gain.linearRampToValueAtTime(0, t + 2.2);
      const m = osc('sine', 118, t, 2), mg = gain(0);
      m.frequency.setValueAtTime(118, t); m.frequency.exponentialRampToValueAtTime(52, t + 1.9);
      mg.gain.setValueAtTime(.05, t); mg.gain.linearRampToValueAtTime(0, t + 1.9);
      m.connect(mg).connect(dst);
    }
  };
  // ---- phantoms: the song from tonight's session (unchanged from the 2D build)
  function vowel(dst, t, f0, F) {
    const o = osc('sawtooth', f0, t, 2.1);
    o.frequency.setValueAtTime(f0 * .96, t); o.frequency.linearRampToValueAtTime(f0, t + .18);
    const vib = osc('sine', 5.3, t, 2.1), vg = gain(f0 * .013); vib.connect(vg).connect(o.frequency);
    const g = gain(0);
    F.forEach((f, i) => o.connect(filt('bandpass', f, [6, 9, 12][i])).connect(gain([2.2, 1.2, .45][i])).connect(g));
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(.5, t + .24); g.gain.setValueAtTime(.42, t + .9); g.gain.linearRampToValueAtTime(0, t + 1.95);
    g.connect(dst);
  }
  function piano(dst, t, f, amp) {
    for (let k = 1; k <= 7; k++) {
      const o = osc('sine', f * k * Math.sqrt(1 + .0003 * k * k), t, 3.4), g = gain(0), dec = 3.2 / (1 + .4 * (k - 1));
      g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(amp / Math.pow(k, 1.25), t + .005); g.gain.exponentialRampToValueAtTime(.0003, t + dec);
      o.connect(g).connect(dst);
    }
  }
  const BPM = 76, BEAT = 60 / BPM, BAR = BEAT * 4;
  const NOTE = { A3: 220, Bb3: 233.08, C4: 261.63, D4: 293.66, E4: 329.63, F4: 349.23, G4: 392, A4: 440 };
  const MELODY = ['D4', 'F4', 'E4', 'D4', 'C4', 'D4', 'A3', 'C4', 'D4', 'F4', 'G4', 'F4', 'E4', 'D4', 'C4', 'D4'].map(n => NOTE[n]);
  const CHORDS = [[146.83, 174.61, 220], [116.54, 146.83, 174.61], [174.61, 220, 261.63], [130.81, 164.81, 196]];
  let songT0 = 0, melI = 0;
  const barNow = t => Math.max(0, Math.floor((t - songT0) / BAR)) % 4;
  const grid = (t, div) => songT0 + Math.ceil((t - songT0) / div - 1e-6) * div;
  const FRAG = {
    ah(d, t) { vowel(d, t, MELODY[melI++ % MELODY.length], [800, 1150, 2900]); },
    oo(d, t) { vowel(d, t, MELODY[melI++ % MELODY.length], [350, 620, 2700]); },
    breath(d, t) {
      const g = gain(0); noise(t, .8).connect(filt('bandpass', 1300, .7)).connect(filt('highpass', 450)).connect(g).connect(d);
      g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(.45, t + .55); g.gain.linearRampToValueAtTime(0, t + .68);
    },
    piano(d, t) { piano(d, t, CHORDS[barNow(t)][2] * 2, .22); },
    chord(d, t) { const c = CHORDS[barNow(t)]; c.forEach((f, i) => piano(d, t + i * .05, f * 2, [.16, .13, .12][i])); },
    count(d, t) {
      for (let i = 0; i < 3; i++) {
        const tt = t + i * BEAT, g = gain(0);
        noise(tt, .05).connect(filt('bandpass', 3200, 2.5)).connect(g).connect(d);
        g.gain.setValueAtTime(.7, tt); g.gain.exponentialRampToValueAtTime(.001, tt + .035);
        const o = osc('sine', 1900, tt, .03), og = gain(.08); o.connect(og).connect(d);
      }
    }
  };
  const SEQ = [['ah', 'breath', 'oo', 'ah'], ['ah', 'piano', 'oo', 'chord', 'ah', 'piano'], ['ah', 'chord', 'oo', 'count', 'ah', 'piano', 'chord']];
  function kick(d, t) {
    const o = osc('sine', 110, t, .45), g = gain(0);
    o.frequency.setValueAtTime(110, t); o.frequency.exponentialRampToValueAtTime(42, t + .3);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(.9, t + .004); g.gain.exponentialRampToValueAtTime(.001, t + .42);
    o.connect(g).connect(d);
  }
  function hat(d, t, a) {
    const g = gain(0); noise(t, .06).connect(filt('highpass', 7500)).connect(g).connect(d);
    g.gain.setValueAtTime(a, t); g.gain.exponentialRampToValueAtTime(.001, t + .045);
  }
  function snare(d, t) {
    const g = gain(0); noise(t, .22).connect(filt('bandpass', 1900, .8)).connect(g).connect(d);
    g.gain.setValueAtTime(.5, t); g.gain.exponentialRampToValueAtTime(.001, t + .2);
    const o = osc('triangle', 190, t, .12), og = gain(0); og.gain.setValueAtTime(.25, t); og.gain.exponentialRampToValueAtTime(.001, t + .1); o.connect(og).connect(d);
  }
  function bass(d, t, f) {
    const o = osc('triangle', f / 2, t, BEAT * 1.9), g = gain(0);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(.5, t + .02); g.gain.setTargetAtTime(0, t + BEAT * 1.2, .15);
    o.connect(filt('lowpass', 500)).connect(g).connect(d);
  }
  const PH_H = 1.55;  // a singer's mouth
  function playReal(src) { if (!ac) return; const t = ac.currentTime + .01; SND[src.snd](place(src.u, src.v, { dry: 1, wet: .07, h: src.h }), t); }
  function playFrag(name, u, v, wetter, t) {
    if (!ac) return;
    FRAG[name](place(u, v, { dry: wetter ? .1 : .22, wet: wetter ? 1.1 : .9, lpMax: 3200, gain: .9, h: PH_H }), t || ac.currentTime + .01);
  }

  // ------------------------------------------------------------------ 3D scene
  const renderer = new WebGLRenderer({ canvas: cv, antialias: true, powerPreference: 'high-performance' });
  renderer.setClearColor(0x07090c, 1);
  const scene = new Scene();
  scene.fog = new Fog(0x07090c, 5.5, 15);
  const cam = new PerspectiveCamera(62, 1, .05, 60);
  cam.rotation.order = 'YXZ';
  const fadeMats = [];                       // room line materials, faded in the ending
  const lineMat = (color, op = 1, extra = {}) => { const m = new LineBasicMaterial({ color, transparent: true, opacity: op, ...extra }); m.userData.base = op; fadeMats.push(m); return m; };
  const dashMat = (color, op = 1, d = .08, g = .1) => { const m = new LineDashedMaterial({ color, dashSize: d, gapSize: g, transparent: true, opacity: op }); m.userData.base = op; fadeMats.push(m); return m; };
  const FILL = new MeshBasicMaterial({ color: C.fill, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1, side: DoubleSide });
  const OBJ = lineMat(C.obj, 1), DIM = lineMat(C.line, 1), WARM = lineMat(C.warm, .8);
  const hitMeshes = [];
  function solid(geom, mat = OBJ, parent = scene, hit = true, thr = 24) {
    const g = new Group();
    const m = new Mesh(geom, FILL); g.add(m); if (hit) hitMeshes.push(m);
    g.add(new LineSegments(new EdgesGeometry(geom, thr), mat));
    parent.add(g); return g;
  }
  function segs(pts, mat, parent = scene, dashed = false) {
    const geo = new BufferGeometry(); geo.setAttribute('position', new Float32BufferAttribute(pts, 3));
    const l = new LineSegments(geo, mat); if (dashed) l.computeLineDistances(); parent.add(l); return l;
  }
  function polyline(pts, mat, parent = scene, dashed = false) {
    const geo = new BufferGeometry().setFromPoints(pts.map(p => new Vector3(...p)));
    const l = new Line(geo, mat); if (dashed) l.computeLineDistances(); parent.add(l); return l;
  }
  const circlePts = (r, n = 48, y = 0) => Array.from({ length: n + 1 }, (_, i) => { const a = i / n * Math.PI * 2; return [Math.cos(a) * r, y, Math.sin(a) * r]; });

  // shell: floor, ceiling, walls (front wall has the control-room window)
  const X0 = -RL / 2, X1 = RL / 2, Z0 = -RS / 2, Z1 = RS / 2;
  { const f = new Mesh(new PlaneGeometry(RL, RS), FILL); f.rotation.x = -Math.PI / 2; scene.add(f); hitMeshes.push(f); }
  { const c = new Mesh(new PlaneGeometry(RL, RS), FILL); c.rotation.x = Math.PI / 2; c.position.y = RH; scene.add(c); hitMeshes.push(c); }
  // floor grid, 60 cm, like the plan's paper
  { const p = []; for (let x = X0 + .6; x < X1 - .01; x += .6) p.push(x, .002, Z0, x, .002, Z1); for (let z = Z0 + .6; z < Z1 - .01; z += .6) p.push(X0, .002, z, X1, .002, z); segs(p, lineMat(C.line, .55)); }
  const WIN = { x0: wx(.40), x1: wx(.62), y0: .95, y1: 2.25 };
  { // front wall with window hole
    const s = new Shape(); s.moveTo(X0, 0); s.lineTo(X1, 0); s.lineTo(X1, RH); s.lineTo(X0, RH); s.closePath();
    const h = new Path(); h.moveTo(WIN.x0, WIN.y0); h.lineTo(WIN.x1, WIN.y0); h.lineTo(WIN.x1, WIN.y1); h.lineTo(WIN.x0, WIN.y1); h.closePath(); s.holes.push(h);
    const g = solid(new ShapeGeometry(s), OBJ); g.position.z = Z0;
  }
  { const w = solid(new PlaneGeometry(RL, RH), OBJ); w.position.set(0, RH / 2, Z1); }
  { const w = solid(new PlaneGeometry(RS, RH), OBJ); w.rotation.y = Math.PI / 2; w.position.set(X0, RH / 2, 0); }
  { const w = solid(new PlaneGeometry(RS, RH), OBJ); w.rotation.y = Math.PI / 2; w.position.set(X1, RH / 2, 0); }
  // window: double glass + frame
  segs([WIN.x0, WIN.y0, Z0 + .04, WIN.x1, WIN.y0, Z0 + .04, WIN.x0, WIN.y1, Z0 + .04, WIN.x1, WIN.y1, Z0 + .04,
    WIN.x0, WIN.y0, Z0 - .12, WIN.x1, WIN.y0, Z0 - .12, WIN.x0, WIN.y1, Z0 - .12, WIN.x1, WIN.y1, Z0 - .12], OBJ);
  { const gl = new Mesh(new PlaneGeometry(WIN.x1 - WIN.x0, WIN.y1 - WIN.y0), new MeshBasicMaterial({ color: C.real, transparent: true, opacity: .035, depthWrite: false })); gl.position.set((WIN.x0 + WIN.x1) / 2, (WIN.y0 + WIN.y1) / 2, Z0 - .04); scene.add(gl); hitMeshes.push(gl); }
  // the control room behind the glass: warm, empty, the engineer's chair turned away
  {
    const CZ = Z0 - 3.2, cr = new Group(); scene.add(cr);
    const p = [];
    const box = (x0, x1, y0, y1, z0, z1) => { [[x0, y0, z0, x1, y0, z0], [x1, y0, z0, x1, y1, z0], [x1, y1, z0, x0, y1, z0], [x0, y1, z0, x0, y0, z0], [x0, y0, z1, x1, y0, z1], [x1, y0, z1, x1, y1, z1], [x1, y1, z1, x0, y1, z1], [x0, y1, z1, x0, y0, z1], [x0, y0, z0, x0, y0, z1], [x1, y0, z0, x1, y0, z1], [x1, y1, z0, x1, y1, z1], [x0, y1, z0, x0, y1, z1]].forEach(s => p.push(...s)); };
    box(-3, 3.2, 0, RH, CZ, Z0 - .15);                 // room
    box(-1.6, 1.8, 0, .78, Z0 - 1.9, Z0 - 1.1);        // console body
    for (let i = 0; i < 16; i++) { const x = -1.5 + i * .205; p.push(x, .8, Z0 - 1.85, x, .8, Z0 - 1.2); } // channel strips
    box(-1.35, -.85, .95, 1.3, Z0 - 2.1, Z0 - 1.85); box(1.05, 1.55, .95, 1.3, Z0 - 2.1, Z0 - 1.85); // monitors
    box(-.3, .3, 0, .5, Z0 - 2.9, Z0 - 2.3); p.push(-.3, .5, Z0 - 2.9, -.3, 1.1, Z0 - 2.9, .3, .5, Z0 - 2.9, .3, 1.1, Z0 - 2.9, -.3, 1.1, Z0 - 2.9, .3, 1.1, Z0 - 2.9); // chair, back to us
    box(2.3, 3.0, 0, 1.9, Z0 - 2.8, Z0 - .6);          // rack
    for (let i = 1; i < 8; i++) p.push(2.3, i * .22, Z0 - .6, 2.3, i * .22, Z0 - 2.8);
    segs(p, WARM, cr);
  }
  // REC light above the glass
  const recLight = new Mesh(new BoxGeometry(.34, .09, .03), new MeshBasicMaterial({ color: C.ph, transparent: true, opacity: .85 }));
  recLight.position.set((WIN.x0 + WIN.x1) / 2, WIN.y1 + .28, Z0 + .03); scene.add(recLight);
  // door on the left wall
  segs([X0 + .01, 0, wz(.56), X0 + .01, 2.1, wz(.56), X0 + .01, 2.1, wz(.56), X0 + .01, 2.1, wz(.70), X0 + .01, 2.1, wz(.70), X0 + .01, 0, wz(.70)], OBJ);
  // acoustic panels
  { const p = [];
    const panel = (ax, a0, a1, y0, y1, fixed) => { const pts = ax === 'x' ? [[fixed, y0, a0], [fixed, y0, a1], [fixed, y1, a1], [fixed, y1, a0]] : [[a0, y0, fixed], [a1, y0, fixed], [a1, y1, fixed], [a0, y1, fixed]]; for (let i = 0; i < 4; i++) p.push(...pts[i], ...pts[(i + 1) % 4]); };
    [-2.2, -.9, .4].forEach(z => panel('x', z, z + 1.05, .9, 2.5, X1 - .02));
    [-2.2, 1.5].forEach(z => panel('x', z, z + 1.05, .9, 2.5, X0 + .02));
    [-3.9, -2.6, 2.0, 3.3].forEach(x => panel('z', x, x + 1.05, .9, 2.5, Z1 - .02));
    for (let i = 0; i < 6; i++) { const x = -3.6 + i * 1.45; panel('z', x, x + 1.1, 2.8, 3.2, Z0 + .02); }
    segs(p, lineMat(C.obj, .5));
  }
  // drum rug (dashed, as in the plan)
  polyline([[wx(.62), .004, wz(.06)], [wx(.97), .004, wz(.06)], [wx(.97), .004, wz(.46)], [wx(.62), .004, wz(.46)], [wx(.62), .004, wz(.06)]], dashMat(C.line, 1, .12, .18), scene, true);

  // grand piano (outline from the 2D plan, extruded)
  {
    const s = new Shape(), P = (u, v) => [wx(u), -wz(v)];
    s.moveTo(...P(.085, .12)); s.lineTo(...P(.35, .12));
    s.bezierCurveTo(...P(.385, .12), ...P(.37, .26), ...P(.30, .29));
    s.bezierCurveTo(...P(.24, .32), ...P(.20, .33), ...P(.17, .41));
    s.lineTo(...P(.085, .41)); s.closePath();
    const body = solid(new ExtrudeGeometry(s, { depth: .3, bevelEnabled: false, curveSegments: 18 }));
    body.rotation.x = -Math.PI / 2; body.position.y = .72;
    const lid = new Group(); lid.position.set(0, 1.03, wz(.12)); scene.add(lid);
    const lg = solid(new ExtrudeGeometry(s, { depth: .02, bevelEnabled: false, curveSegments: 18 }), OBJ, lid);
    lg.rotation.x = -Math.PI / 2; lg.position.z = -wz(.12); lid.rotation.x = -.55;
    polyline([[wx(.24), 1.03, wz(.33)], [wx(.24), 1.55, wz(.22)]], OBJ);                         // prop stick
    [[.11, .16], [.11, .38], [.32, .2]].forEach(([u, v]) => solid(new CylinderGeometry(.05, .04, .72, 8), OBJ).position.set(wx(u), .36, wz(v)));
    solid(new BoxGeometry(.16, .1, wz(.39) - wz(.14))).position.set(wx(.077), .78, (wz(.14) + wz(.39)) / 2); // keys
    const bench = solid(new BoxGeometry(.36, .5, .8)); bench.position.set(wx(.041), .25, wz(.27));
  }
  // drum kit
  const srcMats = {};
  {
    const drum = (u, v, r, h, y, tilt = 0) => { const d = solid(new CylinderGeometry(r, r, h, 28), OBJ); d.position.set(wx(u), y, wz(v)); d.rotation.x = tilt; return d; };
    const kickD = drum(.80, .25, .3, .42, .3); kickD.rotation.x = Math.PI / 2;
    drum(.765, .17, .16, .24, .82, .35); drum(.835, .17, .16, .24, .82, .35);
    drum(.73, .335, .18, .14, .62);
    drum(.87, .335, .22, .38, .4);
    drum(.79, .41, .16, .5, .25);                                      // throne
    const cymbal = (u, v, r, y, mat, tilt = .12) => {
      const c = solid(new CylinderGeometry(r * .14, r, .05, 32), mat, scene, true, 10); c.position.set(wx(u), y, wz(v)); c.rotation.z = tilt;
      polyline([[wx(u), 0, wz(v)], [wx(u), y - .04, wz(v)]], mat);
      segs([wx(u), .005, wz(v), wx(u) + .22, .005, wz(v) + .12, wx(u), .005, wz(v), wx(u) - .22, .005, wz(v) + .12, wx(u), .005, wz(v), wx(u), .005, wz(v) - .24], mat);
      return c;
    };
    cymbal(.685, .26, .18, .9); cymbal(.685, .26, .18, .86, OBJ, 0);   // hi-hat
    cymbal(.70, .12, .27, 1.38, OBJ, -.2);                              // crash
    srcMats.cym = lineMat(C.obj, 1);
    cymbal(.905, .215, .3, SRC[0].h, srcMats.cym, .16);                 // ride — real source 01
  }
  // vocal mic on a boom, right in front of you
  {
    const x = wx(MIC.u), z = wz(MIC.v);
    segs([x, .005, z, x + .25, .005, z + .14, x, .005, z, x - .25, .005, z + .14, x, .005, z, x, .005, z - .28, x, 0, z, x, 1.2, z, x, 1.2, z, x + .1, 1.44, z - .32], OBJ);
    const cap = solid(new CylinderGeometry(.035, .035, .16, 14)); cap.position.set(x + .1, 1.44, z - .4); cap.rotation.x = Math.PI / 2;
    polyline(circlePts(.09, 24).map(([a, , b]) => [x + .1 + a, 1.44 + b, z - .5]), lineMat(C.obj, .6)); // pop filter
  }
  // music stands: one real source, one that never makes a sound
  const stand = (u, v, mat) => {
    const x = wx(u), z = wz(v);
    segs([x, .005, z, x + .2, .005, z + .1, x, .005, z, x - .2, .005, z + .1, x, .005, z, x, .005, z - .22, x, 0, z, x, 1.0, z], mat);
    const d = solid(new BoxGeometry(.5, .34, .02), mat); d.position.set(x, 1.14, z + .02); d.rotation.x = -.45; return d;
  };
  srcMats.stand = lineMat(C.obj, 1); stand(SRC[3].u, SRC[3].v, srcMats.stand);
  stand(.228, .585, OBJ);
  // chair — real source 02
  {
    srcMats.chair = lineMat(C.obj, 1);
    const x = wx(SRC[1].u), z = wz(SRC[1].v), ch = new Group(); ch.position.set(x, 0, z); ch.rotation.y = .5; scene.add(ch);
    solid(new BoxGeometry(.46, .05, .44), srcMats.chair, ch).position.set(0, .46, 0);
    solid(new BoxGeometry(.46, .42, .04), srcMats.chair, ch).position.set(0, .7, .22);
    [[-.2, -.19], [.2, -.19], [-.2, .19], [.2, .19]].forEach(([a, b]) => solid(new BoxGeometry(.03, .46, .03), srcMats.chair, ch).position.set(a, .23, b));
  }
  // AC vent high on the back wall — real source 03
  {
    srcMats.ac = lineMat(C.obj, 1);
    const v = solid(new BoxGeometry(1.0, .28, .07), srcMats.ac); v.position.set(wx(SRC[2].u), SRC[2].h, Z1 - .04);
    const p = []; for (let i = 1; i < 9; i++) { const x = wx(SRC[2].u) - .5 + i * .111; p.push(x, SRC[2].h - .12, Z1 - .08, x, SRC[2].h + .12, Z1 - .08); }
    segs(p, srcMats.ac);
  }
  // wall box + cables on the floor
  {
    solid(new BoxGeometry(.06, .3, .4)).position.set(X1 - .03, .35, wz(.7));
    const cable = (a, b, c, d) => { const pts = []; for (let i = 0; i <= 30; i++) { const t = i / 30, m = 1 - t; const u = m * m * m * a[0] + 3 * m * m * t * b[0] + 3 * m * t * t * c[0] + t * t * t * d[0], v = m * m * m * a[1] + 3 * m * m * t * b[1] + 3 * m * t * t * c[1] + t * t * t * d[1]; pts.push([wx(u), .006, wz(v)]); } polyline(pts, DIM); };
    cable([MIC.u, MIC.v], [.62, .86], [.86, .62], [.975, .69]);
    cable([.80, .31], [.86, .55], [.93, .60], [.975, .71]);
    cable([.30, .29], [.48, .36], [.60, .48], [.975, .70]);
  }

  // ---- phantom mic (dashed pink stand + capsule), one shared geometry
  const ghostGeo = (() => {
    const p = [];
    [[.22, .12], [-.22, .12], [0, -.25]].forEach(([a, b]) => p.push(0, .005, 0, a, .005, b));
    p.push(0, 0, 0, 0, 1.25, 0, 0, 1.25, 0, .1, 1.47, -.3);
    const cp = circlePts(.045, 12);
    for (let i = 0; i < 12; i++) { p.push(.1 + cp[i][0], 1.47 + cp[i][2], -.36, .1 + cp[i + 1][0], 1.47 + cp[i + 1][2], -.36); p.push(.1 + cp[i][0], 1.47 + cp[i][2], -.48, .1 + cp[i + 1][0], 1.47 + cp[i + 1][2], -.48); }
    [[0, .045], [0, -.045], [.045, 0], [-.045, 0]].forEach(([a, b]) => p.push(.1 + a, 1.47 + b, -.36, .1 + a, 1.47 + b, -.48));
    const g = new BufferGeometry(); g.setAttribute('position', new Float32BufferAttribute(p, 3)); return g;
  })();
  function ghostObj(g) {
    const m = new LineDashedMaterial({ color: C.ph, dashSize: .05, gapSize: .05, transparent: true, opacity: 0 });
    const l = new LineSegments(ghostGeo, m); l.computeLineDistances();
    l.position.set(wx(g.u), 0, wz(g.v)); l.rotation.y = bearing(g) + rand(-.4, .4);
    scene.add(l); return l;
  }
  // ---- rings: camera-facing circles at the sound's position
  const ringGeo = (() => { const g = new BufferGeometry().setFromPoints(circlePts(1, 64).map(([a, , b]) => new Vector3(a, b, 0))); return g; })();
  function ringObjs(r) {
    const grp = new Group(); grp.position.set(wx(r.u), r.h, wz(r.v)); grp.renderOrder = 10;
    for (let k = 0; k < 3; k++) {
      const m = r.kind === 'ph' ? new LineDashedMaterial({ color: C.ph, dashSize: .12, gapSize: .14, transparent: true, opacity: 0, depthTest: false })
        : new LineBasicMaterial({ color: r.kind === 'ping' ? C.obj : C.real, transparent: true, opacity: 0, depthTest: false });
      const l = new Line(ringGeo, m); if (r.kind === 'ph') l.computeLineDistances(); l.renderOrder = 10; grp.add(l);
    }
    scene.add(grp); return grp;
  }
  function dropObj(o) { if (!o) return; scene.remove(o); o.traverse(c => { if (c.material) c.material.dispose(); }); }

  // ------------------------------------------------------------------ camera / look
  let yaw = 0, pitch = -.06, tYaw = 0, tPitch = -.06, camMode = 'title', camT = 0;
  const TITLE_POS = new Vector3(wx(.93), 2.75, wz(.94));
  const tmpV = new Vector3();
  function lookYawPitchAt(from, to) { tmpV.subVectors(to, from); return { y: Math.atan2(-tmpV.x, -tmpV.z), p: Math.atan2(tmpV.y, Math.hypot(tmpV.x, tmpV.z)) }; }
  const TITLE_LOOK = lookYawPitchAt(TITLE_POS, new Vector3(wx(.42), .9, wz(.3)));
  function camUpdate(dt) {
    camT += dt / SPEED;   // camera moves in real time
    if (camMode === 'title') {
      const s = reduce ? 0 : Math.sin(camT * .12);
      cam.position.copy(TITLE_POS).add(tmpV.set(s * .5, 0, 0));
      cam.rotation.set(TITLE_LOOK.p, TITLE_LOOK.y + s * .08, 0);
    } else if (camMode === 'enter') {
      const k = reduce ? 1 : clamp(camT / 3.2, 0, 1), e = k < .5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
      cam.position.lerpVectors(TITLE_POS, EARW, e);
      cam.rotation.set(MathUtils.lerp(TITLE_LOOK.p, pitch, e), MathUtils.lerp(TITLE_LOOK.y, yaw, e), 0);
      if (k >= 1) camMode = 'free';
    } else {
      yaw += wrapA(tYaw - yaw) * Math.min(1, dt / SPEED * 14); pitch += (tPitch - pitch) * Math.min(1, dt / SPEED * 14);
      cam.position.copy(EARW); cam.rotation.set(pitch, yaw, 0);
    }
    cam.updateMatrixWorld();
  }
  function turnTo(u, v, h) { const l = lookYawPitchAt(EARW, new Vector3(wx(u), h, wz(v))); tYaw = yaw + wrapA(l.y - yaw); tPitch = clamp(l.p, -.75, .5); }

  // ------------------------------------------------------------------ layout
  let W = 0, H = 0, dpr = 1;
  function layout() {
    dpr = Math.min(devicePixelRatio || 1, 2);
    W = innerWidth; H = innerHeight;
    renderer.setPixelRatio(dpr); renderer.setSize(W, H, false);
    fx.width = Math.round(W * dpr); fx.height = Math.round(H * dpr);
    cam.aspect = W / H; cam.fov = W / H < .9 ? 78 : W / H < 1.3 ? 68 : 60; cam.updateProjectionMatrix();
  }

  // ------------------------------------------------------------------ state (same logic as the 2D build)
  let state = 'title', gt = 0, stT = 0;
  let take = 1, clock = 30, ruinedT = 0;
  let calIdx = 0, found = new Set(), cur = null, nextEmit = 0, emits = 0;
  let ghostsMade = 0, lastClick = 0, autoSpawn = 0, stageNext = -1;
  let seqI = 0, clean = 0, bestClean = 0, hintI = 0, fbClicks = 0, playStart = 0, endTime = 0, turnHint = false;
  let nextStep = 0, stepI = 0;
  const rings = [], ghosts = [];
  let lvl = .1, ghostFade = 1, playP = 0, wave = null, roomA = .55;
  const kb = { on: false };
  const stageEl = $('#stage'), goalEl = $('#goal'), goalL = $('#goal-l'), goalV = $('#goal-v'), goalBar = $('#goal-bar');
  const interEl = $('#inter');
  const KIT = { u: .80, v: .25 }, PNO = { u: .22, v: .25 };
  const CLEAN_NEED = 10;

  function say(text, faint) {
    lineEl.textContent = text || '';
    lineEl.classList.toggle('show', !!text);
    lineEl.classList.toggle('faint', !!faint);
  }
  let interTimer = 0;
  function inter(n, h, p, phantom) {
    $('#inter-n').textContent = n; $('#inter-h').textContent = h; $('#inter-p').textContent = p;
    interEl.classList.toggle('ph', !!phantom);
    interEl.classList.add('show');
    clearTimeout(interTimer); interTimer = setTimeout(() => interEl.classList.remove('show'), reduce ? 3600 : 3000);
  }
  function setStage(n, name) { stageEl.innerHTML = n ? `<b>${n} / 03</b> · ${name}` : (name || ''); }
  function setGoal(label, value, frac, cls) {
    goalEl.hidden = !label; if (!label) return;
    goalL.textContent = label; goalV.textContent = value;
    goalBar.style.width = (clamp(frac, 0, 1) * 100).toFixed(1) + '%';
    goalEl.className = 'goal' + (cls ? ' ' + cls : '');
  }
  function go(s) {
    state = s; stT = 0;
    if (s === 'opening') {
      recEl.className = 'hud-rec on'; say('Drag to look around. Click where you hear something.');
      setStage('', 'Room tone · 3:07 a.m.'); setGoal('');
      if (ac) setTarget(humG.gain, 1, .8);
    }
    if (s === 'calibrate') {
      calIdx = 0; cur = SRC[0]; nextEmit = 3.3; emits = 0; turnHint = false;
      setStage('01', 'Calibrate');
      inter('01 / 03', 'Calibrate', 'Every sound in this room has a source. Find all four. Some are behind you.');
      say('Drag to look around. Click where you hear something.');
    }
    if (s === 'phantoms') {
      nextEmit = 3.2; seqI = 0;
      if (ac) { songT0 = ac.currentTime + 3.2; melI = 0; }
      setStage('02', 'Phantoms');
      inter('02 / 03', 'Phantoms', 'The band left an hour ago. Someone is still singing. Find them.', true);
      say('');
    }
    if (s === 'feedback') {
      lastClick = 0; autoSpawn = 0; hintI = 0; clean = 0; bestClean = 0; fbClicks = 0;
      ghosts.forEach(g => { g.next = rand(.3, 1.6); g.life = 1; });
      if (ac) { nextStep = grid(ac.currentTime + .5, BEAT / 2); stepI = Math.round((nextStep - songT0) / (BEAT / 2)); }
      setStage('03', 'Feedback');
      inter('03 / 03', 'Get a clean take', 'Ten seconds of the empty room. No voices, no song. Then you can go home.', true);
      say('');
    }
    if (s === 'ending') {
      endTime = gt;
      recEl.className = 'hud-rec clean'; say('');
      setStage('', 'Clean take');
      setGoal('Clean', CLEAN_NEED.toFixed(1) + ' / ' + CLEAN_NEED.toFixed(1) + ' s', 1, 'done');
      takeEl.textContent = 'Take ' + take + ' · clean';
      if (ac) { setTarget(droneG.gain, 0, .8); setTarget(fbGain.gain, 0, .6); }
      wave = Array.from({ length: 360 }, (_, i) => { let s = 0; for (let k = 0; k < 4; k++) s += Math.random(); return (s / 4 - .5) * (.6 + .4 * Math.sin(i * .05)); });
      tYaw = yaw + wrapA(0 - yaw); tPitch = -.02;      // turn back to the glass
    }
    if (s === 'credits') {
      creditsEl.hidden = false; creditsEl.classList.add('out');
      creditsEl.querySelector('#c-take').textContent = 'Take ' + take + ' · clean';
      $('#s-ph').textContent = ghostsMade;
      $('#s-take').textContent = take - 1;
      const secs = Math.round(endTime - playStart); $('#s-time').textContent = Math.floor(secs / 60) + ':' + String(secs % 60).padStart(2, '0');
      setStage(''); setGoal('');
      requestAnimationFrame(() => creditsEl.classList.remove('out'));
      setTimeout(() => $('#again').focus({ preventScroll: true }), 900);
    }
  }
  function reset() {
    rings.forEach(r => dropObj(r.obj)); ghosts.forEach(g => dropObj(g.obj));
    rings.length = ghosts.length = 0; found = new Set();
    Object.values(srcMats).forEach(m => m.color.setHex(C.obj));
    take = 1; clock = 30; ghostsMade = 0; ghostFade = 1; playP = 0; kb.on = false; stageNext = -1; calIdx = 0; cur = null; lastPhAudio = -1;
    playStart = gt; wave = null;
    recEl.querySelector('i').style.animationDuration = '';
    takeEl.textContent = 'Take 1';
    if (ac) { humG.gain.setValueAtTime(1, ac.currentTime); droneG.gain.setValueAtTime(0, ac.currentTime); fbGain.gain.setValueAtTime(0, ac.currentTime); }
    creditsEl.hidden = true;
    go('opening');
  }
  function start(withSound) {
    setSound(withSound);
    if (!ac) { initAudio(); if (ac) out.gain.value = soundOn ? .9 : 0; }
    if (ac && ac.state !== 'running') ac.resume();
    [titleEl, checkEl].forEach(el => { if (!el.hidden) { el.classList.add('out'); setTimeout(() => { el.hidden = true; }, 900); } });
    cv.focus({ preventScroll: true });
    yaw = tYaw = 0; pitch = tPitch = -.06;
    camMode = 'enter'; camT = 0;
    reset();
    const jump = Q.get('stage');
    if (jump === 'phantoms' || jump === 'feedback' || jump === 'ending') {
      camMode = 'free';
      SRC.forEach(s => { found.add(s.id); srcMats[s.id].color.setHex(C.real); });
      if (ac) songT0 = ac.currentTime;
      if (jump !== 'phantoms') for (let i = 0; i < 3; i++) addGhost(freeFloor(null, 0, 1.2));
      go(jump);
    }
  }

  // ---- sound check: left, right, behind
  const checkEl = $('#check');
  function beep(dx, dz, t) {
    _f.set(0, 0, -1).applyQuaternion(cam.quaternion); _f.y = 0; _f.normalize();
    const right = new Vector3(-_f.z, 0, _f.x);
    const pos = EARW.clone().addScaledVector(right, dx * 1.6).addScaledVector(_f, dz * 1.6);
    const g = gain(0), o = osc('sine', 1000, t, .5);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(.3, t + .01); g.gain.setValueAtTime(.3, t + .4); g.gain.linearRampToValueAtTime(0, t + .48);
    o.connect(g).connect(panner(pos.x, EARW.y, pos.z)).connect(dry);
  }
  let checkTimers = [];
  function runCheck() {
    if (!ac) return;
    if (ac.state !== 'running') ac.resume();
    updateListener();
    checkTimers.forEach(clearTimeout); checkTimers = [];
    const L = $('#k-l'), B = $('#k-b'), Rr = $('#k-r'), t = ac.currentTime + .15;
    beep(-1, 0, t); beep(1, 0, t + .9); beep(0, -1, t + 1.8);
    const on = (el, a) => checkTimers.push(setTimeout(() => el.classList.add('on'), a), setTimeout(() => el.classList.remove('on'), a + 500));
    on(L, 150); on(Rr, 1050); on(B, 1950);
  }
  function openCheck() {
    setSound(true);
    titleEl.classList.add('out'); setTimeout(() => { titleEl.hidden = true; }, 900);
    checkEl.hidden = false; checkEl.classList.add('out');
    requestAnimationFrame(() => checkEl.classList.remove('out'));
    setTimeout(runCheck, 350);
    setTimeout(() => $('#k-go').focus({ preventScroll: true }), 400);
  }

  function addRing(u, v, kind, o = {}) { rings.push({ u, v, h: o.h ?? PH_H, kind, t: o.delay ? -o.delay : 0, born: gt, str: o.str || 1, big: !!o.big, small: !!o.small, obj: null }); }
  function addGhost(p) { const g = { u: p.u, v: p.v, life: 1, born: gt, next: rand(.5, 2), jx: 0, jz: 0, decay: rand(4, 9) }; g.obj = ghostObj(g); ghosts.push(g); ghostsMade++; return g; }
  let lastPhAudio = -1;
  const loudness = () => ghosts.reduce((s, g) => s + g.life, 0);
  function emitPhantom(u, v, wetter) {
    const n = loudness(), layer = n < 4 ? 0 : n < 9 ? 1 : 2, seq = SEQ[layer];
    const name = seq[seqI++ % seq.length];
    let t = 0, delay = reduce ? 0 : .5;
    if (ac) {
      const now = ac.currentTime + .02;
      t = name === 'count' ? grid(now, BAR) : grid(now, state === 'feedback' ? BEAT / 2 : BEAT);
      if (!reduce) delay = (t - ac.currentTime) + .3;
    }
    if (gt - lastPhAudio > (ghosts.length > 12 ? .28 : .14)) { playFrag(name, u, v, wetter, t); lastPhAudio = gt; }
    addRing(u, v, 'ph', { delay });
  }
  function bandStep(i, t) {
    const n = loudness(), pos = i % 8, delay = reduce ? 0 : Math.max(0, t - ac.currentTime) + .25;
    if (n >= 5 && (pos === 0 || pos === 4 || (n >= 11 && pos === 5))) {
      kick(place(KIT.u, KIT.v, { dry: .25, wet: .8, lpMax: 2600, gain: .7, h: .3 }), t); addRing(KIT.u, KIT.v, 'ph', { delay, small: true, h: .3 });
    }
    if (n >= 8 && (pos === 2 || pos === 6)) snare(place(.73, .335, { dry: .2, wet: .9, lpMax: 3000, gain: .6, h: .62 }), t);
    if (n >= 11) hat(place(.685, .26, { dry: .2, wet: .7, lpMax: 4000, gain: .5, h: .9 }), t, pos % 2 ? .12 : .22);
    if (n >= 14 && (pos === 0 || pos === 4)) { bass(place(PNO.u, PNO.v, { dry: .3, wet: .7, lpMax: 1200, gain: .8, h: .9 }), t, CHORDS[barNow(t)][0]); if (pos === 0) addRing(PNO.u, PNO.v, 'ph', { delay, small: true, h: .9 }); }
  }

  // ------------------------------------------------------------------ input
  // A click is "listening there": the ray hits the room; the hit is turned back into the plan's (u, v).
  // Something counts as found if the click lands near it on the plan OR the ray points at it (angle).
  const ray = new Raycaster(), ndc = new Vector2();
  let lastRay = null;
  function aimed(q, r, h) {
    if (!lastRay) return false;
    tmpV.set(wx(q.u), h, wz(q.v)).sub(lastRay.origin);
    return tmpV.angleTo(lastRay.direction) < MathUtils.degToRad(r * 72);
  }
  const near = (p, q, r, h = PH_H) => dist(p, q) < r || aimed(q, r, h);
  function clickScreen(px, py) {
    if (!['opening', 'calibrate', 'phantoms', 'feedback'].includes(state)) return;
    ndc.set(px / W * 2 - 1, -(py / H) * 2 + 1);
    ray.setFromCamera(ndc, cam);
    lastRay = ray.ray.clone();
    const hit = ray.intersectObjects(hitMeshes, false)[0];
    let P = hit ? hit.point.clone() : lastRay.at(3, new Vector3());
    const p = toUV(P.x, P.z);
    click(p.u, p.v, P);
  }
  function click(u, v, P) {
    if (!['opening', 'calibrate', 'phantoms', 'feedback'].includes(state)) return;
    if (ac && ac.state !== 'running') ac.resume();
    const p = { u, v };
    const ping = () => rings.push({ u, v, h: P ? P.y : .02, kind: 'ping', t: 0, born: gt, str: 1, obj: null, small: true });

    if (state === 'opening' || state === 'calibrate') {
      if (state === 'calibrate' && cur && emits > 0 && near(p, cur, .11, cur.h)) {
        found.add(cur.id); srcMats[cur.id].color.setHex(C.real);
        addRing(cur.u, cur.v, 'real', { big: true, str: 1.4, h: cur.h });
        if (calIdx === 0) say('Found it. That one is real.');
        else if (calIdx === 1) say('');
        calIdx++; emits = 0;
        if (calIdx >= SRC.length) { cur = null; stageNext = gt + 2.6; say('Four sources. The room is calibrated.'); }
        else { cur = SRC[calIdx]; nextEmit = stT + 2.4; }
      } else {
        ping();
        if (state === 'calibrate' && emits > 0 && calIdx === 0) say('Nothing there. Listen again — left or right? in front or behind?', true);
      }
      return;
    }

    if (state === 'phantoms') {
      const hit = rings.filter(r => r.kind === 'ph' && !r.small && gt - r.born < 5.5 && near(p, r, .14)).sort((a, b) => dist(p, a) - dist(p, b))[0];
      if (hit && !ghosts.some(g => dist(g, hit) < .05)) {
        addGhost({ u: hit.u + rand(-.01, .01), v: hit.v + rand(-.015, .015) });
        addRing(hit.u, hit.v, 'ph', { big: true });
        playFrag('breath', hit.u, hit.v, true);
        say(['There is no one there. Only an outline.', 'Another one. Empty floor.', 'The song from tonight. It is still playing.'][Math.min(2, ghostsMade - 1)], ghostsMade < 3);
        if (ghostsMade >= 3) stageNext = gt + 2.2;
      } else {
        const realHit = SRC.find(s => near(p, s, .08, s.h));
        if (realHit) addRing(realHit.u, realHit.v, 'real', { str: .5, h: realHit.h }); else ping();
      }
      return;
    }

    if (state === 'feedback') {
      lastClick = stT; fbClicks++;
      take++; clock = 30; ruinedT = .45; clean = 0;
      ghosts.forEach(g => { g.life = 1; });
      const nearG = ghosts.find(g => near(p, g, .1, 1.3)) || rings.find(r => r.kind === 'ph' && gt - r.born < 2.5 && near(p, r, .12));
      const realHit = SRC.find(s => near(p, s, .07, s.h));
      if (nearG) {
        addRing(nearG.u, nearG.v, 'ph', { big: true });
        for (let i = 0; i < 2 && ghosts.length < 40; i++) { const g = addGhost(freeFloor(nearG, .6)); g.next = rand(.2, .9); }
        if (ac) playFrag(pick(['ah', 'oo', 'chord']), nearG.u, nearG.v, true, grid(ac.currentTime + .02, BEAT / 2));
      } else if (realHit) {
        addRing(realHit.u, realHit.v, 'real', { str: .6, h: realHit.h });
      } else if (ghosts.length < 40 && u > .06 && u < .94 && v > .08 && v < .92) {
        const g = addGhost(p); g.next = rand(.3, 1); addRing(u, v, 'ph');
      } else ping();
    }
  }
  // drag = look, click without dragging = listen there
  let down = null;
  cv.addEventListener('pointerdown', e => {
    e.preventDefault(); kb.on = false;
    down = { x: e.clientX, y: e.clientY, lx: e.clientX, ly: e.clientY, drag: false, id: e.pointerId };
    try { cv.setPointerCapture(e.pointerId); } catch (_) { }
  });
  cv.addEventListener('pointermove', e => {
    if (!down || e.pointerId !== down.id) return;
    const dx = e.clientX - down.lx, dy = e.clientY - down.ly; down.lx = e.clientX; down.ly = e.clientY;
    if (!down.drag && Math.hypot(e.clientX - down.x, e.clientY - down.y) > (e.pointerType === 'touch' ? 10 : 6)) { down.drag = true; cv.classList.add('dragging'); }
    if (down.drag && camMode === 'free') {
      const k = (e.pointerType === 'touch' ? .0065 : .0042) * (cam.fov / 60);
      tYaw += dx * k; tPitch = clamp(tPitch + dy * k, -.75, .5);
    }
  });
  const up = e => {
    if (!down || e.pointerId !== down.id) return;
    if (!down.drag) clickScreen(e.clientX, e.clientY);
    down = null; cv.classList.remove('dragging');
  };
  cv.addEventListener('pointerup', up);
  cv.addEventListener('pointercancel', () => { down = null; cv.classList.remove('dragging'); });
  cv.addEventListener('keydown', e => {
    const k = e.key, step = e.shiftKey ? .35 : .14;
    if (k.startsWith('Arrow') || 'adwsADWS'.includes(k) && k.length === 1) {
      e.preventDefault(); kb.on = true;
      if (k === 'ArrowLeft' || k === 'a' || k === 'A') tYaw += step;
      if (k === 'ArrowRight' || k === 'd' || k === 'D') tYaw -= step;
      if (k === 'ArrowUp' || k === 'w' || k === 'W') tPitch = clamp(tPitch + step * .6, -.75, .5);
      if (k === 'ArrowDown' || k === 's' || k === 'S') tPitch = clamp(tPitch - step * .6, -.75, .5);
    } else if (k === 'Enter' || k === ' ') { e.preventDefault(); kb.on = true; clickScreen(W / 2, H / 2); }
  });
  $('#go-snd').addEventListener('click', openCheck);
  $('#go-mute').addEventListener('click', () => start(false));
  $('#k-go').addEventListener('click', () => start(true));
  $('#k-again').addEventListener('click', runCheck);
  $('#again').addEventListener('click', () => { cv.focus({ preventScroll: true }); camMode = 'free'; reset(); });
  sndBtn.addEventListener('click', () => setSound(!soundOn));
  addEventListener('resize', layout);

  // ------------------------------------------------------------------ update
  const HINTS = [
    [22, 'Every click is a sound on the take.'],
    [38, 'The song only plays while you listen for it.'],
    [55, 'Hold still.']
  ];
  function update(dt) {
    gt += dt; stT += dt;
    if (stageNext > 0 && gt >= stageNext) { stageNext = -1; go(state === 'calibrate' ? 'phantoms' : state === 'phantoms' ? 'feedback' : state); }

    const recording = ['opening', 'calibrate', 'phantoms', 'feedback'].includes(state);
    if (recording) { clock -= dt; if (clock <= 0) { take++; clock = 30; } }
    if (ruinedT > 0) ruinedT -= dt;

    if (state === 'opening' && stT >= 3.4) go('calibrate');

    if (state === 'calibrate') {
      if (cur && stT >= nextEmit) {
        playReal(cur); emits++;
        addRing(cur.u, cur.v, 'real', { delay: reduce ? 0 : .4, str: emits > 3 ? 1.6 : 1, h: cur.h });
        nextEmit = stT + rand(3.1, 4.1);
        // after a few tries, a nudge for players who have not turned around yet
        const off = Math.abs(wrapA(bearing(cur) - yaw)) > .9;
        if (emits === 3 && off && !turnHint) { say(soundOn ? 'Not in front of you? Drag to turn around.' : 'Sound off: watch the edge of the screen. Drag to turn.', true); turnHint = true; }
      }
      setGoal('Sources', found.size + ' / 4', found.size / 4);
    }

    if (state === 'phantoms') {
      if (stT >= nextEmit && ghostsMade < 3) {
        const last = rings.filter(r => r.kind === 'ph').pop();
        let p; for (let i = 0; i < 6; i++) { p = freeFloor(null, 0, ghostsMade < 2 ? 1.0 : 2.2); if (!last || dist(p, last) > .3) break; }
        emitPhantom(p.u, p.v, false);
        nextEmit = stT + (ac ? BEAT * pick([4, 5, 6]) : rand(3.4, 4.6));
      }
      setGoal('Voices found', Math.min(3, ghostsMade) + ' / 3', Math.min(3, ghostsMade) / 3);
      if (stT > 16 && ghostsMade === 0 && !lineEl.classList.contains('show')) say('Pink means no source. Click where the voice was.', true);
    }

    if (state === 'feedback') {
      const idle = stT - lastClick;
      if (autoSpawn < 2 && stT > 4 + autoSpawn * 4.5) { autoSpawn++; const g = addGhost(freeFloor(pick(ghosts), .5)); g.next = .3; }
      for (const g of ghosts) {
        g.next -= dt;
        if (g.next <= 0) {
          emitPhantom(g.u, g.v, ghosts.length > 6);
          const n = ghosts.length; g.next = clamp(5.5 - .2 * n, 1.1, 5.5) * rand(.7, 1.35) * (1 + Math.max(0, idle - 2) * .4);
        }
        if (idle > 2.5) g.life -= dt / g.decay;
      }
      for (let i = ghosts.length - 1; i >= 0; i--) if (ghosts[i].life <= 0) { dropObj(ghosts[i].obj); ghosts.splice(i, 1); }
      const n = loudness();
      if (ac) {
        setTarget(droneG.gain, Math.min(7, n * .45), .4); setTarget(fbGain.gain, Math.min(.34, n * .022), .4);
        while (nextStep < ac.currentTime + .12) { bandStep(stepI++, nextStep); nextStep += BEAT / 2; }
      }
      clean = clamp(Math.min(idle, stT - 6), 0, CLEAN_NEED);
      bestClean = Math.max(bestClean, clean);
      setGoal('Clean', clean.toFixed(1) + ' / ' + CLEAN_NEED.toFixed(1) + ' s', clean / CLEAN_NEED, ruinedT > 0 ? 'reset' : '');
      if (hintI < HINTS.length && stT > HINTS[hintI][0] && bestClean < 6) { say(HINTS[hintI][1], hintI === 2); hintI++; }
      if (clean > 3 && lineEl.classList.contains('show') && hintI < 3) say('');
      const slow = clamp((stT - 30) / 40, 0, 1);
      recEl.querySelector('i').style.animationDuration = (1.6 + slow * 3.4) + 's';
      if (clean >= CLEAN_NEED) go('ending');
    }

    if (state === 'ending') {
      ghostFade = Math.max(0, 1 - stT / 3);
      if (stT > 3.5) {
        playP = clamp((stT - 3.5) / 12, 0, 1);
        if (ac && stT - dt <= 3.5) setTarget(humG.gain, 1.45, .6);
        clock = playP * 12;
      }
      if (stT > 16.5) go('credits');
    }

    for (let i = rings.length - 1; i >= 0; i--) {
      const r = rings[i];
      if (r.kind === 'ph' && !reduce) { r.acc = (r.acc || 0) + dt; if (r.acc >= 1 / 12) { r.t += r.acc; r.acc = 0; } }
      else r.t += dt;
      if (r.t > (r.kind === 'ph' ? 2.8 : r.kind === 'ping' ? .9 : 1.8)) { dropObj(r.obj); rings.splice(i, 1); }
    }

    let target = .12;
    for (const r of rings) if (r.t > 0 && r.kind !== 'ping') target += r.kind === 'real' ? .32 * Math.max(0, 1 - r.t / 1.2) : (r.small ? .1 : .22) * Math.max(0, 1 - r.t / 2);
    if (state === 'feedback') target += loudness() * .032;
    if (state === 'ending' || state === 'credits') target = .1 + (playP > 0 && playP < 1 ? .04 * Math.random() : 0);
    target = clamp(target, 0, 1);
    lvl += (target - lvl) * (target > lvl ? .45 : .05);
  }

  // ------------------------------------------------------------------ draw
  let lastHud = '';
  function hud() {
    const s = Math.max(0, Math.ceil(clock - 1e-6));
    const txt = state === 'ending' ? (playP > 0 ? '▶ 00:' + String(Math.floor(clock)).padStart(2, '0') : '00:30') : '00:' + String(s).padStart(2, '0');
    if (txt !== lastHud) { clockEl.textContent = txt; lastHud = txt; }
    if (state !== 'ending' && state !== 'credits' && state !== 'title') takeEl.textContent = 'Take ' + take;
    recEl.classList.toggle('ruined', ruinedT > 0);
    meterBar.style.height = (lvl * 100).toFixed(1) + '%';
    meterEl.classList.toggle('hot', lvl > .58);
    xhair.classList.toggle('show', kb.on && ['opening', 'calibrate', 'phantoms', 'feedback'].includes(state));
  }
  let jitT = 0;
  const proj = new Vector3();
  function syncScene(dt) {
    // room fades in the ending, dims behind the title card
    const tRoom = state === 'title' ? .6 : state === 'credits' ? .3 : state === 'ending' ? Math.max(.4, 1 - stT / 4) : 1;
    roomA += (tRoom - roomA) * Math.min(1, dt * 4);
    for (const m of fadeMats) m.opacity = m.userData.base * roomA;
    // REC light: blinks while recording, blue once the take is clean
    const recOn = ['opening', 'calibrate', 'phantoms', 'feedback'].includes(state);
    recLight.material.color.setHex(state === 'ending' || state === 'credits' ? C.real : recOn ? C.ph : 0x3a4556);
    const per = .8 * (state === 'feedback' ? 1 + clamp((stT - 30) / 40, 0, 1) * 2.1 : 1);   // slows down for players who never stop, like the HUD dot
    recLight.visible = !recOn || reduce || Math.floor(gt / per) % 2 === 0;
    // found sources glow a little when they sound
    for (const s of SRC) {
      const r = rings.find(r => r.kind === 'real' && r.u === s.u && r.v === s.v && r.t > 0);
      if (!found.has(s.id)) srcMats[s.id].color.setHex(r ? 0xaab6c6 : C.obj);
    }
    // phantoms: 12 fps stutter, as in 2D
    jitT += dt; const step = jitT > 1 / 12; if (step) jitT = 0;
    for (const g of ghosts) {
      if (step && !reduce) { g.jx = rand(-1, 1) * .025; g.jz = rand(-1, 1) * .025; }
      const born = clamp((gt - g.born) / .4, 0, 1);
      g.obj.position.set(wx(g.u) + g.jx, 0, wz(g.v) + g.jz);
      g.obj.material.opacity = clamp(g.life, 0, 1) * ghostFade * (reduce ? born : (born > .5 ? 1 : (Math.floor(gt * 12) % 2 ? .3 : .8)));
    }
    // rings
    for (const r of rings) {
      if (r.t <= 0) continue;
      if (!r.obj) r.obj = ringObjs(r);
      r.obj.quaternion.copy(cam.quaternion);
      const ds = clamp(r.obj.position.distanceTo(EARW) / 4, .3, 1.15);   // keep near rings from filling the screen
      r.obj.children.forEach((l, k) => {
        let rad, a;
        if (r.kind === 'real') { a = Math.max(0, 1 - r.t / 1.8) * (r.big ? 1 : .55) * Math.min(1.4, r.str) - k * .22; rad = (r.big ? .18 + r.t * .96 : .12 + r.t * .5) + k * .18; }
        else if (r.kind === 'ping') { a = k ? 0 : (1 - r.t / .9) * .7; rad = .06 * (1.4 + r.t * 1.5); }
        else { const sc = r.small ? .55 : 1; a = Math.max(0, 1 - r.t / 2.8) * (r.big ? .95 : r.small ? .38 : .5) * ghostFade - k * .2; rad = ((.12 + r.t * .42) + k * .21) * sc; }
        l.scale.setScalar(Math.max(.001, rad * (r.kind === 'ping' ? 1 : ds))); l.material.opacity = clamp(a, 0, 1);
      });
    }
  }
  function drawFx() {
    fctx.setTransform(dpr, 0, 0, dpr, 0, 0); fctx.clearRect(0, 0, W, H);
    // with sound off, sounds outside the view are marked at the screen edge
    if (!soundOn && ['calibrate', 'phantoms', 'feedback'].includes(state)) {
      for (const r of rings) {
        if (r.t <= 0 || r.kind === 'ping' || r.small) continue;
        proj.set(wx(r.u), r.h, wz(r.v)).applyMatrix4(cam.matrixWorldInverse);
        const behind = proj.z > 0;
        const c = proj.clone().applyMatrix4(cam.projectionMatrix);
        if (!behind && Math.abs(c.x) < .95 && Math.abs(c.y) < .95) continue;
        const left = behind ? proj.x < 0 : c.x < 0, y = clamp((1 - (behind ? 0 : c.y)) / 2 * H, 90, H - 110);
        const life = r.kind === 'ph' ? 1 - r.t / 2.8 : 1 - r.t / 1.8;
        fctx.globalAlpha = clamp(life, 0, 1); fctx.strokeStyle = r.kind === 'ph' ? CSS.ph : CSS.real; fctx.lineWidth = 2;
        const x = left ? 22 : W - 48, d = left ? -1 : 1;
        fctx.beginPath(); fctx.moveTo(x - d * 8, y - 12); fctx.lineTo(x + d * 4, y); fctx.lineTo(x - d * 8, y + 12); fctx.stroke();
      }
      fctx.globalAlpha = 1;
    }
    // playback of the clean take
    if (state === 'ending' && wave && stT > 3.2) {
      const S = Math.min(W, H), a = clamp((stT - 3.2) / .8, 0, 1), x0 = W * .5 - Math.min(W * .4, 520), x1 = W * .5 + Math.min(W * .4, 520), y0 = H * .5, amp = .05 * S, n = wave.length;
      fctx.globalAlpha = a; fctx.fillStyle = 'rgba(7,9,12,.8)'; fctx.fillRect(x0 - .03 * S, y0 - amp * 2.6, x1 - x0 + .06 * S, amp * 5.2);
      const px = x0 + (x1 - x0) * playP;
      fctx.lineWidth = 1;
      for (const [col, from, to] of [[CSS.ink, 0, playP], [CSS.line, playP, 1]]) {
        fctx.strokeStyle = col; fctx.beginPath();
        for (let i = Math.floor(from * (n - 1)); i <= Math.ceil(to * (n - 1)); i++) { const x = x0 + (x1 - x0) * i / (n - 1); fctx.moveTo(x, y0 - wave[i] * amp); fctx.lineTo(x, y0 + wave[i] * amp); }
        fctx.stroke();
      }
      fctx.strokeStyle = CSS.real; fctx.lineWidth = 1.5; fctx.beginPath(); fctx.moveTo(px, y0 - amp * 2); fctx.lineTo(px, y0 + amp * 2); fctx.stroke();
      fctx.fillStyle = CSS.real; fctx.font = `500 ${Math.max(10, S * .022)}px "IBM Plex Mono", monospace`;
      if ('letterSpacing' in fctx) fctx.letterSpacing = '3px';
      fctx.fillText('PLAYBACK · TAKE ' + take + ' · ROOM TONE', x0, y0 - amp * 2.6 - .02 * S);
      if ('letterSpacing' in fctx) fctx.letterSpacing = '0px';
      fctx.globalAlpha = 1;
    }
  }

  // ------------------------------------------------------------------ loop
  let last = performance.now();
  function frame(now) {
    const dt = Math.min(.05, (now - last) / 1000) * SPEED; last = now;
    if (state !== 'title') update(dt);
    camUpdate(dt);
    syncScene(dt);
    renderer.render(scene, cam);
    updateListener();
    drawFx(); hud();
    requestAnimationFrame(frame);
  }
  layout();
  requestAnimationFrame(frame);

  // test hooks (used for automated playtests; harmless for players)
  window.RT = {
    get state() { return state; },
    get info() { return { state, stT: +stT.toFixed(2), clean: +clean.toFixed(2), loud: +loudness().toFixed(1), take, found: [...found], cur: cur && cur.id, emits, ghosts: ghosts.length, ghostsMade, yaw: +yaw.toFixed(2), cam: camMode }; },
    start, click(u, v) { lastRay = null; click(u, v); },
    // turn toward a point, then click where it appears on screen (exercises the real raycast path)
    clickAt(u, v, h = PH_H) { turnTo(u, v, h); yaw = tYaw; pitch = tPitch; camMode = 'free'; camUpdate(0); proj.set(wx(u), h, wz(v)).project(cam); clickScreen((proj.x + 1) / 2 * W, (1 - proj.y) / 2 * H); },
    look(y, p = -.06) { tYaw = yaw = y; tPitch = pitch = p; },
    recentPhantom: () => { const r = rings.filter(r => r.kind === 'ph' && !r.small).pop(); return r && { u: r.u, v: r.v, h: r.h }; },
    ghost: () => ghosts[0] && { u: ghosts[0].u, v: ghosts[0].v },
    current: () => cur && { u: cur.u, v: cur.v, h: cur.h }
  };
})();
