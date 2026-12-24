// Spectrum bars: a live spectrum analyzer of the sound the PC is playing (SpectrumAnalyzer.cs on the agent).
// Automatically adapts its shape, LED geometry, and colour palette to the active PhoneBox theme
// (Nothing dot-matrix LEDs, Cyberpunk neon HUD bars, MacBook Glass mirrored capsules, Industrial hardware VU,
//  Retro CRT phosphor blocks, Midnight sonar glow, Warm embers, Graphite precision needles, AMOLED razor bars).
import { W } from '../registry.js';
import { h, api, D, emit, streaming, t, pages, curPage } from '../main.js';

const PALETTES = {
  classic: [[0, '#16a34a'], [0.55, '#84cc16'], [0.72, '#facc15'], [0.88, '#f97316'], [1, '#ef4444']],
  fire: [[0, '#7f1d1d'], [0.4, '#dc2626'], [0.7, '#f97316'], [1, '#fde047']],
  ice: [[0, '#1e3a8a'], [0.45, '#2563eb'], [0.75, '#22d3ee'], [1, '#f0f9ff']],
};

const THEME_PROFILES = {
  nothing: {
    mode: 'dots',
    stops: [[0, '#a3a3a3'], [0.72, '#ffffff'], [0.88, '#d71921'], [1, '#ff2a34']],
    peak: '#d71921',
    unlitAlpha: 0.10,
  },
  'nothing-light': {
    mode: 'dots',
    stops: [[0, '#525252'], [0.72, '#121212'], [0.88, '#d71921'], [1, '#d71921']],
    peak: '#d71921',
    unlitAlpha: 0.12,
  },
  cyberpunk: {
    mode: 'cyber',
    stops: [[0, '#00f0ff'], [0.55, '#ff2a6d'], [0.88, '#fcee0a'], [1, '#ffffff']],
    peak: '#fcee0a',
    unlitAlpha: 0.08,
  },
  macglass: {
    mode: 'mirror-pill',
    stops: [[0, '#38bdf8'], [0.5, '#818cf8'], [0.85, '#f472b6'], [1, '#ffffff']],
    peak: 'rgba(255,255,255,0.92)',
    unlitAlpha: 0.06,
  },
  industrial: {
    mode: 'hardware',
    stops: [[0, '#64748b'], [0.55, '#f59e0b'], [0.82, '#ff5a1f'], [1, '#ff5a1f']],
    peak: '#ff5a1f',
    unlitAlpha: 0.09,
  },
  retro: {
    mode: 'crt',
    stops: [[0, '#14532d'], [0.5, '#22c55e'], [0.85, '#33ff66'], [1, '#bbf7d0']],
    peak: '#bbf7d0',
    unlitAlpha: 0.09,
  },
  midnight: {
    mode: 'bars',
    stops: [[0, '#1e3a8a'], [0.5, '#3b82f6'], [0.82, '#38bdf8'], [1, '#e0f2fe']],
    peak: '#bae6fd',
    unlitAlpha: 0.07,
  },
  warm: {
    mode: 'bars',
    stops: [[0, '#7c2d12'], [0.45, '#ea580c'], [0.78, '#f59e0b'], [1, '#fef08a']],
    peak: '#fde68a',
    unlitAlpha: 0.07,
  },
  graphite: {
    mode: 'needle',
    stops: [[0, '#64748b'], [0.6, '#cbd5e1'], [1, '#ffffff']],
    peak: '#ffffff',
    unlitAlpha: 0.07,
  },
  amoled: {
    mode: 'bars',
    stops: [[0, '#0f766e'], [0.55, '#2dd4bf'], [0.85, '#38bdf8'], [1, '#ffffff']],
    peak: '#ffffff',
    unlitAlpha: 0.03,
  },
};

const FALL = { slow: 55, normal: 110, fast: 200 };
const PEAK_HOLD = 450;
const PEAK_GRAVITY = 260;

function frame(d) {
  if (!d || !Array.isArray(d.b)) return;
  D.spectrum = d.b;
  D.spectrumAt = Date.now();
  emit('spectrum');
}
window.addEventListener('phonebox-spectrum', (e) => frame(e.detail));

const mountedBars = new Set();
const shows = (m) => !document.body.classList.contains('night')
  && m.box.isConnected && pages[curPage] === m.page && !m.box.closest('.stack-item:not(.active)');
const onScreen = () => [...mountedBars].some(shows);

async function keepAlive() {
  let fast = false;
  for (const m of mountedBars) if (!m.box.isConnected) mountedBars.delete(m);
  if (onScreen()) {
    const stream = streaming();
    fast = !stream;
    if (!stream || Date.now() - (D.spectrumWantAt || 0) >= 2000) {
      try {
        const r = await api('/spectrum', 'GET', 1500);
        D.spectrumWantAt = Date.now();
        D.spectrumShown = r.shown !== false;
        D.spectrumOk = r.active !== false;
        if (!stream && r.b) frame(r);
      } catch (_) {}
    }
  }
  setTimeout(keepAlive, fast ? 40 : 250);
}
setTimeout(keepAlive, 250);

function mix(stops, f) {
  let i = 1;
  while (i < stops.length - 1 && stops[i][0] < f) i++;
  const [f0, c0] = stops[i - 1], [f1, c1] = stops[i];
  const t = Math.max(0, Math.min(1, (f - f0) / (f1 - f0 || 1)));
  const p = (c, k) => parseInt(c.slice(1 + k * 2, 3 + k * 2), 16);
  return `rgb(${[0, 1, 2].map((k) => Math.round(p(c0, k) + (p(c1, k) - p(c0, k)) * t)).join(',')})`;
}

W.spectrum = {
  needs: ['spectrum'],
  create(box, ctx) {
    const o = ctx.o;
    const me = { box, page: ctx.page };
    mountedBars.add(me);
    const bars = Math.max(4, Math.min(48, Math.round(+o.bars || 24)));
    const explicitStyle = o.style === 'fire' || o.style === 'ice' || o.style === 'single' ? o.style : null;
    const color = /^#[0-9a-f]{6}$/i.test(o.color || '') ? o.color : '#2dd4bf';
    const segmented = o.segments !== false, peaks = o.peaks !== false;
    const fall = FALL[o.falloff] || FALL.normal;

    const canvas = h('canvas', 'spec-canvas');
    const wrap = h('div', 'spec-wrap', canvas);
    const msg = h('div', 'spec-msg', t('w.spectrum.waiting'));
    if (o.title) box.append(h('div', 'w-title', o.title));
    box.append(wrap, msg);
    const g = canvas.getContext('2d');

    const level = new Float32Array(bars), peak = new Float32Array(bars), peakAt = new Float64Array(bars), peakV = new Float32Array(bars);
    let target = new Float32Array(bars);
    let W2 = 0, H2 = 0, dpr = 1, colors = [], lastThemeKey = '', raf = 0, last = 0;

    const resolveVisual = () => {
      const th = document.body.dataset.theme || 'default';
      const prof = THEME_PROFILES[th] || null;
      const stops = explicitStyle === 'single'
        ? [[0, color], [1, color]]
        : explicitStyle
          ? PALETTES[explicitStyle]
          : (prof ? prof.stops : PALETTES.classic);
      const mode = prof ? prof.mode : 'bars';
      const peakColor = explicitStyle === 'single' ? color : (prof ? prof.peak : 'rgba(226,232,240,.9)');
      const unlitAlpha = prof ? prof.unlitAlpha : 0.07;
      return { th, mode, stops, peakColor, unlitAlpha };
    };

    const resize = () => {
      if (!box.isConnected) return ro.disconnect();
      dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      W2 = Math.max(1, Math.round(wrap.clientWidth * dpr));
      H2 = Math.max(1, Math.round(wrap.clientHeight * dpr));
      canvas.width = W2; canvas.height = H2;
      colors = [];
      draw();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(wrap);

    const draw = () => {
      g.clearRect(0, 0, W2, H2);
      if (!W2 || !H2) return;
      const { th, mode, stops, peakColor, unlitAlpha } = resolveVisual();
      const gap = Math.max(1, Math.round(W2 / bars * (mode === 'needle' ? 0.42 : 0.20)));
      const bw = (W2 - gap * (bars - 1)) / bars;

      // Mode 1: MacBook Glass mirrored pill capsules (Apple Music / Siri capsule style)
      if (mode === 'mirror-pill') {
        const grad = g.createLinearGradient(0, H2, 0, 0);
        for (const [f, c] of stops) grad.addColorStop(f, c);
        const midY = H2 * 0.5;
        for (let i = 0; i < bars; i++) {
          const x = Math.round(i * (bw + gap));
          const w = Math.max(2 * dpr, Math.round(bw * 0.78));
          const v = Math.max(0.05, level[i] / 100);
          const halfH = Math.max(w * 0.5, v * midY * 0.92);
          const rad = Math.min(w * 0.5, halfH);
          g.fillStyle = grad;
          g.globalAlpha = level[i] > 0.5 ? 0.92 : 0.22;
          g.beginPath();
          if (typeof g.roundRect === 'function') g.roundRect(x + (bw - w) * 0.5, midY - halfH, w, halfH * 2, rad);
          else g.rect(x + (bw - w) * 0.5, midY - halfH, w, halfH * 2);
          g.fill();
          if (peaks && peak[i] > 1) {
            const pOff = (peak[i] / 100) * midY * 0.92;
            g.globalAlpha = 0.85;
            g.fillStyle = peakColor;
            g.beginPath();
            g.arc(x + bw * 0.5, Math.max(rad, midY - pOff - 3 * dpr), Math.max(1.5 * dpr, w * 0.26), 0, Math.PI * 2);
            g.fill();
          }
        }
        g.globalAlpha = 1;
        return;
      }

      // Mode 2: Nothing OS / Nothing Light circular dot-matrix LED columns
      if (mode === 'dots') {
        const dotStep = Math.max(4 * dpr, Math.round(H2 / 14));
        const segs = Math.max(4, Math.floor(H2 / dotStep));
        const key = `${th}:${segs}`;
        if (colors.length !== segs || lastThemeKey !== key) {
          colors = Array.from({ length: segs }, (_, s) => mix(stops, (s + 0.5) / segs));
          lastThemeKey = key;
        }
        const radius = Math.max(1.4 * dpr, Math.min(bw * 0.38, dotStep * 0.34));
        for (let i = 0; i < bars; i++) {
          const cx = i * (bw + gap) + bw * 0.5;
          const lit = Math.round((level[i] / 100) * segs);
          for (let s = 0; s < segs; s++) {
            const cy = H2 - (s + 0.5) * dotStep;
            g.globalAlpha = s < lit ? 1 : unlitAlpha;
            g.fillStyle = colors[s];
            g.beginPath();
            g.arc(cx, cy, radius, 0, Math.PI * 2);
            g.fill();
          }
          g.globalAlpha = 1;
          if (peaks && peak[i] > 0.5) {
            const ps = Math.min(segs - 1, Math.round((peak[i] / 100) * segs));
            g.fillStyle = peakColor;
            g.beginPath();
            g.arc(cx, H2 - (ps + 0.5) * dotStep, radius * 1.15, 0, Math.PI * 2);
            g.fill();
          }
        }
        return;
      }

      // Mode 3: Industrial precision hardware gridlines behind stepped bars
      if (mode === 'hardware') {
        g.strokeStyle = 'rgba(255,255,255,0.06)';
        g.lineWidth = Math.max(1, dpr);
        for (let q = 1; q <= 3; q++) {
          const y = Math.round((H2 * q) / 4);
          g.beginPath(); g.moveTo(0, y); g.lineTo(W2, y); g.stroke();
        }
      }

      // Standard / Cyber / Hardware / CRT / Needle segmented or smooth bars
      const segH = Math.max(2 * dpr, Math.round(H2 / (mode === 'crt' ? 18 : 28)));
      const segGap = Math.max(1, Math.round(segH * (mode === 'hardware' ? 0.45 : 0.35)));
      const useSegs = mode === 'needle' ? false : (segmented || mode === 'hardware' || mode === 'crt');
      const segs = useSegs ? Math.max(4, Math.floor((H2 + segGap) / (segH + segGap))) : 0;
      const key = `${th}:${segs}:${explicitStyle || ''}:${color}`;
      if (useSegs && (colors.length !== segs || lastThemeKey !== key)) {
        colors = Array.from({ length: segs }, (_, s) => mix(stops, (s + 0.5) / segs));
        lastThemeKey = key;
      }
      let grad = null;
      if (!useSegs) {
        grad = g.createLinearGradient(0, H2, 0, 0);
        for (const [f, c] of stops) grad.addColorStop(f, c);
      }

      for (let i = 0; i < bars; i++) {
        const x = Math.round(i * (bw + gap));
        const w = Math.max(1, Math.round(mode === 'needle' ? Math.max(2 * dpr, bw * 0.48) : bw));
        const drawX = mode === 'needle' ? Math.round(x + (bw - w) * 0.5) : x;
        const v = level[i] / 100;
        if (useSegs) {
          const lit = Math.round(v * segs);
          for (let s = 0; s < segs; s++) {
            const y = H2 - (s + 1) * segH - s * segGap;
            g.globalAlpha = s < lit ? 1 : unlitAlpha;
            g.fillStyle = colors[s];
            g.fillRect(drawX, y, w, segH);
          }
          g.globalAlpha = 1;
        } else if (v > 0) {
          g.fillStyle = grad;
          g.fillRect(drawX, H2 - v * H2, w, v * H2);
        }
        if (peaks && peak[i] > 0.5) {
          g.fillStyle = peakColor;
          if (useSegs) {
            const s = Math.min(segs - 1, Math.round((peak[i] / 100) * segs));
            g.fillRect(drawX, H2 - (s + 1) * segH - s * segGap, w, segH);
          } else {
            const capH = Math.max(2 * dpr, Math.round(H2 / 55));
            g.fillRect(drawX, Math.max(0, H2 - (peak[i] / 100) * H2 - capH), w, capH);
          }
        }
      }
    };

    let lastDraw = 0;
    const step = (ts) => {
      raf = 0;
      if (!box.isConnected) return;
      if (!shows(me)) { level.fill(0); peak.fill(0); target.fill(0); last = 0; lastDraw = 0; draw(); return; }
      // Cap widget rendering to ~30 FPS to match 30 FPS FFT data and keep mobile GPU/CPU cool
      if (lastDraw && ts - lastDraw < 30) {
        raf = requestAnimationFrame(step);
        return;
      }
      lastDraw = ts;
      const dt = last ? Math.min(0.1, (ts - last) / 1000) : 0;
      last = ts;
      let moving = false;
      for (let i = 0; i < bars; i++) {
        level[i] = target[i] >= level[i] ? target[i] : Math.max(target[i], level[i] - fall * dt);
        if (level[i] >= peak[i]) { peak[i] = level[i]; peakAt[i] = ts; peakV[i] = 0; }
        else if (ts - peakAt[i] > PEAK_HOLD) { peakV[i] += PEAK_GRAVITY * dt; peak[i] = Math.max(level[i], peak[i] - peakV[i] * dt); }
        if (level[i] > 0.1 || peak[i] > 0.5 || target[i] > 0) moving = true;
      }
      if (Date.now() - (D.spectrumAt || 0) > 600) target.fill(0);
      draw();
      if (moving || Date.now() - (D.spectrumAt || 0) < 600) raf = requestAnimationFrame(step);
      else last = 0;
    };
    const kick = () => { if (!raf && shows(me)) raf = requestAnimationFrame(step); };

    const hint = setInterval(() => {
      if (!box.isConnected) return clearInterval(hint);
      const stale = Date.now() - (D.spectrumAt || 0) > 3000;
      msg.textContent = t(D.spectrumShown === false ? 'w.spectrum.save' : D.spectrumOk === false ? 'w.spectrum.unavailable' : 'w.spectrum.waiting');
      msg.hidden = !stale;
    }, 1000);

    return {
      update() {
        const src = D.spectrum;
        if (!src || !src.length) return;
        const next = new Float32Array(bars);
        for (let i = 0; i < bars; i++) {
          const a = Math.floor(i * src.length / bars), b = Math.max(a + 1, Math.floor((i + 1) * src.length / bars));
          let m = 0;
          for (let k = a; k < b; k++) m = Math.max(m, src[k] || 0);
          next[i] = m;
        }
        target = next;
        msg.hidden = true;
        kick();
      },
    };
  },
};
