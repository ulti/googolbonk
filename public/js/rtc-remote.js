// Remote Play P2P WebRTC Client — Supports Room Signaling + Zero-Port-Forward Manual P2P Codes + Simulated Latency
(function (global) {
  const Proto = global.BonkProtocol;

  const STUN_SERVERS = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ];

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

  class RtcRemoteClient {
    constructor(roomId, callbacks = {}) {
      this.roomId = roomId || '';
      this.callbacks = callbacks;
      this.peerId = `rem_${Math.random().toString(36).slice(2, 8)}`;
      const params = new URLSearchParams(location.search);
      const urlHost = params.get('host') || '';
      const urlPeer = params.get('peer') || '';
      this.hostOverride = String(callbacks.host || urlHost).trim();
      this.peerTarget = String(callbacks.peer || urlPeer).trim();
      this.wsAttempt = 0;
      this.connectTimer = null;
      this.ws = null;
      this.peer = null;
      this.peerConn = null;
      this.peerCtrlConn = null;
      this.pc = null;
      this.dc = null;
      this.ctrlDc = null;
      this.transport = 'connecting';
      this.seq = 0;
      this.rttMs = 0;
      this.simLatencyMs = 0; // Optional simulated RTT (ms) to inspect prediction + rollback live!
      this.pingTimer = null;
      this.closed = false;
      this.candidateQueue = [];
      this.remoteDescSet = false;
    }

    setSimLatency(ms) {
      this.simLatencyMs = Math.max(0, Math.min(400, Number(ms) || 0));
    }

    _scheduleDelay(fn) {
      const half = Math.round(this.simLatencyMs / 2);
      if (half <= 0) {
        fn();
      } else {
        setTimeout(() => {
          if (!this.closed) fn();
        }, half);
      }
    }

    // Mode 1: Connect via room signaling (?room=XXXX&host=LAN_HOST or ?peer=PEERJS_ID)
    connectRoom() {
      if (this.peerTarget) {
        this._connectPeerJs();
        return;
      }
      if (!this.roomId) return;
      clearTimeout(this.connectTimer);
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
      const targetLabel = tryOverride ? this.hostOverride.replace(/^wss?:\/\//i, '') : location.host;

      this.callbacks.onStateChange?.('connecting', `Connecting to ${targetLabel}...`);
      let ws;
      try {
        ws = new WebSocket(wsUrl);
      } catch {
        this.wsAttempt++;
        if (!this.closed && hasDistinctOverride) setTimeout(() => this.connectRoom(), 250);
        return;
      }
      this.ws = ws;
      ws.binaryType = 'arraybuffer';
      let opened = false;

      if (tryOverride) {
        this.connectTimer = setTimeout(() => {
          if (!opened && this.ws === ws && ws.readyState === WebSocket.CONNECTING) {
            ws.onopen = null;
            ws.onclose = null;
            ws.onerror = null;
            ws.onmessage = null;
            try { ws.close(); } catch {}
            this.ws = null;
            this.wsAttempt++;
            if (!this.closed) setTimeout(() => this.connectRoom(), 150);
          }
        }, 2500);
      }

      ws.onopen = () => {
        if (this.ws !== ws) return;
        opened = true;
        clearTimeout(this.connectTimer);
        this.wsAttempt = 0;
        ws.send(JSON.stringify({
          type: 'peer-join',
          roomId: this.roomId,
          peerId: this.peerId,
          peerRole: 'remote',
        }));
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
          this.callbacks.onStateChange?.('connecting', msg.hostOnline ? 'Negotiating P2P WebRTC...' : 'Waiting for Host...');
        } else if (msg.type === 'signal') {
          this._handleSignal(msg.payload);
        } else if (msg.type === 'host-left') {
          this.callbacks.onStateChange?.('disconnected', 'Host disconnected');
        }
      };

      ws.onclose = () => {
        if (this.ws !== ws) return;
        clearTimeout(this.connectTimer);
        if (!opened && hasDistinctOverride && !this.closed && this.transport !== 'webrtc-p2p') {
          this.wsAttempt++;
          setTimeout(() => this.connectRoom(), this.wsAttempt % 2 === 1 ? 250 : 1500);
        } else if (!this.closed && this.transport !== 'webrtc-p2p') {
          this.callbacks.onStateChange?.('disconnected', 'Signaling disconnected');
        }
      };
    }

    // Mode 2: True serverless manual P2P (paste Host Offer code -> returns Answer code!)
    async acceptManualOffer(offerCode) {
      const data = Proto.decodeP2PCode(offerCode);
      if (!data || data.kind !== 'offer' || !data.sdp) {
        throw new Error('Invalid P2P Offer code');
      }
      this._createPeerConnection(false);
      await this.pc.setRemoteDescription(new RTCSessionDescription(data.sdp));
      this.remoteDescSet = true;
      const answer = await this.pc.createAnswer();
      await this.pc.setLocalDescription(answer);
      await waitForIceGathering(this.pc, 2200);
      this.callbacks.onStateChange?.('connecting', 'Send Answer code to Host...');
      return Proto.encodeP2PCode({
        v: 1,
        kind: 'answer',
        peerId: data.peerId,
        sdp: this.pc.localDescription,
      });
    }

    _createPeerConnection(sendIceViaWs = true) {
      if (this.pc) {
        try { this.pc.close(); } catch {}
      }
      this.candidateQueue = [];
      this.remoteDescSet = false;
      this.pc = new RTCPeerConnection({ iceServers: STUN_SERVERS });

      this.pc.ondatachannel = (ev) => {
        const ch = ev.channel;
        if (ch.label === 'control') {
          this.ctrlDc = ch;
          ch.onmessage = (m) => {
            if (typeof m.data === 'string') {
              this._scheduleDelay(() => {
                try {
                  this.callbacks.onControl?.(JSON.parse(m.data));
                } catch {}
              });
            }
          };
          const handleCtrlOpen = () => {
            this.sendControl({ t: 'role', role: 'remote' });
          };
          ch.onopen = handleCtrlOpen;
          if (ch.readyState === 'open') handleCtrlOpen();
        } else {
          this.dc = ch;
          ch.binaryType = 'arraybuffer';
          const handleFastOpen = () => {
            if (this.dc !== ch || this.transport === 'webrtc-p2p') return;
            this.transport = 'webrtc-p2p';
            this.callbacks.onStateChange?.('webrtc-p2p', 'Direct P2P WebRTC');
            this.sendControl({ t: 'role', role: 'remote' });
            this._startPingLoop();
            this.callbacks.onConnected?.();
          };
          ch.onopen = handleFastOpen;
          ch.onclose = () => {
            this.transport = 'disconnected';
            this.callbacks.onStateChange?.('disconnected', 'P2P channel closed');
          };
          ch.onmessage = (m) => {
            if (m.data instanceof ArrayBuffer) {
              const buf = m.data;
              this._scheduleDelay(() => this._handleBinary(buf));
            } else if (typeof Blob !== 'undefined' && m.data instanceof Blob) {
              m.data.arrayBuffer().then((buf) => {
                this._scheduleDelay(() => this._handleBinary(buf));
              }).catch(() => {});
            } else if (typeof m.data === 'string') {
              const txt = m.data;
              this._scheduleDelay(() => {
                try {
                  this.callbacks.onControl?.(JSON.parse(txt));
                } catch {}
              });
            }
          };
          if (ch.readyState === 'open') handleFastOpen();
        }
      };

      if (sendIceViaWs) {
        this.pc.onicecandidate = (ev) => {
          if (ev.candidate && this.ws && this.ws.readyState === WebSocket.OPEN) {
            this.ws.send(JSON.stringify({
              type: 'signal',
              payload: { kind: 'ice', candidate: ev.candidate },
            }));
          }
        };
      }

      this.pc.onconnectionstatechange = () => {
        if (this.pc.connectionState === 'failed' || this.pc.connectionState === 'disconnected') {
          this.callbacks.onStateChange?.('disconnected', `WebRTC ${this.pc.connectionState}`);
        }
      };
    }

    async _handleSignal(payload) {
      if (payload.kind === 'offer' && payload.sdp) {
        this._createPeerConnection(true);
        try {
          await this.pc.setRemoteDescription(new RTCSessionDescription(payload.sdp));
          this.remoteDescSet = true;
          while (this.candidateQueue.length > 0) {
            const c = this.candidateQueue.shift();
            await this.pc.addIceCandidate(new RTCIceCandidate(c)).catch(() => {});
          }
          const answer = await this.pc.createAnswer();
          await this.pc.setLocalDescription(answer);
          if (this.ws && this.ws.readyState === WebSocket.OPEN) {
            this.ws.send(JSON.stringify({
              type: 'signal',
              payload: { kind: 'answer', sdp: this.pc.localDescription },
            }));
          }
        } catch (err) {
          console.warn('[rtc-remote] Offer error:', err);
        }
      } else if (payload.kind === 'ice' && payload.candidate) {
        if (this.pc && this.remoteDescSet) {
          await this.pc.addIceCandidate(new RTCIceCandidate(payload.candidate)).catch(() => {});
        } else {
          this.candidateQueue.push(payload.candidate);
        }
      }
    }

    _handleBinary(arrayBuffer) {
      const decoded = Proto.decodeBinary(arrayBuffer);
      if (!decoded) return;
      if (decoded.type === Proto.MSG.SNAPSHOT) {
        this.callbacks.onSnapshot?.(decoded);
      } else if (decoded.type === Proto.MSG.PONG) {
        const now = (performance.now() >>> 0) & 0xffffffff;
        const rawRtt = (now - decoded.ts) >>> 0;
        if (rawRtt < 5000) {
          this.rttMs = Math.round(rawRtt);
          this.callbacks.onRtt?.(this.rttMs);
          this.sendControl({ t: 'rtt', ms: this.rttMs });
        }
      } else if (decoded.type === Proto.MSG.HAPTIC) {
        this.callbacks.onHaptic?.(decoded.pattern);
      }
    }

    _startPingLoop() {
      clearInterval(this.pingTimer);
      this.pingTimer = setInterval(() => {
        if (this.dc && this.dc.readyState === 'open') {
          const ts = (performance.now() >>> 0) & 0xffffffff;
          const pkt = Proto.encodePing(ts);
          this._scheduleDelay(() => {
            try {
              if (this.dc && this.dc.readyState === 'open') this.dc.send(pkt);
            } catch {}
          });
        }
      }, 1200);
    }

    sendNetInput(tick, normX, flags) {
      if (!this.dc || this.dc.readyState !== 'open') return;
      this.seq = (this.seq + 1) & 0xffff;
      const pkt = Proto.encodeNetInput(tick, this.seq, normX, flags);
      this._scheduleDelay(() => {
        try {
          if (this.dc && this.dc.readyState === 'open') this.dc.send(pkt);
        } catch {}
      });
    }

    sendControl(obj) {
      const ch = this.ctrlDc && this.ctrlDc.readyState === 'open' ? this.ctrlDc : this.dc;
      if (!ch || ch.readyState !== 'open') return;
      const str = JSON.stringify(obj);
      this._scheduleDelay(() => {
        try {
          if (ch.readyState === 'open') ch.send(str);
        } catch {}
      });
    }

    _connectPeerJs() {
      if (this.closed) return;
      if (typeof window.Peer !== 'function') {
        this.callbacks.onStateChange?.('disconnected', 'PeerJS unavailable');
        return;
      }
      if (this.peer) {
        try { this.peer.destroy(); } catch {}
        this.peer = null;
      }
      this.callbacks.onStateChange?.('connecting', 'Connecting to P2P hub...');

      const peer = new window.Peer({
        config: { iceServers: STUN_SERVERS },
      });
      this.peer = peer;

      peer.on('open', () => {
        if (this.peer !== peer || this.closed) return;
        this.callbacks.onStateChange?.('connecting', 'Negotiating P2P WebRTC...');

        const fastConn = peer.connect(this.peerTarget, {
          reliable: false,
          serialization: 'raw',
          label: 'gamepad',
          metadata: { role: 'remote', channel: 'fast' },
        });
        const ctrlConn = peer.connect(this.peerTarget, {
          reliable: true,
          serialization: 'raw',
          label: 'control',
          metadata: { role: 'remote', channel: 'ctrl' },
        });
        this.peerConn = fastConn;
        this.peerCtrlConn = ctrlConn;

        const handleCtrlOpen = () => {
          if (ctrlConn.dataChannel) this.ctrlDc = ctrlConn.dataChannel;
          this.sendControl({ t: 'role', role: 'remote' });
        };
        ctrlConn.on('open', handleCtrlOpen);
        ctrlConn.on('data', (data) => {
          if (typeof data === 'string') {
            this._scheduleDelay(() => {
              try { this.callbacks.onControl?.(JSON.parse(data)); } catch {}
            });
          } else if (data && typeof data === 'object') {
            this._scheduleDelay(() => this.callbacks.onControl?.(data));
          }
        });
        if (ctrlConn.open) handleCtrlOpen();

        const handleFastOpen = () => {
          if (this.peerConn !== fastConn || this.transport === 'webrtc-p2p') return;
          this.pc = fastConn.peerConnection || null;
          this.dc = fastConn.dataChannel || null;
          if (this.dc) {
            try { this.dc.binaryType = 'arraybuffer'; } catch {}
          }
          this.transport = 'webrtc-p2p';
          this.callbacks.onStateChange?.('webrtc-p2p', 'Direct P2P WebRTC');
          this.sendControl({ t: 'role', role: 'remote' });
          this._startPingLoop();
          this.callbacks.onConnected?.();
        };
        fastConn.on('open', handleFastOpen);
        fastConn.on('data', (data) => {
          if (data instanceof ArrayBuffer) {
            this._scheduleDelay(() => this._handleBinary(data));
          } else if (ArrayBuffer.isView(data)) {
            const buf = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
            this._scheduleDelay(() => this._handleBinary(buf));
          } else if (typeof Blob !== 'undefined' && data instanceof Blob) {
            data.arrayBuffer().then((buf) => this._scheduleDelay(() => this._handleBinary(buf))).catch(() => {});
          } else if (typeof data === 'string') {
            this._scheduleDelay(() => {
              try { this.callbacks.onControl?.(JSON.parse(data)); } catch {}
            });
          } else if (data && typeof data === 'object') {
            this._scheduleDelay(() => this.callbacks.onControl?.(data));
          }
        });
        fastConn.on('close', () => {
          this.transport = 'disconnected';
          this.callbacks.onStateChange?.('disconnected', 'P2P channel closed');
        });
        if (fastConn.open) handleFastOpen();
      });

      peer.on('error', (err) => {
        if (this.peer !== peer || this.closed) return;
        this.callbacks.onStateChange?.('disconnected', err && err.type === 'peer-unavailable' ? 'Host offline' : 'P2P error');
      });
    }

    close() {
      this.closed = true;
      clearTimeout(this.connectTimer);
      clearInterval(this.pingTimer);
      try { this.peerCtrlConn?.close(); } catch {}
      try { this.peerConn?.close(); } catch {}
      try { this.ctrlDc?.close(); } catch {}
      try { this.dc?.close(); } catch {}
      try { this.pc?.close(); } catch {}
      try { this.peer?.destroy(); } catch {}
      try { this.ws?.close(); } catch {}
    }
  }

  global.RtcRemoteClient = RtcRemoteClient;
})(window);
