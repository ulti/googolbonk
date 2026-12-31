// GoogolBonk Remote Play P2P Rollback Client App
(function () {
  const Proto = window.BonkProtocol;
  const Upgrades = window.BonkUpgrades;
  const params = new URLSearchParams(location.search);
  const roomId = (params.get('room') || '').toUpperCase().trim();
  const peerTarget = (params.get('peer') || '').trim();

  const canvas = document.getElementById('remoteCanvas');
  const remoteTitle = document.getElementById('remoteTitle');
  const btnColor = document.getElementById('btnColor');
  const colorSwatch = document.getElementById('colorSwatch');
  const btnAction = document.getElementById('btnAction');
  const btnMute = document.getElementById('btnMute');
  const simPingSelect = document.getElementById('simPingSelect');
  const btnManualP2P = document.getElementById('btnManualP2P');
  const btnOpenP2PCode = document.getElementById('btnOpenP2PCode');

  const statusDot = document.getElementById('statusDot');
  const statusText = document.getElementById('statusText');
  const rttCell = document.getElementById('rttCell');
  const snapCell = document.getElementById('snapCell');
  const rbCell = document.getElementById('rbCell');

  const colorModal = document.getElementById('colorModal');
  const pickerTitle = document.getElementById('pickerTitle');
  const colorGrid = document.getElementById('colorGrid');
  const btnCloseColor = document.getElementById('btnCloseColor');
  const btnColorReady = document.getElementById('btnColorReady');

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

  const p2pModal = document.getElementById('p2pModal');
  const btnCloseP2P = document.getElementById('btnCloseP2P');
  const offerInput = document.getElementById('offerInput');
  const answerOutput = document.getElementById('answerOutput');
  const btnMakeAnswer = document.getElementById('btnMakeAnswer');
  const btnCopyAnswer = document.getElementById('btnCopyAnswer');
  const p2pStatusText = document.getElementById('p2pStatusText');

  const sfx = new window.RetroSfx();
  const upgradeState = new Upgrades.UpgradeState(false);

  const game = new window.GoogolBonkGame(canvas, sfx, upgradeState, {
    isRemoteClient: true,
  });

  let playerName = 'P1';
  let localPlayerNum = null;
  let currentColor = Proto.PALETTE[1].hex;
  let hasShownPicker = false;
  let normX = 0.5;
  let keys = { left: false, right: false };
  let canLaunch = true;
  let canAffordUpgrade = false;
  let upgradesOpen = false;
  let activeUpgTab = 'core';
  let currentScore = 0;

  function applyColor(hex) {
    currentColor = hex;
    colorSwatch.style.background = hex;
    document.querySelectorAll('.remote-color-tile').forEach((tile) => {
      tile.classList.toggle('selected', tile.dataset.hex === hex);
    });
  }

  Proto.PALETTE.forEach((entry) => {
    const btn = document.createElement('button');
    btn.className = 'remote-color-tile';
    btn.style.background = entry.hex;
    btn.dataset.hex = entry.hex;
    btn.title = entry.name;
    btn.addEventListener('click', () => {
      sfx.unlock();
      applyColor(entry.hex);
      remoteClient.sendControl({ t: 'color', color: entry.hex });
    });
    colorGrid.appendChild(btn);
  });
  applyColor(currentColor);

  function openColorPicker() {
    if (upgradesOpen) closeUpgradesModal();
    pickerTitle.textContent = `${playerName} - Choose Paddle Color`;
    applyColor(currentColor);
    colorModal.classList.remove('hidden');
  }

  function closeColorPicker() {
    sfx.unlock();
    colorModal.classList.add('hidden');
    remoteClient.sendControl({ t: 'ready' });
  }

  btnColor.addEventListener('click', openColorPicker);
  btnCloseColor.addEventListener('click', closeColorPicker);
  btnColorReady.addEventListener('click', closeColorPicker);

  btnMute.addEventListener('click', () => {
    sfx.setMuted(!sfx.muted);
    btnMute.textContent = sfx.muted ? 'Sound: Off' : 'Sound: On';
  });

  // --- Upgrades Modal ---
  function openUpgradesModal() {
    if (upgradesOpen) return;
    upgradesOpen = true;
    upgradesModal.classList.remove('hidden');
    remoteClient.sendControl({ t: 'upg_ui', open: true });
    renderUpgradesList();
  }

  function closeUpgradesModal() {
    if (!upgradesOpen) return;
    upgradesOpen = false;
    upgradesModal.classList.add('hidden');
    remoteClient.sendControl({ t: 'upg_ui', open: false });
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
      remoteClient.sendControl({ t: 'upg_tree', tree: 'max' });
      renderUpgradesList();
    }
  });

  radioWideMin.addEventListener('change', () => {
    if (radioWideMin.checked) {
      upgradeState.setActiveWideTree('min');
      remoteClient.sendControl({ t: 'upg_tree', tree: 'min' });
      renderUpgradesList();
    }
  });

  function renderUpgradesList() {
    tabWide.classList.toggle('hidden', !upgradeState.isTabVisible('wide'));
    tabShadow.classList.toggle('hidden', !upgradeState.isTabVisible('shadow'));
    if (activeUpgTab === 'wide' && !upgradeState.isTabVisible('wide')) activeUpgTab = 'core';
    if (activeUpgTab === 'shadow' && !upgradeState.isTabVisible('shadow')) activeUpgTab = 'econ';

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

    upgPointsText.textContent = `${Upgrades.formatPoints(currentScore)} pts`;
    const items = Upgrades.DEFS.filter((d) => d.tab === activeUpgTab && upgradeState.isVisible(d.id));
    upgList.innerHTML = '';

    for (const def of items) {
      const lv = upgradeState.getLevel(def.id);
      const cost = upgradeState.getCost(def.id);
      const isMax = !Number.isFinite(cost);
      const affordable = !isMax && currentScore >= cost;

      const row = document.createElement('div');
      row.className = 'remote-upg-row';
      if (def.tree && upgradeState.activeWideTree !== def.tree) row.classList.add('inactive-tree');

      const info = document.createElement('div');
      const name = document.createElement('div');
      name.style.fontWeight = '700';
      const activeTag = def.tree && upgradeState.activeWideTree === def.tree ? ' [Active]' : '';
      name.textContent = `${def.name} Lv.${lv}${activeTag}`;
      const stat = document.createElement('div');
      stat.style.color = '#000080';
      stat.textContent = def.stat(lv);
      info.append(name, stat);

      const btn = document.createElement('button');
      btn.className = 'w95-btn remote-upg-buy' + (affordable ? ' affordable' : '');
      btn.dataset.upgId = def.id;
      btn.disabled = !affordable;
      btn.textContent = isMax ? 'MAX' : Upgrades.formatPoints(cost);
      btn.addEventListener('click', () => {
        if (currentScore < upgradeState.getCost(def.id)) return;
        remoteClient.sendControl({ t: 'upg_buy', id: def.id });
      });

      row.append(info, btn);
      upgList.appendChild(row);
    }
  }

  function updateActionButton() {
    if (canLaunch) {
      btnAction.textContent = 'LAUNCH';
      btnAction.disabled = false;
      btnAction.classList.add('launch-ready');
      btnAction.classList.remove('upgrade-ready');
    } else {
      btnAction.textContent = 'UPGRADES';
      btnAction.classList.remove('launch-ready');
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

  function triggerLaunchOrUpgrade() {
    sfx.unlock();
    if (canLaunch) {
      const tick = game.recordLocalRemoteInput(normX, Proto.FLAGS.ACTION);
      remoteClient.sendNetInput(tick, normX, Proto.FLAGS.ACTION);
      remoteClient.sendControl({ t: 'action' });
    } else if (canAffordUpgrade) {
      openUpgradesModal();
    }
  }

  btnAction.addEventListener('click', triggerLaunchOrUpgrade);

  // --- Direct P2P Manual Modal ---
  const openP2PModal = () => p2pModal.classList.remove('hidden');
  const closeP2PModal = () => p2pModal.classList.add('hidden');
  btnManualP2P.addEventListener('click', openP2PModal);
  btnOpenP2PCode.addEventListener('click', openP2PModal);
  btnCloseP2P.addEventListener('click', closeP2PModal);

  btnMakeAnswer.addEventListener('click', async () => {
    const code = offerInput.value.trim();
    if (!code) {
      p2pStatusText.textContent = 'Paste Host Offer first';
      return;
    }
    p2pStatusText.textContent = 'Gathering ICE candidates...';
    btnMakeAnswer.disabled = true;
    try {
      const answerCode = await remoteClient.acceptManualOffer(code);
      answerOutput.value = answerCode;
      p2pStatusText.textContent = 'Copy Answer and send to Host';
    } catch (err) {
      p2pStatusText.textContent = err.message || 'Invalid Offer code';
    } finally {
      btnMakeAnswer.disabled = false;
    }
  });

  btnCopyAnswer.addEventListener('click', () => {
    if (!answerOutput.value) return;
    navigator.clipboard?.writeText(answerOutput.value).catch(() => {});
    answerOutput.select();
    p2pStatusText.textContent = 'Answer copied!';
  });

  // --- P2P WebRTC Remote Client ---
  const remoteClient = new window.RtcRemoteClient(roomId, {
    onStateChange: (state, detail) => {
      statusText.textContent = detail || state;
      if (state === 'webrtc-p2p') {
        statusDot.className = 'remote-status-dot p2p';
        closeP2PModal();
      } else if (state === 'disconnected') {
        statusDot.className = 'remote-status-dot err';
      } else {
        statusDot.className = 'remote-status-dot';
      }
    },
    onConnected: () => {
      const tick = game.recordLocalRemoteInput(normX, 0);
      remoteClient.sendNetInput(tick, normX, 0);
    },
    onRtt: (ms) => {
      rttCell.textContent = `${ms} ms`;
    },
    onSnapshot: (snap) => {
      game.applyAuthoritativeSnapshot(snap, remoteClient.rttMs || remoteClient.simLatencyMs);
      currentScore = game.score;
      canLaunch = game.balls.some((b) => b.stuck);
      canAffordUpgrade = upgradeState.canAffordAny(currentScore);
      updateActionButton();
      snapCell.textContent = `${snap.byteLength} B`;
      rbCell.textContent = `RB: ${game.netStats.rollbacks}`;
      remoteTitle.textContent = `GoogolBonk - #${game.boardNum} · ${playerName}`;
      if (upgradesOpen) {
        upgPointsText.textContent = `${Upgrades.formatPoints(currentScore)} pts`;
        upgList.querySelectorAll('.remote-upg-buy').forEach((btn) => {
          const cost = upgradeState.getCost(btn.dataset.upgId);
          const aff = Number.isFinite(cost) && currentScore >= cost;
          btn.disabled = !aff;
          btn.classList.toggle('affordable', aff);
        });
      }
    },
    onControl: (msg) => {
      if (msg.t === 'welcome') {
        localPlayerNum = msg.playerNum;
        playerName = msg.name || `P${msg.playerNum || 1}`;
        game.setLocalRemotePlayerNum(localPlayerNum);
        remoteTitle.textContent = `GoogolBonk - #${msg.boardNum || 1} · ${playerName}`;
        if (msg.color) applyColor(msg.color);
        if (msg.upgrades) upgradeState.applySnapshot(msg.upgrades);
        if (typeof msg.score === 'number') currentScore = msg.score;
        canLaunch = Boolean(msg.canLaunch);
        canAffordUpgrade = upgradeState.canAffordAny(currentScore);
        updateActionButton();
        if (!hasShownPicker) {
          hasShownPicker = true;
          openColorPicker();
        }
      } else if (msg.t === 'upgrades') {
        if (msg.upgrades) upgradeState.applySnapshot(msg.upgrades);
        if (typeof msg.score === 'number') currentScore = msg.score;
        canAffordUpgrade = upgradeState.canAffordAny(currentScore);
        updateActionButton();
        if (upgradesOpen) renderUpgradesList();
      } else if (msg.t === 'hud') {
        if (msg.upgrades) upgradeState.applySnapshot(msg.upgrades);
        if (typeof msg.score === 'number') currentScore = msg.score;
        if (typeof msg.peakScore === 'number') upgradeState.recordScore(msg.peakScore);
        if (typeof msg.canLaunch === 'boolean') canLaunch = msg.canLaunch;
        canAffordUpgrade = upgradeState.canAffordAny(currentScore);
        updateActionButton();
        if (upgradesOpen && msg.upgrades) renderUpgradesList();
      }
    },
  });

  simPingSelect.addEventListener('change', () => {
    remoteClient.setSimLatency(Number(simPingSelect.value) || 0);
  });

  // --- Zero-Latency Local Input (Mouse + Keyboard + Gamepad API) ---
  function pushLocalInput(flags = 0) {
    const tick = game.recordLocalRemoteInput(normX, flags);
    remoteClient.sendNetInput(tick, normX, flags);
  }

  canvas.addEventListener('pointermove', (ev) => {
    const rect = canvas.getBoundingClientRect();
    normX = Math.max(0, Math.min(1, (ev.clientX - rect.left) / Math.max(1, rect.width)));
    pushLocalInput(0);
  });

  canvas.addEventListener('pointerdown', (ev) => {
    sfx.unlock();
    const rect = canvas.getBoundingClientRect();
    normX = Math.max(0, Math.min(1, (ev.clientX - rect.left) / Math.max(1, rect.width)));
    pushLocalInput(Proto.FLAGS.ACTION);
    remoteClient.sendControl({ t: 'action' });
  });

  window.addEventListener('keydown', (ev) => {
    const k = ev.key.toLowerCase();
    if (ev.key === 'ArrowLeft' || k === 'a') keys.left = true;
    if (ev.key === 'ArrowRight' || k === 'd') keys.right = true;
    if (ev.code === 'Space' && !document.activeElement?.matches('textarea,input,button,select')) {
      ev.preventDefault();
      triggerLaunchOrUpgrade();
    }
    if (ev.key === 'Escape') {
      if (upgradesOpen) closeUpgradesModal();
      else if (!p2pModal.classList.contains('hidden')) closeP2PModal();
    }
  });

  window.addEventListener('keyup', (ev) => {
    const k = ev.key.toLowerCase();
    if (ev.key === 'ArrowLeft' || k === 'a') keys.left = false;
    if (ev.key === 'ArrowRight' || k === 'd') keys.right = false;
  });

  let prevPadButtons = [];
  let lastTick = performance.now();
  function inputLoop(now) {
    const dt = Math.min(0.05, Math.max(0.001, (now - lastTick) / 1000));
    lastTick = now;

    let moved = false;
    if (keys.left || keys.right) {
      const dir = (keys.right ? 1 : 0) - (keys.left ? 1 : 0);
      normX = Math.max(0, Math.min(1, normX + dir * dt * 1.15));
      moved = true;
    }

    // Hardware gamepad support on remote PC too
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    const gp = pads && Array.from(pads).find((g) => g && g.connected);
    if (gp) {
      const pressed = gp.buttons.map((b) => Boolean(b && b.pressed));
      const axis = typeof gp.axes[0] === 'number' ? gp.axes[0] : 0;
      if (Math.abs(axis) > 0.14) {
        const mag = (Math.abs(axis) - 0.14) / 0.86;
        normX = Math.max(0, Math.min(1, normX + Math.sign(axis) * (0.55 * mag + 0.45 * mag * mag * mag) * dt * 1.45));
        moved = true;
      }
      const just = (idx) => Boolean(pressed[idx] && !prevPadButtons[idx]);
      if (just(0) || just(1)) triggerLaunchOrUpgrade();
      prevPadButtons = pressed;
    }

    if (moved) pushLocalInput(0);
    requestAnimationFrame(inputLoop);
  }
  requestAnimationFrame(inputLoop);

  game.start();
  if (roomId || peerTarget) {
    remoteClient.connectRoom();
  } else {
    statusText.textContent = 'Paste Host Offer in Direct P2P';
    openP2PModal();
  }
})();
