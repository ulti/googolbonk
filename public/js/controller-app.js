// Mobile Phone Controller App for GoogolBonk — Ultra-Low-Latency Touchpad + Win95 Color Picker + Live Upgrades
(function () {
  const Proto = window.BonkProtocol;
  const Upgrades = window.BonkUpgrades;
  const params = new URLSearchParams(location.search);
  const roomId = (params.get('room') || '').toUpperCase().trim();
  const peerTarget = (params.get('peer') || '').trim();

  const phoneTitle = document.getElementById('phoneTitle');
  const touchpad = document.getElementById('touchpad');
  const touchpadHint = document.getElementById('touchpadHint');
  const miniPaddle = document.getElementById('miniPaddle');
  const btnAction = document.getElementById('btnAction');
  const btnOpenColor = document.getElementById('btnOpenColor');
  const toolbarSwatch = document.getElementById('toolbarSwatch');
  const btnToggleMode = document.getElementById('btnToggleMode');
  const btnFullscreen = document.getElementById('btnFullscreen');
  const hudBoard = document.getElementById('hudBoard');
  const hudScore = document.getElementById('hudScore');
  const statusDot = document.getElementById('statusDot');
  const statusText = document.getElementById('statusText');
  const pingText = document.getElementById('pingText');

  const colorModal = document.getElementById('colorModal');
  const pickerTitle = document.getElementById('pickerTitle');
  const previewPaddle = document.getElementById('previewPaddle');
  const colorGrid = document.getElementById('colorGrid');
  const btnClosePicker = document.getElementById('btnClosePicker');
  const btnPickerReady = document.getElementById('btnPickerReady');

  // Upgrades modal elements
  const upgradesModal = document.getElementById('upgradesModal');
  const btnCloseUpgrades = document.getElementById('btnCloseUpgrades');
  const btnDoneUpgrades = document.getElementById('btnDoneUpgrades');
  const upgPointsText = document.getElementById('upgPointsText');
  const upgList = document.getElementById('upgList');
  const tabWide = document.getElementById('tabWide');
  const tabShadow = document.getElementById('tabShadow');
  const wideTreeControls = document.getElementById('wideTreeControls');
  const radioWideMax = document.getElementById('radioWideMax');
  const radioWideMin = document.getElementById('radioWideMin');
  const wideMinLabel = document.getElementById('wideMinLabel');
  const wideBaseLabel = document.getElementById('wideBaseLabel');
  const wideMaxLabel = document.getElementById('wideMaxLabel');

  const upgradeState = new Upgrades.UpgradeState(false);

  let playerName = 'P1';
  let currentColor = Proto.PALETTE[0].hex;
  let hasShownInitialPicker = false;
  let mode = 'direct';
  let normX = 0.5;
  let dirty = false;
  let activePointerId = null;
  let lastPointerClientX = 0;
  let isTouching = false;
  let wakeLock = null;
  let client = null;

  let currentScore = 0;
  let canLaunch = true;
  let canAffordUpgrade = false;
  let upgradesOpen = false;
  let activeUpgTab = 'core';

  if (!roomId && !peerTarget) {
    statusText.textContent = 'Missing ?room= code. Scan QR on desktop!';
    statusDot.className = 'dot-status err';
    return;
  }

  function applyLocalColor(hex) {
    currentColor = hex;
    toolbarSwatch.style.background = hex;
    miniPaddle.style.background = hex;
    previewPaddle.style.background = hex;
    document.querySelectorAll('.color-tile').forEach((tile) => {
      tile.classList.toggle('selected', tile.dataset.hex === hex);
    });
  }

  Proto.PALETTE.forEach((entry) => {
    const btn = document.createElement('button');
    btn.className = 'color-tile';
    btn.style.background = entry.hex;
    btn.dataset.hex = entry.hex;
    btn.title = entry.name;
    btn.setAttribute('aria-label', entry.name);
    btn.addEventListener('click', () => {
      applyLocalColor(entry.hex);
      client?.sendControl({ t: 'color', color: entry.hex });
      vibrate([12]);
    });
    colorGrid.appendChild(btn);
  });

  function openColorPicker() {
    if (upgradesOpen) closeUpgradesModal();
    pickerTitle.textContent = `${playerName} - Choose Paddle Color`;
    previewPaddle.textContent = playerName;
    applyLocalColor(currentColor);
    colorModal.classList.remove('hidden');
  }

  function closeColorPicker() {
    colorModal.classList.add('hidden');
    client?.sendControl({ t: 'ready' });
    requestWakeLock();
  }

  btnOpenColor.addEventListener('click', openColorPicker);
  btnClosePicker.addEventListener('click', closeColorPicker);
  btnPickerReady.addEventListener('click', closeColorPicker);

  function vibrate(pattern) {
    if (navigator.vibrate) {
      try { navigator.vibrate(pattern); } catch {}
    }
  }

  async function requestWakeLock() {
    if ('wakeLock' in navigator && !wakeLock) {
      try {
        wakeLock = await navigator.wakeLock.request('screen');
        wakeLock.addEventListener('release', () => { wakeLock = null; });
      } catch {}
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') requestWakeLock();
  });

  const canFullscreen = Boolean(
    document.fullscreenEnabled ||
    document.webkitFullscreenEnabled ||
    document.documentElement.requestFullscreen ||
    document.documentElement.webkitRequestFullscreen
  );
  if (!canFullscreen) {
    btnFullscreen.classList.add('hidden');
  } else {
    btnFullscreen.addEventListener('click', () => {
      if (!document.fullscreenElement && !document.webkitFullscreenElement) {
        const req = document.documentElement.requestFullscreen || document.documentElement.webkitRequestFullscreen;
        try { Promise.resolve(req?.call(document.documentElement)).catch(() => {}); } catch {}
      } else {
        const exit = document.exitFullscreen || document.webkitExitFullscreen;
        try { Promise.resolve(exit?.call(document)).catch(() => {}); } catch {}
      }
    });
  }

  btnToggleMode.addEventListener('click', () => {
    mode = mode === 'direct' ? 'trackpad' : 'direct';
    btnToggleMode.textContent = mode === 'direct' ? 'Mode: Direct' : 'Mode: Trackpad';
    touchpadHint.textContent = mode === 'direct' ? 'SLIDE LEFT / RIGHT' : 'DRAG LEFT / RIGHT';
    vibrate([10]);
  });

  // --- Phone Upgrades Modal ---
  function openUpgradesModal() {
    if (upgradesOpen) return;
    upgradesOpen = true;
    upgradesModal.classList.remove('hidden');
    client?.sendControl({ t: 'upg_ui', open: true });
    renderUpgradesList();
    vibrate([14]);
  }

  function closeUpgradesModal() {
    if (!upgradesOpen) return;
    upgradesOpen = false;
    upgradesModal.classList.add('hidden');
    client?.sendControl({ t: 'upg_ui', open: false });
    vibrate([10]);
  }

  btnCloseUpgrades.addEventListener('click', closeUpgradesModal);
  btnDoneUpgrades.addEventListener('click', closeUpgradesModal);

  document.querySelectorAll('#upgTabs .w95-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      activeUpgTab = tab.dataset.tab;
      renderUpgradesList();
    });
  });

  radioWideMax.addEventListener('change', () => {
    if (radioWideMax.checked) {
      upgradeState.setActiveWideTree('max');
      client?.sendControl({ t: 'upg_tree', tree: 'max' });
      renderUpgradesList();
      vibrate([12]);
    }
  });

  radioWideMin.addEventListener('change', () => {
    if (radioWideMin.checked) {
      upgradeState.setActiveWideTree('min');
      client?.sendControl({ t: 'upg_tree', tree: 'min' });
      renderUpgradesList();
      vibrate([12]);
    }
  });

  function updateUpgradesHeader() {
    upgPointsText.textContent = `${Upgrades.formatPoints(currentScore)} pts`;
  }

  function renderUpgradesList() {
    tabWide.classList.toggle('hidden', !upgradeState.isTabVisible('wide'));
    tabShadow.classList.toggle('hidden', !upgradeState.isTabVisible('shadow'));
    if (activeUpgTab === 'wide' && !upgradeState.isTabVisible('wide')) {
      activeUpgTab = 'core';
    }
    if (activeUpgTab === 'shadow' && !upgradeState.isTabVisible('shadow')) {
      activeUpgTab = 'econ';
    }

    document.querySelectorAll('#upgTabs .w95-tab').forEach((t) => {
      t.classList.toggle('active', t.dataset.tab === activeUpgTab);
    });

    wideTreeControls.classList.toggle('hidden', activeUpgTab !== 'wide');
    if (activeUpgTab === 'wide') {
      radioWideMax.checked = upgradeState.activeWideTree === 'max';
      radioWideMin.checked = upgradeState.activeWideTree === 'min';
      const b = upgradeState.getWideBounds();
      wideMinLabel.textContent = `Min: ${Math.round(b.minW)}px`;
      wideBaseLabel.textContent = `Base: ${Math.round(b.base)}px`;
      wideMaxLabel.textContent = `Max: ${Math.round(b.maxW)}px`;
    }

    const items = Upgrades.DEFS.filter((d) => d.tab === activeUpgTab && upgradeState.isVisible(d.id));
    upgList.innerHTML = '';

    for (const def of items) {
      const lv = upgradeState.getLevel(def.id);
      const cost = upgradeState.getCost(def.id);
      const isMax = !Number.isFinite(cost);
      const affordable = !isMax && currentScore >= cost;

      const row = document.createElement('div');
      row.className = 'phone-upg-row';
      if (def.tree && upgradeState.activeWideTree !== def.tree) {
        row.classList.add('inactive-tree');
      }

      const info = document.createElement('div');
      info.className = 'phone-upg-info';

      const name = document.createElement('div');
      name.className = 'phone-upg-name';
      const activeTag = def.tree && upgradeState.activeWideTree === def.tree ? ' [Active]' : '';
      name.textContent = `${def.name} Lv.${lv}${activeTag}`;

      const stat = document.createElement('div');
      stat.className = 'phone-upg-stat';
      stat.textContent = def.stat(lv);

      info.append(name, stat);

      const btn = document.createElement('button');
      btn.className = 'w95-btn phone-upg-buy' + (affordable ? ' affordable' : '');
      btn.dataset.upgId = def.id;
      btn.disabled = !affordable;
      btn.textContent = isMax ? 'MAX' : Upgrades.formatPoints(cost);
      btn.addEventListener('click', () => {
        if (currentScore < upgradeState.getCost(def.id)) return;
        client?.sendControl({ t: 'upg_buy', id: def.id });
        vibrate([16]);
      });

      row.append(info, btn);
      upgList.appendChild(row);
    }

    updateUpgradesHeader();
  }

  function refreshUpgradeAffordability() {
    updateUpgradesHeader();
    let needRebuild = false;
    upgList.querySelectorAll('.phone-upg-buy').forEach((btn) => {
      const id = btn.dataset.upgId;
      const cost = upgradeState.getCost(id);
      const affordable = Number.isFinite(cost) && currentScore >= cost;
      btn.disabled = !affordable;
      btn.classList.toggle('affordable', affordable);
    });
    if (tabWide.classList.contains('hidden') && upgradeState.isTabVisible('wide')) {
      needRebuild = true;
    }
    if (tabShadow.classList.contains('hidden') && upgradeState.isTabVisible('shadow')) {
      needRebuild = true;
    }
    if (needRebuild) renderUpgradesList();
  }

  // --- Action Button (Launch -> Upgrades when affordable, else disabled gray) ---
  function updateActionButton() {
    if (canLaunch) {
      btnAction.textContent = 'LAUNCH';
      btnAction.disabled = false;
      btnAction.classList.add('glow');
      btnAction.classList.remove('upgrade-ready');
    } else {
      btnAction.textContent = 'UPGRADES';
      btnAction.classList.remove('glow');
      if (canAffordUpgrade) {
        btnAction.disabled = false;
        btnAction.classList.add('upgrade-ready');
      } else {
        btnAction.disabled = true;
        btnAction.classList.remove('upgrade-ready');
      }
    }
  }
  updateActionButton();

  btnAction.addEventListener('pointerdown', (ev) => {
    if (btnAction.disabled) return;
    ev.preventDefault();
    requestWakeLock();
    btnAction.classList.add('pressed');
    if (canLaunch) {
      client?.sendInput(normX, Proto.FLAGS.ACTION | (isTouching ? Proto.FLAGS.TOUCHING : 0));
      client?.sendControl({ t: 'action' });
      vibrate([18]);
    } else if (canAffordUpgrade) {
      openUpgradesModal();
    }
  });

  const releaseAction = () => btnAction.classList.remove('pressed');
  btnAction.addEventListener('pointerup', releaseAction);
  btnAction.addEventListener('pointercancel', releaseAction);
  btnAction.addEventListener('pointerleave', releaseAction);

  // --- Touchpad Controls ---
  function updateMiniPaddleVisual() {
    const pct = 8 + normX * 84;
    miniPaddle.style.left = `${pct}%`;
    miniPaddle.classList.toggle('active', isTouching);
  }
  updateMiniPaddleVisual();

  function computeDirectNormX(clientX) {
    const rect = touchpad.getBoundingClientRect();
    const pad = rect.width * 0.06;
    const usable = Math.max(1, rect.width - pad * 2);
    return Math.max(0, Math.min(1, (clientX - rect.left - pad) / usable));
  }

  // Prevent iOS Safari edge swipe / rubber-band scrolling from cancelling touchpad drags
  touchpad.addEventListener('touchstart', (ev) => { ev.preventDefault(); }, { passive: false });
  touchpad.addEventListener('touchmove', (ev) => { ev.preventDefault(); }, { passive: false });

  touchpad.addEventListener('pointerdown', (ev) => {
    ev.preventDefault();
    requestWakeLock();
    activePointerId = ev.pointerId;
    try { touchpad.setPointerCapture?.(ev.pointerId); } catch {}
    isTouching = true;
    lastPointerClientX = ev.clientX;
    if (mode === 'direct') normX = computeDirectNormX(ev.clientX);
    updateMiniPaddleVisual();
    client?.sendInput(normX, Proto.FLAGS.TOUCHING);
    dirty = false;
  });

  touchpad.addEventListener('pointermove', (ev) => {
    if (ev.pointerId !== activePointerId) return;
    ev.preventDefault();
    if (mode === 'direct') {
      normX = computeDirectNormX(ev.clientX);
    } else {
      const rect = touchpad.getBoundingClientRect();
      const dx = ev.clientX - lastPointerClientX;
      lastPointerClientX = ev.clientX;
      normX = Math.max(0, Math.min(1, normX + (dx / Math.max(1, rect.width)) * 1.35));
    }
    updateMiniPaddleVisual();
    dirty = true;
  });

  function endTouch(ev) {
    if (ev.pointerId !== activePointerId) return;
    activePointerId = null;
    isTouching = false;
    updateMiniPaddleVisual();
    client?.sendInput(normX, 0);
  }

  touchpad.addEventListener('pointerup', endTouch);
  touchpad.addEventListener('pointercancel', endTouch);

  function sendLoop() {
    if (dirty) {
      client?.sendInput(normX, isTouching ? Proto.FLAGS.TOUCHING : 0);
      dirty = false;
    }
    requestAnimationFrame(sendLoop);
  }
  requestAnimationFrame(sendLoop);

  client = new window.RtcClient(roomId, {
    onStateChange: (state, detail) => {
      statusText.textContent = detail || state;
      if (state === 'webrtc-p2p') statusDot.className = 'dot-status p2p';
      else if (state === 'lan-ws') statusDot.className = 'dot-status ws';
      else if (state === 'disconnected') statusDot.className = 'dot-status err';
      else statusDot.className = 'dot-status';
    },
    onConnected: () => client.sendInput(normX, 0),
    onRtt: (ms) => { pingText.textContent = `${ms} ms`; },
    onHaptic: (pattern) => {
      if (pattern === Proto.HAPTIC.BOUNCE) vibrate([12]);
      else if (pattern === Proto.HAPTIC.POWERUP) vibrate([20, 30, 35]);
      else if (pattern === Proto.HAPTIC.LASER) vibrate([8]);
      else if (pattern === Proto.HAPTIC.LEVEL_CLEAR) vibrate([30, 40, 30, 40, 60]);
    },
    onControl: (msg) => {
      if (msg.t === 'welcome') {
        playerName = msg.name || `P${msg.playerNum || 1}`;
        phoneTitle.textContent = `GoogolBonk · ${playerName} · Room ${roomId}`;
        miniPaddle.textContent = playerName;
        previewPaddle.textContent = playerName;
        if (msg.color) applyLocalColor(msg.color);
        if (msg.upgrades) upgradeState.applySnapshot(msg.upgrades);
        updateHud(msg, true);
        if (!hasShownInitialPicker) {
          hasShownInitialPicker = true;
          openColorPicker();
        }
      } else if (msg.t === 'hud') {
        const hadSnap = Boolean(msg.upgrades);
        if (msg.upgrades) upgradeState.applySnapshot(msg.upgrades);
        updateHud(msg, hadSnap);
      } else if (msg.t === 'upgrades') {
        if (msg.upgrades) upgradeState.applySnapshot(msg.upgrades);
        if (typeof msg.score === 'number') currentScore = msg.score;
        canAffordUpgrade = upgradeState.canAffordAny(currentScore);
        updateActionButton();
        if (upgradesOpen) renderUpgradesList();
      }
    },
  });

  function updateHud(h, fullRebuild = false) {
    if (typeof h.boardNum === 'number') hudBoard.textContent = `#${h.boardNum}`;
    if (typeof h.score === 'number') currentScore = h.score;
    if (typeof h.peakScore === 'number') {
      if (upgradeState.recordScore(h.peakScore)) fullRebuild = true;
    } else if (typeof h.score === 'number') {
      if (upgradeState.recordScore(h.score)) fullRebuild = true;
    }
    if (typeof h.scoreFormatted === 'string') hudScore.textContent = h.scoreFormatted;
    if (typeof h.canLaunch === 'boolean') canLaunch = h.canLaunch;
    if (typeof h.canAffordUpgrade === 'boolean') canAffordUpgrade = h.canAffordUpgrade;
    else canAffordUpgrade = upgradeState.canAffordAny(currentScore);

    updateActionButton();
    if (upgradesOpen) {
      if (fullRebuild) renderUpgradesList();
      else refreshUpgradeAffordability();
    }
  }

  client.connect();
})();
