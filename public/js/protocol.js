// Shared binary & control protocol for GoogolBonk LAN WebRTC Gamepad + P2P Remote Play Rollback
(function (global) {
  const MSG = {
    INPUT: 1,     // Phone -> Host: [1, seqHi, seqLo, xHi, xLo, flags]
    PING: 2,      // Peer -> Host:  [2, ts0..ts3]
    PONG: 3,      // Host -> Peer:  [3, ts0..ts3]
    HAPTIC: 4,    // Host -> Peer:  [4, patternId]
    NET_INPUT: 5, // Remote -> Host:[5, tick(u32), seq(u16), x(u16), flags(u8)]
    SNAPSHOT: 6,  // Host -> Remote:[6, ...compact binary game state snapshot...]
  };

  const FLAGS = {
    ACTION: 1 << 0,
    TOUCHING: 1 << 1,
  };

  const HAPTIC = {
    BOUNCE: 1,
    POWERUP: 2,
    LASER: 3,
    LEVEL_CLEAR: 4,
    BOOMERANG: 5,
  };

  const BALL_KINDS = ['normal', 'lava', 'boomerang', 'ice'];
  const PU_TYPES = ['MULTI', 'WIDE', 'LAVA', 'ICE', 'BOOM', 'LASER', 'WALL'];
  const LASER_COLORS = ['#ff33aa', '#ff55ff', '#00e5ff', '#ffe600'];

  // Classic Win95 VGA-inspired high-contrast paddle colors
  const PALETTE = [
    { name: 'VGA Red', hex: '#ff2a2a' },
    { name: 'Cobalt', hex: '#2888ff' },
    { name: 'Lime', hex: '#24e030' },
    { name: 'Canary', hex: '#ffe600' },
    { name: 'Cyan', hex: '#00e5ff' },
    { name: 'Magenta', hex: '#ff33dd' },
    { name: 'Tangerine', hex: '#ff8811' },
    { name: 'Hot Pink', hex: '#ff5599' },
    { name: 'Mint', hex: '#22ffaa' },
    { name: 'Violet', hex: '#9966ff' },
    { name: 'Coral', hex: '#ff6655' },
    { name: 'Sky', hex: '#66ccff' },
    { name: 'Chartreuse', hex: '#bbff11' },
    { name: 'Gold', hex: '#ffbb22' },
    { name: 'Silver', hex: '#e6e6e6' },
    { name: 'Teal', hex: '#00bfa5' },
  ];

  function hexToRgb(hex) {
    if (typeof hex !== 'string' || hex.length < 7) return [255, 42, 42];
    const n = parseInt(hex.slice(1, 7), 16);
    if (Number.isNaN(n)) return [255, 42, 42];
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }

  function rgbToHex(r, g, b) {
    const h = (v) => Math.max(0, Math.min(255, v | 0)).toString(16).padStart(2, '0');
    return `#${h(r)}${h(g)}${h(b)}`;
  }

  function encodeInput(seq, normX, flags) {
    const buf = new ArrayBuffer(6);
    const dv = new DataView(buf);
    const clampedX = Math.max(0, Math.min(1, normX));
    dv.setUint8(0, MSG.INPUT);
    dv.setUint16(1, seq & 0xffff, false);
    dv.setUint16(3, Math.round(clampedX * 65535), false);
    dv.setUint8(5, flags & 0xff);
    return buf;
  }

  function encodeNetInput(tick, seq, normX, flags) {
    const buf = new ArrayBuffer(10);
    const dv = new DataView(buf);
    const clampedX = Math.max(0, Math.min(1, normX));
    dv.setUint8(0, MSG.NET_INPUT);
    dv.setUint32(1, tick >>> 0, false);
    dv.setUint16(5, seq & 0xffff, false);
    dv.setUint16(7, Math.round(clampedX * 65535), false);
    dv.setUint8(9, flags & 0xff);
    return buf;
  }

  function encodePing(ts) {
    const buf = new ArrayBuffer(5);
    const dv = new DataView(buf);
    dv.setUint8(0, MSG.PING);
    dv.setUint32(1, ts >>> 0, false);
    return buf;
  }

  function encodePong(ts) {
    const buf = new ArrayBuffer(5);
    const dv = new DataView(buf);
    dv.setUint8(0, MSG.PONG);
    dv.setUint32(1, ts >>> 0, false);
    return buf;
  }

  function encodeHaptic(pattern) {
    const buf = new ArrayBuffer(2);
    const dv = new DataView(buf);
    dv.setUint8(0, MSG.HAPTIC);
    dv.setUint8(1, pattern & 0xff);
    return buf;
  }

  // Compact binary frame snapshot for P2P Remote Play (~300–600 bytes/frame!)
  function encodeSnapshotExact(snap) {
    const players = (snap.players || []).slice(0, 64);
    const balls = (snap.balls || []).slice(0, 64);
    const powerups = (snap.powerups || []).slice(0, 64);
    const lasers = (snap.lasers || []).slice(0, 64);
    const wallHp = (snap.wallHp || []).slice(0, 64);
    const bricks = (snap.bricks || []).slice(0, 120);

    const totalBytes =
      29 +
      1 + players.length * 32 +
      1 + balls.length * 46 +
      1 + powerups.length * 13 +
      1 + lasers.length * 17 +
      1 + wallHp.length +
      1 + bricks.length * 6;

    const buf = new ArrayBuffer(totalBytes);
    const dv = new DataView(buf);
    let o = 0;

    dv.setUint8(o, MSG.SNAPSHOT); o += 1;
    dv.setUint32(o, snap.tick >>> 0, false); o += 4;
    dv.setUint16(o, Math.min(65535, snap.boardNum || 1), false); o += 2;
    dv.setUint16(o, Math.min(65535, snap.combo || 0), false); o += 2;
    dv.setFloat64(o, snap.score || 0, false); o += 8;
    dv.setFloat64(o, snap.peakScore || 0, false); o += 8;
    dv.setUint8(o, snap.state === 'board_clear' ? 1 : 0); o += 1;
    dv.setUint8(o, snap.googolReached ? 1 : 0); o += 1;
    dv.setInt16(o, Math.round(snap.brickYOffset || 0), false); o += 2;

    // Players (32 bytes each)
    dv.setUint8(o, players.length); o += 1;
    for (let i = 0; i < players.length; i++) {
      const p = players[i];
      const [r, g, b] = hexToRgb(p.color);
      dv.setUint16(o, p.num & 0xffff, false); o += 2;
      dv.setFloat32(o, p.x, false); o += 4;
      dv.setFloat32(o, p.y, false); o += 4;
      dv.setFloat32(o, p.vx || 0, false); o += 4;
      dv.setFloat32(o, p.width, false); o += 4;
      dv.setFloat32(o, p.wideDelta || 0, false); o += 4;
      dv.setUint8(o, p.laneIdx & 0xff); o += 1;
      dv.setUint8(o, Math.min(255, p.laserLevel || 0)); o += 1;
      dv.setUint8(o, Math.min(255, p.laserCharge || 0)); o += 1;
      dv.setUint8(o, Math.min(255, p.laserChargeMax || 4)); o += 1;
      dv.setUint16(o, Math.min(65535, Math.round((p.frozenTimer || 0) * 100)), false); o += 2;
      const pFlags = (p.ready ? 1 : 0) | (p.inUpgrades ? 2 : 0);
      dv.setUint8(o, pFlags); o += 1;
      dv.setUint8(o, r); o += 1;
      dv.setUint8(o, g); o += 1;
      dv.setUint8(o, b); o += 1;
    }

    // Balls (43 bytes each)
    dv.setUint8(o, balls.length); o += 1;
    for (let i = 0; i < balls.length; i++) {
      const b = balls[i];
      const kindIdx = Math.max(0, BALL_KINDS.indexOf(b.kind));
      dv.setUint8(o, kindIdx); o += 1;
      dv.setFloat32(o, b.x, false); o += 4;
      dv.setFloat32(o, b.y, false); o += 4;
      dv.setFloat32(o, b.vx, false); o += 4;
      dv.setFloat32(o, b.vy, false); o += 4;
      dv.setFloat32(o, b.speed, false); o += 4;
      dv.setFloat32(o, b.r, false); o += 4;
      dv.setFloat32(o, b.spin || 0, false); o += 4;
      dv.setFloat32(o, b.rotAngle || 0, false); o += 4;
      dv.setUint8(o, Math.min(255, b.iceReflects || 0)); o += 1;
      dv.setUint8(o, Math.min(255, b.returnsLeft || 0)); o += 1;
      const bFlags = (b.stuck ? 1 : 0) | (b.returning ? 2 : 0);
      dv.setUint8(o, bFlags); o += 1;
      dv.setUint16(o, Math.min(65535, Math.round((b.returnTimer || 0) * 100)), false); o += 2;
      dv.setFloat32(o, b.returnFromX || 0, false); o += 4;
      dv.setFloat32(o, b.returnTargetX || 0, false); o += 4;
    }

    // Powerups (13 bytes each)
    dv.setUint8(o, powerups.length); o += 1;
    for (let i = 0; i < powerups.length; i++) {
      const pu = powerups[i];
      const typeIdx = Math.max(0, PU_TYPES.indexOf(pu.type));
      dv.setUint8(o, typeIdx); o += 1;
      dv.setFloat32(o, pu.x, false); o += 4;
      dv.setFloat32(o, pu.y, false); o += 4;
      dv.setFloat32(o, pu.vy, false); o += 4;
    }

    // Lasers (17 bytes each)
    dv.setUint8(o, lasers.length); o += 1;
    for (let i = 0; i < lasers.length; i++) {
      const l = lasers[i];
      const cIdx = Math.max(0, LASER_COLORS.indexOf(l.color));
      dv.setFloat32(o, l.x, false); o += 4;
      dv.setFloat32(o, l.y, false); o += 4;
      dv.setFloat32(o, l.vx || 0, false); o += 4;
      dv.setFloat32(o, l.vy, false); o += 4;
      dv.setUint8(o, cIdx); o += 1;
    }

    // Energy Wall
    dv.setUint8(o, wallHp.length); o += 1;
    for (let i = 0; i < wallHp.length; i++) {
      dv.setUint8(o, Math.min(255, wallHp[i] || 0)); o += 1;
    }

    // Live Bricks (6 bytes each)
    dv.setUint8(o, bricks.length); o += 1;
    for (let i = 0; i < bricks.length; i++) {
      const br = bricks[i];
      const colRow = (br.row * 12 + br.col) & 0xff;
      const gIdx = br.guaranteedPowerup ? PU_TYPES.indexOf(br.guaranteedPowerup) + 1 : 0;
      dv.setUint8(o, colRow); o += 1;
      dv.setUint16(o, Math.min(65535, Math.max(0, br.hp || 0)), false); o += 2;
      dv.setUint16(o, Math.min(65535, Math.round((br.frozenTimer || 0) * 100)), false); o += 2;
      dv.setUint8(o, Math.max(0, gIdx)); o += 1;
    }

    return buf;
  }

  function decodeSnapshot(dv) {
    if (dv.byteLength < 35) return null;
    let o = 1;
    const tick = dv.getUint32(o, false); o += 4;
    const boardNum = dv.getUint16(o, false); o += 2;
    const combo = dv.getUint16(o, false); o += 2;
    const score = dv.getFloat64(o, false); o += 8;
    const peakScore = dv.getFloat64(o, false); o += 8;
    const state = dv.getUint8(o) === 1 ? 'board_clear' : 'playing'; o += 1;
    const googolReached = (dv.getUint8(o) & 1) !== 0; o += 1;
    const brickYOffset = dv.getInt16(o, false); o += 2;

    const playerCount = dv.getUint8(o); o += 1;
    const players = new Array(playerCount);
    for (let i = 0; i < playerCount; i++) {
      const num = dv.getUint16(o, false); o += 2;
      const x = dv.getFloat32(o, false); o += 4;
      const y = dv.getFloat32(o, false); o += 4;
      const vx = dv.getFloat32(o, false); o += 4;
      const width = dv.getFloat32(o, false); o += 4;
      const wideDelta = dv.getFloat32(o, false); o += 4;
      const laneIdx = dv.getUint8(o); o += 1;
      const laserLevel = dv.getUint8(o); o += 1;
      const laserCharge = dv.getUint8(o); o += 1;
      const laserChargeMax = dv.getUint8(o); o += 1;
      const frozenTimer = dv.getUint16(o, false) / 100; o += 2;
      const pFlags = dv.getUint8(o); o += 1;
      const r = dv.getUint8(o); o += 1;
      const g = dv.getUint8(o); o += 1;
      const b = dv.getUint8(o); o += 1;
      players[i] = {
        num,
        x,
        y,
        vx,
        width,
        wideDelta,
        laneIdx,
        laserLevel,
        laserCharge,
        laserChargeMax,
        frozenTimer,
        ready: (pFlags & 1) !== 0,
        inUpgrades: (pFlags & 2) !== 0,
        color: rgbToHex(r, g, b),
      };
    }

    const ballCount = dv.getUint8(o); o += 1;
    const balls = new Array(ballCount);
    for (let i = 0; i < ballCount; i++) {
      const kind = BALL_KINDS[dv.getUint8(o)] || 'normal'; o += 1;
      const x = dv.getFloat32(o, false); o += 4;
      const y = dv.getFloat32(o, false); o += 4;
      const vx = dv.getFloat32(o, false); o += 4;
      const vy = dv.getFloat32(o, false); o += 4;
      const speed = dv.getFloat32(o, false); o += 4;
      const r = dv.getFloat32(o, false); o += 4;
      const spin = dv.getFloat32(o, false); o += 4;
      const rotAngle = dv.getFloat32(o, false); o += 4;
      const iceReflects = dv.getUint8(o); o += 1;
      const returnsLeft = dv.getUint8(o); o += 1;
      const bFlags = dv.getUint8(o); o += 1;
      const returnTimer = dv.getUint16(o, false) / 100; o += 2;
      const returnFromX = dv.getFloat32(o, false); o += 4;
      const returnTargetX = dv.getFloat32(o, false); o += 4;
      balls[i] = {
        kind,
        x,
        y,
        vx,
        vy,
        speed,
        r,
        spin,
        rotAngle,
        iceReflects,
        returnsLeft,
        stuck: (bFlags & 1) !== 0,
        returning: (bFlags & 2) !== 0,
        returnTimer,
        returnFromX,
        returnTargetX,
      };
    }

    const puCount = dv.getUint8(o); o += 1;
    const powerups = new Array(puCount);
    for (let i = 0; i < puCount; i++) {
      const type = PU_TYPES[dv.getUint8(o)] || 'MULTI'; o += 1;
      const x = dv.getFloat32(o, false); o += 4;
      const y = dv.getFloat32(o, false); o += 4;
      const vy = dv.getFloat32(o, false); o += 4;
      powerups[i] = { type, x, y, vy };
    }

    const laserCount = dv.getUint8(o); o += 1;
    const lasers = new Array(laserCount);
    for (let i = 0; i < laserCount; i++) {
      const x = dv.getFloat32(o, false); o += 4;
      const y = dv.getFloat32(o, false); o += 4;
      const vx = dv.getFloat32(o, false); o += 4;
      const vy = dv.getFloat32(o, false); o += 4;
      const color = LASER_COLORS[dv.getUint8(o)] || '#ff33aa'; o += 1;
      lasers[i] = { x, y, vx, vy, color };
    }

    const wallLen = dv.getUint8(o); o += 1;
    const wallHp = new Array(wallLen);
    for (let i = 0; i < wallLen; i++) {
      wallHp[i] = dv.getUint8(o); o += 1;
    }

    const brickCount = dv.getUint8(o); o += 1;
    const bricks = new Array(brickCount);
    for (let i = 0; i < brickCount; i++) {
      const colRow = dv.getUint8(o); o += 1;
      const hp = dv.getUint16(o, false); o += 2;
      const frozenTimer = dv.getUint16(o, false) / 100; o += 2;
      const gIdx = dv.getUint8(o); o += 1;
      bricks[i] = {
        col: colRow % 12,
        row: Math.floor(colRow / 12),
        hp,
        frozenTimer,
        guaranteedPowerup: gIdx > 0 ? PU_TYPES[gIdx - 1] || null : null,
      };
    }

    return {
      type: MSG.SNAPSHOT,
      byteLength: dv.byteLength,
      tick,
      boardNum,
      combo,
      score,
      peakScore,
      state,
      googolReached,
      brickYOffset,
      players,
      balls,
      powerups,
      lasers,
      wallHp,
      bricks,
    };
  }

  function decodeBinary(arrayBuffer) {
    const dv = new DataView(arrayBuffer);
    if (dv.byteLength < 1) return null;
    const type = dv.getUint8(0);
    if (type === MSG.INPUT && dv.byteLength >= 6) {
      return {
        type,
        seq: dv.getUint16(1, false),
        x: dv.getUint16(3, false) / 65535,
        flags: dv.getUint8(5),
      };
    }
    if (type === MSG.NET_INPUT && dv.byteLength >= 10) {
      return {
        type,
        tick: dv.getUint32(1, false),
        seq: dv.getUint16(5, false),
        x: dv.getUint16(7, false) / 65535,
        flags: dv.getUint8(9),
      };
    }
    if ((type === MSG.PING || type === MSG.PONG) && dv.byteLength >= 5) {
      return {
        type,
        ts: dv.getUint32(1, false),
      };
    }
    if (type === MSG.HAPTIC && dv.byteLength >= 2) {
      return {
        type,
        pattern: dv.getUint8(1),
      };
    }
    if (type === MSG.SNAPSHOT) {
      try {
        return decodeSnapshot(dv);
      } catch {
        return null;
      }
    }
    return null;
  }

  // Sequence comparison handling 16-bit wraparound
  function isSeqNewer(incoming, last) {
    if (last < 0) return true;
    const diff = (incoming - last + 65536) & 0xffff;
    return diff > 0 && diff < 32768;
  }

  function generateRoomCode() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let out = '';
    for (let i = 0; i < 4; i++) {
      out += chars[Math.floor(Math.random() * chars.length)];
    }
    return out;
  }

  function generatePeerId() {
    return 'p_' + Math.random().toString(36).slice(2, 10);
  }

  // Compact base64url encoder/decoder for copy-paste serverless P2P SDP Offer/Answer codes
  function encodeP2PCode(obj) {
    const json = JSON.stringify(obj);
    const bytes = new TextEncoder().encode(json);
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function decodeP2PCode(code) {
    const clean = String(code || '').trim().replace(/-/g, '+').replace(/_/g, '/');
    const pad = clean.length % 4 === 0 ? '' : '='.repeat(4 - (clean.length % 4));
    const bin = atob(clean + pad);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return JSON.parse(new TextDecoder().decode(bytes));
  }

  global.BonkProtocol = {
    MSG,
    FLAGS,
    HAPTIC,
    PALETTE,
    BALL_KINDS,
    PU_TYPES,
    LASER_COLORS,
    encodeInput,
    encodeNetInput,
    encodePing,
    encodePong,
    encodeHaptic,
    encodeSnapshot: encodeSnapshotExact,
    decodeBinary,
    isSeqNewer,
    generateRoomCode,
    generatePeerId,
    encodeP2PCode,
    decodeP2PCode,
  };
})(window);
