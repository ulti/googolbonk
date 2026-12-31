// Desktop WebRTC P2P Host Manager (unlimited LAN phone peers + P2P Remote Play rollback peers)
(function (global) {
  const Proto = global.BonkProtocol;

  const STUN_SERVERS = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ];

  function isPrivateIp(ip) {
    const s = String(ip || '').trim().toLowerCase();
    if (!s) return false;
    if (s === 'localhost' || s === '::1' || s.endsWith('.local')) return true;
    if (s.startsWith('127.') || s.startsWith('10.') || s.startsWith('192.168.')) return true;
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(s)) return true;
    if (s.startsWith('fe80:') || s.startsWith('fc') || s.startsWith('fd')) return true;
    return false;
  }

  async function inspectRtcRoute(pc) {
    if (!pc || typeof pc.getStats !== 'function') return null;
    try {
      const stats = await pc.getStats();
      let selectedPair = null;
      const locals = new Map();
      const remotes = new Map();

      stats.forEach((r) => {
        if (r.type === 'local-candidate') locals.set(r.id, r);
        else if (r.type === 'remote-candidate') remotes.set(r.id, r);
        else if (r.type === 'transport' && r.selectedCandidatePairId) {
          const pair = stats.get(r.selectedCandidatePairId);
          if (pair) selectedPair = pair;
        }
      });

      if (!selectedPair) {
        stats.forEach((r) => {
          if (r.type === 'candidate-pair' && (r.nominated || r.selected || r.state === 'succeeded')) {
            if (!selectedPair || r.nominated || r.selected) selectedPair = r;
          }
        });
      }
      if (!selectedPair) return null;

      const lc = locals.get(selectedPair.localCandidateId) || {};
      const rc = remotes.get(selectedPair.remoteCandidateId) || {};
      const localIp = lc.address || lc.ip || '';
      const remoteIp = rc.address || rc.ip || '';
      const localType = lc.candidateType || '';
      const remoteType = rc.candidateType || '';
      const protocol = (lc.protocol || rc.protocol || 'udp').toUpperCase();
      const isRelay = localType === 'relay' || remoteType === 'relay';
      const isLan = !isRelay && (isPrivateIp(remoteIp) || (localType === 'host' && remoteType === 'host' && !remoteIp));

      return {
        mode: 'webrtc',
        protocol,
        isLan,
        localIp,
        localPort: lc.port || 0,
        localType,
        remoteIp,
        remotePort: rc.port || 0,
        remoteType,
      };
    } catch {
      return null;
    }
  }

  function waitForIceGathering(pc, timeoutMs = 2200) {
    return new Promise((resolve) => {
      if (pc.iceGatheringState === 'complete') {
        resolve();
        return;
      }
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        pc.removeEventListener('icegatheringstatechange', onState);
        resolve();
      };
      const onState = () => {
        if (pc.iceGatheringState === 'complete') finish();
      };
      const timer = setTimeout(finish, timeoutMs);
      pc.addEventListener('icegatheringstatechange', onState);
    });
  }

  class RtcHost {
    constructor(roomId, callbacks = {}) {
      this.roomId = roomId;
      this.callbacks = callbacks;
      this.ws = null;
      this.peer = null;
      this.hostPeerId = null;
      this.peers = new Map(); // peerId -> PeerEntry
      this.pendingManualOffers = new Map(); // peerId -> PeerEntry
      this.closed = false;
      this.reconnectTimer = null;
    }

    connect() {
      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      const urlHost = (new URLSearchParams(location.search).get('host') || '').trim();
      let wsUrl = `${proto}//${location.host}/ws`;
      if (urlHost) {
        if (/^wss?:\/\//i.test(urlHost)) {
          const clean = urlHost.replace(/\/+$/, '');
          wsUrl = clean.endsWith('/ws') ? clean : `${clean}/ws`;
        } else if (/^https?:\/\//i.test(urlHost)) {
          const clean = urlHost.replace(/\/+$/, '').replace(/^http/i, 'ws');
          wsUrl = clean.endsWith('/ws') ? clean : `${clean}/ws`;
        } else {
          const clean = urlHost.replace(/\/+$/, '');
          wsUrl = clean.endsWith('/ws') ? `${proto}//${clean}` : `${proto}//${clean}/ws`;
        }
      }
      this.ws = new WebSocket(wsUrl);
      this.ws.binaryType = 'arraybuffer';

      this.ws.onopen = () => {
        this.ws.send(JSON.stringify({ type: 'host-register', roomId: this.roomId }));
        this.callbacks.onSignalingState?.('connected');
      };

      this.ws.onclose = () => {
        this.callbacks.onSignalingState?.('disconnected');
        if (!this.closed) {
          this.reconnectTimer = setTimeout(() => this.connect(), 1500);
        }
      };

      this.ws.onerror = () => {
        this.callbacks.onSignalingState?.('error');
      };

      this.ws.onmessage = (ev) => {
        if (ev.data instanceof ArrayBuffer) {
          this._handleFallbackBinary(ev.data);
          return;
        }
        let msg;
        try {
          msg = JSON.parse(ev.data);
        } catch {
          return;
        }

        if (msg.type === 'peer-joined') {
          this._onPeerJoined(msg.peerId, msg.peerRole === 'remote' ? 'remote' : 'phone', msg.remoteIp || '');
        } else if (msg.type === 'peer-left') {
          this._removePeer(msg.peerId);
        } else if (msg.type === 'signal') {
          this._handleSignal(msg.from, msg.payload);
        } else if (msg.type === 'fallback-data') {
          this._handleFallbackJson(msg.from, msg.payload);
        }
      };
    }

    // --- Static Hosting / GitHub Pages Mode via Zero-Setup PeerJS Cloud Signaling ---
    connectPeerJs(attempt = 0) {
      if (this.closed) return;
      if (typeof window.Peer !== 'function') {
        this.callbacks.onSignalingState?.('PeerJS unavailable');
        return;
      }
      if (this.peer) {
        try { this.peer.destroy(); } catch {}
        this.peer = null;
      }
      const suffix = Math.random().toString(36).slice(2, 6);
      const hostId = `gbonk-${String(this.roomId || 'room').toLowerCase()}-${suffix}`;
      this.callbacks.onSignalingState?.('connecting');

      const peer = new window.Peer(hostId, {
        config: { iceServers: STUN_SERVERS },
      });
      this.peer = peer;

      peer.on('open', (id) => {
        if (this.peer !== peer) return;
        this.hostPeerId = id;
        this.callbacks.onSignalingState?.('peerjs-connected');
        this.callbacks.onPeerIdReady?.(id);
      });

      peer.on('connection', (conn) => {
        if (this.peer !== peer) return;
        this._handlePeerJsConnection(conn);
      });

      peer.on('disconnected', () => {
        if (this.peer !== peer || this.closed) return;
        this.callbacks.onSignalingState?.('reconnecting');
        setTimeout(() => {
          if (this.peer === peer && !this.closed && peer.disconnected && !peer.destroyed) {
            try { peer.reconnect(); } catch {}
          }
        }, 1200);
      });

      peer.on('error', (err) => {
        if (this.peer !== peer || this.closed) return;
        if (err && err.type === 'unavailable-id' && attempt < 5) {
          this.connectPeerJs(attempt + 1);
          return;
        }
        this.callbacks.onSignalingState?.(err && err.type ? err.type : 'error');
      });
    }

    _handlePeerJsConnection(conn) {
      const peerId = conn.peer;
      const meta = conn.metadata || {};
      const role = meta.role === 'remote' ? 'remote' : 'phone';
      const isCtrlChannel = conn.label === 'control' || meta.channel === 'ctrl';

      let entry = this.peers.get(peerId);
      if (!entry) {
        entry = {
          peerId,
          role,
          remoteIp: '',
          route: null,
          pc: conn.peerConnection || null,
          dc: null,
          ctrlDc: null,
          peerConn: null,
          peerCtrlConn: null,
          transport: 'connecting',
          lastSeq: -1,
          rttMs: null,
          candidateQueue: [],
          remoteDescSet: false,
          connectedNotified: false,
        };
        this.peers.set(peerId, entry);
      } else if (role === 'remote' && entry.role !== 'remote') {
        entry.role = 'remote';
        this.callbacks.onPeerRoleChanged?.(peerId, 'remote');
      }

      if (isCtrlChannel) entry.peerCtrlConn = conn;
      else entry.peerConn = conn;

      const handleOpen = () => {
        entry.pc = conn.peerConnection || entry.pc;
        if (conn.dataChannel) {
          try { conn.dataChannel.binaryType = 'arraybuffer'; } catch {}
          if (isCtrlChannel) entry.ctrlDc = conn.dataChannel;
          else entry.dc = conn.dataChannel;
        }
        entry.transport = 'webrtc-p2p';
        if (!isCtrlChannel) {
          this._notifyConnected(entry);
          this.callbacks.onPeerTransport?.(entry.peerId, 'webrtc-p2p');
          this._probePeerRoute(entry);
          setTimeout(() => this._probePeerRoute(entry), 900);
        }
      };

      conn.on('open', handleOpen);

      conn.on('data', (data) => {
        if (data instanceof ArrayBuffer) {
          this._handleBinaryMessage(entry, data);
        } else if (ArrayBuffer.isView(data)) {
          this._handleBinaryMessage(entry, data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
        } else if (typeof Blob !== 'undefined' && data instanceof Blob) {
          data.arrayBuffer().then((buf) => this._handleBinaryMessage(entry, buf)).catch(() => {});
        } else if (typeof data === 'string') {
          try {
            this._handleControlMessage(entry, JSON.parse(data));
          } catch {}
        } else if (data && typeof data === 'object') {
          this._handleControlMessage(entry, data);
        }
      });

      conn.on('close', () => {
        if (!isCtrlChannel && entry.peerConn === conn) {
          this._removePeer(peerId);
        }
      });

      conn.on('error', () => {
        if (!isCtrlChannel && entry.peerConn === conn) {
          this._removePeer(peerId);
        }
      });

      if (conn.open) handleOpen();
    }

    _sendSignal(peerId, payload) {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({ type: 'signal', to: peerId, payload }));
      }
    }

    _wirePeerChannels(entry, pc, dcFast, dcCtrl) {
      entry.pc = pc;
      entry.dc = dcFast;
      entry.ctrlDc = dcCtrl || null;

      dcFast.binaryType = 'arraybuffer';
      dcFast.onopen = () => {
        entry.transport = 'webrtc-p2p';
        this._notifyConnected(entry);
        this.callbacks.onPeerTransport?.(entry.peerId, 'webrtc-p2p');
        this._probePeerRoute(entry);
        setTimeout(() => this._probePeerRoute(entry), 900);
      };

      dcFast.onclose = () => {
        if (entry.transport === 'webrtc-p2p') {
          this._removePeer(entry.peerId);
        }
      };

      dcFast.onmessage = (ev) => {
        if (ev.data instanceof ArrayBuffer) {
          this._handleBinaryMessage(entry, ev.data);
        } else if (typeof ev.data === 'string') {
          try {
            this._handleControlMessage(entry, JSON.parse(ev.data));
          } catch {}
        }
      };

      if (dcCtrl) {
        dcCtrl.onmessage = (ev) => {
          if (typeof ev.data === 'string') {
            try {
              this._handleControlMessage(entry, JSON.parse(ev.data));
            } catch {}
          }
        };
      }

      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
          if (entry.transport === 'webrtc-p2p') {
            this._removePeer(entry.peerId);
          }
        }
      };
    }

    async _probePeerRoute(entry) {
      if (!entry || !entry.pc || entry.transport !== 'webrtc-p2p') return;
      const route = await inspectRtcRoute(entry.pc);
      if (route) {
        entry.route = route;
        this.callbacks.onPeerRoute?.(entry.peerId, route);
      }
    }

    async _onPeerJoined(peerId, role = 'phone', remoteIp = '') {
      if (this.peers.has(peerId)) {
        this._cleanupPeerConnection(this.peers.get(peerId));
      }

      const entry = {
        peerId,
        role, // 'phone' | 'remote'
        remoteIp,
        route: remoteIp ? { mode: 'ws', protocol: 'TCP', isLan: isPrivateIp(remoteIp), remoteIp } : null,
        pc: null,
        dc: null,
        ctrlDc: null,
        transport: 'connecting', // 'connecting' | 'webrtc-p2p' | 'lan-ws'
        lastSeq: -1,
        rttMs: null,
        candidateQueue: [],
        remoteDescSet: false,
        connectedNotified: false,
      };
      this.peers.set(peerId, entry);

      if (typeof RTCPeerConnection === 'undefined') {
        this._promoteToFallback(entry);
        return;
      }

      // Host LAN candidates always take top ICE priority; STUN enables direct UDP P2P across subnets/NAT
      const pc = new RTCPeerConnection({ iceServers: STUN_SERVERS });

      const dcFast = pc.createDataChannel('gamepad', {
        ordered: false,
        maxRetransmits: 0,
      });
      const dcCtrl = role === 'remote' ? pc.createDataChannel('control', { ordered: true }) : null;
      this._wirePeerChannels(entry, pc, dcFast, dcCtrl);

      pc.onicecandidate = (ev) => {
        if (ev.candidate) {
          this._sendSignal(peerId, { kind: 'ice', candidate: ev.candidate });
        }
      };

      try {
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        this._sendSignal(peerId, { kind: 'offer', sdp: pc.localDescription });
      } catch (err) {
        console.warn('[rtc-host] Offer failed for', peerId, err);
      }
    }

    // --- True Zero-Port-Forward Serverless Manual P2P Offer/Answer ---
    async createManualRemoteOffer() {
      if (typeof RTCPeerConnection === 'undefined') {
        throw new Error('WebRTC unavailable in this browser');
      }
      const peerId = `p2p_${Math.random().toString(36).slice(2, 8)}`;
      const entry = {
        peerId,
        role: 'remote',
        pc: null,
        dc: null,
        ctrlDc: null,
        transport: 'connecting',
        lastSeq: -1,
        rttMs: null,
        candidateQueue: [],
        remoteDescSet: false,
        connectedNotified: false,
        manual: true,
      };

      const pc = new RTCPeerConnection({ iceServers: STUN_SERVERS });
      const dcFast = pc.createDataChannel('gamepad', { ordered: false, maxRetransmits: 0 });
      const dcCtrl = pc.createDataChannel('control', { ordered: true });
      this._wirePeerChannels(entry, pc, dcFast, dcCtrl);

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      await waitForIceGathering(pc, 2200);

      this.pendingManualOffers.set(peerId, entry);
      this.peers.set(peerId, entry);

      const code = Proto.encodeP2PCode({
        v: 1,
        kind: 'offer',
        peerId,
        sdp: pc.localDescription,
      });
      return { peerId, code };
    }

    async acceptManualRemoteAnswer(answerCode) {
      const data = Proto.decodeP2PCode(answerCode);
      if (!data || data.kind !== 'answer' || !data.sdp) {
        throw new Error('Invalid P2P Answer code');
      }
      let entry = data.peerId ? this.pendingManualOffers.get(data.peerId) : null;
      if (!entry) {
        // Fallback to most recent pending offer
        const all = Array.from(this.pendingManualOffers.values());
        entry = all[all.length - 1];
      }
      if (!entry || !entry.pc) {
        throw new Error('No pending P2P Offer found — generate an Offer first');
      }
      await entry.pc.setRemoteDescription(new RTCSessionDescription(data.sdp));
      entry.remoteDescSet = true;
      this.pendingManualOffers.delete(entry.peerId);
      return entry.peerId;
    }

    async _handleSignal(peerId, payload) {
      const entry = this.peers.get(peerId);
      if (!entry || !entry.pc) return;

      if (payload.kind === 'answer' && payload.sdp) {
        try {
          await entry.pc.setRemoteDescription(new RTCSessionDescription(payload.sdp));
          entry.remoteDescSet = true;
          while (entry.candidateQueue.length > 0) {
            const c = entry.candidateQueue.shift();
            await entry.pc.addIceCandidate(new RTCIceCandidate(c)).catch(() => {});
          }
        } catch (err) {
          console.warn('[rtc-host] Answer error:', err);
        }
      } else if (payload.kind === 'ice' && payload.candidate) {
        if (entry.remoteDescSet) {
          await entry.pc.addIceCandidate(new RTCIceCandidate(payload.candidate)).catch(() => {});
        } else {
          entry.candidateQueue.push(payload.candidate);
        }
      } else if (payload.kind === 'use-fallback') {
        this._promoteToFallback(entry);
      }
    }

    _promoteToFallback(entry) {
      if (entry.transport === 'webrtc-p2p') return;
      entry.transport = 'lan-ws';
      const route = {
        mode: 'ws',
        protocol: 'TCP',
        isLan: isPrivateIp(entry.remoteIp),
        remoteIp: entry.remoteIp || '',
      };
      entry.route = route;
      this._notifyConnected(entry);
      this.callbacks.onPeerTransport?.(entry.peerId, 'lan-ws');
      this.callbacks.onPeerRoute?.(entry.peerId, route);
    }

    _notifyConnected(entry) {
      if (entry.connectedNotified) return;
      entry.connectedNotified = true;
      this.callbacks.onPeerConnected?.(entry.peerId, entry.transport, entry.role);
    }

    _handleFallbackBinary(arrayBuffer) {
      const bytes = new Uint8Array(arrayBuffer);
      if (bytes.length < 2) return;
      const idLen = bytes[0];
      if (bytes.length < 1 + idLen) return;
      const peerId = new TextDecoder().decode(bytes.subarray(1, 1 + idLen));
      const entry = this.peers.get(peerId);
      if (!entry) return;
      if (entry.transport !== 'webrtc-p2p') {
        this._promoteToFallback(entry);
      }
      const payload = arrayBuffer.slice(1 + idLen);
      this._handleBinaryMessage(entry, payload);
    }

    _handleFallbackJson(peerId, payload) {
      const entry = this.peers.get(peerId);
      if (!entry) return;
      if (entry.transport !== 'webrtc-p2p') {
        this._promoteToFallback(entry);
      }
      this._handleControlMessage(entry, payload);
    }

    _handleBinaryMessage(entry, arrayBuffer) {
      const decoded = Proto.decodeBinary(arrayBuffer);
      if (!decoded) return;

      if (decoded.type === Proto.MSG.INPUT || decoded.type === Proto.MSG.NET_INPUT) {
        if (!Proto.isSeqNewer(decoded.seq, entry.lastSeq)) return;
        entry.lastSeq = decoded.seq;
        this.callbacks.onPeerInput?.(entry.peerId, decoded.x, decoded.flags, decoded.tick);
      } else if (decoded.type === Proto.MSG.PING) {
        this.sendBinary(entry.peerId, Proto.encodePong(decoded.ts));
      }
    }

    _handleControlMessage(entry, msg) {
      if (!msg || typeof msg !== 'object') return;
      if (msg.t === 'role' && msg.role === 'remote') {
        entry.role = 'remote';
        this.callbacks.onPeerRoleChanged?.(entry.peerId, 'remote');
        return;
      }
      if (msg.t === 'rtt' && typeof msg.ms === 'number') {
        entry.rttMs = Math.max(0, Math.round(msg.ms));
        this.callbacks.onPeerRtt?.(entry.peerId, entry.rttMs);
        return;
      }
      if (msg.t === 'ping' && typeof msg.ts === 'number') {
        this.sendControl(entry.peerId, { t: 'pong', ts: msg.ts });
        return;
      }
      this.callbacks.onPeerControl?.(entry.peerId, msg);
    }

    sendBinary(peerId, arrayBuffer) {
      const entry = this.peers.get(peerId);
      if (!entry) return;
      if (entry.transport === 'webrtc-p2p' && entry.dc && entry.dc.readyState === 'open') {
        try {
          if (entry.dc.bufferedAmount < 65536) {
            entry.dc.send(arrayBuffer);
          }
        } catch {}
      } else if (entry.transport === 'lan-ws') {
        const decoded = Proto.decodeBinary(arrayBuffer);
        if (decoded && decoded.type === Proto.MSG.PONG) {
          this.sendControl(peerId, { t: 'pong', ts: decoded.ts });
        } else if (decoded && decoded.type === Proto.MSG.HAPTIC) {
          this.sendControl(peerId, { t: 'haptic', pattern: decoded.pattern });
        }
      }
    }

    hasRemotePeers() {
      for (const entry of this.peers.values()) {
        if (entry.role === 'remote' && entry.transport === 'webrtc-p2p' && entry.dc && entry.dc.readyState === 'open') {
          return true;
        }
      }
      return false;
    }

    broadcastRemoteSnapshot(arrayBuffer) {
      let sent = 0;
      for (const entry of this.peers.values()) {
        if (entry.role !== 'remote') continue;
        if (entry.transport === 'webrtc-p2p' && entry.dc && entry.dc.readyState === 'open') {
          try {
            if (entry.dc.bufferedAmount < 65536) {
              entry.dc.send(arrayBuffer);
              sent++;
            }
          } catch {}
        }
      }
      return sent;
    }

    sendControl(peerId, obj) {
      const entry = this.peers.get(peerId);
      if (!entry) return;
      if (entry.transport === 'webrtc-p2p') {
        const ch = entry.ctrlDc && entry.ctrlDc.readyState === 'open' ? entry.ctrlDc : entry.dc;
        if (ch && ch.readyState === 'open') {
          try {
            ch.send(JSON.stringify(obj));
          } catch {}
        }
      } else if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({ type: 'fallback-data', to: peerId, payload: obj }));
      }
    }

    broadcastControl(obj) {
      for (const peerId of this.peers.keys()) {
        this.sendControl(peerId, obj);
      }
    }

    sendHaptic(peerId, pattern) {
      this.sendBinary(peerId, Proto.encodeHaptic(pattern));
    }

    _cleanupPeerConnection(entry) {
      try { entry.peerCtrlConn?.close(); } catch {}
      try { entry.peerConn?.close(); } catch {}
      try { entry.ctrlDc?.close(); } catch {}
      try { entry.dc?.close(); } catch {}
      try { entry.pc?.close(); } catch {}
    }

    _removePeer(peerId) {
      const entry = this.peers.get(peerId);
      if (!entry) return;
      this.peers.delete(peerId);
      this.pendingManualOffers.delete(peerId);
      this._cleanupPeerConnection(entry);
      if (entry.connectedNotified) {
        this.callbacks.onPeerDisconnected?.(peerId);
      }
    }

    getPeerInfo(peerId) {
      const entry = this.peers.get(peerId);
      if (!entry) return null;
      return {
        peerId,
        role: entry.role,
        transport: entry.transport,
        rttMs: entry.rttMs,
      };
    }

    close() {
      this.closed = true;
      clearTimeout(this.reconnectTimer);
      for (const entry of this.peers.values()) {
        this._cleanupPeerConnection(entry);
      }
      this.peers.clear();
      this.pendingManualOffers.clear();
      try { this.peer?.destroy(); } catch {}
      try { this.ws?.close(); } catch {}
    }
  }

  global.RtcHost = RtcHost;
})(window);
