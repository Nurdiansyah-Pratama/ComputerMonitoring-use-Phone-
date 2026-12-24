// Omni Assistant Voice & Chat widget + 1-tap Global Quick Voice HUD (Phone <-> PhoneBoxAgent <-> Omni Rust)
// Supports both spoken Android TTS replies and silent Text + Notification-only mode via an instant toggle.
import { W } from '../registry.js';
import { api, bridge, h, haptic, icon, pushWeatherNotif, store, toast } from '../main.js';

let omniTtsEnabled = null;
let activeQuickSession = 0;
let quickHudEl = null;

export function isOmniTtsOn() {
  if (omniTtsEnabled === null) {
    try { omniTtsEnabled = store.get('omniTts', true) !== false; } catch (_) { omniTtsEnabled = true; }
  }
  return omniTtsEnabled;
}
export function setOmniTts(on) {
  omniTtsEnabled = !!on;
  try { store.set('omniTts', omniTtsEnabled); } catch (_) {}
  if (!omniTtsEnabled) stopPhoneSpeak();
  window.dispatchEvent(new CustomEvent('phonebox-omni-tts', { detail: omniTtsEnabled }));
}

export function speakOnPhone(text, lang = 'id-ID') {
  if (!isOmniTtsOn() || !text) return;
  const clean = String(text)
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[`*_#>~[\]]/g, ' ')
    .replace(/https?:\/\/\S+/g, 'tautan')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 650);
  if (!clean) return;
  try {
    if (bridge?.speak) { bridge.speak(clean, lang); return; }
  } catch (_) {}
  try {
    if (window.speechSynthesis) {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(clean);
      u.lang = lang;
      u.rate = 1.05;
      window.speechSynthesis.speak(u);
    }
  } catch (_) {}
}

export function stopPhoneSpeak() {
  try { bridge?.stopSpeaking && bridge.stopSpeaking(); } catch (_) {}
  try { window.speechSynthesis?.cancel(); } catch (_) {}
}

/** Sends a voice or text prompt to Omni Assistant through PhoneBoxAgent (works over Wi-Fi & USB). */
export async function sendToOmni(prompt, { lang = 'id-ID', notify = true } = {}) {
  const clean = String(prompt || '').trim();
  if (!clean) return null;
  const qs = 'text=' + encodeURIComponent(clean) + '&mode=general';
  const res = await api('/omni/chat?' + qs, 'POST', 50_000);
  if (res && res.ok) {
    const reply = res.message || 'Perintah dijalankan oleh Omni.';
    const actText = Array.isArray(res.actions) && res.actions.length ? `⚡ ${res.actions.join(' · ')}` : '';
    if (notify) {
      pushWeatherNotif({
        key: 'omni-' + Date.now(),
        source: 'pc',
        app: 'Omni Assistant',
        title: actText || `Omni (${res.provider || 'local'})`,
        text: reply,
        level: 'ok',
        ttlMs: 18_000,
      });
    }
    if (isOmniTtsOn()) speakOnPhone(reply, lang);
    window.dispatchEvent(new CustomEvent('phonebox-omni-history', { detail: res.history || null }));
    return res;
  }
  const err = (res && res.error) || 'Omni Assistant gagal memproses perintah.';
  if (notify) {
    pushWeatherNotif({
      key: 'omni-err-' + Date.now(),
      source: 'pc',
      app: 'Omni Assistant',
      title: 'Omni Error',
      text: err,
      level: 'error',
      ttlMs: 12_000,
    });
  }
  throw new Error(err);
}

// ---------- Global 1-Tap Quick Omni Voice HUD (triggered from #dots Mic button on any page) ----------
function ensureQuickHud() {
  if (quickHudEl) return quickHudEl;
  const micState = h('span', 'oh-dot');
  const title = h('b', 'oh-title', 'Omni Voice');
  const ttsBtn = h('button', 'oh-mini');
  const closeBtn = h('button', 'oh-mini', icon('x'));
  const textEl = h('div', 'oh-text', 'Tap Mic untuk bicara…');
  const subEl = h('div', 'oh-sub', '');

  const syncTtsBtn = () => {
    const on = isOmniTtsOn();
    ttsBtn.replaceChildren(icon(on ? 'volume-2' : 'volume-x'), on ? 'Suara' : 'Teks');
    ttsBtn.classList.toggle('on', on);
  };
  syncTtsBtn();
  window.addEventListener('phonebox-omni-tts', syncTtsBtn);

  ttsBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    haptic();
    const next = !isOmniTtsOn();
    setOmniTts(next);
    toast(next ? 'Omni: Suara TTS + Teks' : 'Omni: Teks & Notifikasi saja', 'ok', 'Omni Voice', 2);
  });
  closeBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (activeQuickSession && bridge?.cancelListening) bridge.cancelListening(activeQuickSession);
    activeQuickSession = 0;
    stopPhoneSpeak();
    quickHudEl.hidden = true;
  });

  quickHudEl = h('div', 'omni-hud',
    h('div', 'oh-head', micState, title, ttsBtn, closeBtn),
    textEl,
    subEl);
  quickHudEl.id = 'omniHud';
  quickHudEl.hidden = true;
  quickHudEl._set = (stateCls, headline, detail = '') => {
    quickHudEl.className = 'omni-hud' + (stateCls ? ' ' + stateCls : '');
    textEl.textContent = headline;
    subEl.textContent = detail;
    subEl.hidden = !detail;
  };
  document.body.appendChild(quickHudEl);
  return quickHudEl;
}

window.addEventListener('phonebox-speech', async (e) => {
  const { kind, text, id } = e.detail || {};
  if (!activeQuickSession || id !== activeQuickSession) return;
  const hud = ensureQuickHud();
  if (kind === 'ready') {
    hud._set('listening', 'Mendengarkan…', 'Ucapkan perintah untuk Omni Assistant');
  } else if (kind === 'partial') {
    hud._set('listening', text || 'Mendengarkan…', 'Suara terdeteksi…');
  } else if (kind === 'final') {
    activeQuickSession = 0;
    const spoken = (text || '').trim();
    if (!spoken) {
      hud._set('', 'Tidak ada suara terdengar', '');
      setTimeout(() => { if (!activeQuickSession && quickHudEl) quickHudEl.hidden = true; }, 2200);
      return;
    }
    hud._set('thinking', `“${spoken}”`, 'Mengirim ke Omni Assistant…');
    try {
      const res = await sendToOmni(spoken, { lang: 'id-ID', notify: true });
      const actInfo = res?.actions?.length ? `⚡ ${res.actions.join(' · ')}` : `${res?.provider || 'local'} · ${res?.latencyMs || 0}ms`;
      hud._set('done', res?.message || 'Selesai', actInfo);
      setTimeout(() => { if (!activeQuickSession && quickHudEl) quickHudEl.hidden = true; }, 9000);
    } catch (err) {
      hud._set('err', err?.message || 'Gagal menghubungi Omni', '');
      setTimeout(() => { if (!activeQuickSession && quickHudEl) quickHudEl.hidden = true; }, 5000);
    }
  } else if (kind === 'error') {
    activeQuickSession = 0;
    hud._set('err', text === 'cancelled' ? 'Dibatalkan' : 'Suara tidak dikenali, coba lagi', '');
    setTimeout(() => { if (!activeQuickSession && quickHudEl) quickHudEl.hidden = true; }, 2200);
  }
});

export function triggerQuickOmniVoice() {
  haptic();
  stopPhoneSpeak();
  const hud = ensureQuickHud();
  if (activeQuickSession) {
    try { bridge?.stopListening && bridge.stopListening(activeQuickSession); } catch (_) {}
    return;
  }
  if (!bridge?.listen || !bridge?.canListen || !bridge.canListen()) {
    hud.hidden = false;
    hud._set('err', 'Mic hanya tersedia di aplikasi Android PhoneBox', 'Gunakan halaman Omni Voice untuk ketik teks');
    setTimeout(() => { if (quickHudEl) quickHudEl.hidden = true; }, 3500);
    return;
  }
  const sid = bridge.listen('id-ID', false) || 0;
  if (!sid) return;
  activeQuickSession = sid;
  hud.hidden = false;
  hud._set('listening', 'Mendengarkan…', 'Bicara sekarang (Bahasa Indonesia / Inggris)');
}

// ---------- Full Omni Voice & Chat Widget ----------
W.omni = {
  needs: ['tick'],
  create(box, { o }) {
    if (o.tts === false && store.get('omniTts', null) === null) setOmniTts(false);
    const titleText = (o.title || 'Omni Voice').trim();
    const lang = String(o.language || 'id-ID').trim() || 'id-ID';

    const statusBadge = h('span', 'om-status', 'Memeriksa…');
    const ttsToggle = h('button', 'om-pill');
    const clearBtn = h('button', 'om-pill', 'Clear');

    const feed = h('div', 'om-feed');
    const chipsRow = h('div', 'om-chips');

    const micBtn = h('button', 'om-mic', icon('mic'));
    micBtn.setAttribute('aria-label', 'Bicara ke Omni');
    const input = h('input', 'om-input');
    input.type = 'text';
    input.placeholder = 'Bicara lewat Mic atau ketik perintah untuk Omni…';
    input.autocomplete = 'off';
    const sendBtn = h('button', 'om-send', 'Kirim');

    box.append(
      h('div', 'w-title', titleText, statusBadge, ttsToggle, clearBtn),
      feed,
      chipsRow,
      h('div', 'om-bar', micBtn, input, sendBtn),
    );

    let history = [];
    let busy = false;
    let session = 0;
    let lastStatusAt = 0;

    const syncTtsUi = () => {
      const on = isOmniTtsOn();
      ttsToggle.replaceChildren(icon(on ? 'volume-2' : 'volume-x'), on ? 'TTS Aktif' : 'Teks Saja');
      ttsToggle.classList.toggle('on', on);
    };
    syncTtsUi();
    const onTtsEvt = () => syncTtsUi();
    window.addEventListener('phonebox-omni-tts', onTtsEvt);

    ttsToggle.addEventListener('click', () => {
      haptic();
      const next = !isOmniTtsOn();
      setOmniTts(next);
      toast(next ? 'Balasan Omni dibacakan suara (TTS)' : 'Mode senyap: Teks + Notifikasi saja', 'ok', titleText, 3);
    });

    clearBtn.addEventListener('click', async () => {
      haptic();
      stopPhoneSpeak();
      history = [];
      renderFeed();
      try { await api('/omni/clear', 'POST', 4000); } catch (_) {}
    });

    const renderFeed = (liveNote = '') => {
      if (!history.length && !liveNote) {
        feed.replaceChildren(h('div', 'empty', 'Tap tombol 🎙️ Mic dan ucapkan perintah untuk Omni Assistant\n(contoh: "aktifkan mode performance", "boost pc", "buka VS Code")'));
        return;
      }
      const nodes = history.map((m) => {
        const isUser = m.role === 'user';
        const acts = Array.isArray(m.actions) && m.actions.length
          ? h('div', 'om-acts', ...m.actions.map((a) => h('span', 'om-act', `⚡ ${a}`)))
          : null;
        const meta = !isUser && m.provider ? h('small', 'om-meta', m.provider) : null;
        const replay = !isUser
          ? (() => {
              const b = h('button', 'om-say', icon('volume-2'));
              b.title = 'Bacakan lagi';
              b.addEventListener('click', () => { haptic(); speakOnPhone(m.content, lang); });
              return b;
            })()
          : null;
        return h('div', 'om-msg ' + (isUser ? 'u' : 'a'),
          h('div', 'om-bubble',
            h('div', 'om-txt', m.content),
            acts,
            (meta || replay) ? h('div', 'om-foot', meta || '', replay || '') : null));
      });
      if (liveNote) nodes.push(h('div', 'om-msg a', h('div', 'om-bubble live', liveNote)));
      feed.replaceChildren(...nodes);
      feed.scrollTop = feed.scrollHeight;
    };

    const runPrompt = async (txt) => {
      const clean = (txt || '').trim();
      if (!clean || busy) return;
      busy = true;
      micBtn.disabled = true;
      sendBtn.disabled = true;
      input.value = '';
      history = [...history, { role: 'user', content: clean, at: Date.now() }];
      renderFeed('Omni sedang memproses…');
      try {
        const res = await sendToOmni(clean, { lang, notify: true });
        if (res?.history) history = res.history;
        else if (res?.message) history = [...history, { role: 'assistant', content: res.message, provider: res.provider, actions: res.actions, at: Date.now() }];
        renderFeed();
      } catch (e) {
        renderFeed();
        toast(e?.message || 'Gagal menghubungi Omni Assistant', 'err', titleText, 4);
      } finally {
        busy = false;
        micBtn.disabled = false;
        sendBtn.disabled = false;
      }
    };

    // Quick 1-tap Omni commands
    const quickCmds = [
      ['⚡ Boost PC', 'boost pc sekarang'],
      ['💻 Status', 'cek status laptop sekarang'],
      ['🌀 Performance', 'aktifkan mode performance'],
      ['🤫 Whisper', 'aktifkan mode whisper'],
      ['👁️ Cek Layar', 'analisis layar laptop sekarang'],
    ];
    chipsRow.replaceChildren(...quickCmds.map(([lbl, cmd]) => {
      const b = h('button', 'om-chip', lbl);
      b.addEventListener('click', () => { haptic(); runPrompt(cmd); });
      return b;
    }));

    const onSpeech = (e) => {
      const { kind, text, id } = e.detail || {};
      if (!session || id !== session) return;
      if (kind === 'ready') {
        renderFeed('🎙️ Mendengarkan… bicara sekarang');
      } else if (kind === 'partial') {
        renderFeed(`🎙️ ${text || 'Mendengarkan…'}`);
      } else if (kind === 'final') {
        session = 0;
        micBtn.classList.remove('on');
        const spoken = (text || '').trim();
        if (spoken) runPrompt(spoken);
        else renderFeed();
      } else if (kind === 'error') {
        session = 0;
        micBtn.classList.remove('on');
        renderFeed();
      }
    };
    window.addEventListener('phonebox-speech', onSpeech);

    const onHist = (e) => {
      if (Array.isArray(e.detail)) { history = e.detail; renderFeed(); }
    };
    window.addEventListener('phonebox-omni-history', onHist);

    micBtn.addEventListener('click', () => {
      haptic();
      stopPhoneSpeak();
      if (session) {
        try { bridge?.stopListening && bridge.stopListening(session); } catch (_) {}
        return;
      }
      if (!bridge?.listen || !bridge?.canListen || !bridge.canListen()) {
        toast('Gunakan HP Android PhoneBox untuk tombol Mic (atau ketik di kolom teks)', 'warn', titleText, 3);
        return;
      }
      session = bridge.listen(lang, false) || 0;
      if (session) {
        micBtn.classList.add('on');
        renderFeed('🎙️ Mendengarkan…');
      }
    });

    sendBtn.addEventListener('click', () => { haptic(); runPrompt(input.value); });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); runPrompt(input.value); }
    });

    const pollStatus = async (force = false) => {
      const now = Date.now();
      if (!force && now - lastStatusAt < 10_000) return;
      lastStatusAt = now;
      try {
        const st = await api('/omni/status', 'GET', 2500);
        const on = !!st?.online;
        statusBadge.textContent = on ? `Online${st.version ? ' v' + st.version : ''}` : 'Omni Offline';
        statusBadge.classList.toggle('on', on);
        if (force) {
          const hRes = await api('/omni/history', 'GET', 2500);
          if (Array.isArray(hRes?.items) && hRes.items.length) { history = hRes.items; renderFeed(); }
        }
      } catch (_) {
        statusBadge.textContent = 'Offline';
        statusBadge.classList.remove('on');
      }
    };

    renderFeed();
    pollStatus(true);
    return {
      update() { pollStatus(false); },
      destroy() {
        window.removeEventListener('phonebox-speech', onSpeech);
        window.removeEventListener('phonebox-omni-tts', onTtsEvt);
        window.removeEventListener('phonebox-omni-history', onHist);
        if (session && bridge?.cancelListening) bridge.cancelListening(session);
      },
    };
  },
};
