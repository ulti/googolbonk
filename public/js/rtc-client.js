// Mobile Phone WebRTC P2P Client (with automatic local LAN WS fallback)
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

  function extractHostFromWsUrl(wsUrl) {
    try {
      return new URL(wsUrl).hostname;
    } catch {
      return '';
    }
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
        remoteIp,
        localType,
        remoteType,
      };
    } catch {
      return null;
    }
  }

  function buildWsUrl(hostOverride) {
    const defaultProto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const raw = String(hostOverride || '').trim();
    if (!raw) return `${defaultProto}//${location.host}/ws`;
    if (/^wss?:\/\//i.test(raw)) {
      const clean = raw.replace(/\/+$/, '');
      return clean.endsWith('/ws') ? clean : `${clean}/ws`;
    }
    if (/^https?:\/\//i.test(raw)) {
      const clean = raw.replace(/\/+$/, '').replace(/^http/i, 'ws');
      return clean.endsWith('/ws') ? clean : `${clean}/ws`;
    }
    const clean = raw.replace(/\/+$/, '');
    return clean.endsWith('/ws') ? `${defaultProto}//${clean}` : `${defaultProto}//${clean}/ws`;
  }

  class RtcClient {
    constructor(roomId, callbacks = {}) {
      this.roomId = String(roomId || '').toUpperCase();
      this.peerId = Proto.generatePeerId();
      this.callbacks = callbacks;
      const params = new URLSearchParams(location.search);
      const urlHost = params.get('host') || '';
      const urlPeer = params.get('peer') || '';
      this.hostOverride = String(callbacks.host || urlHost).trim();
      this.peerTarget = String(callbacks.peer || urlPeer).trim();
      this.wsAttempt = 0;
      this.activeWsUrl = '';
      this.serverSeenIp = '';

      this.ws = null;
      this.peer = null;
      this.peerConn = null;
      this.pc = null;
      this.dc = null;
      this.transport = 'disconnected'; // 'disconnected' | 'connecting' | 'webrtc-p2p' | 'lan-ws'
      this.seq = 0;
      this.rttMs = null;
      this.fallbackTimer = null;
      this.pingTimer = null;
      this.reconnectTimer = null;
      this.connectTimer = null;
      this.closed = false;
      this.candidateQueue = [];
      this.remoteDescSet = false;
    }

    connect() {
      clearTimeout(this.connectTimer);
      clearTimeout(this.reconnectTimer);
      if (this.peerTarget) {
        this._connectPeerJs();
        return;
      }
      if (this.ws) {
        try {
          this.ws.onopen = null;
          this.ws.onclose = null;
          this.ws.onerror = null;
          this.ws.onmessage = null;
          this.ws.close();
        } catch {}
        this.ws = null;
      }

      const defaultWsUrl = buildWsUrl('');
      const overrideWsUrl = this.hostOverride ? buildWsUrl(this.hostOverride) : '';
      const hasDistinctOverride = Boolean(overrideWsUrl && overrideWsUrl !== defaultWsUrl);
      const tryOverride = hasDistinctOverride && this.wsAttempt % 2 === 0;
      const wsUrl = tryOverride ? overrideWsUrl : defaultWsUrl;
      this.activeWsUrl = wsUrl;
      const targetLabel = tryOverride ? this.hostOverride.replace(/^wss?:\/\//i, '') : location.host;

      this._setState('connecting', `Connecting to ${targetLabel}...`);
      let ws;
      try {
        ws = new WebSocket(wsUrl);
      } catch {
        this.wsAttempt++;
        if (!this.closed) {
          this.reconnectTimer = setTimeout(() => this.connect(), hasDistinctOverride ? 250 : 1500);
        }
        return;
      }

      this.ws = ws;
      ws.binaryType = 'arraybuffer';
      let opened = false;

      if (tryOverride) {
        this.connectTimer = setTimeout(() => {
          if (!opened && this.ws === ws && ws.readyState === WebSocket.CONNECTING) {
            // Detach and switch immediately — iOS WebKit can stall firing onclose for blocked LAN sockets
            ws.onopen = null;
            ws.onclose = null;
            ws.onerror = null;
            ws.onmessage = null;
            try { ws.close(); } catch {}
            this.ws = null;
            this.wsAttempt++;
            this._setState('disconnected', 'Trying site host...');
            if (!this.closed) {
              this.reconnectTimer = setTimeout(() => this.connect(), 150);
            }
          }
        }, 2500);
      }

      ws.onopen = () => {
        if (this.ws !== ws) return;
        opened = true;
        clearTimeout(this.connectTimer);
        this.wsAttempt = 0;
        ws.send(
          JSON.stringify({
            type: 'peer-join',
            roomId: this.roomId,
            peerId: this.peerId,
          })
        );
      };

      ws.onclose = () => {
        if (this.ws !== ws) return;
        clearTimeout(this.connectTimer);
        // Keep playing over direct P2P WebRTC even if signaling WS drops!
        if (this.transport !== 'webrtc-p2p') {
          if (!opened && hasDistinctOverride) {
            this.wsAttempt++;
            const quickSwitch = this.wsAttempt % 2 === 1;
            this._setState('disconnected', quickSwitch ? 'Trying site host...' : 'Reconnecting...');
            if (!this.closed) {
              this.reconnectTimer = setTimeout(() => this.connect(), quickSwitch ? 250 : 1500);
            }
          } else {
            this._setState('disconnected', 'Reconnecting...');
            if (!this.closed) {
              this.reconnectTimer = setTimeout(() => this.connect(), 1500);
            }
          }
        }
      };

      ws.onerror = () => {
        if (this.ws !== ws) return;
        if (this.transport !== 'webrtc-p2p') {
          this._setState('disconnected', 'Connection error — retrying...');
        }
      };

      ws.onmessage = (ev) => {
        if (typeof ev.data !== 'string') return;
        let msg;
        try {
          msg = JSON.parse(ev.data);
        } catch {
          return;
        }

        if (msg.type === 'peer-registered') {
          this.serverSeenIp = msg.remoteIp || '';
          if (!msg.hostOnline) {
            this._setState('connecting', `Room ${this.roomId}: waiting for desktop host...`);
          } else {
            this._setState('connecting', 'Negotiating WebRTC P2P...');
            this._startFallbackWatchdog();
          }
        } else if (msg.type === 'host-ready') {
          this._setState('connecting', 'Host online — negotiating LAN P2P...');
          this._startFallbackWatchdog();
        } else if (msg.type === 'host-left') {
          this._cleanupRtc();
          this._setState('disconnected', 'Desktop game closed — waiting...');
        } else if (msg.type === 'signal') {
          this._handleSignal(msg.payload);
        } else if (msg.type === 'fallback-data') {
          this._handleControlMessage(msg.payload);
        }
      };
    }

    _startFallbackWatchdog() {
      clearTimeout(this.fallbackTimer);
      if (typeof RTCPeerConnection === 'undefined') {
        this._activateFallback('Browser lacks WebRTC on HTTP — using LAN WS');
        return;
      }
      this.fallbackTimer = setTimeout(() => {
        if (this.transport !== 'webrtc-p2p') {
          this._activateFallback('Using direct LAN WebSocket fallback');
        }
      }, 3200);
    }

    _activateFallback(reason) {
      if (this.transport === 'webrtc-p2p') return;
      this.transport = 'lan-ws';
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({ type: 'signal', payload: { kind: 'use-fallback' } }));
      }
      const wsHost = extractHostFromWsUrl(this.activeWsUrl);
      const isLan = isPrivateIp(wsHost) && (!this.serverSeenIp || isPrivateIp(this.serverSeenIp));
      const routeLabel = `${isLan ? 'LAN WS' : 'WAN WS'} · ${wsHost || location.host}`;
      this._setState('lan-ws', routeLabel || reason);
      this._startPingLoop();
      this.callbacks.onConnected?.('lan-ws');
    }

    async _probeAndReportRtcRoute(pc) {
      if (this.pc !== pc || this.transport !== 'webrtc-p2p') return;
      const route = await inspectRtcRoute(pc);
      if (!route) return;
      const scope = route.isLan ? 'LAN P2P' : 'WAN P2P';
      const peerAddr = route.remoteIp ? ` · ${route.remoteIp}` : '';
      this._setState('webrtc-p2p', `${scope} ${route.protocol}${peerAddr}`);
    }

    async _handleSignal(payload) {
      if (typeof RTCPeerConnection === 'undefined') {
        this._activateFallback('Using LAN WebSocket');
        return;
      }

      if (payload.kind === 'offer' && payload.sdp) {
        this._cleanupRtc();
        this.candidateQueue = [];
        this.remoteDescSet = false;

        // Local host candidates always take top ICE priority; STUN enables direct UDP P2P across NAT
        const pc = new RTCPeerConnection({ iceServers: STUN_SERVERS });
        this.pc = pc;

        pc.ondatachannel = (ev) => {
          const dc = ev.channel;
          dc.binaryType = 'arraybuffer';
          this.dc = dc;

          const handleOpen = () => {
            if (this.dc !== dc || this.transport === 'webrtc-p2p') return;
            clearTimeout(this.fallbackTimer);
            this.transport = 'webrtc-p2p';
            this._setState('webrtc-p2p', 'WebRTC P2P');
            this._probeAndReportRtcRoute(pc);
            setTimeout(() => this._probeAndReportRtcRoute(pc), 900);
            this._startPingLoop();
            this.callbacks.onConnected?.('webrtc-p2p');
          };

          dc.onopen = handleOpen;

          dc.onclose = () => {
            if (this.transport === 'webrtc-p2p') {
              this._setState('disconnected', 'Disconnected — reconnecting...');
              if (!this.closed) {
                clearTimeout(this.reconnectTimer);
                this.reconnectTimer = setTimeout(() => this.connect(), 1200);
              }
            }
          };

          dc.onmessage = (msgEv) => {
            if (msgEv.data instanceof ArrayBuffer) {
              this._handleBinaryMessage(msgEv.data);
            } else if (typeof Blob !== 'undefined' && msgEv.data instanceof Blob) {
              msgEv.data.arrayBuffer().then((buf) => this._handleBinaryMessage(buf)).catch(() => {});
            } else if (typeof msgEv.data === 'string') {
              try {
                this._handleControlMessage(JSON.parse(msgEv.data));
              } catch {}
            }
          };

          // iOS Safari / WebKit can deliver the channel already in 'open' state
          if (dc.readyState === 'open') {
            handleOpen();
          }
        };

        pc.onicecandidate = (ev) => {
          if (ev.candidate && this.ws && this.ws.readyState === WebSocket.OPEN) {
            this.ws.send(
              JSON.stringify({
                type: 'signal',
                payload: { kind: 'ice', candidate: ev.candidate },
              })
            );
          }
        };

        try {
          await pc.setRemoteDescription(new RTCSessionDescription(payload.sdp));
          this.remoteDescSet = true;
          while (this.candidateQueue.length > 0) {
            const c = this.candidateQueue.shift();
            await pc.addIceCandidate(new RTCIceCandidate(c)).catch(() => {});
          }
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          if (this.ws && this.ws.readyState === WebSocket.OPEN) {
            this.ws.send(
              JSON.stringify({
                type: 'signal',
                payload: { kind: 'answer', sdp: pc.localDescription },
              })
            );
          }
        } catch (err) {
          console.warn('[rtc-client] Handshake failed:', err);
          this._activateFallback('Using LAN WebSocket');
        }
      } else if (payload.kind === 'ice' && payload.candidate) {
        if (this.pc && this.remoteDescSet) {
          await this.pc.addIceCandidate(new RTCIceCandidate(payload.candidate)).catch(() => {});
        } else {
          this.candidateQueue.push(payload.candidate);
        }
      }
    }

    _handleBinaryMessage(arrayBuffer) {
      const decoded = Proto.decodeBinary(arrayBuffer);
      if (!decoded) return;
      if (decoded.type === Proto.MSG.PONG) {
        const now = Math.floor(performance.now()) >>> 0;
        const rtt = (now - decoded.ts) >>> 0;
        if (rtt < 5000) {
          this.rttMs = rtt;
          this.callbacks.onRtt?.(rtt);
          this.sendControl({ t: 'rtt', ms: rtt });
        }
      } else if (decoded.type === Proto.MSG.HAPTIC) {
        this.callbacks.onHaptic?.(decoded.pattern);
      }
    }

    _handleControlMessage(msg) {
      if (!msg || typeof msg !== 'object') return;
      if (msg.t === 'pong' && typeof msg.ts === 'number') {
        const rtt = Math.max(0, Math.round(performance.now() - msg.ts));
        if (rtt < 5000) {
          this.rttMs = rtt;
          this.callbacks.onRtt?.(rtt);
          this.sendControl({ t: 'rtt', ms: rtt });
        }
        return;
      }
      if (msg.t === 'haptic') {
        this.callbacks.onHaptic?.(msg.pattern);
        return;
      }
      this.callbacks.onControl?.(msg);
    }

    _startPingLoop() {
      clearInterval(this.pingTimer);
      const sendPing = () => {
        if (this.transport === 'webrtc-p2p' && this.dc && this.dc.readyState === 'open') {
          try {
            this.dc.send(Proto.encodePing(Math.floor(performance.now())));
          } catch {}
        } else if (this.transport === 'lan-ws' && this.ws && this.ws.readyState === WebSocket.OPEN) {
          this.sendControl({ t: 'ping', ts: Math.floor(performance.now()) });
        }
      };
      sendPing();
      this.pingTimer = setInterval(sendPing, 1400);
    }

    sendInput(normX, flags = 0) {
      this.seq = (this.seq + 1) & 0xffff;
      const buf = Proto.encodeInput(this.seq, normX, flags);
      if (this.transport === 'webrtc-p2p' && this.dc && this.dc.readyState === 'open') {
        try {
          this.dc.send(buf);
        } catch {}
      } else if (this.transport === 'lan-ws' && this.ws && this.ws.readyState === WebSocket.OPEN) {
        try {
          this.ws.send(buf);
        } catch {}
      }
    }

    sendControl(obj) {
      if (this.transport === 'webrtc-p2p' && this.dc && this.dc.readyState === 'open') {
        try {
          this.dc.send(JSON.stringify(obj));
        } catch {}
      } else if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({ type: 'fallback-data', payload: obj }));
      }
    }

    _setState(state, detail) {
      this.callbacks.onStateChange?.(state, detail);
    }

    _connectPeerJs() {
      if (this.closed) return;
      if (typeof window.Peer !== 'function') {
        this._setState('disconnected', 'PeerJS unavailable');
        return;
      }
      this._cleanupRtc();
      if (this.peer) {
        try { this.peer.destroy(); } catch {}
        this.peer = null;
      }
      this._setState('connecting', 'Connecting to P2P hub...');

      const peer = new window.Peer({
        config: { iceServers: STUN_SERVERS },
      });
      this.peer = peer;

      peer.on('open', () => {
        if (this.peer !== peer || this.closed) return;
        this._setState('connecting', 'Negotiating WebRTC P2P...');
        const conn = peer.connect(this.peerTarget, {
          reliable: false,
          serialization: 'raw',
          label: 'gamepad',
          metadata: { role: 'phone' },
        });
        this.peerConn = conn;

        const handleOpen = () => {
          if (this.peerConn !== conn || this.transport === 'webrtc-p2p') return;
          this.pc = conn.peerConnection || null;
          this.dc = conn.dataChannel || null;
          if (this.dc) {
            try { this.dc.binaryType = 'arraybuffer'; } catch {}
          }
          this.transport = 'webrtc-p2p';
          this._setState('webrtc-p2p', 'WebRTC P2P');
          this._probeAndReportRtcRoute(this.pc);
          setTimeout(() => this._probeAndReportRtcRoute(this.pc), 900);
          this._startPingLoop();
          this.callbacks.onConnected?.('webrtc-p2p');
        };

        conn.on('open', handleOpen);

        conn.on('data', (data) => {
          if (data instanceof ArrayBuffer) {
            this._handleBinaryMessage(data);
          } else if (ArrayBuffer.isView(data)) {
            this._handleBinaryMessage(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
          } else if (typeof Blob !== 'undefined' && data instanceof Blob) {
            data.arrayBuffer().then((buf) => this._handleBinaryMessage(buf)).catch(() => {});
          } else if (typeof data === 'string') {
            try {
              this._handleControlMessage(JSON.parse(data));
            } catch {}
          } else if (data && typeof data === 'object') {
            this._handleControlMessage(data);
          }
        });

        conn.on('close', () => {
          if (this.peerConn !== conn) return;
          this.transport = 'disconnected';
          this._setState('disconnected', 'Disconnected — reconnecting...');
          if (!this.closed) {
            clearTimeout(this.reconnectTimer);
            this.reconnectTimer = setTimeout(() => this.connect(), 1500);
          }
        });

        conn.on('error', () => {
          if (this.peerConn !== conn || this.transport === 'webrtc-p2p') return;
          this._setState('disconnected', 'P2P error — retrying...');
          if (!this.closed) {
            clearTimeout(this.reconnectTimer);
            this.reconnectTimer = setTimeout(() => this.connect(), 1800);
          }
        });

        if (conn.open) handleOpen();
      });

      peer.on('error', (err) => {
        if (this.peer !== peer || this.closed) return;
        const msg = err && err.type === 'peer-unavailable' ? 'Host offline — retrying...' : 'P2P error — retrying...';
        this._setState('disconnected', msg);
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = setTimeout(() => this.connect(), 1800);
      });
    }

    _cleanupRtc() {
      try { this.peerConn?.close(); } catch {}
      try { this.dc?.close(); } catch {}
      try { this.pc?.close(); } catch {}
      this.peerConn = null;
      this.dc = null;
      this.pc = null;
    }

    destroy() {
      this.closed = true;
      clearTimeout(this.fallbackTimer);
      clearTimeout(this.reconnectTimer);
      clearTimeout(this.connectTimer);
      clearInterval(this.pingTimer);
      this._cleanupRtc();
      try { this.peer?.destroy(); } catch {}
      try { this.ws?.close(); } catch {}
    }
  }

  global.RtcClient = RtcClient;
})(window);
