// G-Helper Omni Edition & MyASUS 3-Way Live Sync Control Center
// Synchronizes in real time across: PhoneBox (Phone) <-> Omni Assistant (38421) <-> G-Helper Omni Edition (38422)
import { W } from '../registry.js';
import { api, h, haptic, icon, toast } from '../main.js';

W.ghelper = {
  needs: ['tick'],
  create(box, { o }) {
    const titleText = (o.title || 'G-Helper · Omni Sync').trim();

    // 3-Way Sync Live Badges
    const bOmni = h('span', 'gh-badge', '● Omni');
    const bGh = h('span', 'gh-badge', '● G-Helper');
    const modePill = h('button', 'gh-mode-btn', 'Auto');

    // Left column: Performance & Power (G-Helper core)
    const fanBadge = h('span', 'as-val', '—');
    const fanBtns = h('div', 'as-seg');
    const fanGroup = h('div', 'as-group',
      h('div', 'as-head', h('span', 'as-ico', icon('fan')), h('span', 'as-lbl', 'Fan Profile'), fanBadge),
      fanBtns);

    const hzBadge = h('span', 'as-val', '—');
    const hzBtns = h('div', 'as-seg');
    const hzGroup = h('div', 'as-group',
      h('div', 'as-head', h('span', 'as-ico', icon('monitor')), h('span', 'as-lbl', 'Refresh Rate'), hzBadge),
      hzBtns);

    const batBadge = h('span', 'as-val', '—');
    const batBtns = h('div', 'as-seg');
    const batGroup = h('div', 'as-group',
      h('div', 'as-head', h('span', 'as-ico', icon('battery')), h('span', 'as-lbl', 'Battery Limit'), batBadge),
      batBtns);

    // Brightness slider
    const brBadge = h('span', 'as-val', '—');
    const brSlider = h('input', 'as-range');
    brSlider.type = 'range'; brSlider.min = '0'; brSlider.max = '100'; brSlider.value = '50';
    let brDrag = false, brTimer = 0;
    const brGroup = h('div', 'as-group as-compact',
      h('div', 'as-head', h('span', 'as-ico', icon('sun')), h('span', 'as-lbl', 'Brightness'), brBadge),
      h('div', 'as-slider-row', brSlider));

    // Right column: Keyboard LED, Visual Mode, OLED Care / Hardware Toggles, Quick Actions
    const kbBadge = h('span', 'as-val', '—');
    const kbBtns = h('div', 'as-seg');
    const kbGroup = h('div', 'as-group',
      h('div', 'as-head', h('span', 'as-ico', icon('keyboard')), h('span', 'as-lbl', 'Keyboard LED'), kbBadge),
      kbBtns);

    const visBadge = h('span', 'as-val', '—');
    const visBtns = h('div', 'as-seg');
    const visGroup = h('div', 'as-group',
      h('div', 'as-head', h('span', 'as-ico', icon('palette')), h('span', 'as-lbl', 'Splendid Visual'), visBadge),
      visBtns);

    const dimBadge = h('span', 'as-val', '100%');
    const dimSlider = h('input', 'as-range');
    dimSlider.type = 'range'; dimSlider.min = '50'; dimSlider.max = '100'; dimSlider.value = '100';
    let dimDrag = false, dimTimer = 0;
    const dimGroup = h('div', 'as-group as-compact',
      h('div', 'as-head', h('span', 'as-ico', icon('sun')), h('span', 'as-lbl', 'OLED Dimming'), dimBadge),
      h('div', 'as-slider-row', dimSlider));

    const togglesGrid = h('div', 'gh-toggles');
    const actionsRow = h('div', 'gh-actions');

    box.append(
      h('div', 'w-title', titleText, h('div', 'gh-sync-pills', bOmni, bGh, modePill)),
      h('div', 'gh-grid',
        h('div', 'gh-col', fanGroup, hzGroup, batGroup, brGroup),
        h('div', 'gh-col', kbGroup, visGroup, dimGroup, togglesGrid, actionsRow)),
    );

    let data = null;
    let busy = false;
    let lastFetch = 0;

    const sendSync = async (params, toastMsg) => {
      const qs = new URLSearchParams(params).toString();
      try {
        const res = await api('/ghelper/sync?' + qs, 'POST', 6000);
        if (res?.state) { data = res.state; render(); }
        if (toastMsg) toast(toastMsg, 'ok', titleText, 2);
      } catch (e) {
        toast((e && e.message) || 'Gagal sinkronisasi 3-arah', 'err', titleText, 3);
      }
    };

    const runAction = async (action, label) => {
      if (busy) return;
      haptic();
      busy = true;
      render();
      try {
        const res = await api('/ghelper/action?action=' + encodeURIComponent(action), 'POST', 15_000);
        if (res?.state) data = res.state;
        toast(res?.message || `${label} selesai`, res?.ok === false ? 'warn' : 'ok', titleText, 3);
      } catch (e) {
        toast((e && e.message) || `Gagal menjalankan ${label}`, 'err', titleText, 4);
      } finally {
        busy = false;
        render();
      }
    };

    brSlider.addEventListener('pointerdown', () => { brDrag = true; });
    brSlider.addEventListener('pointerup', () => { brDrag = false; sendSync({ brightness: brSlider.value }); });
    brSlider.addEventListener('pointercancel', () => { brDrag = false; });
    brSlider.addEventListener('input', () => {
      const v = Number(brSlider.value);
      brBadge.textContent = `${v}%`;
      brSlider.style.setProperty('--p', `${v}%`);
      clearTimeout(brTimer);
      brTimer = setTimeout(() => sendSync({ brightness: String(v) }), 75);
    });

    dimSlider.addEventListener('pointerdown', () => { dimDrag = true; });
    dimSlider.addEventListener('pointerup', () => { dimDrag = false; sendSync({ 'myasus.oledFlickerFreeDimming': dimSlider.value }); });
    dimSlider.addEventListener('pointercancel', () => { dimDrag = false; });
    dimSlider.addEventListener('input', () => {
      const v = Number(dimSlider.value);
      dimBadge.textContent = `${v}%`;
      dimSlider.style.setProperty('--p', `${((v - 50) / 50) * 100}%`);
      clearTimeout(dimTimer);
      dimTimer = setTimeout(() => sendSync({ 'myasus.oledFlickerFreeDimming': String(v) }), 90);
    });

    modePill.addEventListener('click', () => {
      haptic();
      const cur = (data?.controlMode || 'auto').toLowerCase();
      const next = cur === 'auto' ? 'manual' : 'auto';
      sendSync({ controlMode: next }, `Kontrol 3-arah → ${next.toUpperCase()}`);
    });

    const makeSeg = (lbl, sub, active, cls, onClick) => {
      const b = h('button', 'as-btn gh-seg-btn' + (active ? ' on' : '') + (cls ? ' ' + cls : ''),
        h('b', null, lbl),
        sub ? h('small', null, sub) : null);
      b.disabled = busy;
      b.addEventListener('click', () => { haptic(); onClick(); });
      return b;
    };

    const render = () => {
      if (!data) return;
      const syn = data.synced || {};
      const hw = data.hardware || {};
      const my = data.myasus || {};
      const disp = hw.display || {};
      const br = hw.brightness || {};
      const kb = hw.keyboard || {};

      bOmni.classList.toggle('on', !!syn.omni);
      bGh.classList.toggle('on', !!syn.ghelper);
      const ctrl = (data.controlMode || 'auto').toLowerCase();
      modePill.textContent = ctrl === 'auto' ? 'Auto' : 'Manual';
      modePill.classList.toggle('on', ctrl === 'auto');

      // Fan profile
      const curFan = (data.fanMode || 'standard').toLowerCase();
      fanBadge.textContent = curFan.charAt(0).toUpperCase() + curFan.slice(1);
      fanBtns.replaceChildren(...[
        ['whisper', 'Silent', 'c-lo'],
        ['standard', 'Balanced', 'c-mid'],
        ['performance', 'Turbo', 'c-hot'],
      ].map(([id, lbl, cls]) =>
        makeSeg(lbl, null, curFan === id, cls, () => sendSync({ fanMode: id }, `Fan → ${lbl}`))));

      // Refresh rate (+ opt-in Auto toggle)
      const rates = Array.isArray(disp.supportedHz) && disp.supportedHz.length ? disp.supportedHz : [60, 120];
      const curHz = Number(data.refreshRateHz || disp.currentHz || 120);
      const autoHz = data.autoRefreshRate === true;
      hzBadge.textContent = `${curHz} Hz${autoHz ? ' · Auto' : ''}`;
      const hzNodes = rates.map((hz) =>
        makeSeg(`${hz} Hz`, null, !autoHz && curHz === hz, hz >= 120 ? 'c-hi' : 'c-lo',
          () => sendSync({ refreshRateHz: String(hz), autoRefreshRate: 'false' }, `Refresh → ${hz} Hz`)));
      if (rates.length >= 2) {
        hzNodes.push(makeSeg('Auto', null, autoHz, 'c-mid',
          () => sendSync({ autoRefreshRate: String(!autoHz) }, !autoHz ? 'Adaptive Hz ON' : 'Adaptive Hz OFF')));
      }
      hzBtns.replaceChildren(...hzNodes);

      // Battery charge limit
      const curBat = Number(data.batteryLimit || 80);
      batBadge.textContent = `${curBat}%`;
      batBtns.replaceChildren(...[
        [60, '60%', 'c-lo'],
        [80, '80%', 'c-mid'],
        [100, '100%', 'c-hi'],
      ].map(([lim, lbl, cls]) =>
        makeSeg(lbl, null, Math.abs(curBat - lim) <= 5, cls,
          () => sendSync({ batteryLimit: String(lim) }, `Battery Limit → ${lim}%`))));

      // Brightness
      brGroup.classList.toggle('dimmed', br.supported === false);
      if (br.supported !== false && !brDrag) {
        const lv = Math.max(0, Math.min(100, Number(br.level) || 0));
        brSlider.value = String(lv);
        brSlider.style.setProperty('--p', `${lv}%`);
        brBadge.textContent = `${lv}%`;
      }

      // Keyboard backlight
      const kbLabels = ['Off', 'Low', 'Med', 'Max'];
      const curKb = Math.max(0, Math.min(3, Number(kb.level) || 0));
      kbGroup.classList.toggle('dimmed', kb.supported === false);
      kbBadge.textContent = kb.supported === false ? 'N/A' : kbLabels[curKb];
      kbBtns.replaceChildren(...kbLabels.map((lbl, lv) =>
        makeSeg(lbl, null, kb.supported !== false && curKb === lv, lv === 0 ? 'c-lo' : lv === 3 ? 'c-hot' : 'c-hi',
          () => sendSync({ keyboard: String(lv) }, `Keyboard LED → ${lbl}`))));

      // Splendid Visual Mode
      const curVis = (my.visualMode || 'default').toLowerCase();
      visBadge.textContent = curVis.toUpperCase();
      visBtns.replaceChildren(...[
        ['default', 'Normal'],
        ['vivid', 'Vivid'],
        ['eyecare', 'EyeCare'],
        ['ereading', 'Read'],
      ].map(([id, lbl]) =>
        makeSeg(lbl, null, curVis === id, 'c-hi',
          () => sendSync({ 'myasus.visualMode': id }, `Visual → ${lbl}`))));

      // OLED Flicker-Free Dimming
      if (!dimDrag) {
        const dv = Math.max(50, Math.min(100, Number(my.oledFlickerFreeDimming ?? 100)));
        dimSlider.value = String(dv);
        dimSlider.style.setProperty('--p', `${((dv - 50) / 50) * 100}%`);
        dimBadge.textContent = `${dv}%`;
      }

      // Quick Hardware & OLED Care Toggles
      const toggleDefs = [
        ['Target Mode', !!my.targetModeEnabled, () => sendSync({ 'myasus.targetModeEnabled': String(!my.targetModeEnabled) }, `Target Mode ${!my.targetModeEnabled ? 'ON' : 'OFF'}`)],
        ['Tru2Life', !!my.tru2lifeEnabled, () => sendSync({ 'myasus.tru2lifeEnabled': String(!my.tru2lifeEnabled) }, `Tru2Life ${!my.tru2lifeEnabled ? 'ON' : 'OFF'}`)],
        ['Fn Lock', !!my.fnLock, () => sendSync({ 'myasus.fnLock': String(!my.fnLock) }, `Fn Lock ${!my.fnLock ? 'ON' : 'OFF'}`)],
        ['Touchpad', my.touchpadEnabled !== false, () => sendSync({ 'myasus.touchpadEnabled': String(!(my.touchpadEnabled !== false)) }, `Touchpad ${my.touchpadEnabled !== false ? 'OFF' : 'ON'}`)],
        ['Awake', !!data.awakeEnabled, () => sendSync({ awakeEnabled: String(!data.awakeEnabled) }, `Mode Awake ${!data.awakeEnabled ? 'ON' : 'OFF'}`)],
        ['Auto-Hide', !!my.oledTaskbarAutohide, () => sendSync({ 'myasus.oledTaskbarAutohide': String(!my.oledTaskbarAutohide) }, `Taskbar Auto-Hide ${!my.oledTaskbarAutohide ? 'ON' : 'OFF'}`)],
      ];
      togglesGrid.replaceChildren(...toggleDefs.map(([lbl, on, fn]) => {
        const b = h('button', 'gh-tog' + (on ? ' on' : ''), h('span', 'gh-tdot'), lbl);
        b.disabled = busy;
        b.addEventListener('click', () => { haptic(); fn(); });
        return b;
      }));

      // Quick 3-Way Actions
      actionsRow.replaceChildren(
        (() => {
          const b = h('button', 'gh-act primary', '⚡ Boost PC');
          b.disabled = busy;
          b.addEventListener('click', () => runAction('run_pc_boost', 'PC Boost'));
          return b;
        })(),
        (() => {
          const b = h('button', 'gh-act', '🎥 AI Cam');
          b.disabled = busy;
          b.addEventListener('click', () => runAction('open_ai_studio_camera', 'AI Studio Camera'));
          return b;
        })(),
        (() => {
          const b = h('button', 'gh-act', '🔄 Sync');
          b.disabled = busy;
          b.addEventListener('click', () => { haptic(); load(true); toast('Sinkronisasi 3-arah diperbarui', 'ok', titleText, 2); });
          return b;
        })(),
      );
    };

    const load = async (force = false) => {
      if (busy || brDrag || dimDrag) return;
      const now = Date.now();
      if (!force && now - lastFetch < 6000) return;
      lastFetch = now;
      try {
        data = await api('/ghelper/state', 'GET', 4000);
        render();
      } catch (_) {}
    };

    // Instant real-time update whenever Omni or G-Helper pushes a change on the laptop!
    const onLivePush = (e) => {
      if (e.detail && typeof e.detail === 'object') {
        data = e.detail;
        lastFetch = Date.now();
        render();
      }
    };
    window.addEventListener('phonebox-ghelper', onLivePush);

    load(true);
    return {
      update() { load(false); },
      destroy() { window.removeEventListener('phonebox-ghelper', onLivePush); },
    };
  },
};
