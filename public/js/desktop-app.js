// Desktop Win95 Shell + Start Menu + Volume Popup + Keyboard Lock + Gamepad API + WebRTC Host
(function () {
  const Proto = window.BonkProtocol;
  const Upgrades = window.BonkUpgrades;

  const canvas = document.getElementById('gameCanvas');
  const gameWindow = document.getElementById('gameWindow');
  const connectWindow = document.getElementById('connectWindow');
  const remoteWindow = document.getElementById('remoteWindow');
  const networkWindow = document.getElementById('networkWindow');
  const helpModal = document.getElementById('helpModal');

  const w95Tooltip = document.getElementById('w95Tooltip');
  const startMenu = document.getElementById('startMenu');
  const volumePopup = document.getElementById('volumePopup');
  const volSlider = document.getElementById('volSlider');
  const volMuteCheck = document.getElementById('volMuteCheck');
  const trayVolumeBtn = document.getElementById('trayVolumeBtn');
  const volWave1 = document.getElementById('volWave1');
  const volWave2 = document.getElementById('volWave2');
  const volMuteX = document.getElementById('volMuteX');
  const startFullscreenLabel = document.getElementById('startFullscreenLabel');

  const switcherModal = document.getElementById('switcherModal');
  const switcherTiles = document.getElementById('switcherTiles');
  const switcherLabel = document.getElementById('switcherLabel');

  const windowTitle = document.getElementById('windowTitle');
  const statusPlayers = document.getElementById('statusPlayers');
  const statusBalls = document.getElementById('statusBalls');
  const statusNet = document.getElementById('statusNet');
  const qrBox = document.getElementById('qrBox');
  const roomCodeBadge = document.getElementById('roomCodeBadge');
  const siteOriginInput = document.getElementById('siteOriginInput');
  const ipSelect = document.getElementById('ipSelect');
  const httpsToggle = document.getElementById('httpsToggle');
  const protoHint = document.getElementById('protoHint');
  const rosterList = document.getElementById('rosterList');

  const taskGame = document.getElementById('taskGame');
  const taskConnect = document.getElementById('taskConnect');
  const taskRemote = document.getElementById('taskRemote');
  const taskNetwork = document.getElementById('taskNetwork');
  const taskHelp = document.getElementById('taskHelp');

  const btnStart = document.getElementById('btnStart');
  const btnLocalPaddle = document.getElementById('btnLocalPaddle');
  const remoteLinkInput = document.getElementById('remoteLinkInput');
  const hostOfferBox = document.getElementById('hostOfferBox');
  const hostAnswerBox = document.getElementById('hostAnswerBox');
  const hostP2PStatus = document.getElementById('hostP2PStatus');
  const menuMuteLabel = document.getElementById('menuMuteLabel');
  const trayClock = document.getElementById('trayClock');

  const roomId = Proto.generateRoomCode();
  roomCodeBadge.textContent = `ROOM ${roomId}`;

  const sfx = new window.RetroSfx();
  const upgradeState = new Upgrades.UpgradeState(true);
  const peerMeta = new Map();
  const joinedGamepads = new Map();

  let networkInfo = { ips: [], siteHost: '', httpPort: 3000, httpsPort: 3443, httpsEnabled: false };
  let isStaticPeerJsMode = false;
  let hostPeerId = '';
  let localPlayerId = null;
  let currentControllerUrl = '';
  let keys = { left: false, right: false };
  let game = null;
  let rtcHost = null;

  let activeWindow = 'game';
  let menuBarActive = false;
  let openMenuIndex = -1;
  let focusedOptionIndex = -1;
  let altPressedAlone = false;

  let switcherOpen = false;
  let switcherList = [];
  let switcherIdx = 0;

  const menuItems = Array.from(document.querySelectorAll('#menuBar > .w95-menu-item'));
  const desktopIcons = Array.from(document.querySelectorAll('.desktop-icons > .desktop-icon'));

  function broadcastUpgradesToPhones() {
    if (!game || !rtcHost) return;
    const snap = upgradeState.serialize();
    const score = game.score;
    for (const p of game.players.values()) {
      if (p.isLocal || p.isGamepad) continue;
      rtcHost.sendControl(p.id, {
        t: 'upgrades',
        score,
        upgrades: snap,
      });
    }
  }

  // --- Game Instance ---
  game = new window.GoogolBonkGame(canvas, sfx, upgradeState, {
    onPlayersChanged: () => renderRoster(),
    onHaptic: (playerId, pattern) => {
      if (playerId === localPlayerId) return;
      if (playerId.startsWith('pad_')) {
        rumbleGamepad(Number(playerId.slice(4)), pattern);
        return;
      }
      if (rtcHost) rtcHost.sendHaptic(playerId, pattern);
    },
    onSnapshotReady: () => {
      if (!game || !rtcHost || !rtcHost.hasRemotePeers()) return;
      rtcHost.broadcastRemoteSnapshot(Proto.encodeSnapshot(game.exportSnapshot()));
    },
    onHudUpdate: (hud, immediate) => {
      windowTitle.textContent = `GoogolBonk - #${hud.boardNum}`;
      statusBalls.textContent = `Balls: ${hud.balls}`;

      if (!game || !rtcHost) return;

      const canAffordUpgrade = upgradeState.canAffordAny(game.score);
      const snap = immediate ? upgradeState.serialize() : undefined;
      for (const p of game.players.values()) {
        if (p.isLocal || p.isGamepad) continue;
        rtcHost.sendControl(p.id, {
          t: 'hud',
          boardNum: hud.boardNum,
          score: game.score,
          peakScore: upgradeState.peakScore,
          scoreFormatted: hud.scoreFormatted,
          canLaunch: hud.canLaunch,
          canAffordUpgrade,
          upgrades: snap,
          state: hud.state,
        });
      }
      if (immediate) renderRoster();
    },
  });

  // --- WebRTC Host Instance ---
  rtcHost = new window.RtcHost(roomId, {
    onSignalingState: (state) => {
      if (state === 'peerjs-connected') statusNet.textContent = 'P2P Hub: Online';
      else if (state === 'connected') statusNet.textContent = 'LAN Hub: Online';
      else statusNet.textContent = `${isStaticPeerJsMode ? 'P2P Hub' : 'LAN Hub'}: ${state}`;
    },
    onPeerIdReady: (id) => {
      hostPeerId = id;
      updateQr();
    },
    onPeerConnected: (peerId, transport, role = 'phone') => {
      peerMeta.set(peerId, { transport, role, rttMs: null });
      const player = game.addPlayer(peerId, { isLocal: false, ready: false });
      rtcHost.sendControl(peerId, {
        t: 'welcome',
        playerNum: player.num,
        name: player.name,
        color: player.color,
        boardNum: game.boardNum,
        score: game.score,
        scoreFormatted: Upgrades.formatPoints(game.score),
        canLaunch: game.balls.some((b) => b.stuck),
        canAffordUpgrade: upgradeState.canAffordAny(game.score),
        upgrades: upgradeState.serialize(),
      });
      if (role === 'remote') {
        rtcHost.sendBinary(peerId, Proto.encodeSnapshot(game.exportSnapshot()));
      }
      renderRoster();
    },
    onPeerRoleChanged: (peerId, role) => {
      const m = peerMeta.get(peerId) || {};
      m.role = role;
      peerMeta.set(peerId, m);
      if (role === 'remote') {
        rtcHost.sendBinary(peerId, Proto.encodeSnapshot(game.exportSnapshot()));
      }
      renderRoster();
    },
    onPeerTransport: (peerId, transport) => {
      const m = peerMeta.get(peerId) || {};
      m.transport = transport;
      peerMeta.set(peerId, m);
      renderRoster();
    },
    onPeerRoute: (peerId, route) => {
      const m = peerMeta.get(peerId) || {};
      m.route = route;
      peerMeta.set(peerId, m);
      renderRoster();
    },
    onPeerRtt: (peerId, rttMs) => {
      const m = peerMeta.get(peerId) || {};
      m.rttMs = rttMs;
      peerMeta.set(peerId, m);
      renderRoster();
    },
    onPeerInput: (peerId, normX, flags) => {
      game.setPlayerInput(peerId, normX, flags);
    },
    onPeerControl: (peerId, msg) => {
      if (msg.t === 'color' && msg.color) {
        game.setPlayerColor(peerId, msg.color);
      } else if (msg.t === 'ready') {
        game.setPlayerReady(peerId, true);
      } else if (msg.t === 'action') {
        game.triggerPlayerAction(peerId);
      } else if (msg.t === 'upg_ui') {
        game.setPlayerInUpgrades(peerId, Boolean(msg.open));
        if (msg.open) {
          rtcHost.sendControl(peerId, {
            t: 'upgrades',
            score: game.score,
            upgrades: upgradeState.serialize(),
          });
        }
      } else if (msg.t === 'upg_buy' && msg.id) {
        sfx.unlock();
        const ok = upgradeState.buy(msg.id, (c) => game.spendPoints(c));
        if (ok) {
          sfx.powerupPickup();
          game.onUpgradesChanged();
          broadcastUpgradesToPhones();
        }
      } else if (msg.t === 'upg_tree' && (msg.tree === 'max' || msg.tree === 'min')) {
        upgradeState.setActiveWideTree(msg.tree);
        game.onUpgradesChanged();
        broadcastUpgradesToPhones();
      }
    },
    onPeerDisconnected: (peerId) => {
      peerMeta.delete(peerId);
      game.removePlayer(peerId);
      renderRoster();
    },
  });

  game.start();

  function renderQrSvg(text) {
    if (typeof window.qrcode === 'function') {
      try {
        const qr = window.qrcode(0, 'M');
        qr.addData(text);
        qr.make();
        qrBox.innerHTML = qr.createSvgTag({ scalable: true, margin: 1 });
        return true;
      } catch {}
    }
    return false;
  }

  // --- Network Info & QR (Auto-detects local server vs static GitHub Pages PeerJS mode) ---
  async function loadNetworkInfo() {
    const forcePeerJs = new URLSearchParams(location.search).get('mode') === 'peerjs';
    let hasLocalServer = false;

    if (!forcePeerJs) {
      try {
        const res = await fetch('./api/network', { cache: 'no-store' });
        if (res.ok) {
          const ct = res.headers.get('content-type') || '';
          if (ct.includes('application/json')) {
            networkInfo = await res.json();
            hasLocalServer = true;
          }
        }
      } catch {}
    }

    if (hasLocalServer) {
      isStaticPeerJsMode = false;
      rtcHost.connect();

      ipSelect.disabled = false;
      ipSelect.innerHTML = '';
      const list =
        networkInfo.ips && networkInfo.ips.length > 0
          ? networkInfo.ips
          : [{ name: 'Localhost', address: location.hostname, preferred: true }];

      list.forEach((item) => {
        const opt = document.createElement('option');
        opt.value = item.address;
        opt.textContent = `${item.address} - ${item.name}${item.isVirtual ? ' Virtual' : ''}`;
        ipSelect.appendChild(opt);
      });

      if (siteOriginInput) {
        siteOriginInput.disabled = false;
        siteOriginInput.value = networkInfo.siteHost || '';
      }

      if (!networkInfo.httpsEnabled) {
        httpsToggle.disabled = true;
        httpsToggle.checked = false;
      } else {
        httpsToggle.disabled = false;
        httpsToggle.checked = location.protocol === 'https:';
      }

      updateQr();
    } else {
      isStaticPeerJsMode = true;
      ipSelect.innerHTML = '<option value="">Auto WebRTC P2P</option>';
      ipSelect.disabled = true;
      if (siteOriginInput) {
        siteOriginInput.value = '';
        siteOriginInput.disabled = true;
      }
      httpsToggle.checked = location.protocol === 'https:';
      httpsToggle.disabled = true;
      protoHint.textContent = 'Static P2P mode active via PeerJS signaling. Direct LAN WebRTC is used automatically on the same Wi-Fi.';
      qrBox.textContent = 'Connecting P2P...';
      rtcHost.connectPeerJs();
    }
  }

  function normalizeSiteOrigin(raw, proto, port) {
    let s = String(raw || '').trim().replace(/\/+$/, '');
    if (!s) return '';
    const hadScheme = /^https?:\/\//i.test(s);
    if (!hadScheme) {
      const hasPort = /:\d+$/.test(s);
      return `${proto}://${hasPort ? s : `${s}:${port}`}`;
    }
    try {
      const u = new URL(s);
      if (!u.port) u.port = String(port);
      return u.origin;
    } catch {
      return s;
    }
  }

  async function updateQr() {
    if (isStaticPeerJsMode) {
      if (!hostPeerId) {
        qrBox.textContent = 'Connecting P2P...';
        return;
      }
      const ctrlUrl = new URL('controller.html', location.href);
      ctrlUrl.searchParams.set('room', roomId);
      ctrlUrl.searchParams.set('peer', hostPeerId);
      currentControllerUrl = ctrlUrl.href;

      if (remoteLinkInput) {
        const remUrl = new URL('remote.html', location.href);
        remUrl.searchParams.set('room', roomId);
        remUrl.searchParams.set('peer', hostPeerId);
        remoteLinkInput.value = remUrl.href;
      }

      if (!renderQrSvg(currentControllerUrl)) {
        qrBox.textContent = 'QR unavailable';
      }
      return;
    }

    const ip = ipSelect.value || location.hostname;
    const useHttps = httpsToggle.checked && networkInfo.httpsEnabled;
    const proto = useHttps ? 'https' : 'http';
    const port = useHttps ? networkInfo.httpsPort : networkInfo.httpPort;
    const lanHost = `${ip}:${port}`;
    const rawSite = siteOriginInput ? siteOriginInput.value : networkInfo.siteHost;
    const siteOrigin = normalizeSiteOrigin(rawSite, proto, port);

    if (siteOrigin) {
      const hostParam = useHttps ? `wss://${lanHost}` : lanHost;
      currentControllerUrl = `${siteOrigin}/controller.html?room=${encodeURIComponent(roomId)}&host=${encodeURIComponent(hostParam)}`;
      if (remoteLinkInput) {
        remoteLinkInput.value = `${siteOrigin}/remote.html?room=${encodeURIComponent(roomId)}&host=${encodeURIComponent(hostParam)}`;
      }
    } else {
      currentControllerUrl = `${proto}://${lanHost}/controller.html?room=${encodeURIComponent(roomId)}`;
      if (remoteLinkInput) {
        remoteLinkInput.value = `${proto}://${lanHost}/remote.html?room=${encodeURIComponent(roomId)}`;
      }
    }

    protoHint.textContent = useHttps
      ? 'HTTPS active. Accept the local cert once on iOS or Android for WebRTC P2P.'
      : 'HTTP connects with zero cert prompt. Enable HTTPS for strict iOS Safari WebRTC P2P.';

    if (!renderQrSvg(currentControllerUrl)) {
      try {
        const res = await fetch(`./api/qr?text=${encodeURIComponent(currentControllerUrl)}`);
        if (res.ok) qrBox.innerHTML = await res.text();
      } catch {
        qrBox.textContent = 'QR unavailable';
      }
    }
  }

  let siteOriginDebounce = null;
  if (siteOriginInput) {
    siteOriginInput.addEventListener('change', updateQr);
    siteOriginInput.addEventListener('input', () => {
      clearTimeout(siteOriginDebounce);
      siteOriginDebounce = setTimeout(updateQr, 250);
    });
  }
  ipSelect.addEventListener('change', updateQr);
  httpsToggle.addEventListener('change', updateQr);
  loadNetworkInfo();

  // --- Classic Win95 Hover Tooltip on QR Code ---
  let tooltipTimer = null;
  let tooltipMouseX = 0;
  let tooltipMouseY = 0;

  function showTooltip(text, x, y) {
    if (!text) return;
    w95Tooltip.textContent = text;
    w95Tooltip.classList.remove('hidden');
    const rect = w95Tooltip.getBoundingClientRect();
    const tx = Math.max(4, Math.min(window.innerWidth - rect.width - 6, x + 12));
    const ty = Math.max(4, Math.min(window.innerHeight - 36 - rect.height, y + 18));
    w95Tooltip.style.left = `${Math.round(tx)}px`;
    w95Tooltip.style.top = `${Math.round(ty)}px`;
  }

  function hideTooltip() {
    clearTimeout(tooltipTimer);
    tooltipTimer = null;
    w95Tooltip.classList.add('hidden');
  }

  qrBox.addEventListener('pointerenter', (ev) => {
    tooltipMouseX = ev.clientX;
    tooltipMouseY = ev.clientY;
    clearTimeout(tooltipTimer);
    tooltipTimer = setTimeout(() => {
      showTooltip(currentControllerUrl || 'Detecting local network...', tooltipMouseX, tooltipMouseY);
    }, 650);
  });

  qrBox.addEventListener('pointermove', (ev) => {
    tooltipMouseX = ev.clientX;
    tooltipMouseY = ev.clientY;
    if (w95Tooltip.classList.contains('hidden')) {
      clearTimeout(tooltipTimer);
      tooltipTimer = setTimeout(() => {
        showTooltip(currentControllerUrl || 'Detecting local network...', tooltipMouseX, tooltipMouseY);
      }, 650);
    }
  });

  qrBox.addEventListener('pointerleave', hideTooltip);
  qrBox.addEventListener('pointerdown', hideTooltip);

  // --- Connected Players Roster ---
  function renderRoster() {
    const players = game.getPlayerList();
    statusPlayers.textContent = `Players: ${players.length}`;

    if (players.length === 0) {
      rosterList.innerHTML = '<div class="roster-empty">Scan QR or press a gamepad button.</div>';
      return;
    }

    rosterList.innerHTML = '';
    for (const p of players) {
      const row = document.createElement('div');
      row.className = 'roster-item';

      const left = document.createElement('div');
      left.className = 'roster-left';

      const swatch = document.createElement('span');
      swatch.className = 'roster-swatch';
      swatch.style.background = p.color;

      const label = document.createElement('span');
      const stateSuffix = !p.ready ? ' Picking' : p.inUpgrades ? ' Upgrades...' : '';
      label.textContent = p.name + stateSuffix;

      left.append(swatch, label);

      const meta = document.createElement('span');
      if (p.isLocal) {
        meta.className = 'roster-meta local';
        meta.textContent = 'Local PC';
      } else if (p.isGamepad) {
        meta.className = 'roster-meta local';
        meta.textContent = 'Gamepad';
      } else {
        const pm = peerMeta.get(p.id) || {};
        const isRtc = pm.transport === 'webrtc-p2p';
        const route = pm.route || null;
        const scope = route ? (route.isLan ? 'LAN' : 'WAN') : isRtc ? 'P2P' : 'WS';
        meta.className = `roster-meta ${isRtc ? 'p2p' : 'ws'}`;
        const rttStr = typeof pm.rttMs === 'number' ? ` ${pm.rttMs}ms` : '';
        const rolePrefix = pm.role === 'remote'
          ? `${scope} Remote`
          : isRtc
            ? `${scope} P2P`
            : `${scope} WS`;
        meta.textContent = rolePrefix + rttStr;
        if (route) {
          if (route.mode === 'webrtc') {
            const loc = route.localIp ? `${route.localIp}:${route.localPort}` : route.localType || 'local';
            const rem = route.remoteIp ? `${route.remoteIp}:${route.remotePort}` : route.remoteType || 'remote';
            row.title = `${route.isLan ? 'Direct LAN' : 'Internet / NAT'} WebRTC ${route.protocol} · ${loc} <-> ${rem}`;
          } else {
            row.title = `${route.isLan ? 'Direct LAN' : 'Internet'} WebSocket TCP · peer ${route.remoteIp || 'unknown'}`;
          }
        }
      }

      row.append(left, meta);
      rosterList.appendChild(row);
    }
  }

  // --- Win95 Window Manager: Dynamic Z-Ordering, Minimize vs Close (removes taskbar icon!) ---
  const winMap = {
    game: { el: gameWindow, taskBtn: taskGame, z: 21, positioned: true },
    connect: { el: connectWindow, taskBtn: taskConnect, z: 20, positioned: true },
    remote: { el: remoteWindow, taskBtn: taskRemote, z: 22, positioned: false },
    network: { el: networkWindow, taskBtn: taskNetwork, z: 23, positioned: false },
    help: { el: helpModal, taskBtn: taskHelp, z: 25, positioned: false },
  };
  let topZ = 30;

  function clampWindowToViewport(el) {
    if (!el || el.classList.contains('hidden')) return;
    const rect = el.getBoundingClientRect();
    const minLeft = -(rect.width - 96);
    const maxLeft = Math.max(0, window.innerWidth - 96);
    const maxTop = Math.max(0, window.innerHeight - 54);
    const left = Math.max(minLeft, Math.min(maxLeft, parseFloat(el.style.left) || rect.left));
    const top = Math.max(0, Math.min(maxTop, parseFloat(el.style.top) || rect.top));
    el.style.left = `${Math.round(left)}px`;
    el.style.top = `${Math.round(top)}px`;
  }

  function layoutInitialWindows() {
    const iconMargin = window.innerWidth > 720 ? 94 : 8;
    const availW = Math.max(320, window.innerWidth - iconMargin - 16);
    const availH = Math.max(300, window.innerHeight - 38);

    const gW = gameWindow.offsetWidth || 658;
    const gH = gameWindow.offsetHeight || 596;
    const cW = connectWindow.offsetWidth || 286;
    const cH = connectWindow.offsetHeight || 460;
    const gap = 14;

    if (gW + gap + cW <= availW) {
      const startX = iconMargin + Math.round((availW - (gW + gap + cW)) / 2);
      const gTop = Math.max(10, Math.round((availH - gH) / 2));
      const cTop = Math.max(10, Math.round((availH - cH) / 2));
      gameWindow.style.left = `${startX}px`;
      gameWindow.style.top = `${gTop}px`;
      connectWindow.style.left = `${startX + gW + gap}px`;
      connectWindow.style.top = `${cTop}px`;
    } else {
      gameWindow.style.left = `${iconMargin + 8}px`;
      gameWindow.style.top = '12px';
      connectWindow.style.left = `${Math.max(12, window.innerWidth - cW - 14)}px`;
      connectWindow.style.top = '42px';
    }

    for (const w of Object.values(winMap)) {
      w.el.style.zIndex = String(w.z);
    }
  }

  function centerWindowOnce(winId) {
    const w = winMap[winId];
    if (!w || w.positioned) return;
    const rW = w.el.offsetWidth || 360;
    const rH = w.el.offsetHeight || 300;
    w.el.style.left = `${Math.max(16, Math.round((window.innerWidth - rW) / 2))}px`;
    w.el.style.top = `${Math.max(16, Math.round((window.innerHeight - 36 - rH) / 2))}px`;
    w.positioned = true;
  }

  function focusTopVisibleWindow() {
    let bestId = null;
    let bestZ = -1;
    for (const [id, w] of Object.entries(winMap)) {
      if (!w.el.classList.contains('hidden') && w.z > bestZ) {
        bestZ = w.z;
        bestId = id;
      }
    }
    if (bestId) {
      setActiveWindow(bestId);
    } else {
      activeWindow = null;
      for (const w of Object.values(winMap)) {
        w.el.classList.add('inactive');
        w.taskBtn.classList.remove('active');
      }
    }
  }

  function setActiveWindow(winId) {
    const target = winMap[winId];
    if (!target) return;

    if (target.el.classList.contains('hidden')) {
      target.el.classList.remove('hidden');
    }
    target.taskBtn.classList.remove('hidden');
    centerWindowOnce(winId);

    topZ += 1;
    target.z = topZ;
    target.el.style.zIndex = String(topZ);
    activeWindow = winId;

    for (const [id, w] of Object.entries(winMap)) {
      const isAct = id === activeWindow && !w.el.classList.contains('hidden');
      w.el.classList.toggle('inactive', !isAct);
      w.taskBtn.classList.toggle('active', isAct);
    }
  }

  // Minimize keeps the taskbar icon; Close removes it (authentic Win95!)
  function minimizeWindow(winId) {
    const w = winMap[winId];
    if (!w) return;
    w.el.classList.add('hidden');
    focusTopVisibleWindow();
  }

  function closeWindow(winId) {
    const w = winMap[winId];
    if (!w) return;
    w.el.classList.add('hidden');
    w.taskBtn.classList.add('hidden');
    focusTopVisibleWindow();
  }

  function openRemoteDialog() {
    closeAllPopups();
    setActiveWindow('remote');
  }

  function openNetworkDialog() {
    closeAllPopups();
    setActiveWindow('network');
    ipSelect.focus();
  }

  function openHelpModal() {
    closeAllPopups();
    setActiveWindow('help');
    document.getElementById('btnOkHelp').focus();
  }

  function closeActiveWindow() {
    if (menuBarActive || openMenuIndex >= 0) {
      closeAllMenus();
      return;
    }
    if (!startMenu.classList.contains('hidden') || !volumePopup.classList.contains('hidden')) {
      closeShellPopups();
      return;
    }
    if (!activeWindow) return;
    closeWindow(activeWindow);
  }

  function attachWindowBehavior(winId) {
    const win = winMap[winId];
    const el = win.el;
    const titlebar = el.querySelector(':scope > .w95-titlebar');

    el.addEventListener(
      'pointerdown',
      () => {
        closeShellPopups();
        if (activeWindow !== winId) setActiveWindow(winId);
      },
      true
    );

    if (!titlebar) return;
    let dragPointerId = null;
    let offsetX = 0;
    let offsetY = 0;

    titlebar.addEventListener('touchstart', (ev) => {
      if (ev.target.closest('.w95-title-controls')) return;
      ev.preventDefault();
    }, { passive: false });

    titlebar.addEventListener('touchmove', (ev) => {
      if (dragPointerId !== null) ev.preventDefault();
    }, { passive: false });

    titlebar.addEventListener('pointerdown', (ev) => {
      if (ev.pointerType === 'mouse' && ev.button !== 0) return;
      if (ev.target.closest('.w95-title-controls')) return;
      ev.preventDefault();
      closeAllPopups();
      setActiveWindow(winId);

      const rect = el.getBoundingClientRect();
      offsetX = ev.clientX - rect.left;
      offsetY = ev.clientY - rect.top;
      dragPointerId = ev.pointerId;
      el.classList.add('dragging');
      try { titlebar.setPointerCapture?.(ev.pointerId); } catch {}
    });

    const onDragMove = (ev) => {
      if (ev.pointerId !== dragPointerId) return;
      ev.preventDefault();
      const rect = el.getBoundingClientRect();
      const minLeft = -(rect.width - 96);
      const maxLeft = Math.max(0, window.innerWidth - 96);
      const maxTop = Math.max(0, window.innerHeight - 54);
      const nextLeft = Math.max(minLeft, Math.min(maxLeft, ev.clientX - offsetX));
      const nextTop = Math.max(0, Math.min(maxTop, ev.clientY - offsetY));
      el.style.left = `${Math.round(nextLeft)}px`;
      el.style.top = `${Math.round(nextTop)}px`;
    };

    const endDrag = (ev) => {
      if (ev.pointerId !== dragPointerId) return;
      dragPointerId = null;
      el.classList.remove('dragging');
      try { titlebar.releasePointerCapture?.(ev.pointerId); } catch {}
    };

    window.addEventListener('pointermove', onDragMove, { passive: false });
    window.addEventListener('pointerup', endDrag);
    window.addEventListener('pointercancel', endDrag);
  }

  Object.keys(winMap).forEach(attachWindowBehavior);
  layoutInitialWindows();
  setActiveWindow('game');
  window.addEventListener('resize', () => {
    for (const w of Object.values(winMap)) clampWindowToViewport(w.el);
  });

  // --- Windows 95 Start Menu & Volume Control Popup ---
  function closeShellPopups() {
    startMenu.classList.add('hidden');
    btnStart.classList.remove('pressed');
    volumePopup.classList.add('hidden');
  }

  function closeAllPopups() {
    closeAllMenus();
    closeShellPopups();
  }

  btnStart.addEventListener('click', (ev) => {
    ev.stopPropagation();
    const opening = startMenu.classList.contains('hidden');
    closeAllPopups();
    if (opening) {
      startMenu.classList.remove('hidden');
      btnStart.classList.add('pressed');
    }
  });

  document.querySelectorAll('#startMenu .w95-start-item').forEach((item) => {
    item.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const target = item.dataset.start;
      closeShellPopups();
      if (target === 'game') setActiveWindow('game');
      else if (target === 'connect') setActiveWindow('connect');
      else if (target === 'remote') openRemoteDialog();
      else if (target === 'fullscreen') toggleFullScreen();
      else if (target === 'help') openHelpModal();
    });
  });

  function syncVolumeVisuals() {
    const muted = sfx.muted || sfx.volume <= 0;
    volWave1.style.display = muted ? 'none' : '';
    volWave2.style.display = muted || sfx.volume < 0.45 ? 'none' : '';
    volMuteX.style.display = muted ? '' : 'none';
    volMuteCheck.checked = sfx.muted;
    volSlider.value = String(Math.round(sfx.volume * 100));
    menuMuteLabel.innerHTML = sfx.muted ? 'Unmute <u>S</u>ound' : 'Mute <u>S</u>ound';
  }

  trayVolumeBtn.addEventListener('click', (ev) => {
    ev.stopPropagation();
    const opening = volumePopup.classList.contains('hidden');
    closeAllPopups();
    if (opening) {
      syncVolumeVisuals();
      volumePopup.classList.remove('hidden');
    }
  });

  volumePopup.addEventListener('click', (ev) => ev.stopPropagation());

  volSlider.addEventListener('input', () => {
    sfx.unlock();
    const val = Number(volSlider.value) / 100;
    if (val > 0 && sfx.muted) sfx.setMuted(false);
    sfx.setVolume(val);
    syncVolumeVisuals();
  });

  volMuteCheck.addEventListener('change', () => {
    sfx.setMuted(volMuteCheck.checked);
    syncVolumeVisuals();
  });

  function toggleMute() {
    sfx.setMuted(!sfx.muted);
    syncVolumeVisuals();
  }
  syncVolumeVisuals();

  // --- Full Screen Toggle (automatically locks system shortcuts when supported) ---
  function syncFullscreenLabel() {
    if (startFullscreenLabel) {
      startFullscreenLabel.textContent = document.fullscreenElement ? 'Exit Full Screen' : 'Enter Full Screen';
    }
  }

  async function toggleFullScreen() {
    if (!document.fullscreenElement) {
      try {
        await document.documentElement.requestFullscreen();
        if (navigator.keyboard && typeof navigator.keyboard.lock === 'function') {
          await navigator.keyboard.lock(['AltLeft', 'AltRight', 'KeyG', 'KeyP', 'KeyH', 'KeyW', 'Tab']).catch(() => {});
        }
      } catch {}
    } else {
      try {
        navigator.keyboard?.unlock?.();
      } catch {}
      try {
        await document.exitFullscreen();
      } catch {}
    }
    syncFullscreenLabel();
  }

  document.addEventListener('fullscreenchange', () => {
    if (!document.fullscreenElement) {
      try { navigator.keyboard?.unlock?.(); } catch {}
    }
    syncFullscreenLabel();
  });
  syncFullscreenLabel();

  // --- Classic Win95 Alt+Tab / F6 Window Switcher ---
  function getOpenWindowList() {
    const labels = {
      game: { label: 'GoogolBonk', glyph: 'BONK' },
      connect: { label: 'QR Connect', glyph: 'QR' },
      remote: { label: 'Remote Play', glyph: 'P2P' },
      network: { label: 'Network Options', glyph: 'NET' },
      help: { label: 'Readme.txt', glyph: 'TXT' },
    };
    const list = [];
    for (const [id, w] of Object.entries(winMap)) {
      if (!w.taskBtn.classList.contains('hidden')) {
        list.push({ id, ...labels[id] });
      }
    }
    return list;
  }

  function openOrStepSwitcher(reverse = false) {
    closeAllPopups();
    if (!switcherOpen) {
      switcherList = getOpenWindowList();
      if (switcherList.length < 2) return;
      const curIdx = Math.max(0, switcherList.findIndex((w) => w.id === activeWindow));
      switcherIdx = (curIdx + (reverse ? -1 : 1) + switcherList.length) % switcherList.length;
      switcherOpen = true;
      switcherModal.classList.remove('hidden');
    } else {
      switcherIdx = (switcherIdx + (reverse ? -1 : 1) + switcherList.length) % switcherList.length;
    }
    switcherTiles.innerHTML = '';
    switcherList.forEach((w, idx) => {
      const tile = document.createElement('div');
      tile.className = 'switcher-tile' + (idx === switcherIdx ? ' selected' : '');
      tile.textContent = w.glyph;
      switcherTiles.appendChild(tile);
    });
    const sel = switcherList[switcherIdx];
    switcherLabel.textContent = sel ? sel.label : '';
  }

  function commitSwitcher() {
    if (!switcherOpen) return;
    const chosen = switcherList[switcherIdx];
    switcherOpen = false;
    switcherModal.classList.add('hidden');
    if (chosen) setActiveWindow(chosen.id);
  }

  function cancelSwitcher() {
    if (!switcherOpen) return;
    switcherOpen = false;
    switcherModal.classList.add('hidden');
  }

  // --- Full Win95 Menu Bar & Accelerators ---
  function getOptionsForMenu(idx) {
    if (idx < 0 || idx >= menuItems.length) return [];
    return Array.from(menuItems[idx].querySelectorAll('.w95-menu-option'));
  }

  function highlightOption(optIdx) {
    const opts = getOptionsForMenu(openMenuIndex);
    opts.forEach((o) => o.classList.remove('focused'));
    if (opts.length === 0 || optIdx < 0) {
      focusedOptionIndex = -1;
      return;
    }
    focusedOptionIndex = ((optIdx % opts.length) + opts.length) % opts.length;
    opts[focusedOptionIndex].classList.add('focused');
    opts[focusedOptionIndex].focus();
  }

  function openMenu(idx, highlightFirst = true) {
    closeShellPopups();
    setActiveWindow('game');
    menuItems.forEach((el, i) => {
      el.classList.toggle('open', i === idx);
      el.classList.toggle('active', i === idx);
    });
    menuBarActive = true;
    openMenuIndex = idx;
    if (highlightFirst) highlightOption(0);
    else focusedOptionIndex = -1;
  }

  function focusMenuBarOnly(idx = 0) {
    closeShellPopups();
    setActiveWindow('game');
    menuItems.forEach((el, i) => {
      el.classList.remove('open');
      el.classList.toggle('active', i === idx);
    });
    menuBarActive = true;
    openMenuIndex = -1;
    focusedOptionIndex = -1;
    menuItems[idx]?.querySelector('.w95-menu-trigger')?.focus();
  }

  function closeAllMenus() {
    menuItems.forEach((el) => {
      el.classList.remove('open', 'active');
      el.querySelectorAll('.w95-menu-option.focused').forEach((o) => o.classList.remove('focused'));
    });
    menuBarActive = false;
    openMenuIndex = -1;
    focusedOptionIndex = -1;
  }

  function executeMenuOption(opt) {
    if (!opt) return;
    sfx.unlock();
    closeAllMenus();
    const action = opt.dataset.action;
    if (action === 'restart') game.restartRun();
    else if (action === 'toggle-local') toggleLocalPaddle();
    else if (action === 'open-test-phone') openTestPhoneTab();
    else if (action === 'open-remote') openRemoteDialog();
    else if (action === 'open-network') openNetworkDialog();
    else if (action === 'toggle-mute') toggleMute();
    else if (action === 'reset-save') {
      game.resetAllProgress();
      broadcastUpgradesToPhones();
    } else if (action === 'close-game') closeWindow('game');
    else if (action === 'help') openHelpModal();
    else if (action === 'toggle-connect') {
      if (connectWindow.classList.contains('hidden')) setActiveWindow('connect');
      else closeWindow('connect');
    }

    if (opt.dataset.powerup) game.spawnPowerupFromSky(opt.dataset.powerup);
  }

  menuItems.forEach((item, idx) => {
    const trigger = item.querySelector('.w95-menu-trigger');
    trigger.addEventListener('click', (ev) => {
      ev.stopPropagation();
      if (openMenuIndex === idx) closeAllMenus();
      else openMenu(idx, false);
    });
    trigger.addEventListener('mouseenter', () => {
      if (openMenuIndex >= 0 && openMenuIndex !== idx) openMenu(idx, false);
    });
    item.querySelectorAll('.w95-menu-option').forEach((opt, optIdx) => {
      opt.addEventListener('mouseenter', () => {
        if (openMenuIndex === idx) highlightOption(optIdx);
      });
      opt.addEventListener('click', (ev) => {
        ev.stopPropagation();
        executeMenuOption(opt);
      });
    });
  });

  document.addEventListener('click', () => {
    closeAllPopups();
  });

  // --- Local Desktop Mouse/Keyboard Paddle ---
  function toggleLocalPaddle() {
    sfx.unlock();
    if (localPlayerId) {
      game.removePlayer(localPlayerId);
      localPlayerId = null;
      btnLocalPaddle.textContent = 'Mouse Paddle';
    } else {
      localPlayerId = 'local_mouse';
      game.addPlayer(localPlayerId, { name: 'PC', isLocal: true, ready: true });
      btnLocalPaddle.textContent = 'Remove Mouse';
    }
    renderRoster();
  }

  btnLocalPaddle.addEventListener('click', toggleLocalPaddle);

  canvas.addEventListener('pointermove', (ev) => {
    if (!localPlayerId) return;
    const rect = canvas.getBoundingClientRect();
    game.setPlayerInput(localPlayerId, (ev.clientX - rect.left) / rect.width, 0);
  });

  canvas.addEventListener('pointerdown', (ev) => {
    sfx.unlock();
    setActiveWindow('game');
    if (menuBarActive || openMenuIndex >= 0) {
      closeAllMenus();
      return;
    }
    if (!localPlayerId) toggleLocalPaddle();
    const rect = canvas.getBoundingClientRect();
    game.setPlayerInput(localPlayerId, (ev.clientX - rect.left) / rect.width, Proto.FLAGS.ACTION);
  });

  // --- Standard Windows 95 Keyboard Shortcuts & Navigation ---
  function isInteractiveControl(el) {
    if (!el) return false;
    const tag = el.tagName;
    return tag === 'BUTTON' || tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || tag === 'A';
  }

  window.addEventListener('keydown', (ev) => {
    const keyLower = ev.key.toLowerCase();

    if (ev.key === 'Alt') {
      altPressedAlone = true;
      return;
    } else {
      altPressedAlone = false;
    }

    if ((ev.altKey && ev.key === 'Tab') || (ev.ctrlKey && ev.key === 'Tab')) {
      ev.preventDefault();
      openOrStepSwitcher(ev.shiftKey);
      return;
    }
    if (ev.key === 'F6') {
      ev.preventDefault();
      openOrStepSwitcher(ev.shiftKey);
      commitSwitcher();
      return;
    }
    if (switcherOpen) {
      if (ev.key === 'Escape') { ev.preventDefault(); cancelSwitcher(); }
      else if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); commitSwitcher(); }
      else if (ev.key === 'ArrowRight') { ev.preventDefault(); openOrStepSwitcher(false); }
      else if (ev.key === 'ArrowLeft') { ev.preventDefault(); openOrStepSwitcher(true); }
      return;
    }

    if ((ev.ctrlKey && keyLower === 'w') || (ev.altKey && ev.key === 'F4')) {
      ev.preventDefault();
      closeActiveWindow();
      return;
    }

    if (ev.key === 'Escape') {
      if (menuBarActive || openMenuIndex >= 0 || !startMenu.classList.contains('hidden') || !volumePopup.classList.contains('hidden')) {
        ev.preventDefault();
        closeAllPopups();
        return;
      }
      if (activeWindow && activeWindow !== 'game' && activeWindow !== 'connect') {
        ev.preventDefault();
        closeWindow(activeWindow);
        return;
      }
    }

    // Alt + Menu Mnemonic
    if (ev.altKey && !ev.ctrlKey && !ev.metaKey) {
      const idx = menuItems.findIndex((m) => m.dataset.menuKey === keyLower);
      if (idx >= 0) {
        ev.preventDefault();
        openMenu(idx, true);
        return;
      }
    }

    if (ev.key === 'F10') {
      ev.preventDefault();
      if (menuBarActive) closeAllMenus();
      else focusMenuBarOnly(0);
      return;
    }

    if (menuBarActive || openMenuIndex >= 0) {
      if (openMenuIndex >= 0) {
        if (ev.key === 'ArrowDown') { ev.preventDefault(); highlightOption(focusedOptionIndex + 1); return; }
        if (ev.key === 'ArrowUp') { ev.preventDefault(); highlightOption(focusedOptionIndex <= 0 ? getOptionsForMenu(openMenuIndex).length - 1 : focusedOptionIndex - 1); return; }
        if (ev.key === 'ArrowRight') { ev.preventDefault(); openMenu((openMenuIndex + 1) % menuItems.length, true); return; }
        if (ev.key === 'ArrowLeft') { ev.preventDefault(); openMenu((openMenuIndex - 1 + menuItems.length) % menuItems.length, true); return; }
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          const opts = getOptionsForMenu(openMenuIndex);
          if (opts[focusedOptionIndex]) executeMenuOption(opts[focusedOptionIndex]);
          return;
        }
        if (ev.key.length === 1 && !ev.ctrlKey && !ev.metaKey) {
          const match = getOptionsForMenu(openMenuIndex).find((o) => o.dataset.key === keyLower);
          if (match) { ev.preventDefault(); executeMenuOption(match); return; }
        }
      } else {
        const activeIdx = Math.max(0, menuItems.findIndex((m) => m.classList.contains('active')));
        if (ev.key === 'ArrowRight') { ev.preventDefault(); focusMenuBarOnly((activeIdx + 1) % menuItems.length); return; }
        if (ev.key === 'ArrowLeft') { ev.preventDefault(); focusMenuBarOnly((activeIdx - 1 + menuItems.length) % menuItems.length); return; }
        if (ev.key === 'ArrowDown' || ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); openMenu(activeIdx, true); return; }
        const matchIdx = menuItems.findIndex((m) => m.dataset.menuKey === keyLower);
        if (matchIdx >= 0) { ev.preventDefault(); openMenu(matchIdx, true); return; }
      }
    }

    const iconIdx = desktopIcons.indexOf(document.activeElement);
    if (iconIdx >= 0) {
      if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
        ev.preventDefault();
        const nextIcon = desktopIcons[(iconIdx + (ev.key === 'ArrowDown' ? 1 : -1) + desktopIcons.length) % desktopIcons.length];
        clearDesktopSelection();
        nextIcon.classList.add('selected');
        nextIcon.focus();
        return;
      }
    }

    if (ev.key === 'F1') { ev.preventDefault(); openHelpModal(); return; }
    if (ev.key === 'F2') { ev.preventDefault(); game.restartRun(); return; }

    const focused = document.activeElement;
    if (focused && focused.tagName === 'SELECT') return;

    if (ev.key === 'ArrowLeft' || keyLower === 'a') keys.left = true;
    if (ev.key === 'ArrowRight' || keyLower === 'd') keys.right = true;

    if ((ev.code === 'Space' || ev.key === 'Enter') && !isInteractiveControl(focused)) {
      ev.preventDefault();
      sfx.unlock();
      if (localPlayerId) game.triggerPlayerAction(localPlayerId);
      else if (game.players.size > 0) game.triggerPlayerAction(game.players.keys().next().value);
      return;
    }

    if (!isInteractiveControl(focused) || focused === canvas) {
      if (keyLower === 'm') toggleLocalPaddle();
      if (keyLower === 's') toggleMute();
      if (ev.key === '1') game.spawnPowerupFromSky('MULTI');
      if (ev.key === '2') game.spawnPowerupFromSky('LAVA');
      if (ev.key === '3') game.spawnPowerupFromSky('BOOM');
      if (ev.key === '4') game.spawnPowerupFromSky('WIDE');
      if (ev.key === '5') game.spawnPowerupFromSky('LASER');
      if (ev.key === '6') game.spawnPowerupFromSky('WALL');
      if (ev.key === '7') game.spawnPowerupFromSky('ICE');
    }
  });

  window.addEventListener('keyup', (ev) => {
    const keyLower = ev.key.toLowerCase();
    if (ev.key === 'ArrowLeft' || keyLower === 'a') keys.left = false;
    if (ev.key === 'ArrowRight' || keyLower === 'd') keys.right = false;

    if ((ev.key === 'Alt' || ev.key === 'Control') && switcherOpen) {
      commitSwitcher();
      return;
    }

    if (ev.key === 'Alt' && altPressedAlone) {
      altPressedAlone = false;
      if (menuBarActive) closeAllMenus();
      else focusMenuBarOnly(0);
    }
  });

  // --- Hardware Gamepad API Drop-In Multiplayer ---
  function rumbleGamepad(gpIndex, pattern) {
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    const gp = pads[gpIndex];
    const act = gp && gp.vibrationActuator;
    if (!act || typeof act.playEffect !== 'function') return;
    const dur = pattern === Proto.HAPTIC.LEVEL_CLEAR ? 140 : pattern === Proto.HAPTIC.POWERUP ? 80 : 38;
    const weak = pattern === Proto.HAPTIC.POWERUP ? 0.5 : pattern === Proto.HAPTIC.LASER ? 0.3 : 0.25;
    const strong = pattern === Proto.HAPTIC.LEVEL_CLEAR ? 0.45 : 0.15;
    act.playEffect('dual-rumble', { duration: dur, weakMagnitude: weak, strongMagnitude: strong }).catch(() => {});
  }

  function pollGamepads(dt) {
    if (!navigator.getGamepads) return;
    const pads = navigator.getGamepads();
    if (!pads) return;

    const seenIndices = new Set();
    for (let i = 0; i < pads.length; i++) {
      const gp = pads[i];
      if (!gp || !gp.connected) continue;
      seenIndices.add(gp.index);

      const pressedMask = gp.buttons.map((b) => Boolean(b && b.pressed));
      let entry = joinedGamepads.get(gp.index);

      if (!entry) {
        if (pressedMask.some(Boolean)) {
          sfx.unlock();
          const playerId = `pad_${gp.index}`;
          const colorIdx = (game.nextPlayerNum - 1) % Proto.PALETTE.length;
          game.addPlayer(playerId, {
            isLocal: false,
            isGamepad: true,
            ready: true,
            color: Proto.PALETTE[colorIdx].hex,
          });
          entry = { playerId, normX: 0.5, colorIdx, prevButtons: pressedMask };
          joinedGamepads.set(gp.index, entry);
          rumbleGamepad(gp.index, Proto.HAPTIC.POWERUP);
          renderRoster();
        }
        continue;
      }

      const justPressed = (btnIdx) => Boolean(pressedMask[btnIdx] && !entry.prevButtons[btnIdx]);
      if (justPressed(0) || justPressed(1) || justPressed(2) || justPressed(3) || justPressed(9)) {
        game.triggerPlayerAction(entry.playerId);
      }
      if (justPressed(4)) {
        entry.colorIdx = (entry.colorIdx - 1 + Proto.PALETTE.length) % Proto.PALETTE.length;
        game.setPlayerColor(entry.playerId, Proto.PALETTE[entry.colorIdx].hex);
      } else if (justPressed(5)) {
        entry.colorIdx = (entry.colorIdx + 1) % Proto.PALETTE.length;
        game.setPlayerColor(entry.playerId, Proto.PALETTE[entry.colorIdx].hex);
      }

      const rawAxis = typeof gp.axes[0] === 'number' ? gp.axes[0] : 0;
      const DEADZONE = 0.14;
      let move = 0;
      if (Math.abs(rawAxis) > DEADZONE) {
        const mag = (Math.abs(rawAxis) - DEADZONE) / (1 - DEADZONE);
        move = Math.sign(rawAxis) * (0.55 * mag + 0.45 * mag * mag * mag);
      } else if (pressedMask[14]) move = -0.85;
      else if (pressedMask[15]) move = 0.85;

      if (move !== 0) {
        entry.normX = Math.max(0, Math.min(1, entry.normX + move * dt * 1.45));
        game.setPlayerInput(entry.playerId, entry.normX, 0);
      }
      entry.prevButtons = pressedMask;
    }

    for (const [gpIndex, entry] of joinedGamepads.entries()) {
      if (!seenIndices.has(gpIndex)) {
        joinedGamepads.delete(gpIndex);
        game.removePlayer(entry.playerId);
        renderRoster();
      }
    }
  }

  window.addEventListener('gamepaddisconnected', (ev) => {
    const entry = joinedGamepads.get(ev.gamepad.index);
    if (entry) {
      joinedGamepads.delete(ev.gamepad.index);
      game.removePlayer(entry.playerId);
      renderRoster();
    }
  });

  let lastInputTick = performance.now();
  function inputLoop(now) {
    const dt = Math.min(0.05, Math.max(0.001, (now - lastInputTick) / 1000));
    lastInputTick = now;

    if (localPlayerId && (keys.left || keys.right)) {
      const p = game.players.get(localPlayerId);
      if (p) {
        const dir = (keys.right ? 1 : 0) - (keys.left ? 1 : 0);
        const curNorm = (p.targetX - p.width / 2) / Math.max(1, 640 - p.width);
        game.setPlayerInput(localPlayerId, curNorm + dir * dt * 1.15, 0);
      }
    }

    pollGamepads(dt);
    requestAnimationFrame(inputLoop);
  }
  requestAnimationFrame(inputLoop);

  // --- Desktop Icons, Window Chrome Buttons & Taskbar Wiring ---
  function openTestPhoneTab() {
    const u = new URL('controller.html', location.href);
    u.searchParams.set('room', roomId);
    if (isStaticPeerJsMode && hostPeerId) u.searchParams.set('peer', hostPeerId);
    window.open(u.href, '_blank', 'width=420,height=740');
  }

  function openTestRemoteTab() {
    const u = new URL('remote.html', location.href);
    u.searchParams.set('room', roomId);
    if (isStaticPeerJsMode && hostPeerId) u.searchParams.set('peer', hostPeerId);
    window.open(u.href, '_blank', 'width=700,height=660');
  }

  document.getElementById('btnOpenPhoneTab').addEventListener('click', openTestPhoneTab);
  document.getElementById('btnOpenRemoteTab').addEventListener('click', openTestRemoteTab);
  document.getElementById('btnCopyRemoteLink').addEventListener('click', () => {
    if (!remoteLinkInput.value) return;
    navigator.clipboard?.writeText(remoteLinkInput.value).catch(() => {});
    remoteLinkInput.select();
    hostP2PStatus.textContent = 'Invite link copied';
  });
  document.getElementById('btnGenOffer').addEventListener('click', async () => {
    hostP2PStatus.textContent = 'Gathering ICE candidates...';
    try {
      const { code } = await rtcHost.createManualRemoteOffer();
      hostOfferBox.value = code;
      hostP2PStatus.textContent = 'Offer ready - send to friend';
    } catch (err) {
      hostP2PStatus.textContent = err.message || 'Offer failed';
    }
  });
  document.getElementById('btnCopyOffer').addEventListener('click', () => {
    if (!hostOfferBox.value) return;
    navigator.clipboard?.writeText(hostOfferBox.value).catch(() => {});
    hostOfferBox.select();
    hostP2PStatus.textContent = 'Offer copied';
  });
  document.getElementById('btnApplyAnswer').addEventListener('click', async () => {
    const ans = hostAnswerBox.value.trim();
    if (!ans) {
      hostP2PStatus.textContent = 'Paste Answer code first';
      return;
    }
    try {
      await rtcHost.acceptManualRemoteAnswer(ans);
      hostAnswerBox.value = '';
      hostP2PStatus.textContent = 'Direct P2P connecting...';
    } catch (err) {
      hostP2PStatus.textContent = err.message || 'Invalid Answer';
    }
  });

  // Authentic Win95 Desktop Icons: single-click selects, double-click (or Enter) opens!
  function clearDesktopSelection() {
    desktopIcons.forEach((ic) => ic.classList.remove('selected'));
  }

  function wireDesktopIcon(id, openFn) {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener('click', (ev) => {
      ev.stopPropagation();
      closeAllPopups();
      clearDesktopSelection();
      el.classList.add('selected');
      el.focus();
    });
    el.addEventListener('dblclick', (ev) => {
      ev.stopPropagation();
      clearDesktopSelection();
      openFn();
    });
    el.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        clearDesktopSelection();
        openFn();
      }
    });
  }

  document.addEventListener('pointerdown', (ev) => {
    if (!ev.target.closest('.desktop-icon')) clearDesktopSelection();
  });

  wireDesktopIcon('iconGame', () => setActiveWindow('game'));
  wireDesktopIcon('iconConnect', () => setActiveWindow('connect'));
  wireDesktopIcon('iconTestPhone', openTestPhoneTab);
  wireDesktopIcon('iconRemote', openRemoteDialog);
  wireDesktopIcon('iconHelp', openHelpModal);

  // Minimize (_) keeps taskbar icon; Close (X) removes taskbar icon!
  document.getElementById('btnMinimizeGame').addEventListener('click', () => minimizeWindow('game'));
  document.getElementById('btnToggleConnectTop').addEventListener('click', () => {
    if (connectWindow.classList.contains('hidden')) setActiveWindow('connect');
    else closeWindow('connect');
  });
  document.getElementById('btnCloseGame').addEventListener('click', () => closeWindow('game'));
  document.getElementById('btnMinimizeConnect').addEventListener('click', () => minimizeWindow('connect'));
  document.getElementById('btnCloseConnect').addEventListener('click', () => closeWindow('connect'));
  document.getElementById('btnCloseRemote').addEventListener('click', () => closeWindow('remote'));
  document.getElementById('btnCloseNetwork').addEventListener('click', () => closeWindow('network'));
  document.getElementById('btnOkNetwork').addEventListener('click', () => closeWindow('network'));
  document.getElementById('btnCloseHelp').addEventListener('click', () => closeWindow('help'));
  document.getElementById('btnOkHelp').addEventListener('click', () => closeWindow('help'));

  function wireTaskbarToggle(winId) {
    winMap[winId].taskBtn.addEventListener('click', () => {
      const w = winMap[winId];
      if (w.el.classList.contains('hidden')) {
        setActiveWindow(winId);
      } else if (activeWindow === winId) {
        minimizeWindow(winId);
      } else {
        setActiveWindow(winId);
      }
    });
  }

  wireTaskbarToggle('game');
  wireTaskbarToggle('connect');
  wireTaskbarToggle('remote');
  wireTaskbarToggle('network');
  wireTaskbarToggle('help');

  function updateClock() {
    trayClock.textContent = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  }
  updateClock();
  setInterval(updateClock, 15000);
})();
