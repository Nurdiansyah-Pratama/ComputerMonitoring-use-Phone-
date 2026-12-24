// Living, theme-specific audio-reactive background & beat visualizer for PhoneBox.
// Every visual theme has its own distinct music spectrum & beat-response personality:
//  - default       : Aurora nebula orbs + mirrored liquid soundwave ribbons + beat halo
//  - nothing       : OLED Glyph dot-matrix LED columns + falling Nothing Red peaks + expanding dot beat rings
//  - nothing-light : Matte paper center-out dot-matrix EQ + concentric ink & red beat ripples
//  - cyberpunk     : Night City 3D synthwave grid + neon cyan/magenta/yellow HUD bars + laser FFT + glitch beat flash
//  - macglass      : Sonoma/Sequoia fluid mesh + Siri-style layered harmonic silk light waves
//  - industrial    : CNC gunmetal blueprint grid + dual analog VU meter + safety-orange oscilloscope
//  - retro         : Classic CRT phosphor-green oscilloscope with trail + chunky 8-bit block spectrum
//  - midnight      : Audio-reactive starfield + expanding sonar beat rings + sapphire horizon wave
//  - warm          : Lo-Fi vinyl groove arcs + beat-triggered rising amber ember sparks + honey wave
//  - graphite      : Studio monochrome mirrored precision needle spectrum + crisp horizon reflection
//  - amoled        : 100% pure black when silent; razor-thin neon OLED edge equalizer only while music plays
import { api, D, streaming } from './main.js';

const DEFAULT_PALETTE = [
  [38, 198, 218],  // cyan-teal
  [99, 102, 241],  // indigo
  [168, 85, 247],  // violet
];

function lerp(a, b, t) { return a + (b - a) * t; }

function hslShift(rgb, deg) {
  let r = rgb[0] / 255, g = rgb[1] / 255, b = rgb[2] / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  let h = 0;
  const l = (max + min) / 2;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  if (d !== 0) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  h = (h + deg + 360) % 360;
  const s2 = Math.min(1, Math.max(s, 0.52));
  const l2 = Math.min(0.66, Math.max(l, 0.42));
  const c = (1 - Math.abs(2 * l2 - 1)) * s2;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l2 - c / 2;
  let rr = 0, gg = 0, bb = 0;
  if (h < 60) { rr = c; gg = x; }
  else if (h < 120) { rr = x; gg = c; }
  else if (h < 180) { gg = c; bb = x; }
  else if (h < 240) { gg = x; bb = c; }
  else if (h < 300) { rr = x; bb = c; }
  else { rr = c; bb = x; }
  return [Math.round((rr + m) * 255), Math.round((gg + m) * 255), Math.round((bb + m) * 255)];
}

/** Extracts 3 distinct vibrant RGB colors from an album art image. */
export function extractPalette(img) {
  try {
    const c = document.createElement('canvas');
    c.width = c.height = 24;
    const g = c.getContext('2d');
    g.drawImage(img, 0, 0, 24, 24);
    const d = g.getImageData(0, 0, 24, 24).data;
    const buckets = Array.from({ length: 12 }, () => ({ r: 0, g: 0, b: 0, w: 0 }));
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i], gg = d[i + 1], b = d[i + 2];
      const mx = Math.max(r, gg, b), mn = Math.min(r, gg, b), diff = mx - mn;
      if (mx < 28 || diff < 18) continue;
      let h = 0;
      if (mx === r) h = ((gg - b) / diff) % 6;
      else if (mx === gg) h = (b - r) / diff + 2;
      else h = (r - gg) / diff + 4;
      h = (h * 60 + 360) % 360;
      const idx = Math.floor(h / 30) % 12;
      const sat = diff / (mx || 1);
      const weight = (0.3 + sat * 1.6) * (0.4 + (mx / 255) * 0.8);
      const bk = buckets[idx];
      bk.r += r * weight;
      bk.g += gg * weight;
      bk.b += b * weight;
      bk.w += weight;
    }
    const ranked = buckets
      .map((bk, idx) => ({ idx, w: bk.w, rgb: bk.w > 0 ? [bk.r / bk.w, bk.g / bk.w, bk.b / bk.w] : null }))
      .filter((x) => x.rgb)
      .sort((a, b) => b.w - a.w);
    if (!ranked.length) return null;

    const norm = (rgb) => {
      const k = 225 / (Math.max(rgb[0], rgb[1], rgb[2]) || 1);
      return rgb.map((v) => Math.round(Math.min(255, v * k)));
    };
    const primary = norm(ranked[0].rgb);
    const secItem = ranked.find((x) => Math.min(Math.abs(x.idx - ranked[0].idx), 12 - Math.abs(x.idx - ranked[0].idx)) >= 2);
    const secondary = secItem ? norm(secItem.rgb) : hslShift(primary, 38);
    const accItem = ranked.find((x) =>
      Math.min(Math.abs(x.idx - ranked[0].idx), 12 - Math.abs(x.idx - ranked[0].idx)) >= 3 &&
      (!secItem || Math.min(Math.abs(x.idx - secItem.idx), 12 - Math.abs(x.idx - secItem.idx)) >= 2));
    const accent = accItem ? norm(accItem.rgb) : hslShift(primary, -45);
    return [primary, secondary, accent];
  } catch (_) {
    return null;
  }
}

export function initLiveBackground() {
  const canvas = document.getElementById('liveBg');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  let W = 0, H = 0, raf = 0, wakeTimer = 0, paused = false;
  let lastT = performance.now();
  let phase = 0;
  let paletteDirty = true;
  const STATIC_IDLE_THEMES = new Set(['amoled', 'nothing', 'nothing-light', 'industrial', 'graphite']);

  function wake() {
    if (paused) return;
    if (wakeTimer) { clearTimeout(wakeTimer); wakeTimer = 0; }
    if (!raf) {
      lastT = performance.now();
      raf = requestAnimationFrame(frame);
    }
  }

  function scheduleNext(theme, musicActive) {
    if (paused || document.body.classList.contains('night')) return;
    const active = musicActive > 0.025 || beatPulse > 0.02 || beatRings.length > 0 || embers.length > 0 || paletteDirty;
    if (active) {
      wakeTimer = setTimeout(() => {
        wakeTimer = 0;
        if (!paused && !raf) raf = requestAnimationFrame(frame);
      }, 32);
      return;
    }
    if (STATIC_IDLE_THEMES.has(theme)) {
      return;
    }
    wakeTimer = setTimeout(() => {
      wakeTimer = 0;
      if (!paused && !raf) raf = requestAnimationFrame(frame);
    }, 165);
  }

  let targetPalette = DEFAULT_PALETTE.map((c) => [...c]);
  const curPalette = DEFAULT_PALETTE.map((c) => [...c]);

  // 24-band FFT analysis + peak-hold physics + beat ripples & particles
  const BANDS = 24;
  const waveBands = new Float32Array(BANDS);
  const smoothBands = new Float32Array(BANDS);
  const peakBands = new Float32Array(BANDS);
  const peakAt = new Float64Array(BANDS);
  let bass = 0, mid = 0, high = 0, energy = 0;
  let bassAvg = 0.08, beatPulse = 0, beatSpin = 0;
  let lastAudioAt = 0;
  let lastSpecKeep = 0;
  let lastRingAt = 0;

  // Expanding beat shockwave rings (used by Nothing, Nothing-Light, Midnight, Cyberpunk)
  const beatRings = [];
  // Lightweight reusable particles (stars for Midnight, embers for Warm)
  const stars = Array.from({ length: 34 }, (_, i) => ({
    x: ((i * 73 + 17) % 100) / 100,
    y: ((i * 41 + 29) % 100) / 100,
    s: 0.6 + (i % 4) * 0.45,
    ph: i * 1.1,
  }));
  const embers = [];

  function parseCssAmbient() {
    const raw = getComputedStyle(document.documentElement).getPropertyValue('--ambient').trim();
    const parts = raw.split(',').map((s) => parseInt(s.trim(), 10));
    if (parts.length === 3 && parts.every((n) => Number.isFinite(n))) return parts;
    return DEFAULT_PALETTE[0];
  }

  function applyPalette(pal) {
    if (Array.isArray(pal) && pal.length >= 3) {
      targetPalette = [pal[0], pal[1], pal[2]].map((c) => [...c]);
    } else {
      const base = parseCssAmbient();
      targetPalette = [base, hslShift(base, 48), hslShift(base, -55)];
    }
    paletteDirty = true;
    wake();
  }

  window.addEventListener('phonebox-palette', (e) => applyPalette(e.detail));

  function ingestSpectrum(bands) {
    if (!Array.isArray(bands) || !bands.length) return;
    const now = performance.now();
    lastAudioAt = now;
    const n = bands.length;
    let bSum = 0, bCnt = 0, mSum = 0, mCnt = 0, hSum = 0, hCnt = 0;
    for (let i = 0; i < n; i++) {
      const v = (bands[i] || 0) / 100;
      if (i < 8) { bSum += v * (1.25 - i * 0.04); bCnt++; }
      else if (i < 24) { mSum += v; mCnt++; }
      else { hSum += v; hCnt++; }
    }
    const bVal = bCnt ? Math.min(1, bSum / bCnt) : 0;
    const mVal = mCnt ? Math.min(1, mSum / mCnt) : 0;
    const hVal = hCnt ? Math.min(1, hSum / hCnt) : 0;

    // Adaptive beat onset detection on low frequencies
    const spike = bVal - bassAvg;
    bassAvg = bassAvg * 0.90 + bVal * 0.10;
    if (spike > 0.06 && bVal > 0.16) {
      beatPulse = Math.min(1, Math.max(beatPulse, spike * 3.2));
      beatSpin += spike * 1.45;
      if (now - lastRingAt > 170) {
        lastRingAt = now;
        beatRings.push({ r: 0.04, a: Math.min(1, 0.55 + spike * 2.4) });
        if (beatRings.length > 6) beatRings.shift();
        // Spawn warm embers on beats
        for (let e = 0; e < 3 && embers.length < 28; e++) {
          embers.push({
            x: 0.12 + Math.random() * 0.76,
            y: 0.96,
            vx: (Math.random() - 0.5) * 0.08,
            vy: -(0.14 + Math.random() * 0.24 + spike * 0.2),
            life: 1,
            sz: 1.4 + Math.random() * 2.2,
          });
        }
      }
    }

    bass = Math.max(bVal, bass * 0.72);
    mid = Math.max(mVal, mid * 0.78);
    high = Math.max(hVal, high * 0.78);
    energy = Math.max(energy * 0.82, Math.min(1, bVal * 0.5 + mVal * 0.35 + hVal * 0.25));

    // Downsample 48 bands into 24 smooth spectrum points
    for (let i = 0; i < BANDS; i++) {
      const a = Math.floor(i * n / BANDS);
      const b = Math.max(a + 1, Math.floor((i + 1) * n / BANDS));
      let peak = 0;
      for (let k = a; k < b; k++) peak = Math.max(peak, (bands[k] || 0) / 100);
      waveBands[i] = peak;
    }
  }

  window.addEventListener('phonebox-spectrum', (e) => {
    if (e.detail && Array.isArray(e.detail.b)) {
      ingestSpectrum(e.detail.b);
      if (energy > 0.015 || beatPulse > 0.02) wake();
    }
  });

  // Keep agent WASAPI audio spectrum alive ONLY while media is playing (0% idle CPU on laptop & phone)
  async function keepSpectrumAlive() {
    const isNight = document.body.classList.contains('night');
    const mediaPlaying = !!D.state?.media?.playing;
    const stream = streaming();
    if (!paused && !isNight && mediaPlaying) {
      const interval = stream ? 3400 : 120;
      if (Date.now() - lastSpecKeep >= interval) {
        lastSpecKeep = Date.now();
        try {
          const r = await api('/spectrum?ambient=true', 'GET', 1500);
          if (!stream && r && Array.isArray(r.b)) {
            ingestSpectrum(r.b);
            if (energy > 0.015) wake();
          }
        } catch (_) {}
      }
      setTimeout(keepSpectrumAlive, stream ? 1000 : 120);
      return;
    }
    setTimeout(keepSpectrumAlive, 2000);
  }
  setTimeout(keepSpectrumAlive, 1200);

  function resize() {
    const scale = 0.35;
    W = Math.min(520, Math.max(160, Math.round(window.innerWidth * scale)));
    H = Math.min(280, Math.max(90, Math.round(window.innerHeight * scale)));
    canvas.width = W;
    canvas.height = H;
    wake();
  }
  window.addEventListener('resize', resize);
  resize();

  function drawOrb(x, y, r, rgb, alpha) {
    if (alpha <= 0.004 || r <= 2) return;
    const grad = ctx.createRadialGradient(x, y, 0, x, y, r);
    grad.addColorStop(0, `rgba(${rgb[0] | 0},${rgb[1] | 0},${rgb[2] | 0},${alpha.toFixed(3)})`);
    grad.addColorStop(0.45, `rgba(${rgb[0] | 0},${rgb[1] | 0},${rgb[2] | 0},${(alpha * 0.42).toFixed(3)})`);
    grad.addColorStop(1, `rgba(${rgb[0] | 0},${rgb[1] | 0},${rgb[2] | 0},0)`);
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  function drawAudioWave(c0, c1, activeAmt, baseRatio = 0.96, heightScale = 1.0) {
    if (activeAmt < 0.025) return;
    const pts = smoothBands.length;
    const baseY = H * baseRatio;
    const maxH = H * (0.14 + beatPulse * 0.09) * heightScale;

    const drawRibbon = (mirrorShift, heightMul, alpha, rgbA, rgbB) => {
      const grad = ctx.createLinearGradient(0, baseY - maxH, W, baseY);
      grad.addColorStop(0, `rgba(${rgbA[0] | 0},${rgbA[1] | 0},${rgbA[2] | 0},${alpha.toFixed(3)})`);
      grad.addColorStop(0.5, `rgba(${rgbB[0] | 0},${rgbB[1] | 0},${rgbB[2] | 0},${(alpha * 1.15).toFixed(3)})`);
      grad.addColorStop(1, `rgba(${rgbA[0] | 0},${rgbA[1] | 0},${rgbA[2] | 0},${alpha.toFixed(3)})`);

      ctx.beginPath();
      ctx.moveTo(0, H);
      for (let i = 0; i < pts; i++) {
        const idx = mirrorShift ? (pts - 1 - i) : i;
        const x = (i / (pts - 1)) * W;
        const wave = Math.sin(phase * 1.6 + i * 0.45 + (mirrorShift ? 1.8 : 0)) * 0.07;
        const amp = Math.max(0, smoothBands[idx] + wave * activeAmt) * maxH * heightMul * activeAmt;
        const y = baseY - amp;
        if (i === 0) ctx.lineTo(x, y);
        else {
          const px = ((i - 1) / (pts - 1)) * W;
          const prevIdx = mirrorShift ? (pts - i) : (i - 1);
          const pWave = Math.sin(phase * 1.6 + (i - 1) * 0.45 + (mirrorShift ? 1.8 : 0)) * 0.07;
          const pAmp = Math.max(0, smoothBands[prevIdx] + pWave * activeAmt) * maxH * heightMul * activeAmt;
          const py = baseY - pAmp;
          const mx = (px + x) * 0.5;
          ctx.quadraticCurveTo(px, py, mx, (py + y) * 0.5);
        }
      }
      ctx.lineTo(W, baseY - smoothBands[mirrorShift ? 0 : pts - 1] * maxH * heightMul * activeAmt);
      ctx.lineTo(W, H);
      ctx.closePath();
      ctx.fillStyle = grad;
      ctx.fill();
    };

    drawRibbon(false, 1.0, 0.24 * activeAmt, c0, c1);
    drawRibbon(true, 0.68, 0.17 * activeAmt, c1, c0);
  }

  // Draws Siri-style multi-layered translucent harmonic silk waves for MacBook Glass
  function drawSilkHarmonicWave(rgb, ampMul, freqMul, phaseOff, alpha, activeAmt) {
    const pts = smoothBands.length;
    const baseY = H * 0.89;
    const maxH = H * (0.18 + beatPulse * 0.10) * ampMul;
    ctx.beginPath();
    ctx.moveTo(0, H);
    for (let i = 0; i < pts; i++) {
      const t = i / (pts - 1);
      const env = Math.sin(t * Math.PI); // taper neatly at left & right edges
      const x = t * W;
      const harmonic = Math.sin(t * Math.PI * freqMul + phase * 2.1 + phaseOff) * 0.28 + 0.72;
      const amp = smoothBands[i] * env * harmonic * maxH * activeAmt;
      const y = baseY - amp;
      if (i === 0) ctx.lineTo(x, y);
      else {
        const pt = (i - 1) / (pts - 1);
        const pEnv = Math.sin(pt * Math.PI);
        const pHarm = Math.sin(pt * Math.PI * freqMul + phase * 2.1 + phaseOff) * 0.28 + 0.72;
        const py = baseY - smoothBands[i - 1] * pEnv * pHarm * maxH * activeAmt;
        const mx = (pt * W + x) * 0.5;
        ctx.quadraticCurveTo(pt * W, py, mx, (py + y) * 0.5);
      }
    }
    ctx.lineTo(W, baseY);
    ctx.lineTo(W, H);
    ctx.closePath();
    const g = ctx.createLinearGradient(0, baseY - maxH, 0, H);
    g.addColorStop(0, `rgba(${rgb[0] | 0},${rgb[1] | 0},${rgb[2] | 0},${(alpha * activeAmt).toFixed(3)})`);
    g.addColorStop(1, `rgba(${rgb[0] | 0},${rgb[1] | 0},${rgb[2] | 0},0)`);
    ctx.fillStyle = g;
    ctx.fill();

    // Specular silk crest line
    ctx.strokeStyle = `rgba(255,255,255,${(alpha * 0.85 * activeAmt).toFixed(3)})`;
    ctx.lineWidth = 1.1;
    ctx.stroke();
  }

  function frame(now) {
    raf = 0;
    if (paused) return;
    if (document.body.classList.contains('night')) {
      ctx.clearRect(0, 0, W, H);
      return;
    }

    const dt = Math.min(0.18, Math.max(0.004, (now - lastT) / 1000));
    lastT = now;

    // Decay audio metrics smoothly when silent or between frames
    const audioFresh = now - lastAudioAt < 700;
    if (!audioFresh) {
      bass *= Math.exp(-dt * 4);
      mid *= Math.exp(-dt * 4);
      high *= Math.exp(-dt * 4);
      energy *= Math.exp(-dt * 3);
      for (let i = 0; i < BANDS; i++) waveBands[i] *= Math.exp(-dt * 5);
    }
    beatPulse *= Math.exp(-dt * 5.2);
    for (let i = 0; i < BANDS; i++) {
      const target = waveBands[i];
      const rate = target > smoothBands[i] ? 20 : 7.8;
      smoothBands[i] += (target - smoothBands[i]) * Math.min(1, dt * rate);
      if (smoothBands[i] >= peakBands[i]) {
        peakBands[i] = smoothBands[i];
        peakAt[i] = now;
      } else if (now - peakAt[i] > 320) {
        peakBands[i] = Math.max(smoothBands[i], peakBands[i] - dt * 0.95);
      }
    }

    // Update beat shockwave rings & warm ember particles
    for (let i = beatRings.length - 1; i >= 0; i--) {
      beatRings[i].r += dt * (0.48 + bass * 0.35);
      beatRings[i].a -= dt * 0.82;
      if (beatRings[i].a <= 0.01) beatRings.splice(i, 1);
    }
    for (let i = embers.length - 1; i >= 0; i--) {
      const e = embers[i];
      e.x += e.vx * dt;
      e.y += e.vy * dt;
      e.life -= dt * 0.58;
      if (e.life <= 0 || e.y < 0.05) embers.splice(i, 1);
    }

    // Smoothly cross-fade palette toward current song cover / theme
    const colLerp = Math.min(1, dt * 1.9);
    let maxColDiff = 0;
    for (let i = 0; i < 3; i++) {
      for (let k = 0; k < 3; k++) {
        curPalette[i][k] = lerp(curPalette[i][k], targetPalette[i][k], colLerp);
        maxColDiff = Math.max(maxColDiff, Math.abs(curPalette[i][k] - targetPalette[i][k]));
      }
    }
    paletteDirty = maxColDiff > 1.2;

    const speed = 0.22 + energy * 0.95 + beatPulse * 0.65;
    phase += dt * speed;
    const hueWobble = Math.sin(phase * 0.35 + beatSpin * 0.6) * (10 + energy * 18);
    const c0 = hslShift(curPalette[0], hueWobble * 0.45);
    const c1 = hslShift(curPalette[1], -hueWobble * 0.65);
    const c2 = hslShift(curPalette[2], hueWobble * 0.85);

    ctx.globalCompositeOperation = 'source-over';
    ctx.clearRect(0, 0, W, H);
    const theme = document.body.dataset.theme || 'default';
    const minDim = Math.min(W, H);
    const musicActive = Math.min(1, energy * 2.4);

    // ------------------------------------------------------------------ 1. AMOLED
    if (theme === 'amoled') {
      // Pure OLED #000000 when silent; ultra-thin razor neon edge equalizer ONLY while music plays
      if (musicActive > 0.04) {
        const bw = W / BANDS;
        const maxH = H * (0.14 + beatPulse * 0.06);
        for (let i = 0; i < BANDS; i++) {
          const h = Math.max(1.5, smoothBands[i] * maxH * musicActive);
          const x = i * bw + bw * 0.22;
          const w = Math.max(1.5, bw * 0.56);
          ctx.fillStyle = `rgba(${c0[0] | 0},${c0[1] | 0},${c0[2] | 0},${(0.75 * musicActive).toFixed(3)})`;
          ctx.fillRect(x, H - h, w, h);
          const py = H - peakBands[i] * maxH * musicActive - 2.5;
          ctx.fillStyle = `rgba(255,255,255,${(0.85 * musicActive).toFixed(3)})`;
          ctx.fillRect(x, py, w, 1.5);
        }
      }
      scheduleNext(theme, musicActive);
      return;
    }

    // ------------------------------------------------------------------ 2. NOTHING OS (Dark)
    if (theme === 'nothing') {
      ctx.fillStyle = '#050505';
      ctx.fillRect(0, 0, W, H);

      const cx = W * 0.73 + Math.sin(phase * 0.35) * W * 0.03;
      const cy = H * 0.40 + Math.cos(phase * 0.30) * H * 0.03;
      const baseR = minDim * (0.26 + bass * 0.12 + beatPulse * 0.16);

      // Expanding dot-matrix Glyph beat shockwave rings
      for (const ring of beatRings) {
        ctx.strokeStyle = `rgba(215,25,33,${(ring.a * 0.55).toFixed(3)})`;
        ctx.lineWidth = Math.max(1.5, minDim * 0.005);
        ctx.setLineDash([2, 6]);
        ctx.beginPath();
        ctx.arc(cx, cy, minDim * (0.18 + ring.r * 0.72), 0, Math.PI * 2);
        ctx.stroke();
      }

      // Twin Glyph LED arcs (White mid-arc + Nothing Red bass-arc)
      ctx.strokeStyle = `rgba(255,255,255,${(0.10 + mid * 0.24 + beatPulse * 0.14).toFixed(3)})`;
      ctx.lineWidth = Math.max(2, minDim * 0.008);
      ctx.setLineDash([4, 6]);
      ctx.beginPath();
      ctx.arc(cx, cy, baseR, phase * 0.35, phase * 0.35 + Math.PI * (0.95 + mid * 0.7));
      ctx.stroke();

      ctx.strokeStyle = `rgba(215,25,33,${(0.18 + bass * 0.35 + beatPulse * 0.42).toFixed(3)})`;
      ctx.lineWidth = Math.max(1.8, minDim * 0.007);
      ctx.setLineDash([2, 7]);
      ctx.beginPath();
      ctx.arc(cx, cy, baseR * 1.24, -phase * 0.45, -phase * 0.45 + Math.PI * (0.7 + bass * 0.8));
      ctx.stroke();
      ctx.setLineDash([]);

      drawOrb(W * 0.14, H * 0.28, minDim * (0.34 + beatPulse * 0.22), [215, 25, 33], 0.07 + beatPulse * 0.16);

      // Dot-matrix LED columns with falling Nothing Red peak-hold dots
      if (musicActive > 0.025) {
        const cols = BANDS;
        const stepX = W / cols;
        const dotStep = Math.max(4.5, Math.round(H * 0.032));
        const maxDots = 9;
        const r = Math.max(1.3, dotStep * 0.30);
        for (let i = 0; i < cols; i++) {
          const lit = Math.round(Math.min(1, smoothBands[i] * 1.25) * maxDots * musicActive);
          const pk = Math.min(maxDots - 1, Math.round(Math.min(1, peakBands[i] * 1.25) * maxDots * musicActive));
          const x = (i + 0.5) * stepX;
          for (let d = 0; d < lit; d++) {
            const y = H - 7 - d * dotStep;
            const hot = d >= maxDots - 2;
            ctx.fillStyle = hot
              ? `rgba(215,25,33,${(0.85 * musicActive).toFixed(3)})`
              : `rgba(245,245,245,${((0.18 + (d / maxDots) * 0.48) * musicActive).toFixed(3)})`;
            ctx.beginPath();
            ctx.arc(x, y, r, 0, Math.PI * 2);
            ctx.fill();
          }
          if (pk > 0) {
            ctx.fillStyle = `rgba(215,25,33,${(0.92 * musicActive).toFixed(3)})`;
            ctx.beginPath();
            ctx.arc(x, H - 7 - pk * dotStep, r * 1.12, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }
      scheduleNext(theme, musicActive);
      return;
    }

    // ------------------------------------------------------------------ 3. NOTHING OS LIGHT
    if (theme === 'nothing-light') {
      ctx.fillStyle = '#efefe9';
      ctx.fillRect(0, 0, W, H);

      const cx = W * 0.72 + Math.sin(phase * 0.35) * W * 0.03;
      const cy = H * 0.42 + Math.cos(phase * 0.3) * H * 0.03;
      const baseR = minDim * (0.26 + bass * 0.12 + beatPulse * 0.16);

      // Concentric ink & Nothing Red beat ripples on matte paper
      for (const ring of beatRings) {
        ctx.strokeStyle = `rgba(215,25,33,${(ring.a * 0.48).toFixed(3)})`;
        ctx.lineWidth = Math.max(1.5, minDim * 0.005);
        ctx.setLineDash([2, 6]);
        ctx.beginPath();
        ctx.arc(cx, cy, minDim * (0.16 + ring.r * 0.72), 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.strokeStyle = `rgba(18,18,18,${(0.11 + mid * 0.22).toFixed(3)})`;
      ctx.lineWidth = Math.max(2, minDim * 0.007);
      ctx.setLineDash([4, 6]);
      ctx.beginPath();
      ctx.arc(cx, cy, baseR, phase * 0.3, phase * 0.3 + Math.PI * 1.35);
      ctx.stroke();
      ctx.setLineDash([]);

      // Mirrored center-out dot-matrix paper EQ
      if (musicActive > 0.025) {
        const half = BANDS / 2;
        const stepX = (W * 0.5) / half;
        const dotStep = Math.max(4.5, Math.round(H * 0.030));
        const maxDots = 8;
        const r = Math.max(1.3, dotStep * 0.29);
        for (let i = 0; i < half; i++) {
          const val = smoothBands[i];
          const lit = Math.round(Math.min(1, val * 1.25) * maxDots * musicActive);
          const pk = Math.min(maxDots - 1, Math.round(Math.min(1, peakBands[i] * 1.25) * maxDots * musicActive));
          const xL = W * 0.5 - (i + 0.5) * stepX;
          const xR = W * 0.5 + (i + 0.5) * stepX;
          for (const x of [xL, xR]) {
            for (let d = 0; d < lit; d++) {
              const y = H - 7 - d * dotStep;
              ctx.fillStyle = d >= maxDots - 2
                ? `rgba(215,25,33,${(0.85 * musicActive).toFixed(3)})`
                : `rgba(18,18,18,${((0.16 + (d / maxDots) * 0.42) * musicActive).toFixed(3)})`;
              ctx.beginPath();
              ctx.arc(x, y, r, 0, Math.PI * 2);
              ctx.fill();
            }
            if (pk > 0) {
              ctx.fillStyle = `rgba(215,25,33,${(0.92 * musicActive).toFixed(3)})`;
              ctx.beginPath();
              ctx.arc(x, H - 7 - pk * dotStep, r * 1.15, 0, Math.PI * 2);
              ctx.fill();
            }
          }
        }
      }
      scheduleNext(theme, musicActive);
      return;
    }

    // ------------------------------------------------------------------ 4. CYBERPUNK 2077
    if (theme === 'cyberpunk') {
      const bgGrad = ctx.createLinearGradient(0, 0, W, H);
      bgGrad.addColorStop(0, '#05040f');
      bgGrad.addColorStop(0.55, '#09061d');
      bgGrad.addColorStop(1, '#140522');
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, W, H);

      // Scrolling 3D perspective synthwave grid at the bottom half (accelerates on beats!)
      const horizonY = H * 0.56;
      ctx.strokeStyle = `rgba(0, 240, 255, ${(0.08 + beatPulse * 0.14).toFixed(3)})`;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let i = -8; i <= 8; i++) {
        ctx.moveTo(W * 0.5 + i * (W * 0.035), horizonY);
        ctx.lineTo(W * 0.5 + i * (W * 0.17), H);
      }
      const gridScroll = (phase * 0.9) % 1;
      for (let k = 0; k < 7; k++) {
        const f = ((k + gridScroll) / 7);
        const y = horizonY + f * f * (H - horizonY);
        ctx.moveTo(0, y);
        ctx.lineTo(W, y);
      }
      ctx.stroke();

      ctx.globalCompositeOperation = 'lighter';
      drawOrb(W * (0.78 + Math.sin(phase * 0.7) * 0.08), H * 0.26, minDim * (0.64 + bass * 0.34 + beatPulse * 0.38), [0, 240, 255], 0.20 + bass * 0.20 + beatPulse * 0.22);
      drawOrb(W * (0.18 + Math.cos(phase * 0.55) * 0.08), H * 0.72, minDim * (0.58 + mid * 0.28), [255, 42, 109], 0.18 + mid * 0.18 + beatPulse * 0.16);
      drawOrb(W * (0.50 + Math.sin(phase * 0.45) * 0.16), H * 0.14, minDim * (0.42 + high * 0.24 + beatPulse * 0.28), [252, 238, 10], 0.09 + beatPulse * 0.20);

      // Glitch scan flash bar on strong kick beats
      if (beatPulse > 0.35) {
        const gy = ((Math.sin(phase * 17) * 0.5 + 0.5) * H * 0.75) + H * 0.1;
        ctx.fillStyle = `rgba(255,42,109,${(beatPulse * 0.22).toFixed(3)})`;
        ctx.fillRect(0, gy, W, 2.5);
        ctx.fillStyle = `rgba(0,240,255,${(beatPulse * 0.20).toFixed(3)})`;
        ctx.fillRect(0, gy + 3, W, 1.5);
      }

      if (musicActive > 0.025) {
        // Neon HUD equalizer towers (Cyan -> Magenta) + Electric Yellow floating peak bars
        const bw = W / BANDS;
        const maxH = H * (0.28 + beatPulse * 0.12);
        const barGrad = ctx.createLinearGradient(0, H, 0, H - maxH);
        barGrad.addColorStop(0, `rgba(0,240,255,${(0.32 * musicActive).toFixed(3)})`);
        barGrad.addColorStop(0.6, `rgba(255,42,109,${(0.45 * musicActive).toFixed(3)})`);
        barGrad.addColorStop(1, `rgba(252,238,10,${(0.70 * musicActive).toFixed(3)})`);
        for (let i = 0; i < BANDS; i++) {
          const h = smoothBands[i] * maxH * musicActive;
          const x = i * bw + bw * 0.16;
          const w = Math.max(2, bw * 0.68);
          ctx.fillStyle = barGrad;
          ctx.fillRect(x, H - h, w, h);
          const py = H - peakBands[i] * maxH * musicActive - 3;
          ctx.fillStyle = `rgba(252,238,10,${(0.90 * musicActive).toFixed(3)})`;
          ctx.fillRect(x, py, w, 2);
        }

        // Sharp laser FFT crest line
        ctx.beginPath();
        for (let i = 0; i < BANDS; i++) {
          const x = ((i + 0.5) / BANDS) * W;
          const y = H - smoothBands[i] * maxH * musicActive - 4;
          if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = `rgba(0,240,255,${(0.75 * musicActive).toFixed(3)})`;
        ctx.lineWidth = 1.6;
        ctx.stroke();
      }
      scheduleNext(theme, musicActive);
      return;
    }

    // ------------------------------------------------------------------ 5. MACBOOK LIQUID GLASS
    if (theme === 'macglass') {
      const bgGrad = ctx.createLinearGradient(0, 0, W, H);
      bgGrad.addColorStop(0, '#0c1836');
      bgGrad.addColorStop(0.5, '#131b3a');
      bgGrad.addColorStop(1, '#1a1230');
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, W, H);

      const useArt = D.state?.media?.playing && energy > 0.03;
      const m0 = useArt ? c0 : [56, 189, 248];
      const m1 = useArt ? c1 : [129, 140, 248];
      const m2 = useArt ? c2 : [244, 114, 182];
      const m3 = useArt ? hslShift(c0, 80) : [52, 211, 153];

      ctx.globalCompositeOperation = 'lighter';
      drawOrb(W * (0.18 + Math.sin(phase * 0.42) * 0.12), H * (0.26 + Math.cos(phase * 0.36) * 0.14), minDim * (0.85 + bass * 0.28), m0, 0.34 + bass * 0.15);
      drawOrb(W * (0.80 + Math.cos(phase * 0.38) * 0.11), H * (0.30 + Math.sin(phase * 0.44) * 0.14), minDim * (0.88 + mid * 0.26), m1, 0.32 + mid * 0.15);
      drawOrb(W * (0.56 + Math.sin(phase * 0.34 + 1.6) * 0.18), H * (0.82 + Math.cos(phase * 0.40) * 0.10), minDim * (0.78 + high * 0.24), m2, 0.28 + high * 0.14 + beatPulse * 0.12);
      drawOrb(W * (0.30 + Math.cos(phase * 0.30 + 2.2) * 0.15), H * (0.76 + Math.sin(phase * 0.32) * 0.10), minDim * 0.65, m3, 0.18 + beatPulse * 0.10);

      // Siri-style 3-layer harmonic translucent silk audio ribbons
      if (musicActive > 0.025) {
        drawSilkHarmonicWave(m0, 1.15, 2.0, 0.0, 0.34, musicActive);
        drawSilkHarmonicWave(m1, 0.92, 3.0, 1.4, 0.30, musicActive);
        drawSilkHarmonicWave(m2, 0.72, 4.0, 2.8, 0.28, musicActive);
      }
      scheduleNext(theme, musicActive);
      return;
    }

    // ------------------------------------------------------------------ 6. INDUSTRIAL (Teenage Eng / Braun)
    if (theme === 'industrial') {
      const bgGrad = ctx.createLinearGradient(0, 0, 0, H);
      bgGrad.addColorStop(0, '#191b20');
      bgGrad.addColorStop(1, '#121418');
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, W, H);

      // Precision CNC engineering grid + scale ticks
      const step = Math.max(16, Math.round(minDim * 0.085));
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.036)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = 0; x <= W; x += step) { ctx.moveTo(x, 0); ctx.lineTo(x, H); }
      for (let y = 0; y <= H; y += step) { ctx.moveTo(0, y); ctx.lineTo(W, y); }
      ctx.stroke();

      ctx.globalCompositeOperation = 'lighter';
      drawOrb(W * 0.78, H * 0.24, minDim * (0.45 + beatPulse * 0.25), [255, 90, 31], 0.07 + bass * 0.09 + beatPulse * 0.12);
      drawOrb(W * 0.22, H * 0.78, minDim * 0.40, [245, 158, 11], 0.05 + mid * 0.07);

      if (musicActive > 0.025) {
        // Stepped hardware LED VU segments along the bottom + Safety Orange oscilloscope trace
        const bw = W / BANDS;
        const segH = Math.max(3, Math.round(H * 0.022));
        const segGap = 2;
        const maxSegs = 8;
        for (let i = 0; i < BANDS; i++) {
          const lit = Math.round(Math.min(1, smoothBands[i] * 1.2) * maxSegs * musicActive);
          const x = i * bw + bw * 0.14;
          const w = Math.max(2, bw * 0.72);
          for (let s = 0; s < lit; s++) {
            const y = H - 6 - (s + 1) * (segH + segGap);
            const overload = s >= maxSegs - 2;
            ctx.fillStyle = overload
              ? `rgba(255,90,31,${(0.75 * musicActive).toFixed(3)})`
              : `rgba(245,158,11,${((0.18 + (s / maxSegs) * 0.38) * musicActive).toFixed(3)})`;
            ctx.fillRect(x, y, w, segH);
          }
        }
        // Crisp analog oscilloscope trace riding above the VU segments
        ctx.beginPath();
        for (let i = 0; i < BANDS; i++) {
          const x = ((i + 0.5) / BANDS) * W;
          const osc = Math.sin(phase * 4.2 + i * 0.85) * (2.5 + beatPulse * 3.5);
          const y = H * 0.86 - smoothBands[i] * H * 0.18 * musicActive + osc * musicActive;
          if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = `rgba(255,90,31,${(0.82 * musicActive).toFixed(3)})`;
        ctx.lineWidth = 1.8;
        ctx.stroke();
      }
      scheduleNext(theme, musicActive);
      return;
    }

    // ------------------------------------------------------------------ 7. RETRO CRT TERMINAL
    if (theme === 'retro') {
      ctx.fillStyle = '#030a04';
      ctx.fillRect(0, 0, W, H);
      const step = Math.max(16, Math.round(minDim * 0.09));
      ctx.strokeStyle = `rgba(51, 255, 102, ${(0.065 + beatPulse * 0.06).toFixed(3)})`;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = 0; x <= W; x += step) { ctx.moveTo(x, 0); ctx.lineTo(x, H); }
      for (let y = 0; y <= H; y += step) { ctx.moveTo(0, y); ctx.lineTo(W, y); }
      ctx.stroke();

      ctx.globalCompositeOperation = 'lighter';
      drawOrb(W * 0.5, H * 0.5, minDim * (0.72 + beatPulse * 0.25), [51, 255, 102], 0.08 + bass * 0.09 + beatPulse * 0.14);

      if (musicActive > 0.025) {
        // Chunky 8-bit phosphor green block bars + glowing dual CRT vector oscilloscope
        const bw = W / BANDS;
        const blkH = Math.max(3, Math.round(H * 0.024));
        const maxBlks = 9;
        for (let i = 0; i < BANDS; i++) {
          const lit = Math.round(Math.min(1, smoothBands[i] * 1.2) * maxBlks * musicActive);
          const x = Math.round(i * bw + bw * 0.15);
          const w = Math.max(2, Math.round(bw * 0.70));
          for (let b = 0; b < lit; b++) {
            const y = H - 5 - (b + 1) * (blkH + 1.5);
            ctx.fillStyle = `rgba(51,255,102,${((0.16 + (b / maxBlks) * 0.45) * musicActive).toFixed(3)})`;
            ctx.fillRect(x, y, w, blkH);
          }
        }
        // Bright CRT vector oscilloscope trace with phosphor ghost trail
        for (const [offsetY, alpha, lw] of [[3, 0.28, 3.2], [0, 0.88, 1.8]]) {
          ctx.beginPath();
          for (let i = 0; i < BANDS; i++) {
            const x = (i / (BANDS - 1)) * W;
            const y = H * 0.82 - smoothBands[i] * H * 0.22 * musicActive + Math.sin(phase * 5 + i) * 2.5 * musicActive + offsetY;
            if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
          }
          ctx.strokeStyle = `rgba(110,255,145,${(alpha * musicActive).toFixed(3)})`;
          ctx.lineWidth = lw;
          ctx.stroke();
        }
      }
      scheduleNext(theme, musicActive);
      return;
    }

    // ------------------------------------------------------------------ 8. MIDNIGHT (Starfield + Sonar)
    if (theme === 'midnight') {
      const bgGrad = ctx.createLinearGradient(0, 0, W, H);
      bgGrad.addColorStop(0, '#040814');
      bgGrad.addColorStop(1, '#091128');
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, W, H);

      ctx.globalCompositeOperation = 'lighter';
      // Twinkling audio-reactive starfield
      for (const st of stars) {
        const tw = 0.25 + 0.55 * (0.5 + 0.5 * Math.sin(phase * 1.8 + st.ph)) + high * 0.35;
        ctx.fillStyle = `rgba(190,215,255,${Math.min(0.9, tw).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(st.x * W, st.y * H, st.s * (1 + beatPulse * 0.45), 0, Math.PI * 2);
        ctx.fill();
      }
      // Expanding deep-blue sonar beat rings
      for (const ring of beatRings) {
        ctx.strokeStyle = `rgba(96,165,250,${(ring.a * 0.42).toFixed(3)})`;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(W * 0.5, H * 0.5, minDim * (0.10 + ring.r * 0.85), 0, Math.PI * 2);
        ctx.stroke();
      }
      drawOrb(W * 0.72, H * 0.30, minDim * (0.70 + bass * 0.32), [59, 130, 246], 0.22 + bass * 0.18);
      drawOrb(W * 0.22, H * 0.65, minDim * (0.62 + mid * 0.28), [129, 140, 248], 0.16 + mid * 0.16);
      drawAudioWave([56, 189, 248], [129, 140, 248], musicActive, 0.96, 1.15);
      scheduleNext(theme, musicActive);
      return;
    }

    // ------------------------------------------------------------------ 9. WARM (Vinyl Grooves + Embers)
    if (theme === 'warm') {
      const bgGrad = ctx.createLinearGradient(0, 0, W, H);
      bgGrad.addColorStop(0, '#0e0907');
      bgGrad.addColorStop(1, '#1a100a');
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, W, H);

      ctx.globalCompositeOperation = 'lighter';
      drawOrb(W * 0.72, H * 0.32, minDim * (0.68 + bass * 0.34), [245, 158, 11], 0.20 + bass * 0.18 + beatPulse * 0.16);
      drawOrb(W * 0.24, H * 0.72, minDim * (0.60 + mid * 0.28), [234, 88, 12], 0.16 + mid * 0.15);

      // Rotating vinyl groove rings behind media area
      for (let g = 0; g < 3; g++) {
        ctx.strokeStyle = `rgba(251,191,36,${(0.06 + bass * 0.08).toFixed(3)})`;
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(W * 0.75, H * 0.42, minDim * (0.24 + g * 0.11 + beatPulse * 0.03), phase * 0.4 + g, phase * 0.4 + g + Math.PI * 1.4);
        ctx.stroke();
      }
      // Rising glowing ember sparks spawned on beats
      for (const e of embers) {
        ctx.fillStyle = `rgba(251,191,36,${(e.life * 0.75).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(e.x * W, e.y * H, e.sz * e.life, 0, Math.PI * 2);
        ctx.fill();
      }
      drawAudioWave([245, 158, 11], [234, 88, 12], musicActive, 0.96, 1.05);
      scheduleNext(theme, musicActive);
      return;
    }

    // ------------------------------------------------------------------ 10. GRAPHITE (Studio Mirrored Needles)
    if (theme === 'graphite') {
      const bgGrad = ctx.createLinearGradient(0, 0, W, H);
      bgGrad.addColorStop(0, '#14161a');
      bgGrad.addColorStop(1, '#1b1e24');
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, W, H);

      drawOrb(W * 0.74, H * 0.30, minDim * (0.60 + bass * 0.24), [203, 213, 225], 0.09 + bass * 0.09);
      if (musicActive > 0.025) {
        // Ultra-clean monochrome studio precision needles mirrored across a horizon line
        const midY = H * 0.84;
        const maxH = H * (0.14 + beatPulse * 0.06);
        const bw = W / BANDS;
        ctx.strokeStyle = `rgba(255,255,255,${(0.14 * musicActive).toFixed(3)})`;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(0, midY);
        ctx.lineTo(W, midY);
        ctx.stroke();

        for (let i = 0; i < BANDS; i++) {
          const h = Math.max(1.5, smoothBands[i] * maxH * musicActive);
          const x = (i + 0.5) * bw;
          ctx.fillStyle = `rgba(226,232,240,${(0.62 * musicActive).toFixed(3)})`;
          ctx.fillRect(x - 1.2, midY - h, 2.4, h);
          ctx.fillStyle = `rgba(148,163,184,${(0.24 * musicActive).toFixed(3)})`;
          ctx.fillRect(x - 1.2, midY + 1, 2.4, h * 0.48);
          ctx.fillStyle = `rgba(255,255,255,${(0.88 * musicActive).toFixed(3)})`;
          ctx.fillRect(x - 2, midY - peakBands[i] * maxH * musicActive - 2, 4, 1.5);
        }
      }
      scheduleNext(theme, musicActive);
      return;
    }

    // ------------------------------------------------------------------ 11. DEFAULT (Living Aurora + Beat Halo)
    const bgGrad = ctx.createLinearGradient(0, 0, W, H);
    bgGrad.addColorStop(0, '#05070c');
    bgGrad.addColorStop(1, '#070a12');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, W, H);

    ctx.globalCompositeOperation = 'lighter';

    const o1x = W * (0.74 + Math.sin(phase * 0.72) * 0.11);
    const o1y = H * (0.32 + Math.cos(phase * 0.58) * 0.14);
    const o1r = minDim * (0.68 + bass * 0.34 + beatPulse * 0.36);
    const o1a = 0.20 + bass * 0.20 + beatPulse * 0.22;
    drawOrb(o1x, o1y, o1r, c0, o1a);

    const o2x = W * (0.20 + Math.cos(phase * 0.52 + 1.1) * 0.12);
    const o2y = H * (0.44 + Math.sin(phase * 0.64 + 0.5) * 0.18);
    const o2r = minDim * (0.62 + mid * 0.32 + beatPulse * 0.18);
    const o2a = 0.15 + mid * 0.19 + beatPulse * 0.10;
    drawOrb(o2x, o2y, o2r, c1, o2a);

    const o3x = W * (0.50 + Math.sin(phase * 0.46 + 2.4) * 0.22);
    const o3y = H * (0.86 + Math.cos(phase * 0.78) * 0.10);
    const o3r = minDim * (0.56 + high * 0.32 + beatPulse * 0.22);
    const o3a = 0.13 + high * 0.18 + beatPulse * 0.14;
    drawOrb(o3x, o3y, o3r, c2, o3a);

    if (beatPulse > 0.08) {
      const bx = W * (0.62 + Math.cos(beatSpin) * 0.16);
      const by = H * (0.46 + Math.sin(beatSpin) * 0.14);
      drawOrb(bx, by, minDim * (0.32 + beatPulse * 0.45), c0, beatPulse * 0.24);
    }

    drawAudioWave(c0, c1, musicActive);
    scheduleNext(theme, musicActive);
  }

  window.addEventListener('phonebox-app-pause', (e) => {
    paused = !!e.detail;
    if (paused && wakeTimer) { clearTimeout(wakeTimer); wakeTimer = 0; }
    if (!paused) wake();
  });

  // Wake immediately whenever the user switches theme or exits night mode
  const bodyObs = new MutationObserver(() => wake());
  bodyObs.observe(document.body, { attributes: true, attributeFilter: ['data-theme', 'class'] });

  applyPalette(null);
  wake();
}
