// GoogolBonk — Cooperative Multiplayer Incremental Engine (Goal: 1e100 points)
(function (global) {
  const Proto = global.BonkProtocol;
  const Levels = global.BonkLevels;
  const Upgrades = global.BonkUpgrades;
  const PFont = global.PixelFont || { draw: () => {}, measure: () => 0 };

  const W = 640;
  const H = 520;
  const PADDLE_H = 14;
  const BALL_R = 6.5;
  const MAX_BALLS = 24;
  const MAX_SHADOW_BALLS = 84;
  const MAX_LASER_LEVEL = 5;
  const BASE_LASER_CHARGE = 4;
  const WALL_SEGMENTS = 32;
  const WALL_SEG_W = W / WALL_SEGMENTS;
  const WALL_H = 12;
  const WALL_MAX_HP = 3;
  const BOOM_RETURN_DUR = 0.56;
  const NEW_BALL_AURA_DUR = 5.0;
  const MAX_BALL_SPIN = 18.0;
  const MAX_TOTAL_PADDLE_RATIO = 0.8;
  const ICE_SPEED_MULT = 0.62;
  const ICE_TRAIL_DUR = 12.0;
  const MAX_ICE_TRAILS = 1000;
  const FIXED_DT = 1 / 60;
  const NET_HISTORY_SIZE = 120;

  class GoogolBonkGame {
    constructor(canvas, sfx, upgradeState, callbacks = {}) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.sfx = sfx;
      this.upgrades = upgradeState || new Upgrades.UpgradeState();
      this.callbacks = callbacks;

      this.canvas.width = W;
      this.canvas.height = H;

      this.players = new Map();
      this.nextPlayerNum = 1;

      this.boardNum = 1;
      this.levelMeta = null;
      this.brickYOffset = 0;
      this.bricks = [];
      this.balls = [];
      this.shadowBalls = [];
      this.powerups = [];
      this.lasers = [];
      this.particles = [];
      this.popups = [];
      this.iceTrails = [];
      this.frostClouds = [];
      this.pendingWideRespawns = [];

      this.score = this._loadScore();
      this.upgrades.recordScore(this.score);
      this.combo = 0;
      this.comboTimer = 0;
      this.googolReached = this.score >= Upgrades.GOOGOL;
      this.googolBannerTimer = 0;

      this.wallSegments = [];
      this.descendTimer = 0;
      this.shakeTimer = 0;
      this.shakeMag = 0;

      this.state = 'playing'; // 'playing' | 'board_clear' (hectic, no pausing!)
      this.stateTimer = 0;
      this.tick = 0;
      this._stepAccum = 0;
      this.lastFrameTime = performance.now();
      this.rafId = null;
      this.hudBroadcastAccum = 0;
      this.saveAccum = 0;
      this.autoLaunchTimer = 0;

      // Tailored P2P Remote Play & Rollback state
      this.isRemoteClient = Boolean(callbacks.isRemoteClient);
      this.localRemotePlayerNum = null;
      this.inRollback = false;
      this.lastAuthTick = -1;
      this.netHistory = new Map(); // tick -> lightweight physics snapshot for divergence checks
      this.localInputHistory = new Map(); // tick -> { normX, flags }
      this.netStats = {
        rollbacks: 0,
        lastRollbackTicks: 0,
        lastReason: 'none',
        snapshots: 0,
        lastSnapBytes: 0,
      };
      const realSfx = this.sfx;
      this._realSfx = realSfx;
      this._silentSfx = new Proxy(
        {},
        {
          get: () => () => {},
        }
      );

      this.loadBoard(1);
    }

    _loadScore() {
      try {
        const val = Number(localStorage.getItem('googolbonk_score_v1') || 0);
        return Number.isFinite(val) && val >= 0 ? val : 0;
      } catch {
        return 0;
      }
    }

    _saveScore() {
      try {
        localStorage.setItem('googolbonk_score_v1', String(this.score));
      } catch {}
    }

    start() {
      this.lastFrameTime = performance.now();
      this._stepAccum = 0;
      const loop = (now) => {
        const dt = Math.min(0.05, Math.max(0.001, (now - this.lastFrameTime) / 1000));
        this.lastFrameTime = now;
        this._stepAccum += dt;
        let steps = 0;
        while (this._stepAccum >= FIXED_DT && steps < 4) {
          this._stepAccum -= FIXED_DT;
          this.update(FIXED_DT);
          steps++;
        }
        if (this.isRemoteClient) {
          this._decayVisualOffsets(dt);
        }
        this.render();
        this.rafId = requestAnimationFrame(loop);
      };
      this.rafId = requestAnimationFrame(loop);
    }

    stop() {
      if (this.rafId) cancelAnimationFrame(this.rafId);
    }

    // --- Cooperative Economy & Upgrade Hooks ---
    spendPoints(amount) {
      if (this.score < amount) return false;
      this.score -= amount;
      this._saveScore();
      this._emitHud(true);
      return true;
    }

    addPoints(basePoints, isShadow = false) {
      const mult = this.upgrades.getPointMultiplier(this.boardNum, this.combo, isShadow);
      const gain = Math.max(1, Math.floor(basePoints * mult));
      this.score += gain;
      const unlockedNew = this.upgrades.recordScore(this.score);
      if (unlockedNew) {
        this._emitHud(true);
      }
      if (!this.googolReached && this.score >= Upgrades.GOOGOL) {
        this.googolReached = true;
        this.googolBannerTimer = 5.0;
        this.sfx.levelClear();
      }
      return gain;
    }

    onUpgradesChanged() {
      // Immediately reflect purchased baseline upgrades on active players
      const bounds = this.upgrades.getWideBounds();
      const startLasers = this.upgrades.getStartLaserLevel();
      for (const p of this.players.values()) {
        p.wideDelta = Math.max(bounds.minW - bounds.base, Math.min(bounds.maxW - bounds.base, p.wideDelta));
        if (p.laserLevel < startLasers) {
          p.laserLevel = startLasers;
          p.laserChargeMax = this._laserChargeForLevel(p.laserLevel);
          if (p.laserCharge >= p.laserChargeMax) p.laserCharge = p.laserChargeMax - 1;
        }
      }
      this._ensureShortestOnTop();
      this._emitHud(true);
    }

    resetAllProgress() {
      this.upgrades.resetAll();
      this.score = 0;
      this.googolReached = false;
      this.googolBannerTimer = 0;
      this._saveScore();
      this.restartRun();
    }

    _laserChargeForLevel(lv) {
      if (lv <= MAX_LASER_LEVEL) return BASE_LASER_CHARGE;
      return Math.max(1, BASE_LASER_CHARGE - (lv - MAX_LASER_LEVEL));
    }

    // --- Unlimited Players ---
    addPlayer(id, opts = {}) {
      if (this.players.has(id)) return this.players.get(id);
      const num = this.nextPlayerNum++;
      const color = opts.color || Proto.PALETTE[(num - 1) % Proto.PALETTE.length].hex;
      const idx = this.players.size;
      const startLaserLv = this.upgrades.getStartLaserLevel();
      const laneIdx = this._pickJoinLane();
      const player = {
        id,
        num,
        name: opts.name || `P${num}`,
        color,
        isLocal: Boolean(opts.isLocal),
        isGamepad: Boolean(opts.isGamepad),
        ready: opts.ready !== undefined ? Boolean(opts.ready) : Boolean(opts.isLocal),
        x: W / 2,
        targetX: W / 2,
        vx: 0,
        laneIdx,
        y: this._laneY(laneIdx),
        width: this.upgrades.getWideBounds().base,
        wideDelta: 0,
        widePickups: 0,
        laserLevel: startLaserLv,
        laserCharge: 0,
        laserChargeMax: this._laserChargeForLevel(startLaserLv),
        laserBurstQueue: [],
        flashTimer: 0,
        frozenTimer: 0,
        actionHeld: false,
        inUpgrades: false,
      };
      this.players.set(id, player);
      this._ensureShortestOnTop();
      this.sfx.playerJoin();
      this.callbacks.onPlayersChanged?.(this.getPlayerList());
      return player;
    }

    setPlayerReady(id, ready = true) {
      const p = this.players.get(id);
      if (!p) return;
      const hadReady = this.hasReadyPlayer();
      p.ready = Boolean(ready);
      if (!hadReady && p.ready) {
        this.autoLaunchTimer = 2.0;
      }
      this.callbacks.onPlayersChanged?.(this.getPlayerList());
      this._emitHud(true);
    }

    hasReadyPlayer() {
      for (const p of this.players.values()) {
        if (p.ready) return true;
      }
      return false;
    }

    removePlayer(id) {
      if (!this.players.has(id)) return;
      this.players.delete(id);
      if (this.players.size === 1) {
        const sole = this.players.values().next().value;
        sole.laneIdx = 0;
        sole.y = this._laneY(0);
      } else if (this.players.size > 1) {
        // Keep existing players' lanes intact; only compact if a lane above max active slot was vacated
        const maxActiveLane = Math.min(3, this.players.size - 1);
        for (const p of this.players.values()) {
          if (p.laneIdx > maxActiveLane) {
            p.laneIdx = maxActiveLane;
            p.y = this._laneY(p.laneIdx);
          }
        }
        this._ensureShortestOnTop();
      }
      this.callbacks.onPlayersChanged?.(this.getPlayerList());
    }

    _laneY(lane) {
      const lanes = [H - 34, H - 42, H - 50, H - 58];
      return lanes[Math.max(0, Math.min(lanes.length - 1, lane))];
    }

    _pickJoinLane() {
      const count = this.players.size;
      if (count === 0) return 0;
      if (count < 4) {
        const used = new Set();
        for (const p of this.players.values()) used.add(p.laneIdx);
        for (let lane = 0; lane < 4; lane++) {
          if (!used.has(lane)) return lane;
        }
      }
      // For 5+ players, keep lane 3 exclusively for the top-most (shortest) paddle
      return count % 3;
    }

    // Keep the shortest paddle on top (smallest y). Only swap the shortest paddle with the top paddle
    // when needed, leaving all other paddles completely unaffected; movement is instant with zero ball impact.
    _ensureShortestOnTop() {
      if (this.players.size <= 1) return;

      const list = Array.from(this.players.values());
      let topY = Infinity;
      for (const p of list) {
        if (p.y < topY) topY = p.y;
      }

      let minW = Infinity;
      for (const p of list) {
        const tw = this._getPlayerTargetWidth(p);
        if (tw < minW) minW = tw;
      }

      const topPlayers = list.filter((p) => p.y === topY);
      const topIsAlreadyUniqueShortest =
        topPlayers.length === 1 && this._getPlayerTargetWidth(topPlayers[0]) <= minW + 0.01;
      if (topIsAlreadyUniqueShortest) return;

      // Pick a shortest paddle (prefer one already on top if tied)
      let shortest =
        topPlayers.find((p) => this._getPlayerTargetWidth(p) <= minW + 0.01) ||
        list.find((p) => this._getPlayerTargetWidth(p) <= minW + 0.01);

      if (!shortest) return;

      // If multiple paddles somehow share topY, move non-shortest extras down one lane first
      if (topPlayers.length > 1) {
        const fallbackLane = Math.max(0, topPlayers[0].laneIdx - 1);
        for (const tp of topPlayers) {
          if (tp !== shortest) {
            tp.laneIdx = fallbackLane;
            tp.y = this._laneY(fallbackLane);
          }
        }
      }

      if (shortest.y !== topY) {
        const occupant = list.find((p) => p.y === topY && p !== shortest);
        if (occupant) {
          const tmpLane = occupant.laneIdx;
          const tmpY = occupant.y;
          occupant.laneIdx = shortest.laneIdx;
          occupant.y = shortest.y;
          shortest.laneIdx = tmpLane;
          shortest.y = tmpY;
        }
      }
    }

    setPlayerColor(id, hex) {
      const p = this.players.get(id);
      if (!p) return;
      if (typeof hex === 'string' && /^#[0-9a-fA-F]{6}$/.test(hex)) {
        p.color = hex;
        p.flashTimer = 0.25;
        this.callbacks.onPlayersChanged?.(this.getPlayerList());
      }
    }

    setPlayerInput(id, normX, flags = 0) {
      const p = this.players.get(id);
      if (!p) return;
      const half = p.width / 2;
      const clamped = Math.max(0, Math.min(1, normX));
      p.targetX = half + clamped * (W - p.width);

      const actionNow = Boolean(flags & Proto.FLAGS.ACTION);
      if (actionNow && !p.actionHeld) {
        this.triggerPlayerAction(id);
      }
      p.actionHeld = actionNow;
    }

    triggerPlayerAction(id) {
      const p = this.players.get(id);
      if (!p || !p.ready) return;
      for (const b of this.balls) {
        if (b.stuck) {
          this._launchBall(b, p);
        }
      }
    }

    setPlayerInUpgrades(id, isOpen) {
      const p = this.players.get(id);
      if (!p) return;
      p.inUpgrades = Boolean(isOpen);
      this.callbacks.onPlayersChanged?.(this.getPlayerList());
    }

    getPlayerList() {
      return Array.from(this.players.values()).map((p) => ({
        id: p.id,
        num: p.num,
        name: p.name,
        color: p.color,
        isLocal: p.isLocal,
        isGamepad: p.isGamepad,
        ready: p.ready,
        inUpgrades: p.inUpgrades,
        laserLevel: p.laserLevel,
        laserCharge: p.laserCharge,
        laserChargeMax: p.laserChargeMax,
      }));
    }

    _getPlayerTargetWidth(p) {
      const bounds = this.upgrades.getWideBounds();
      return Math.max(bounds.minW, Math.min(bounds.maxW, bounds.base + p.wideDelta));
    }

    // --- Run & Board Cycle (NO lives, NO stages, NO pausing — fixed 500-pattern cycle!) ---
    restartRun() {
      this._revertPlayersToDefaultUpgrades();
      this.loadBoard(1);
    }

    _revertPlayersToDefaultUpgrades() {
      const bounds = this.upgrades.getWideBounds();
      const baseW = bounds.base;
      const startLaserLv = this.upgrades.getStartLaserLevel();
      this.wallSegments = [];
      this.powerups = [];
      this.pendingWideRespawns = [];
      this.lasers = [];
      this.shadowBalls = [];
      this.combo = 0;
      this.comboTimer = 0;
      for (const p of this.players.values()) {
        p.wideDelta = 0;
        p.widePickups = 0;
        p.width = baseW;
        p.laserLevel = startLaserLv;
        p.laserCharge = 0;
        p.laserChargeMax = this._laserChargeForLevel(startLaserLv);
        p.laserBurstQueue = [];
        p.frozenTimer = 0;
      }
      this._ensureShortestOnTop();
    }

    loadBoard(num) {
      this.boardNum = Math.max(1, num);
      this.brickYOffset = 0;
      this.levelMeta = Levels.buildBoard(this.boardNum, this.upgrades.getGridPowerupCounts());
      this.bricks = this.levelMeta.bricks;
      this.powerups = [];
      this.lasers = [];
      this.particles = [];
      this.balls = [];
      this.shadowBalls = [];
      this.wallSegments = [];
      this.iceTrails = [];
      this.frostClouds = [];
      this.pendingWideRespawns = [];
      for (const p of this.players.values()) {
        p.laserBurstQueue = [];
      }
      this.descendTimer = this.levelMeta.descendInterval || 0;
      this.state = 'playing';

      this._spawnStartLoadout();
      this._emitHud(true);
    }

    spawnPowerupFromSky(typeId) {
      const def = Levels.POWERUPS[typeId];
      if (!def) return;
      this.powerups.push({
        type: def.id,
        label: def.label,
        color: def.color,
        bg: def.bg,
        x: 120 + Math.random() * (W - 240),
        y: 80,
        vy: 125,
        w: 24,
        h: 24,
      });
    }

    _spawnStartLoadout() {
      const anchor = this.players.values().next().value;
      const ax = anchor ? anchor.x : W / 2;
      const ay = (anchor ? anchor.y : H - 34) - PADDLE_H / 2 - BALL_R - 2;
      const startLv = this.upgrades.getLevel('startBall');

      // Primary stuck serve ball
      this.balls.push({
        kind: 'normal',
        x: ax,
        y: ay,
        vx: 0,
        vy: 0,
        speed: this.levelMeta.baseSpeed,
        r: BALL_R,
        stuck: true,
        stuckOwnerId: anchor ? anchor.id : null,
        trail: [],
        edgeTrail: [],
        spin: 0,
        rotAngle: 0,
        newAuraTimer: NEW_BALL_AURA_DUR,
        returnsLeft: 0,
        returning: false,
        returnTimer: 0,
        returnFromX: 0,
        returnTargetX: 0,
        loopBounces: 0,
        loopPair: null,
        lastSurface: null,
        nonProductiveBounces: 0,
      });

      // Additional starting balls unlocked by `Start Balls` upgrade (attached until launched!)
      const extras = [];
      if (startLv === 1) extras.push('normal');
      else if (startLv === 2) extras.push('lava');
      else if (startLv === 3) extras.push('normal', 'lava');
      else if (startLv >= 4) {
        extras.push('lava', 'boomerang');
        for (let k = 4; k < startLv; k++) extras.push('normal');
      }

      extras.forEach((kind, idx) => {
        const b = this._makeSpecialBall(kind, ax + (idx % 2 === 0 ? -16 : 16), ay, 0, -this.levelMeta.baseSpeed);
        b.stuck = true;
        b.stuckOwnerId = anchor ? anchor.id : null;
        b.vx = 0;
        b.vy = 0;
        this.balls.push(b);
      });

      this.autoLaunchTimer = 2.2;
    }

    _launchBall(ball, player = null) {
      ball.stuck = false;
      ball.stuckOwnerId = null;
      const angle = Math.random() * 0.7 - 0.35;
      const spd = ball.speed || this.levelMeta.baseSpeed;
      ball.vx = Math.sin(angle) * spd;
      ball.vy = -Math.cos(angle) * spd;
      if (ball.kind === 'boomerang') {
        ball.spin = (angle >= 0 ? 1 : -1) * 1.38;
      }
      this.sfx.paddleBounce(0.2);
      if (player) {
        this.callbacks.onHaptic?.(player.id, Proto.HAPTIC.BOUNCE);
      }
    }

    _makeSpecialBall(kind, x, y, vx, vy) {
      const speed = Math.hypot(vx, vy) || this.levelMeta.baseSpeed;
      const isBoom = kind === 'boomerang';
      const spinSign = vx >= 0 ? 1 : -1;
      return {
        kind,
        x,
        y,
        vx,
        vy,
        speed,
        r: isBoom ? BALL_R + 2 : BALL_R,
        stuck: false,
        stuckOwnerId: null,
        trail: [],
        edgeTrail: [],
        spin: isBoom ? spinSign * 1.38 : 0,
        rotAngle: 0,
        newAuraTimer: NEW_BALL_AURA_DUR,
        returnsLeft: isBoom ? 2 : 0,
        returning: false,
        returnTimer: 0,
        returnFromX: 0,
        returnTargetX: 0,
        iceReflects: 0,
        iceTrailAccum: 0,
        loopBounces: 0,
        loopPair: null,
        lastSurface: null,
        nonProductiveBounces: 0,
      };
    }

    _resetBounceLoop(b) {
      b.loopBounces = 0;
      b.loopPair = null;
      b.lastSurface = null;
      b.nonProductiveBounces = 0;
    }

    // Detects balls stuck bouncing against the same 2 walls/unbreakable surfaces (>10 times in a row)
    // and applies a clean random angular kick away from the surface so gameplay never softlocks.
    _recordWallBounceLoop(b, surfaceId, nx, ny) {
      b.nonProductiveBounces = (b.nonProductiveBounces || 0) + 1;

      if (!b.loopPair) {
        b.loopPair = [surfaceId];
        b.loopBounces = 1;
      } else if (b.loopPair.includes(surfaceId)) {
        b.loopBounces = (b.loopBounces || 0) + 1;
      } else if (b.loopPair.length < 2) {
        b.loopPair.push(surfaceId);
        b.loopBounces = (b.loopBounces || 0) + 1;
      } else {
        b.loopPair = [b.lastSurface || b.loopPair[1], surfaceId];
        b.loopBounces = 2;
      }
      b.lastSurface = surfaceId;

      if (b.loopBounces > 10 || b.nonProductiveBounces > 18) {
        const sign = Math.random() < 0.5 ? -1 : 1;
        const kickRad = sign * ((14 + Math.random() * 14) * Math.PI) / 180;
        const cos = Math.cos(kickRad);
        const sin = Math.sin(kickRad);
        const oldVx = b.vx;
        const oldVy = b.vy;
        b.vx = oldVx * cos - oldVy * sin;
        b.vy = oldVx * sin + oldVy * cos;

        // Ensure kick always points cleanly away from the surface we just bounced off
        if (nx !== 0 && Math.sign(b.vx) !== Math.sign(nx)) b.vx = Math.abs(b.vx) * Math.sign(nx);
        if (ny !== 0 && Math.sign(b.vy) !== Math.sign(ny)) b.vy = Math.abs(b.vy) * Math.sign(ny);

        this._renormalizeSpeed(b);
        this._enforceVerticalFloor(b);
        this._resetBounceLoop(b);
      }
    }

    _getIceSpeedForReflects(reflects) {
      return this.levelMeta.baseSpeed * Math.max(0.28, ICE_SPEED_MULT * Math.pow(0.84, reflects || 0));
    }

    _getIceRadiusForReflects(reflects) {
      return BALL_R + (reflects || 0) * 2.2;
    }

    _getIceFrostScale(reflects) {
      return 1 + (reflects || 0) * 0.32;
    }

    _shatterIceBallToNormal(b) {
      this.sfx.iceShatter();
      this._spawnSparks(b.x, b.y, '#c8fbff', 18);
      this._spawnSparks(b.x, b.y, '#ffffff', 10);
      b.kind = 'normal';
      b.r = BALL_R;
      b.speed = this.levelMeta.baseSpeed;
      b.iceReflects = 0;
      b.iceTrailAccum = 0;
      b.trail = [];
      this._renormalizeSpeed(b);
      this._enforceVerticalFloor(b);
    }

    _calcTileDamage(br, rawDmg) {
      if (br.frozenTimer > 0) {
        return Math.max(1, Math.round(rawDmg * this.upgrades.getIceDamageMult()));
      }
      return rawDmg;
    }

    _freezeBrick(br) {
      if (!br || br.indestructible) return;
      const dur = this.upgrades.getIceFreezeDuration();
      br.frozenTimer = Math.max(br.frozenTimer || 0, dur);
      br.frozenMax = Math.max(br.frozenMax || dur, dur);
    }

    _triggerFrostCloud(cx, cy, scale = 1) {
      const radius = this.upgrades.getIceFrostRadius() * Math.max(1, scale);
      this.frostClouds.push({
        x: cx,
        y: cy,
        radius,
        life: 0.48,
        maxLife: 0.48,
      });

      for (const br of this.bricks) {
        if (br.indestructible) continue;
        const closestX = Math.max(br.x, Math.min(cx, br.x + br.w));
        const closestY = Math.max(br.y, Math.min(cy, br.y + br.h));
        const dx = cx - closestX;
        const dy = cy - closestY;
        if (dx * dx + dy * dy <= radius * radius) {
          this._freezeBrick(br);
        }
      }

      this.sfx.iceFrost();
      this._spawnSparks(cx, cy, '#9ef7ff', 10);
    }

    _spawnShadowBalls(x, y, count, depth = 0, upwardBias = false) {
      if (count <= 0) return;
      const dur = this.upgrades.getShadowDuration();
      const spd = this.levelMeta.baseSpeed * 1.05;
      for (let i = 0; i < count; i++) {
        if (this.shadowBalls.length >= MAX_SHADOW_BALLS) break;
        let ang;
        if (upwardBias) {
          ang = -Math.PI / 2 + (Math.random() - 0.5) * 1.2;
        } else {
          ang = Math.random() * Math.PI * 2;
          // Nudge gently away from straight down so shadows score bricks cleanly
          if (Math.sin(ang) > 0.65) ang = -ang;
        }
        this.shadowBalls.push({
          x,
          y,
          vx: Math.cos(ang) * spd,
          vy: Math.sin(ang) * spd,
          r: BALL_R - 1,
          life: dur,
          maxLife: dur,
          depth,
          trail: [],
        });
      }
    }

    // --- Update Loop (hectic cooperative play — no pausing!) ---
    update(dt) {
      this.tick += 1;
      if (this.googolBannerTimer > 0) this.googolBannerTimer = Math.max(0, this.googolBannerTimer - dt);
      if (this.shakeTimer > 0) this.shakeTimer = Math.max(0, this.shakeTimer - dt);
      if (this.comboTimer > 0) {
        this.comboTimer = Math.max(0, this.comboTimer - dt);
        if (this.comboTimer === 0) this.combo = 0;
      }

      for (const seg of this.wallSegments) {
        if (seg.hitFlash > 0) seg.hitFlash = Math.max(0, seg.hitFlash - dt);
      }

      // Update paddles
      for (const p of this.players.values()) {
        const targetWidth = this._getPlayerTargetWidth(p);
        p.width += (targetWidth - p.width) * Math.min(1, dt * 18);
        if (Math.abs(targetWidth - p.width) < 0.4) p.width = targetWidth;

        const half = p.width / 2;
        const isRemoteOther =
          this.isRemoteClient && this.localRemotePlayerNum !== null && p.num !== this.localRemotePlayerNum;

        if (p.frozenTimer > 0) {
          p.frozenTimer = Math.max(0, p.frozenTimer - dt);
          // Frozen paddle is locked in place until it thaws!
          p.x = Math.max(half, Math.min(W - half, p.x));
          p.vx = 0;
        } else if (isRemoteOther) {
          // Extrapolate other remote players smoothly using damped velocity between snapshots
          p.x = Math.max(half, Math.min(W - half, p.x + (p.vx || 0) * dt));
          p.vx *= Math.pow(0.86, dt * 60);
          if (Math.abs(p.vx) < 4) p.vx = 0;
          p.targetX = p.x;
        } else {
          p.targetX = Math.max(half, Math.min(W - half, p.targetX));
          const prevX = p.x;
          p.x += (p.targetX - p.x) * Math.min(1, dt * 50);
          if (Math.abs(p.targetX - p.x) < 0.6) p.x = p.targetX;

          const instVx = (p.x - prevX) / dt;
          p.vx = p.vx * 0.62 + instVx * 0.38;
          if (Math.abs(p.vx) < 4) p.vx = 0;
        }

        if (p.flashTimer > 0) p.flashTimer = Math.max(0, p.flashTimer - dt);

        if (p.laserBurstQueue.length > 0 && this.state === 'playing') {
          for (let q = p.laserBurstQueue.length - 1; q >= 0; q--) {
            p.laserBurstQueue[q].delay -= dt;
            if (p.laserBurstQueue[q].delay <= 0) {
              const wave = p.laserBurstQueue.splice(q, 1)[0];
              this._emitLaserWave(p, wave.angles, wave.speed);
            }
          }
        }
      }

      this._updateParticlesAndPopups(dt);

      // Update purely visual melting icy trails (12s lifetime) & frost cloud bursts
      for (let i = this.iceTrails.length - 1; i >= 0; i--) {
        const it = this.iceTrails[i];
        it.age += dt;
        if (it.age >= it.maxAge) this.iceTrails.splice(i, 1);
      }
      for (let i = this.frostClouds.length - 1; i >= 0; i--) {
        const fc = this.frostClouds[i];
        fc.life -= dt;
        if (fc.life <= 0) this.frostClouds.splice(i, 1);
      }

      if (this.state === 'board_clear') {
        if (!this.isRemoteClient) {
          this.stateTimer -= dt;
          if (this.stateTimer <= 0) {
            this.loadBoard(this.boardNum + 1);
          }
        }
        return;
      }

      // Moving brick rows & frozen tile thaw countdown
      for (const br of this.bricks) {
        if (br.hitFlash > 0) br.hitFlash = Math.max(0, br.hitFlash - dt);
        if (br.frozenTimer > 0) br.frozenTimer = Math.max(0, br.frozenTimer - dt);
        if (br.moveSpeed !== 0) {
          br.x += br.moveSpeed * dt;
          if (br.moveSpeed > 0 && br.x > W + 8) br.x = -br.w - 8;
          if (br.moveSpeed < 0 && br.x + br.w < -8) br.x = W + 8;
        }
      }

      // Descending ceiling on wilder boards (host-authoritative; synced via brickYOffset)
      if (!this.isRemoteClient && this.levelMeta.descendInterval > 0 && this.hasReadyPlayer()) {
        this.descendTimer -= dt;
        if (this.descendTimer <= 0) {
          this.descendTimer = this.levelMeta.descendInterval;
          let maxBrickY = 0;
          for (const br of this.bricks) {
            if (!br.indestructible && br.y + br.h > maxBrickY) maxBrickY = br.y + br.h;
          }
          if (maxBrickY < H - 155) {
            this.brickYOffset += 14;
            for (const br of this.bricks) br.y += 14;
            this.sfx.ceilingDrop();
          }
        }
      }

      // Stuck serve balls follow owner until at least one player is ready
      let hasStuck = false;
      let stuckIdx = 0;
      for (const b of this.balls) {
        if (b.stuck) {
          hasStuck = true;
          const owner =
            (b.stuckOwnerId && this.players.get(b.stuckOwnerId)) ||
            this.players.values().next().value;
          const offset = stuckIdx === 0 ? 0 : (stuckIdx % 2 === 1 ? -16 : 16) * Math.ceil(stuckIdx / 2);
          if (owner) {
            b.x = Math.max(b.r, Math.min(W - b.r, owner.x + offset));
            b.y = owner.y - PADDLE_H / 2 - b.r - 2;
          } else {
            b.x = W / 2 + offset;
            b.y = H - 34 - PADDLE_H / 2 - b.r - 2;
          }
          stuckIdx++;
        }
      }
      if (hasStuck && this.hasReadyPlayer()) {
        this.autoLaunchTimer -= dt;
        if (this.autoLaunchTimer <= 0) {
          for (const b of this.balls) {
            if (b.stuck) this._launchBall(b);
          }
        }
      }

      this._updateShadowBalls(dt);
      this._updateBalls(dt);
      this._updateLasers(dt);
      this._updatePowerups(dt);

      const remainingDestructible = this.bricks.some((b) => !b.indestructible);
      if (!remainingDestructible && this.state === 'playing' && !this.isRemoteClient) {
        this.state = 'board_clear';
        this.stateTimer = 0.95;
        this.addPoints(500 * this.boardNum, false);
        this._saveScore();
        this.sfx.levelClear();
        for (const p of this.players.values()) {
          this.callbacks.onHaptic?.(p.id, Proto.HAPTIC.LEVEL_CLEAR);
        }
        this._emitHud(true);
      }

      if (this.isRemoteClient && !this.inRollback) {
        this._recordNetHistory();
      } else if (!this.isRemoteClient && (this.tick % 2 === 0)) {
        this.callbacks.onSnapshotReady?.(this.tick);
      }

      this.hudBroadcastAccum += dt;
      if (this.hudBroadcastAccum >= 0.25) {
        this.hudBroadcastAccum = 0;
        this._emitHud(false);
      }

      this.saveAccum += dt;
      if (this.saveAccum >= 2.0) {
        this.saveAccum = 0;
        this._saveScore();
      }
    }

    _updateShadowBalls(dt) {
      for (let i = this.shadowBalls.length - 1; i >= 0; i--) {
        const sb = this.shadowBalls[i];
        sb.life -= dt;

        // Immediately fade out and vanish if descending low on screen (never distracts from real balls!)
        if (sb.vy > 0 && sb.y > H - 140) {
          sb.life = Math.min(sb.life, 0.12);
        }
        if (sb.life <= 0 || sb.y > H + 10 || (sb.vy > 0 && sb.y > H - 96)) {
          this.shadowBalls.splice(i, 1);
          continue;
        }

        sb.x += sb.vx * dt;
        sb.y += sb.vy * dt;

        if (sb.x - sb.r < 0) {
          sb.x = sb.r;
          sb.vx = Math.abs(sb.vx);
        } else if (sb.x + sb.r > W) {
          sb.x = W - sb.r;
          sb.vx = -Math.abs(sb.vx);
        }
        if (sb.y - sb.r < 0) {
          sb.y = sb.r;
          sb.vy = Math.abs(sb.vy);
        }

        // Shadow balls score points on brick hits & breaks (never reflected by paddles!)
        for (let j = this.bricks.length - 1; j >= 0; j--) {
          const br = this.bricks[j];
          const closestX = Math.max(br.x, Math.min(sb.x, br.x + br.w));
          const closestY = Math.max(br.y, Math.min(sb.y, br.y + br.h));
          const dx = sb.x - closestX;
          const dy = sb.y - closestY;
          if (dx * dx + dy * dy <= sb.r * sb.r) {
            const overlapLeft = sb.x + sb.r - br.x;
            const overlapRight = br.x + br.w - (sb.x - sb.r);
            const overlapTop = sb.y + sb.r - br.y;
            const overlapBottom = br.y + br.h - (sb.y - sb.r);
            if (Math.min(overlapLeft, overlapRight) < Math.min(overlapTop, overlapBottom)) {
              sb.vx = overlapLeft < overlapRight ? -Math.abs(sb.vx) : Math.abs(sb.vx);
            } else {
              sb.vy = overlapTop < overlapBottom ? -Math.abs(sb.vy) : Math.abs(sb.vy);
            }

            this.combo += 1;
            this.comboTimer = 2.4;
            this.addPoints(Math.max(25, br.points || 50), true);

            if (!br.indestructible) {
              const wasFrozen = br.frozenTimer > 0;
              const dmg = this._calcTileDamage(br, 1);
              br.hp -= dmg;
              if (wasFrozen) this._spawnSparks(sb.x, sb.y, '#9ef7ff', 5);
              if (br.hp <= 0) {
                this._destroyBrick(j, false, true);
              } else {
                br.hitFlash = 0.1;
              }
            }

            if (sb.depth < 1 && Math.random() < this.upgrades.getShadowEchoChance()) {
              this._spawnShadowBalls(sb.x, sb.y, 1, sb.depth + 1, false);
            }
            break;
          }
        }

        sb.trail.push({ x: sb.x, y: sb.y });
        if (sb.trail.length > 6) sb.trail.shift();
      }
    }

    _updateBalls(dt) {
      for (let i = this.balls.length - 1; i >= 0; i--) {
        const b = this.balls[i];
        if (b.stuck) continue;

        if (b.returning) {
          b.returnTimer -= dt;
          b.rotAngle += b.spin * 11 * dt;
          if (b.returnTimer <= 0) {
            b.returning = false;
            b.spin *= b.returnsLeft === 1 ? 0.60 : 0.52;

            b.x = b.returnTargetX;
            b.y = H - b.r - 2;
            const spd = b.speed;
            const inwardBias = ((W / 2 - b.x) / (W / 2)) * 0.35;
            const launchAngle = Math.max(-0.55, Math.min(0.55, inwardBias - Math.sign(b.spin || 1) * 0.22));
            b.vx = Math.sin(launchAngle) * spd;
            b.vy = -Math.cos(launchAngle) * spd;
            b.trail = [];
            b.edgeTrail = [];

            this.sfx.boomerangReturn(b.returnsLeft);
            this._spawnSparks(b.x, H - 6, '#ffe600', 14);
          }
          continue;
        }

        const dist = Math.hypot(b.vx, b.vy) * dt;
        const steps = Math.max(1, Math.ceil(dist / 4));
        const subDt = dt / steps;
        let removed = false;

        for (let s = 0; s < steps; s++) {
          if (b.spin !== 0) {
            if (b.kind === 'boomerang') {
              const dTheta = b.spin * subDt;
              const cos = Math.cos(dTheta);
              const sin = Math.sin(dTheta);
              const nvx = b.vx * cos - b.vy * sin;
              const nvy = b.vx * sin + b.vy * cos;
              b.vx = nvx;
              b.vy = nvy;
              b.rotAngle += b.spin * 11.5 * subDt;
            } else {
              const sNorm = Math.min(1, Math.abs(b.spin) / MAX_BALL_SPIN);
              const omegaCurve = Math.sign(b.spin) * 0.16 * Math.pow(sNorm, 1.75);
              if (Math.abs(omegaCurve) > 0.0001) {
                const dTheta = omegaCurve * subDt;
                const cos = Math.cos(dTheta);
                const sin = Math.sin(dTheta);
                const nvx = b.vx * cos - b.vy * sin;
                const nvy = b.vx * sin + b.vy * cos;
                b.vx = nvx;
                b.vy = nvy;
              }
              b.rotAngle += b.spin * 1.15 * subDt;

              const spinDecel = 11.5 * Math.abs(omegaCurve) + 0.006 * b.spin * b.spin;
              const deltaSpin = spinDecel * subDt;
              if (Math.abs(b.spin) <= deltaSpin + 0.05) {
                b.spin = 0;
              } else {
                b.spin -= Math.sign(b.spin) * deltaSpin;
              }
            }
          }

          b.x += b.vx * subDt;
          b.y += b.vy * subDt;

          // Record true physical edge-point coordinates at substep resolution for smooth cycloid contrails!
          const curSpinRatio = b.kind === 'boomerang' ? 0.72 : Math.min(1, Math.abs(b.spin) / MAX_BALL_SPIN);
          if (curSpinRatio > 0.01) {
            const rEdge = b.kind === 'boomerang' ? 7.5 : b.r;
            const ex = Math.cos(b.rotAngle) * rEdge;
            const ey = Math.sin(b.rotAngle) * rEdge;
            b.edgeTrail.push({
              ax: b.x + ex,
              ay: b.y + ey,
              bx: b.x - ex,
              by: b.y - ey,
              spinRatio: curSpinRatio,
            });
            if (b.edgeTrail.length > 34) b.edgeTrail.shift();
          } else if (b.edgeTrail.length > 0) {
            b.edgeTrail.length = 0;
          }

          // Left / Right walls
          if (b.x - b.r < 0) {
            b.x = b.r;
            b.vx = Math.abs(b.vx);
            if (b.kind !== 'boomerang') this._applySurfaceSpinCollision(b, 1, 0, 0, 0, 0.28);
            this._enforceVerticalFloor(b);
            this._recordWallBounceLoop(b, 'wall:left', 1, 0);
            if (b.kind === 'ice') this._triggerFrostCloud(b.x, b.y, this._getIceFrostScale(b.iceReflects));
            else this.sfx.wallBounce();
          } else if (b.x + b.r > W) {
            b.x = W - b.r;
            b.vx = -Math.abs(b.vx);
            if (b.kind !== 'boomerang') this._applySurfaceSpinCollision(b, -1, 0, 0, 0, 0.28);
            this._enforceVerticalFloor(b);
            this._recordWallBounceLoop(b, 'wall:right', -1, 0);
            if (b.kind === 'ice') this._triggerFrostCloud(b.x, b.y, this._getIceFrostScale(b.iceReflects));
            else this.sfx.wallBounce();
          }

          // Top wall — open all the way to y = 0 so balls travel through the top UI area!
          if (b.y - b.r < 0) {
            b.y = b.r;
            b.vy = Math.abs(b.vy);
            if (b.kind !== 'boomerang') this._applySurfaceSpinCollision(b, 0, 1, 0, 0, 0.28);
            this._enforceVerticalFloor(b);
            this._recordWallBounceLoop(b, 'wall:top', 0, 1);
            if (b.kind === 'ice') this._triggerFrostCloud(b.x, b.y, this._getIceFrostScale(b.iceReflects));
            else this.sfx.wallBounce();
          }

          // Destructible Bottom Energy Floor Barrier
          if (this.wallSegments.length > 0 && b.vy > 0 && b.y + b.r >= H - WALL_H && b.y - b.r < H) {
            const segIdx = Math.max(0, Math.min(WALL_SEGMENTS - 1, Math.floor(b.x / WALL_SEG_W)));
            const seg = this.wallSegments[segIdx];
            if (seg && seg.hp > 0) {
              b.y = H - WALL_H - b.r;
              b.vy = -Math.abs(b.vy);
              if (b.kind !== 'boomerang') this._applySurfaceSpinCollision(b, 0, -1, 0, 0, 0.28);
              if (b.kind === 'ice') this._triggerFrostCloud(b.x, H - WALL_H, this._getIceFrostScale(b.iceReflects));
              const dmg = b.kind === 'lava' ? 2 : 1;
              seg.hp = Math.max(0, seg.hp - dmg);
              seg.hitFlash = 0.16;
              if (seg.hp === 0) {
                this.sfx.wallBreak();
                this._spawnSparks(seg.x + seg.w / 2, H - WALL_H / 2, '#00e5ff', 10);
              } else {
                this.sfx.wallChip();
                this._spawnSparks(b.x, H - WALL_H, '#dfdfdf', 6);
              }
            }
          }

          // Paddle collisions (check top-most paddle first for falling balls!)
          if (b.vy > 0) {
            const topToBottom = Array.from(this.players.values()).sort((a, b) => a.y - b.y);
            for (const p of topToBottom) {
              const pLeft = p.x - p.width / 2;
              const pRight = p.x + p.width / 2;
              const pTop = p.y - PADDLE_H / 2;
              const pBot = p.y + PADDLE_H / 2;

              if (
                b.x + b.r >= pLeft &&
                b.x - b.r <= pRight &&
                b.y + b.r >= pTop &&
                b.y - b.r <= pBot + 3
              ) {
                const rel = Math.max(-1, Math.min(1, (b.x - p.x) / (p.width / 2)));
                const incomingVx = b.vx;
                const relVx = p.vx - incomingVx;
                const maxAngle = (68 * Math.PI) / 180;
                const bounceAngle = rel * maxAngle;

                if (b.kind === 'ice') {
                  const maxGrowth = this.upgrades.getIceMaxGrowth();
                  if ((b.iceReflects || 0) < maxGrowth) {
                    b.iceReflects = (b.iceReflects || 0) + 1;
                    b.r = this._getIceRadiusForReflects(b.iceReflects);
                  }
                  b.y = pTop - b.r;
                  b.speed = this._getIceSpeedForReflects(b.iceReflects);
                  // Reflecting an ice ball freezes the player's paddle position!
                  p.frozenTimer = Math.max(p.frozenTimer || 0, this.upgrades.getIcePaddleFreezeDuration());
                  p.vx = 0;
                  this.sfx.iceFrost();
                  this._spawnSparks(b.x, pTop, '#9ef7ff', 12);
                } else {
                  b.y = pTop - b.r;
                  b.speed = Math.min(this.levelMeta.baseSpeed * 1.28, b.speed * 1.012);
                }
                const spd = b.speed;
                b.vx = Math.sin(bounceAngle) * spd;
                b.vy = -Math.cos(bounceAngle) * spd;
                this._resetBounceLoop(b);

                if (b.kind === 'boomerang') {
                  const mag = Math.max(0.55, Math.min(1.55, Math.abs(b.spin) + Math.min(0.2, Math.abs(relVx) * 0.00025)));
                  if (Math.abs(relVx) > 120) b.spin = Math.sign(relVx) * mag;
                  else if (Math.abs(rel) > 0.35) b.spin = Math.sign(rel) * mag;
                } else {
                  const savedVx = b.vx;
                  b.vx = incomingVx;
                  this._applySurfaceSpinCollision(b, 0, -1, p.vx, 0, 0.34);
                  const frictionKick = b.vx - incomingVx;
                  b.vx = savedVx + frictionKick * 0.65;
                  this._renormalizeSpeed(b);
                  this._enforceVerticalFloor(b);
                }

                // Normal balls spawn shadow balls on paddle reflection once Shadow Balls unlocked!
                if (b.kind === 'normal' && this.upgrades.isShadowUnlocked()) {
                  this._spawnShadowBalls(b.x, pTop - 6, this.upgrades.getShadowOnReflect(), 0, true);
                }

                const spinRatio = b.kind === 'boomerang' ? 0 : Math.abs(b.spin) / MAX_BALL_SPIN;
                p.flashTimer = 0.16;
                this.sfx.paddleBounce(rel, spinRatio);
                this._spawnSparks(b.x, pTop, spinRatio > 0.45 ? '#ff44ee' : p.color, spinRatio > 0.45 ? 11 : 7);
                this.callbacks.onHaptic?.(p.id, Proto.HAPTIC.BOUNCE);

                if (p.laserLevel > 0) {
                  p.laserCharge += 1;
                  if (p.laserCharge >= p.laserChargeMax) {
                    p.laserCharge = 0;
                    this._triggerLaserVolley(p);
                  } else {
                    this.sfx.laserCharge(p.laserCharge, p.laserChargeMax);
                    this._spawnSparks(p.x, pTop, '#ff33aa', 5);
                  }
                  this._emitHud(false);
                }
                break;
              }
            }
          }

          // Brick collisions
          for (let j = this.bricks.length - 1; j >= 0; j--) {
            const br = this.bricks[j];
            const closestX = Math.max(br.x, Math.min(b.x, br.x + br.w));
            const closestY = Math.max(br.y, Math.min(b.y, br.y + br.h));
            const dx = b.x - closestX;
            const dy = b.y - closestY;
            if (dx * dx + dy * dy <= b.r * b.r) {
              this.combo += 1;
              this.comboTimer = 2.4;

              // Shadow balls on block collision (initially 0, upgradeable!)
              if (this.upgrades.isShadowUnlocked()) {
                const hitSpawns = this.upgrades.getShadowOnHit();
                if (hitSpawns > 0) {
                  this._spawnShadowBalls(closestX, closestY, hitSpawns, 0, false);
                }
              }

              const lavaMelt = b.kind === 'lava' && !br.indestructible && Math.random() < 0.55;
              if (lavaMelt) {
                this._resetBounceLoop(b);
                this._destroyBrick(j, true, false);
                this.sfx.lavaDelete();
                this._spawnSparks(br.x + br.w / 2, br.y + br.h / 2, '#ff5500', 14);
                this._spawnSparks(br.x + br.w / 2, br.y + br.h / 2, '#ffee00', 8);
              } else {
                const overlapLeft = b.x + b.r - br.x;
                const overlapRight = br.x + br.w - (b.x - b.r);
                const overlapTop = b.y + b.r - br.y;
                const overlapBottom = br.y + br.h - (b.y - b.r);
                const minOverlapX = Math.min(overlapLeft, overlapRight);
                const minOverlapY = Math.min(overlapTop, overlapBottom);

                let nx = 0;
                let ny = 0;
                if (minOverlapX < minOverlapY) {
                  if (overlapLeft < overlapRight) {
                    b.x = br.x - b.r - 0.1;
                    b.vx = -Math.abs(b.vx);
                    nx = -1;
                  } else {
                    b.x = br.x + br.w + b.r + 0.1;
                    b.vx = Math.abs(b.vx);
                    nx = 1;
                  }
                } else {
                  if (overlapTop < overlapBottom) {
                    b.y = br.y - b.r - 0.1;
                    b.vy = -Math.abs(b.vy);
                    ny = -1;
                  } else {
                    b.y = br.y + br.h + b.r + 0.1;
                    b.vy = Math.abs(b.vy);
                    ny = 1;
                  }
                }
                if (b.kind !== 'boomerang') {
                  this._applySurfaceSpinCollision(b, nx, ny, br.moveSpeed || 0, 0, 0.28);
                }
                this._enforceVerticalFloor(b);

                // Every bonk earns economic points!
                this.addPoints(20, false);

                if (br.indestructible) {
                  br.hitFlash = 0.14;
                  this.sfx.brickSteel();
                  this._spawnSparks(closestX, closestY, '#ffffff', 5);
                  this._recordWallBounceLoop(b, `indes:${br.col},${br.row}`, nx, ny);
                  if (b.kind === 'ice') {
                    this._triggerFrostCloud(closestX, closestY, this._getIceFrostScale(b.iceReflects));
                    if ((b.iceReflects || 0) >= this.upgrades.getIceMaxGrowth()) {
                      this._shatterIceBallToNormal(b);
                    }
                  }
                } else {
                  this._resetBounceLoop(b);
                  const wasFrozen = br.frozenTimer > 0;
                  const rawDmg = this.upgrades.getBallDamage(b.kind);
                  const dmg = this._calcTileDamage(br, rawDmg);
                  br.hp -= dmg;
                  if (wasFrozen) {
                    this.sfx.iceShatter();
                    this._spawnSparks(closestX, closestY, '#a8f8ff', 10);
                  }
                  if (br.hp <= 0) {
                    if (dmg >= 5 || wasFrozen) {
                      this._spawnPopup(br.x + br.w / 2, br.y, `-${dmg}`, wasFrozen ? '#9ef7ff' : '#ffe600');
                    }
                    this._destroyBrick(j, false, false);
                  } else {
                    br.hitFlash = 0.18;
                    if (!wasFrozen) this.sfx.brickSteel();
                    this._spawnSparks(
                      closestX,
                      closestY,
                      wasFrozen ? '#9ef7ff' : dmg >= 5 ? '#ffe600' : dmg >= 2 ? '#ff6600' : '#dfdfdf',
                      6 + Math.min(10, dmg)
                    );
                    if (dmg >= 2) {
                      this._spawnPopup(
                        br.x + br.w / 2,
                        br.y,
                        `-${dmg}`,
                        wasFrozen ? '#9ef7ff' : dmg >= 5 ? '#ffe600' : '#ff7700'
                      );
                    }
                    if (b.kind === 'ice') this._freezeBrick(br);
                  }
                  if (b.kind === 'ice') {
                    this._triggerFrostCloud(closestX, closestY, this._getIceFrostScale(b.iceReflects));
                    if ((b.iceReflects || 0) >= this.upgrades.getIceMaxGrowth()) {
                      this._shatterIceBallToNormal(b);
                    }
                  }
                }
              }
              break;
            }
          }

          // Bottom exit check
          if (b.y - b.r > H + 4) {
            if (b.kind === 'boomerang' && b.returnsLeft > 0) {
              b.returnsLeft -= 1;
              b.returning = true;
              b.returnTimer = BOOM_RETURN_DUR;
              b.returnFromX = Math.max(24, Math.min(W - 24, b.x));

              const curveDir = b.spin >= 0 ? -1 : 1;
              const shift = (130 + Math.random() * 140) * curveDir;
              let target = b.returnFromX + shift;
              if (target < 64 || target > W - 64) target = b.returnFromX - shift;
              b.returnTargetX = Math.max(64, Math.min(W - 64, target));
              this.sfx.boomerangLaunch();
              break;
            } else {
              const exitX = b.x;
              this.balls.splice(i, 1);
              removed = true;
              this._onBallMissedBottom(exitX);
              break;
            }
          }
        }

        if (!removed && !b.returning) {
          if (b.newAuraTimer > 0) {
            b.newAuraTimer = Math.max(0, b.newAuraTimer - dt);
          }

          const spinRatio = b.kind === 'boomerang' ? 0 : Math.abs(b.spin) / MAX_BALL_SPIN;
          // Record larger center ball trail
          b.trail.push({ x: b.x, y: b.y, spinRatio });
          const maxTrail = b.kind === 'normal' ? (spinRatio > 0.2 ? 12 : 8) : 14;
          if (b.trail.length > maxTrail) b.trail.shift();

          // Purely visual 12-second melting icy trail for ice balls (widens as ice ball grows!)
          if (b.kind === 'ice') {
            const spacing = Math.max(5.5, b.r * 0.65);
            b.iceTrailAccum = (b.iceTrailAccum || 0) + Math.hypot(b.vx * dt, b.vy * dt);
            if (b.iceTrailAccum >= spacing) {
              b.iceTrailAccum = 0;
              this.iceTrails.push({
                x: b.x + (Math.random() - 0.5) * (b.r * 0.4),
                y: b.y + (Math.random() - 0.5) * (b.r * 0.4),
                r: b.r * (0.62 + Math.random() * 0.32),
                age: 0,
                maxAge: ICE_TRAIL_DUR,
                seed: Math.random(),
              });
              if (this.iceTrails.length > MAX_ICE_TRAILS) {
                this.iceTrails.shift();
              }
            }
          }

          // Balanced lava embers
          if (b.kind === 'lava' && Math.random() < 0.35) {
            const spd = Math.hypot(b.vx, b.vy) || 1;
            const perpX = -b.vy / spd;
            const perpY = b.vx / spd;
            for (const side of [-1, 1]) {
              this.particles.push({
                x: b.x + perpX * side * (b.r * 0.75),
                y: b.y + perpY * side * (b.r * 0.75),
                vx: (Math.random() - 0.5) * 30,
                vy: -15 - Math.random() * 35,
                life: 0.2 + Math.random() * 0.16,
                maxLife: 0.36,
                size: 2,
                color: Math.random() < 0.5 ? '#ff5500' : '#ffee00',
              });
            }
          }
        }
      }
    }

    _onBallMissedBottom(exitX) {
      if (this.state !== 'playing') return;

      // Shrink closest player's width down toward the active Wide Tree's minimum floor
      const bounds = this.upgrades.getWideBounds();
      let closestPlayer = null;
      let bestDist = Infinity;
      for (const p of this.players.values()) {
        const d = Math.abs(p.x - exitX);
        if (d < bestDist) {
          bestDist = d;
          closestPlayer = p;
        }
      }

      if (closestPlayer) {
        const lossPx = 28 * this.upgrades.getWideLossAmount();
        closestPlayer.wideDelta = Math.max(bounds.minW - bounds.base, closestPlayer.wideDelta - lossPx);
        closestPlayer.widePickups = Math.max(0, closestPlayer.widePickups - 1);
        closestPlayer.flashTimer = 0.2;
        this._spawnSparks(closestPlayer.x, closestPlayer.y, '#ff6644', 8);
        this._ensureShortestOnTop();
      }

      // NO lives! If all real balls fall off the bottom, revert to purchased default upgrades & re-serve!
      if (this.balls.length === 0) {
        this.sfx.ballLost();
        this.shakeTimer = 0.22;
        this.shakeMag = 5;
        this._revertPlayersToDefaultUpgrades();
        this._spawnStartLoadout();
        this._emitHud(true);
      }
    }

    _applySurfaceSpinCollision(b, nx, ny, surfVx, surfVy, friction) {
      const tx = -ny;
      const ty = nx;
      const vTang = (b.vx - surfVx) * tx + (b.vy - surfVy) * ty;
      const vSlip = vTang - b.spin * b.r;
      const jNoSlip = -vSlip / 3.5;
      const rawJ = -friction * vSlip;
      const jt = Math.abs(rawJ) <= Math.abs(jNoSlip) ? rawJ : jNoSlip;

      b.vx += jt * tx;
      b.vy += jt * ty;
      b.spin = Math.max(-MAX_BALL_SPIN, Math.min(MAX_BALL_SPIN, b.spin - jt / (0.4 * b.r)));
      if (Math.abs(b.spin) < 0.08) b.spin = 0;

      this._renormalizeSpeed(b);
    }

    _renormalizeSpeed(b) {
      const cur = Math.hypot(b.vx, b.vy);
      if (cur > 0.001) {
        const target = b.speed || this.levelMeta.baseSpeed;
        b.vx = (b.vx / cur) * target;
        b.vy = (b.vy / cur) * target;
      }
    }

    _enforceVerticalFloor(b) {
      if (b.kind === 'boomerang') return;
      const spd = Math.hypot(b.vx, b.vy) || b.speed;
      const minVy = spd * 0.22;
      if (Math.abs(b.vy) < minVy) {
        const signY = b.vy >= 0 ? 1 : -1;
        const signX = b.vx >= 0 ? 1 : -1;
        b.vy = signY * minVy;
        b.vx = signX * Math.sqrt(Math.max(1, spd * spd - b.vy * b.vy));
      }
    }

    _destroyBrick(index, byLava, byShadow = false) {
      const br = this.bricks[index];
      this.bricks.splice(index, 1);

      this.addPoints(br.points || 100, byShadow);

      if (!byLava) {
        this.sfx.brickBreak(br.row);
        this._spawnSparks(br.x + br.w / 2, br.y + br.h / 2, br.color, 9);
      }

      // Real ball breaking a block spawns shadow balls (initially 1 once unlocked!)
      if (!byShadow && this.upgrades.isShadowUnlocked()) {
        const count = this.upgrades.getShadowOnBreak();
        if (count > 0) {
          this._spawnShadowBalls(br.x + br.w / 2, br.y + br.h / 2, count, 0, false);
        }
      }

      // Drop TetriNET-style special tile (host-authoritative for RNG drops; remote clients wait for snapshot)
      if (!this.isRemoteClient) {
        let dropId = br.guaranteedPowerup;
        if (!dropId && this.levelMeta.powerupPool.length > 0 && Math.random() < this.levelMeta.powerupChance) {
          dropId = Levels.pickWeightedPowerup(this.levelMeta.powerupPool);
        }
        if (dropId && Levels.POWERUPS[dropId]) {
          const def = Levels.POWERUPS[dropId];
          this.powerups.push({
            type: def.id,
            label: def.label,
            color: def.color,
            bg: def.bg,
            x: br.x + br.w / 2,
            y: br.y + br.h / 2,
            vy: 122,
            w: 24,
            h: 24,
          });
        }
      }
    }

    _getLaserAngles(tier) {
      if (tier <= 1) return [0, 0];
      if (tier === 2) return [-14, -3, 3, 14];
      if (tier === 3) return [-24, -14, -5, 5, 14, 24];
      if (tier === 4) return [-34, -24, -15, -6, 0, 6, 15, 24, 34];
      return [-42, -33, -24, -16, -8, 0, 8, 16, 24, 33, 42];
    }

    _emitLaserWave(p, anglesDeg, speed = 540) {
      const yStart = p.y - PADDLE_H / 2 - 6;
      const count = anglesDeg.length;
      const spreadSpan = p.width * 0.78;
      for (let i = 0; i < count; i++) {
        const rad = (anglesDeg[i] * Math.PI) / 180;
        const frac = count === 1 ? 0 : (i / (count - 1)) - 0.5;
        const xStart = p.x + frac * spreadSpan;
        this.lasers.push({
          x: xStart,
          y: yStart,
          vx: Math.sin(rad) * speed,
          vy: -Math.cos(rad) * speed,
          color: p.laserLevel >= MAX_LASER_LEVEL ? '#ff33dd' : p.color,
          ownerId: p.id,
        });
      }
      this.sfx.laserFire();
    }

    _triggerLaserVolley(p) {
      const tier = Math.min(MAX_LASER_LEVEL, p.laserLevel);
      this.sfx.laserVolley(tier);
      this.callbacks.onHaptic?.(p.id, Proto.HAPTIC.LASER);
      this._spawnSparks(p.x, p.y - PADDLE_H / 2, '#ff33dd', 8 + tier * 3);

      const primaryAngles = this._getLaserAngles(tier);
      if (tier <= 3) {
        this._emitLaserWave(p, primaryAngles, 540 + tier * 10);
      } else if (tier === 4) {
        this._emitLaserWave(p, primaryAngles, 565);
        p.laserBurstQueue.push({ delay: 0.08, angles: [-18, -9, 0, 9, 18], speed: 580 });
      } else {
        this._emitLaserWave(p, primaryAngles, 575);
        p.laserBurstQueue.push(
          { delay: 0.075, angles: [-36, -26, -15, -5, 5, 15, 26, 36], speed: 590 },
          { delay: 0.15, angles: [-16, -8, 0, 8, 16], speed: 620 }
        );
        this.shakeTimer = 0.14;
        this.shakeMag = 3;
      }
    }

    _updateLasers(dt) {
      for (let i = this.lasers.length - 1; i >= 0; i--) {
        const l = this.lasers[i];
        l.x += (l.vx || 0) * dt;
        l.y += l.vy * dt;
        if (l.y < -12 || l.x < -14 || l.x > W + 14) {
          this.lasers.splice(i, 1);
          continue;
        }
        for (let j = this.bricks.length - 1; j >= 0; j--) {
          const br = this.bricks[j];
          if (l.x >= br.x && l.x <= br.x + br.w && l.y >= br.y && l.y <= br.y + br.h) {
            this.lasers.splice(i, 1);
            this.combo += 1;
            this.comboTimer = 2.4;
            this.addPoints(15, false);
            if (!br.indestructible) {
              const wasFrozen = br.frozenTimer > 0;
              const dmg = this._calcTileDamage(br, 1);
              br.hp -= dmg;
              if (wasFrozen) {
                this.sfx.iceShatter();
                this._spawnSparks(l.x, l.y, '#9ef7ff', 6);
              }
              if (br.hp <= 0) {
                this._destroyBrick(j, false, false);
              } else {
                br.hitFlash = 0.14;
                if (!wasFrozen) this.sfx.brickSteel();
              }
            } else {
              this.sfx.brickSteel();
            }
            this._spawnSparks(l.x, l.y, l.color, 5);
            break;
          }
        }
      }
    }

    _updatePowerups(dt) {
      // Respawn missed/passed-through W powerups at the top of the screen after 5s if < 5 W on screen
      for (let r = this.pendingWideRespawns.length - 1; r >= 0; r--) {
        const entry = this.pendingWideRespawns[r];
        entry.timer -= dt;
        if (entry.timer <= 0) {
          this.pendingWideRespawns.splice(r, 1);
          let activeWides = 0;
          for (const pu of this.powerups) {
            if (pu.type === 'WIDE') activeWides++;
          }
          if (activeWides < 5) {
            const def = Levels.POWERUPS.WIDE;
            this.powerups.push({
              type: def.id,
              label: def.label,
              color: def.color,
              bg: def.bg,
              x: entry.x,
              y: 12,
              vy: 118,
              w: 24,
              h: 24,
            });
          }
        }
      }

      for (let i = this.powerups.length - 1; i >= 0; i--) {
        const pu = this.powerups[i];
        pu.y += pu.vy * dt;
        if (pu.y - pu.h / 2 > H + 10) {
          if (pu.type === 'WIDE' && this.pendingWideRespawns.length < 10) {
            const respawnX = Math.max(40, Math.min(W - 40, pu.x + (Math.random() - 0.5) * 60));
            this.pendingWideRespawns.push({ timer: 5.0, x: respawnX });
          }
          this.powerups.splice(i, 1);
          continue;
        }

        const topToBottom = Array.from(this.players.values()).sort((a, b) => a.y - b.y);
        for (const p of topToBottom) {
          if (
            pu.x + pu.w / 2 >= p.x - p.width / 2 &&
            pu.x - pu.w / 2 <= p.x + p.width / 2 &&
            pu.y + pu.h / 2 >= p.y - PADDLE_H / 2 &&
            pu.y - pu.h / 2 <= p.y + PADDLE_H / 2
          ) {
            // If WIDE would push total paddle width over 80% of the field and p is the widest player,
            // do nothing so W continues falling for another player to collect!
            if (pu.type === 'WIDE') {
              const collected = this._tryApplyWidePickup(p);
              if (!collected) continue;
              this.sfx.powerupPickup();
              p.flashTimer = 0.35;
              this.addPoints(150, false);
              this.callbacks.onHaptic?.(p.id, Proto.HAPTIC.POWERUP);
              this._spawnSparks(p.x, p.y, Levels.POWERUPS.WIDE.color, 16);
              this.callbacks.onPlayersChanged?.(this.getPlayerList());
              this._emitHud(true);
              this.powerups.splice(i, 1);
              break;
            }
            this._applyPowerup(pu.type, p);
            this.powerups.splice(i, 1);
            break;
          }
        }
      }
    }

    _tryApplyWidePickup(player) {
      const bounds = this.upgrades.getWideBounds();
      const capW = W * MAX_TOTAL_PADDLE_RATIO;
      const step = this.upgrades.getWideGainStep() * Math.pow(0.82, player.widePickups);
      const pCurW = this._getPlayerTargetWidth(player);
      const rawGain = Math.max(0, Math.min(bounds.maxW - pCurW, step));

      let totalW = 0;
      let maxW = -Infinity;
      let widest = null;
      for (const q of this.players.values()) {
        const qw = this._getPlayerTargetWidth(q);
        totalW += qw;
        if (qw > maxW) {
          maxW = qw;
          widest = q;
        }
      }

      if (totalW + rawGain <= capW + 0.01) {
        if (rawGain <= 0.01 && this.players.size > 1 && pCurW >= maxW - 0.5) return false;
        player.widePickups += 1;
        player.wideDelta = Math.min(bounds.maxW - bounds.base, player.wideDelta + rawGain);
        this._ensureShortestOnTop();
        return true;
      }

      // Picking up W would exceed 80% of the playing field!
      if (this.players.size === 1) {
        const headroom = Math.max(0, capW - totalW);
        if (headroom <= 0.5 || rawGain <= 0.01) return false;
        player.widePickups += 1;
        player.wideDelta = Math.min(bounds.maxW - bounds.base, player.wideDelta + Math.min(rawGain, headroom));
        return true;
      }

      // If the widest player touches W, do nothing — leave it falling for another player!
      if (pCurW >= maxW - 0.5 || !widest || widest === player) {
        return false;
      }

      const headroom = Math.max(0, capW - totalW);
      const needSteal = Math.max(0, rawGain - headroom);
      const widestCurW = this._getPlayerTargetWidth(widest);
      const actualSteal = Math.min(needSteal, Math.max(0, widestCurW - bounds.minW));
      const gain = headroom + actualSteal;
      if (gain <= 0.01) return false;

      if (actualSteal > 0) {
        widest.wideDelta = Math.max(bounds.minW - bounds.base, widest.wideDelta - actualSteal);
        widest.widePickups = Math.max(0, widest.widePickups - 1);
        widest.flashTimer = 0.2;
      }
      player.widePickups += 1;
      player.wideDelta = Math.min(bounds.maxW - bounds.base, player.wideDelta + gain);
      this._ensureShortestOnTop();
      return true;
    }

    _applyPowerup(type, player) {
      this.sfx.powerupPickup();
      player.flashTimer = 0.35;
      this.addPoints(150, false);
      this.callbacks.onHaptic?.(player.id, Proto.HAPTIC.POWERUP);

      const def = Levels.POWERUPS[type];
      this._spawnSparks(player.x, player.y, def.color, 16);

      if (type === 'MULTI') {
        const src = this.balls.find((b) => !b.returning) || this.balls[0];
        const baseX = src ? src.x : player.x;
        const baseY = src ? src.y : player.y - 24;
        const spd = this.levelMeta.baseSpeed;
        for (const spread of [-0.45, 0.45]) {
          if (this.balls.length >= MAX_BALLS) break;
          const baseAng = src && !src.stuck ? Math.atan2(src.vx, -src.vy) : 0;
          const ang = baseAng + spread;
          this.balls.push(
            this._makeSpecialBall(
              'normal',
              baseX,
              baseY,
              Math.sin(ang) * spd,
              -Math.abs(Math.cos(ang) * spd)
            )
          );
        }
      } else if (type === 'LAVA') {
        if (this.balls.length < MAX_BALLS) {
          const spd = this.levelMeta.baseSpeed;
          const ang = (Math.random() - 0.5) * 0.6;
          this.balls.push(
            this._makeSpecialBall(
              'lava',
              player.x,
              player.y - 20,
              Math.sin(ang) * spd,
              -Math.cos(ang) * spd
            )
          );
        } else {
          const single = this.balls.find((b) => b.kind === 'normal' && !b.returning);
          if (single) single.kind = 'lava';
        }
      } else if (type === 'ICE') {
        const spd = this.levelMeta.baseSpeed * ICE_SPEED_MULT;
        const ang = (Math.random() - 0.5) * 0.6;
        if (this.balls.length < MAX_BALLS) {
          this.balls.push(
            this._makeSpecialBall(
              'ice',
              player.x,
              player.y - 20,
              Math.sin(ang) * spd,
              -Math.cos(ang) * spd
            )
          );
        } else {
          const single = this.balls.find((b) => b.kind === 'normal' && !b.returning);
          if (single) {
            single.kind = 'ice';
            single.iceReflects = 0;
            single.r = BALL_R;
            single.speed = spd;
            this._renormalizeSpeed(single);
          }
        }
        this.sfx.iceFrost();
      } else if (type === 'BOOM') {
        const spd = this.levelMeta.baseSpeed * 1.02;
        const dir = Math.random() < 0.5 ? -1 : 1;
        const ang = dir * 0.42;
        if (this.balls.length < MAX_BALLS) {
          this.balls.push(
            this._makeSpecialBall(
              'boomerang',
              player.x,
              player.y - 22,
              Math.sin(ang) * spd,
              -Math.cos(ang) * spd
            )
          );
        } else {
          const target = this.balls.find((b) => b.kind !== 'boomerang');
          if (target) {
            target.kind = 'boomerang';
            target.r = BALL_R + 2;
            target.spin = dir * 1.38;
            target.returnsLeft = 2;
          }
        }
        this.sfx.boomerangLaunch();
      } else if (type === 'WIDE') {
        this._tryApplyWidePickup(player);
        this.callbacks.onPlayersChanged?.(this.getPlayerList());
      } else if (type === 'LASER') {
        player.laserLevel += 1;
        player.laserChargeMax = this._laserChargeForLevel(player.laserLevel);
        if (player.laserCharge >= player.laserChargeMax) {
          player.laserCharge = player.laserChargeMax - 1;
        }
      } else if (type === 'WALL') {
        const hasAnyIntact = this.wallSegments.some((s) => s.hp > 0);
        if (!hasAnyIntact) {
          this.wallSegments = [];
          for (let s = 0; s < WALL_SEGMENTS; s++) {
            this.wallSegments.push({
              x: s * WALL_SEG_W,
              w: WALL_SEG_W,
              hp: WALL_MAX_HP,
              maxHp: WALL_MAX_HP,
              hitFlash: 0,
            });
          }
        } else {
          for (const seg of this.wallSegments) {
            seg.hp = seg.hp === 0 ? 2 : Math.min(WALL_MAX_HP, seg.hp + 2);
            seg.hitFlash = 0.14;
          }
        }
      }

      this._emitHud(true);
    }

    _spawnSparks(x, y, color, count) {
      if (this.inRollback) return;
      for (let i = 0; i < count; i++) {
        const ang = Math.random() * Math.PI * 2;
        const spd = 45 + Math.random() * 145;
        this.particles.push({
          x,
          y,
          vx: Math.cos(ang) * spd,
          vy: Math.sin(ang) * spd,
          life: 0.25 + Math.random() * 0.3,
          maxLife: 0.55,
          size: 2 + Math.floor(Math.random() * 3),
          color,
        });
      }
    }

    _spawnPopup(x, y, text, color) {
      if (this.inRollback) return;
      this.popups.push({
        x: Math.max(80, Math.min(W - 80, x)),
        y,
        text,
        color,
        life: 0.85,
        maxLife: 0.85,
      });
    }

    _updateParticlesAndPopups(dt) {
      for (let i = this.particles.length - 1; i >= 0; i--) {
        const pt = this.particles[i];
        pt.x += pt.vx * dt;
        pt.y += pt.vy * dt;
        pt.vy += 180 * dt;
        pt.life -= dt;
        if (pt.life <= 0) this.particles.splice(i, 1);
      }
      for (let i = this.popups.length - 1; i >= 0; i--) {
        const pop = this.popups[i];
        pop.y -= 28 * dt;
        pop.life -= dt;
        if (pop.life <= 0) this.popups.splice(i, 1);
      }
    }

    _emitHud(immediate) {
      const hasStuck = this.balls.some((b) => b.stuck);
      this.callbacks.onHudUpdate?.(
        {
          boardNum: this.boardNum,
          patternTitle: this.levelMeta?.title || '',
          score: this.score,
          scoreFormatted: Upgrades.formatPoints(this.score),
          balls: this.balls.length,
          shadowBalls: this.shadowBalls.length,
          state: this.state,
          canLaunch: hasStuck,
          googolReached: this.googolReached,
        },
        immediate
      );
    }

    // --- TetriNET-Inspired Arcade Canvas Renderer (100% Un-antialiased Pixel Text) ---
    render() {
      const ctx = this.ctx;
      ctx.save();
      ctx.imageSmoothingEnabled = false;

      if (this.shakeTimer > 0) {
        const sx = Math.round((Math.random() - 0.5) * this.shakeMag * 2);
        const sy = Math.round((Math.random() - 0.5) * this.shakeMag * 2);
        ctx.translate(sx, sy);
      }

      // Full-canvas midnight tiled arena background (open all the way through the top UI area!)
      ctx.fillStyle = '#070b18';
      ctx.fillRect(0, 0, W, H);

      const tile = 20;
      for (let gy = 0; gy < H; gy += tile) {
        for (let gx = 0; gx < W; gx += tile) {
          ctx.fillStyle = ((gx / tile + gy / tile) & 1) === 0 ? '#0a1024' : '#080d1d';
          ctx.fillRect(gx + 1, gy + 1, tile - 2, tile - 2);
        }
      }

      ctx.strokeStyle = '#1b3b6f';
      ctx.lineWidth = 2;
      ctx.strokeRect(1, 1, W - 2, H - 2);

      // Top HUD text drawn UNDERNEATH balls so balls travel through and over the score & board number
      PFont.draw(ctx, `#${this.boardNum}`, 10, 8, 2, '#00e5ff', 'left', '#000000');

      const scoreStr = Upgrades.formatPoints(this.score);
      PFont.draw(ctx, scoreStr, W / 2, 8, 2, '#ffe600', 'center', '#000000');

      if (this.googolReached) {
        PFont.draw(ctx, '1E100!', W - 10, 8, 2, '#00ff88', 'right', '#000000');
      } else if (this.combo > 1) {
        PFont.draw(ctx, `X${this.combo}`, W - 10, 8, 2, '#ff55ee', 'right', '#000000');
      }

      // Purely visual 12-second melting icy trails (drawn underneath bricks, paddles, and balls)
      if (this.iceTrails.length > 0) {
        this._drawIceTrails(ctx);
      }

      // Bricks
      for (const br of this.bricks) {
        this._drawArcadeBrick(ctx, br);
      }

      // Frost clouds washing across tiles on ice impact
      if (this.frostClouds.length > 0) {
        this._drawFrostClouds(ctx);
      }

      // Falling Special Tiles
      for (const pu of this.powerups) {
        this._drawPowerup(ctx, pu);
      }

      // Angled Lasers
      for (const l of this.lasers) {
        ctx.save();
        ctx.translate(Math.round(l.x), Math.round(l.y));
        const ang = Math.atan2(l.vx || 0, -(l.vy || -1));
        ctx.rotate(ang);
        ctx.fillStyle = l.color;
        ctx.fillRect(-2, -6, 4, 12);
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(-1, -7, 2, 14);
        ctx.restore();
      }

      // Destructible Energy Floor Barrier
      if (this.wallSegments.length > 0) {
        this._drawEnergyWall(ctx);
      }

      // Paddles (drawn bottom-to-top so the shortest top paddle renders crisply in front)
      const sortedPaddles = Array.from(this.players.values()).sort((a, b) => b.y - a.y);
      for (const p of sortedPaddles) {
        if (p.visOffX) {
          ctx.save();
          ctx.translate(p.visOffX, 0);
          this._drawPaddle(ctx, p);
          ctx.restore();
        } else {
          this._drawPaddle(ctx, p);
        }
      }

      // PASS 1: Shadow Balls ALWAYS drawn UNDERNEATH real balls!
      for (const sb of this.shadowBalls) {
        this._drawShadowBall(ctx, sb);
      }

      // PASS 2: Real Balls on top!
      for (const b of this.balls) {
        if (b.visOffX || b.visOffY) {
          ctx.save();
          ctx.translate(b.visOffX || 0, b.visOffY || 0);
          this._drawBall(ctx, b);
          ctx.restore();
        } else {
          this._drawBall(ctx, b);
        }
      }

      // Particles
      for (const pt of this.particles) {
        ctx.globalAlpha = Math.max(0, pt.life / pt.maxLife);
        ctx.fillStyle = pt.color;
        ctx.fillRect(Math.round(pt.x), Math.round(pt.y), pt.size, pt.size);
      }
      ctx.globalAlpha = 1;

      // Minimal numeric popups
      for (const pop of this.popups) {
        ctx.globalAlpha = Math.min(1, pop.life / (pop.maxLife * 0.45));
        PFont.draw(ctx, pop.text, pop.x, pop.y, 1, pop.color, 'center', '#000000');
      }
      ctx.globalAlpha = 1;

      if (this.googolBannerTimer > 0) {
        this._drawArcadePlate(ctx, '1E100 REACHED!', 'GOOGOLBONK', '#00ff88');
      } else if (this.players.size === 0 && this.state === 'playing') {
        this._drawArcadePlate(ctx, 'SCAN QR TO JOIN', null, '#00e5ff');
      }

      ctx.restore();
    }

    _drawArcadeBrick(ctx, br) {
      const x = Math.round(br.x);
      const y = Math.round(br.y);
      const w = br.w;
      const h = br.h;

      ctx.fillStyle = '#04060c';
      ctx.fillRect(x, y, w, h);

      ctx.fillStyle = br.hitFlash > 0 ? '#ffffff' : br.color;
      ctx.fillRect(x + 1, y + 1, w - 2, h - 2);

      ctx.fillStyle = 'rgba(255,255,255,0.55)';
      ctx.fillRect(x + 1, y + 1, w - 2, 2);
      ctx.fillRect(x + 1, y + 1, 2, h - 2);

      ctx.fillStyle = 'rgba(0,0,0,0.45)';
      ctx.fillRect(x + 1, y + h - 3, w - 2, 2);
      ctx.fillRect(x + w - 3, y + 1, 2, h - 2);

      ctx.fillStyle = 'rgba(255,255,255,0.22)';
      ctx.fillRect(x + 4, y + 4, w - 8, 4);

      if (br.indestructible) {
        ctx.fillStyle = '#18202c';
        ctx.fillRect(x + 4, y + 4, 3, 3);
        ctx.fillRect(x + w - 7, y + 4, 3, 3);
        ctx.fillRect(x + 4, y + h - 7, 3, 3);
        ctx.fillRect(x + w - 7, y + h - 7, 3, 3);
      } else {
        if (br.hp < br.maxHp) {
          const ratio = br.hp / Math.max(1, br.maxHp);
          ctx.fillStyle = '#070b18';
          ctx.fillRect(x + 11, y + 2, 2, 4);
          ctx.fillRect(x + 13, y + 6, 2, 4);
          ctx.fillRect(x + 11, y + 10, 2, 6);
          if (ratio <= 0.45) {
            ctx.fillRect(x + w - 13, y + 2, 2, 5);
            ctx.fillRect(x + w - 15, y + 7, 2, 4);
            ctx.fillRect(x + w - 12, y + 11, 2, 5);
          }
        }
        if (br.hp > 1) {
          PFont.draw(
            ctx,
            String(br.hp),
            Math.round(x + w / 2),
            y + 5,
            1,
            br.steel ? '#ffe600' : '#ffffff',
            'center',
            '#000000'
          );
        }
      }

      if (br.guaranteedPowerup) {
        const puDef = Levels.POWERUPS[br.guaranteedPowerup];
        ctx.fillStyle = '#04060c';
        ctx.fillRect(x + w - 8, y + 3, 5, 5);
        ctx.fillStyle = puDef ? puDef.color : '#ffffff';
        ctx.fillRect(x + w - 7, y + 4, 3, 3);
      }

      // Frozen tile crystalline ice overlay
      if (br.frozenTimer > 0) {
        const thaw = Math.min(1, br.frozenTimer / 0.35);
        ctx.save();
        ctx.fillStyle = `rgba(140, 244, 255, ${(0.42 * thaw).toFixed(3)})`;
        ctx.fillRect(x + 1, y + 1, w - 2, h - 2);
        ctx.fillStyle = `rgba(235, 252, 255, ${(0.85 * thaw).toFixed(3)})`;
        ctx.fillRect(x + 1, y + 1, w - 2, 2);
        ctx.fillRect(x + 1, y + 1, 2, h - 2);
        // Crystalline ice shards
        ctx.fillRect(x + 6, y + 5, 6, 1);
        ctx.fillRect(x + 8, y + 4, 2, 3);
        ctx.fillRect(x + w - 14, y + h - 6, 6, 1);
        ctx.fillRect(x + w - 11, y + h - 7, 2, 3);
        ctx.strokeStyle = `rgba(160, 250, 255, ${(0.9 * thaw).toFixed(3)})`;
        ctx.lineWidth = 1;
        ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
        ctx.restore();
      }
    }

    _drawIceTrails(ctx) {
      ctx.save();
      for (let i = 0; i < this.iceTrails.length; i++) {
        const it = this.iceTrails[i];
        const frac = 1 - it.age / it.maxAge; // 1.0 fresh -> 0.0 melted at 12s
        if (frac <= 0.01) continue;
        const meltFade = frac < 0.35 ? frac / 0.35 : 1;
        const r = it.r * (0.45 + 0.55 * meltFade);
        ctx.globalAlpha = 0.24 * meltFade;
        ctx.fillStyle = '#7ceeff';
        ctx.beginPath();
        ctx.arc(it.x, it.y, r, 0, Math.PI * 2);
        ctx.fill();

        if (it.seed > 0.45) {
          ctx.globalAlpha = 0.36 * meltFade;
          ctx.fillStyle = '#e8fcff';
          ctx.fillRect(Math.round(it.x - 1), Math.round(it.y - 1), 2, 2);
        }
      }
      ctx.restore();
    }

    _drawFrostClouds(ctx) {
      ctx.save();
      for (let i = 0; i < this.frostClouds.length; i++) {
        const fc = this.frostClouds[i];
        const progress = 1 - fc.life / fc.maxLife;
        const curR = fc.radius * (0.35 + 0.65 * Math.min(1, progress * 2.2));
        const alpha = Math.max(0, fc.life / fc.maxLife);

        ctx.globalAlpha = alpha * 0.28;
        ctx.fillStyle = '#9ef7ff';
        ctx.beginPath();
        ctx.arc(fc.x, fc.y, curR, 0, Math.PI * 2);
        ctx.fill();

        ctx.globalAlpha = alpha * 0.65;
        ctx.strokeStyle = '#e6fdff';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(fc.x, fc.y, curR, 0, Math.PI * 2);
        ctx.stroke();

        // Crisp crystalline frost flecks inside the cloud
        ctx.fillStyle = '#ffffff';
        ctx.globalAlpha = alpha * 0.75;
        for (let k = 0; k < 6; k++) {
          const ang = (k / 6) * Math.PI * 2 + progress * 0.8;
          const dist = curR * (0.45 + (k % 2) * 0.32);
          ctx.fillRect(Math.round(fc.x + Math.cos(ang) * dist) - 1, Math.round(fc.y + Math.sin(ang) * dist) - 1, 2, 2);
        }
      }
      ctx.restore();
    }

    _drawPowerup(ctx, pu) {
      const x = Math.round(pu.x - pu.w / 2);
      const y = Math.round(pu.y - pu.h / 2);
      const w = pu.w;
      const h = pu.h;

      ctx.fillStyle = '#000000';
      ctx.fillRect(x - 1, y - 1, w + 2, h + 2);

      ctx.fillStyle = pu.color;
      ctx.fillRect(x, y, w, h);

      ctx.fillStyle = '#ffffff';
      ctx.fillRect(x, y, w, 2);
      ctx.fillRect(x, y, 2, h);

      ctx.fillStyle = pu.bg;
      ctx.fillRect(x + 3, y + 3, w - 6, h - 6);

      if (pu.label.length === 1) {
        PFont.draw(ctx, pu.label, Math.round(pu.x), y + 5, 2, pu.color, 'center', '#000000');
      } else {
        PFont.draw(ctx, pu.label, Math.round(pu.x), y + 8, 1, pu.color, 'center', '#000000');
      }
    }

    _drawPaddle(ctx, p) {
      const x = Math.round(p.x - p.width / 2);
      const y = Math.round(p.y - PADDLE_H / 2);
      const w = Math.round(p.width);

      // Angled laser cannons pointing in exact firing directions
      if (p.laserLevel > 0) {
        const tier = Math.min(MAX_LASER_LEVEL, p.laserLevel);
        const angles = this._getLaserAngles(tier);
        const count = angles.length;
        const spreadSpan = w * 0.78;
        const charged = p.laserCharge >= p.laserChargeMax - 1;
        const barrelColor = tier >= MAX_LASER_LEVEL ? '#ff44ff' : '#ff33aa';
        const tipColor = charged ? '#ffff00' : '#ffffff';

        for (let i = 0; i < count; i++) {
          const frac = count === 1 ? 0 : (i / (count - 1)) - 0.5;
          const bx = p.x + frac * spreadSpan;
          const by = y + 1;
          const rad = (angles[i] * Math.PI) / 180;

          ctx.save();
          ctx.translate(Math.round(bx), Math.round(by));
          ctx.rotate(rad);
          ctx.fillStyle = '#000000';
          ctx.fillRect(-3, -2, 6, 4);
          ctx.fillStyle = '#9aa8c0';
          ctx.fillRect(-2, -1, 4, 2);
          ctx.fillStyle = '#000000';
          ctx.fillRect(-2, -10, 4, 9);
          ctx.fillStyle = barrelColor;
          ctx.fillRect(-1, -9, 2, 8);
          ctx.fillStyle = tipColor;
          ctx.fillRect(-1, -11, 2, 2);
          ctx.restore();
        }
      }

      ctx.fillStyle = 'rgba(0,0,0,0.55)';
      ctx.fillRect(x + 2, y + 3, w, PADDLE_H);

      ctx.fillStyle = '#000000';
      ctx.fillRect(x - 1, y - 1, w + 2, PADDLE_H + 2);

      ctx.globalAlpha = p.ready ? 1 : 0.65;

      ctx.fillStyle = p.flashTimer > 0 ? '#ffffff' : p.color;
      ctx.fillRect(x, y, w, PADDLE_H);

      ctx.fillStyle = 'rgba(255,255,255,0.65)';
      ctx.fillRect(x, y, w, 2);
      ctx.fillStyle = 'rgba(0,0,0,0.45)';
      ctx.fillRect(x, y + PADDLE_H - 3, w, 3);

      ctx.fillStyle = '#243048';
      ctx.fillRect(x + 1, y + 1, 7, PADDLE_H - 2);
      ctx.fillRect(x + w - 8, y + 1, 7, PADDLE_H - 2);
      ctx.fillStyle = '#8aa4cc';
      ctx.fillRect(x + 2, y + 2, 5, 2);
      ctx.fillRect(x + w - 7, y + 2, 5, 2);

      ctx.globalAlpha = 1;

      // Frozen paddle crystalline ice encasement while paddle position is frozen!
      if (p.frozenTimer > 0) {
        const thaw = Math.min(1, p.frozenTimer / 0.25);
        ctx.save();
        ctx.fillStyle = `rgba(140, 244, 255, ${(0.52 * thaw).toFixed(3)})`;
        ctx.fillRect(x - 2, y - 2, w + 4, PADDLE_H + 4);
        ctx.fillStyle = `rgba(235, 252, 255, ${(0.9 * thaw).toFixed(3)})`;
        ctx.fillRect(x - 2, y - 2, w + 4, 2);
        ctx.fillRect(x - 2, y - 2, 2, PADDLE_H + 4);
        // Icicle teeth along top/bottom rim
        for (let ix = x + 6; ix < x + w - 8; ix += 14) {
          ctx.fillRect(ix, y - 4, 3, 2);
          ctx.fillRect(ix + 5, y + PADDLE_H + 2, 2, 2);
        }
        ctx.strokeStyle = `rgba(170, 252, 255, ${(0.95 * thaw).toFixed(3)})`;
        ctx.lineWidth = 1;
        ctx.strokeRect(x - 2.5, y - 2.5, w + 5, PADDLE_H + 5);
        ctx.restore();
      }

      if (p.laserLevel > 0) {
        const pips = p.laserChargeMax;
        const pipW = 8;
        const pipGap = 2;
        const totalPipW = pips * pipW + (pips - 1) * pipGap;
        const startX = Math.round(p.x - totalPipW / 2);
        const pipY = y + PADDLE_H + 3;
        const almostFull = p.laserCharge === p.laserChargeMax - 1;

        for (let k = 0; k < pips; k++) {
          const filled = k < p.laserCharge;
          ctx.fillStyle = '#04060c';
          ctx.fillRect(startX + k * (pipW + pipGap) - 1, pipY - 1, pipW + 2, 6);
          ctx.fillStyle = filled ? (almostFull ? '#ffff00' : '#ff33dd') : '#222b44';
          ctx.fillRect(startX + k * (pipW + pipGap), pipY, pipW, 4);
        }
      }

      PFont.draw(ctx, p.name, p.x, y + 4, 1, '#ffffff', 'center', '#000000');

      // Busy "..." animated indicator while this player is shopping in the Phone Upgrades menu
      if (p.inUpgrades) {
        const now = performance.now() * 0.006;
        const bx = Math.round(p.x - 16);
        const by = y - 16;
        ctx.fillStyle = '#04060c';
        ctx.fillRect(bx, by, 32, 12);
        ctx.strokeStyle = p.color;
        ctx.lineWidth = 1;
        ctx.strokeRect(bx + 0.5, by + 0.5, 31, 11);

        for (let d = 0; d < 3; d++) {
          const wave = Math.sin(now - d * 1.15);
          const lift = wave > 0.25 ? -2 : 0;
          const bright = wave > 0.0;
          ctx.fillStyle = bright ? '#ffe600' : '#667799';
          ctx.fillRect(bx + 6 + d * 8, by + 5 + lift, 4, 4);
        }
      }
    }

    _drawEnergyWall(ctx) {
      const y = H - WALL_H;
      for (let i = 0; i < this.wallSegments.length; i++) {
        const seg = this.wallSegments[i];
        if (seg.hp <= 0) continue;

        const x = Math.round(seg.x);
        const w = Math.round(seg.w);

        if (seg.hp === 3) {
          ctx.fillStyle = '#04060c';
          ctx.fillRect(x, y, w, WALL_H);
          ctx.fillStyle = seg.hitFlash > 0 ? '#ffffff' : '#1458a8';
          ctx.fillRect(x + 1, y + 1, w - 2, WALL_H - 2);
          ctx.fillStyle = '#00e5ff';
          ctx.fillRect(x + 1, y + 1, w - 2, 2);
          ctx.fillStyle = '#38a8ff';
          ctx.fillRect(x + 3, y + 5, w - 6, 3);
        } else if (seg.hp === 2) {
          ctx.fillStyle = '#04060c';
          ctx.fillRect(x, y + 1, w, WALL_H - 1);
          ctx.fillStyle = seg.hitFlash > 0 ? '#ffffff' : '#996611';
          ctx.fillRect(x + 1, y + 2, w - 2, WALL_H - 3);
          ctx.fillStyle = '#070b18';
          ctx.fillRect(x + 4, y + 1, 5, 4);
          ctx.fillStyle = '#ffcc22';
          ctx.fillRect(x + 9, y + 2, w - 10, 2);
          ctx.fillStyle = '#070b18';
          ctx.fillRect(x + 10, y + 5, 2, 5);
        } else {
          ctx.fillStyle = seg.hitFlash > 0 ? '#ffffff' : '#aa2222';
          ctx.fillRect(x + 2, y + 4, w - 4, WALL_H - 4);
          ctx.fillStyle = '#070b18';
          ctx.fillRect(x + 3, y + 4, 4, 4);
          ctx.fillRect(x + 12, y + 4, 4, 3);
          ctx.fillStyle = '#ff6600';
          ctx.fillRect(x + 7, y + 6, 5, 2);
        }
      }
    }

    _drawShadowBall(ctx, sb) {
      const lifeFade = Math.min(1, sb.life / Math.min(0.28, sb.maxLife));
      const lowFade = sb.vy > 0 && sb.y > H - 155 ? Math.max(0, (H - 96 - sb.y) / 59) : 1;
      const alpha = lifeFade * lowFade * 0.55;
      if (alpha <= 0.02) return;

      ctx.save();
      for (let i = 0; i < sb.trail.length; i++) {
        const pt = sb.trail[i];
        const frac = (i + 1) / (sb.trail.length + 1);
        ctx.globalAlpha = alpha * frac * 0.45;
        ctx.fillStyle = '#7c4dff';
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, sb.r * (0.4 + 0.4 * frac), 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.globalAlpha = alpha;
      ctx.fillStyle = '#8b5cf6';
      ctx.beginPath();
      ctx.arc(sb.x, sb.y, sb.r, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#d8b4fe';
      ctx.beginPath();
      ctx.arc(sb.x - 1, sb.y - 1, sb.r * 0.42, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    _drawBoomerangSprite(ctx, rotAngle, scale = 1) {
      ctx.save();
      ctx.scale(scale, scale);
      ctx.rotate(rotAngle);

      ctx.strokeStyle = 'rgba(255, 230, 0, 0.45)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(0, 0, BALL_R + 2.5, 0, Math.PI * 2);
      ctx.stroke();

      ctx.fillStyle = '#ffe600';
      ctx.strokeStyle = '#000000';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(-9, -4);
      ctx.quadraticCurveTo(0, -10, 9, -4);
      ctx.lineTo(7, 1);
      ctx.quadraticCurveTo(0, -4, -7, 1);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#ff2a2a';
      ctx.fillRect(-9, -4, 3, 3);
      ctx.fillRect(6, -4, 3, 3);
      ctx.restore();
    }

    _drawEdgeContrails(ctx, b) {
      // ONLY draw contrails when the ball is actually spinning!
      const liveSpinRatio =
        b.kind === 'boomerang' ? 0.72 : Math.min(1, Math.abs(b.spin) / MAX_BALL_SPIN);
      if (liveSpinRatio <= 0.01 || b.edgeTrail.length < 2) return;

      ctx.save();
      ctx.lineCap = 'round';
      const n = b.edgeTrail.length;

      for (const edge of ['a', 'b']) {
        for (let i = 1; i < n; i++) {
          const p0 = b.edgeTrail[i - 1];
          const p1 = b.edgeTrail[i];
          const x0 = edge === 'a' ? p0.ax : p0.bx;
          const y0 = edge === 'a' ? p0.ay : p0.by;
          const x1 = edge === 'a' ? p1.ax : p1.bx;
          const y1 = edge === 'a' ? p1.ay : p1.by;

          if (Math.hypot(x1 - x0, y1 - y0) > 36) continue;

          const frac = i / n;
          const sr = Math.min(liveSpinRatio, p1.spinRatio || 0);
          const alpha = frac * frac * sr * 0.78;
          if (alpha <= 0.015) continue;

          ctx.strokeStyle = '#c8f4ff';
          ctx.lineWidth = 1.0 + frac * 1.1;
          ctx.globalAlpha = alpha;
          ctx.beginPath();
          ctx.moveTo(x0, y0);
          ctx.lineTo(x1, y1);
          ctx.stroke();
        }
      }
      ctx.restore();
    }

    _drawBall(ctx, b) {
      // Smash Bros–style Offscreen Boomerang Magnifying Bubble
      if (b.returning) {
        const t = Math.max(0, Math.min(1, 1 - b.returnTimer / BOOM_RETURN_DUR));
        const offX = b.returnFromX + (b.returnTargetX - b.returnFromX) * t;
        const offY = H + 12 + Math.sin(t * Math.PI) * 76;

        const bubbleR = 16;
        const bubbleX = Math.max(bubbleR + 12, Math.min(W - bubbleR - 12, offX));
        const bubbleY = H - bubbleR - 14;
        const ang = Math.atan2(offY - bubbleY, offX - bubbleX);

        ctx.save();
        const tipDist = bubbleR + 9;
        const baseDist = bubbleR - 1;
        const halfSpread = 0.36;
        ctx.beginPath();
        ctx.moveTo(bubbleX + Math.cos(ang) * tipDist, bubbleY + Math.sin(ang) * tipDist);
        ctx.lineTo(bubbleX + Math.cos(ang - halfSpread) * baseDist, bubbleY + Math.sin(ang - halfSpread) * baseDist);
        ctx.lineTo(bubbleX + Math.cos(ang + halfSpread) * baseDist, bubbleY + Math.sin(ang + halfSpread) * baseDist);
        ctx.closePath();
        ctx.fillStyle = '#ffe600';
        ctx.fill();
        ctx.strokeStyle = '#000000';
        ctx.lineWidth = 1.5;
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(bubbleX, bubbleY, bubbleR, 0, Math.PI * 2);
        ctx.fillStyle = '#080e22';
        ctx.fill();
        ctx.lineWidth = 3;
        ctx.strokeStyle = '#000000';
        ctx.stroke();
        ctx.lineWidth = 2;
        ctx.strokeStyle = '#ffe600';
        ctx.stroke();

        ctx.save();
        ctx.beginPath();
        ctx.arc(bubbleX, bubbleY, bubbleR - 2, 0, Math.PI * 2);
        ctx.clip();
        ctx.translate(bubbleX, bubbleY);
        this._drawBoomerangSprite(ctx, b.rotAngle, 0.85);
        ctx.restore();
        ctx.restore();
        return;
      }

      // 1) Larger classic center ball trail (drawn for all balls!)
      for (let i = 0; i < b.trail.length; i++) {
        const pt = b.trail[i];
        const frac = (i + 1) / (b.trail.length + 1);
        ctx.globalAlpha = frac * 0.42;
        if (b.kind === 'lava') {
          ctx.fillStyle = i % 2 === 0 ? '#ff4400' : '#ffaa00';
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, b.r * (0.45 + 0.45 * frac), 0, Math.PI * 2);
          ctx.fill();
        } else if (b.kind === 'ice') {
          ctx.fillStyle = '#9ef7ff';
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, b.r * (0.42 + 0.36 * frac), 0, Math.PI * 2);
          ctx.fill();
        } else if (b.kind === 'boomerang') {
          ctx.fillStyle = '#ffe600';
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, b.r * (0.35 + 0.35 * frac), 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.fillStyle = '#66b8ff';
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, b.r * (0.42 + 0.32 * frac), 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.globalAlpha = 1;

      // 2) True rotating edge-point contrails (drawn AT THE SAME TIME, opacity scaled by spin speed; invisible if not spinning!)
      this._drawEdgeContrails(ctx, b);

      // 3) Subtle 5-second fading aura on newly-created balls
      if (b.newAuraTimer > 0) {
        const fade = Math.max(0, Math.min(1, b.newAuraTimer / NEW_BALL_AURA_DUR));
        const pulse = 0.85 + 0.15 * Math.sin(performance.now() * 0.008);
        const auraR = b.r + 5.5;
        ctx.save();
        ctx.beginPath();
        ctx.arc(b.x, b.y, auraR, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(180, 245, 255, ${(0.11 * fade * pulse).toFixed(3)})`;
        ctx.fill();
        ctx.strokeStyle = `rgba(195, 248, 255, ${(0.34 * fade * pulse).toFixed(3)})`;
        ctx.lineWidth = 1.4;
        ctx.stroke();
        ctx.restore();
      }

      if (b.kind === 'boomerang') {
        ctx.save();
        ctx.translate(b.x, b.y);
        this._drawBoomerangSprite(ctx, b.rotAngle, 1);
        ctx.restore();
      } else if (b.kind === 'lava') {
        const pulse = 1 + Math.sin(performance.now() * 0.025) * 0.15;
        ctx.fillStyle = 'rgba(255, 80, 0, 0.35)';
        ctx.beginPath();
        ctx.arc(b.x, b.y, b.r * 1.65 * pulse, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = '#ff3300';
        ctx.beginPath();
        ctx.arc(b.x, b.y, b.r + 0.8, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = '#ffdd00';
        ctx.beginPath();
        ctx.arc(b.x - 1, b.y - 1, b.r * 0.55, 0, Math.PI * 2);
        ctx.fill();
      } else if (b.kind === 'ice') {
        const pulse = 1 + Math.sin(performance.now() * 0.012) * 0.1;
        ctx.fillStyle = 'rgba(130, 240, 255, 0.28)';
        ctx.beginPath();
        ctx.arc(b.x, b.y, b.r * 1.55 * pulse, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = '#8ef4ff';
        ctx.beginPath();
        ctx.arc(b.x, b.y, b.r + 0.4, 0, Math.PI * 2);
        ctx.fill();

        ctx.strokeStyle = '#0b3854';
        ctx.lineWidth = 1.2;
        ctx.stroke();

        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(b.x, b.y, b.r * 0.45, 0, Math.PI * 2);
        ctx.fill();
      } else {
        // Clean ball body — NO on-ball spin marks so the twin edge contrails are the ONLY spin indicator
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2);
        ctx.fill();

        ctx.strokeStyle = '#000000';
        ctx.lineWidth = 1.2;
        ctx.stroke();
      }
    }

    _drawArcadePlate(ctx, title, sub, accentColor) {
      const hasSub = Boolean(sub);
      const bw = 300;
      const bh = hasSub ? 56 : 38;
      const bx = Math.round((W - bw) / 2);
      const by = Math.round(H / 2 - bh / 2 + 18);

      ctx.fillStyle = 'rgba(4, 7, 18, 0.9)';
      ctx.fillRect(bx, by, bw, bh);

      ctx.fillStyle = accentColor;
      ctx.fillRect(bx, by, bw, 2);
      ctx.fillRect(bx, by + bh - 2, bw, 2);
      ctx.fillRect(bx, by, 2, bh);
      ctx.fillRect(bx + bw - 2, by, 2, bh);

      ctx.fillStyle = 'rgba(255,255,255,0.22)';
      ctx.fillRect(bx + 4, by + 4, bw - 8, 1);

      PFont.draw(ctx, title, W / 2, by + (hasSub ? 11 : 12), 2, accentColor, 'center', '#000000');
      if (hasSub) {
        PFont.draw(ctx, sub, W / 2, by + 36, 1, '#d8e8ff', 'center', '#000000');
      }
    }

    // --- Tailored P2P Remote Play: Binary Snapshot Export & Rollback Reconciliation ---
    exportSnapshot() {
      const players = [];
      for (const p of this.players.values()) {
        players.push({
          num: p.num,
          x: p.x,
          y: p.y,
          vx: p.vx || 0,
          width: p.width,
          wideDelta: p.wideDelta || 0,
          laneIdx: p.laneIdx || 0,
          laserLevel: p.laserLevel || 0,
          laserCharge: p.laserCharge || 0,
          laserChargeMax: p.laserChargeMax || 4,
          frozenTimer: p.frozenTimer || 0,
          ready: Boolean(p.ready),
          inUpgrades: Boolean(p.inUpgrades),
          color: p.color,
        });
      }
      const balls = this.balls.map((b) => ({
        kind: b.kind,
        x: b.x,
        y: b.y,
        vx: b.vx,
        vy: b.vy,
        speed: b.speed,
        r: b.r,
        spin: b.spin || 0,
        rotAngle: b.rotAngle || 0,
        iceReflects: b.iceReflects || 0,
        returnsLeft: b.returnsLeft || 0,
        stuck: Boolean(b.stuck),
        returning: Boolean(b.returning),
        returnTimer: b.returnTimer || 0,
        returnFromX: b.returnFromX || 0,
        returnTargetX: b.returnTargetX || 0,
      }));
      const powerups = this.powerups.map((pu) => ({
        type: pu.type,
        x: pu.x,
        y: pu.y,
        vy: pu.vy,
      }));
      const lasers = this.lasers.map((l) => ({
        x: l.x,
        y: l.y,
        vx: l.vx || 0,
        vy: l.vy,
        color: l.color,
      }));
      const wallHp = this.wallSegments.map((s) => s.hp || 0);
      const bricks = this.bricks.map((br) => ({
        col: br.col,
        row: br.row,
        hp: br.hp,
        frozenTimer: br.frozenTimer || 0,
        guaranteedPowerup: br.guaranteedPowerup || null,
      }));

      return {
        tick: this.tick,
        boardNum: this.boardNum,
        combo: this.combo,
        score: this.score,
        peakScore: this.upgrades.peakScore,
        state: this.state,
        googolReached: this.googolReached,
        brickYOffset: this.brickYOffset || 0,
        players,
        balls,
        powerups,
        lasers,
        wallHp,
        bricks,
      };
    }

    setLocalRemotePlayerNum(num) {
      this.localRemotePlayerNum = num;
    }

    recordLocalRemoteInput(normX, flags = 0) {
      const clamped = Math.max(0, Math.min(1, normX));
      this.localInputHistory.set(this.tick, { normX: clamped, flags });
      // Trim old input history
      if (this.localInputHistory.size > NET_HISTORY_SIZE) {
        const cutoff = this.tick - NET_HISTORY_SIZE;
        for (const k of this.localInputHistory.keys()) {
          if (k < cutoff) this.localInputHistory.delete(k);
        }
      }
      if (this.localRemotePlayerNum !== null) {
        const localKey = `p_${this.localRemotePlayerNum}`;
        if (this.players.has(localKey)) {
          this.setPlayerInput(localKey, clamped, flags);
        }
      }
      return this.tick;
    }

    _recordNetHistory() {
      let brickHpSum = 0;
      for (let i = 0; i < this.bricks.length; i++) brickHpSum += this.bricks[i].hp || 0;
      const localP = this.localRemotePlayerNum !== null ? this.players.get(`p_${this.localRemotePlayerNum}`) : null;
      this.netHistory.set(this.tick, {
        tick: this.tick,
        boardNum: this.boardNum,
        brickCount: this.bricks.length,
        brickHpSum,
        powerupCount: this.powerups.length,
        wallHpSum: this.wallSegments.reduce((acc, s) => acc + (s.hp || 0), 0),
        localFrozen: localP ? localP.frozenTimer > 0.05 : false,
        balls: this.balls.map((b) => ({
          kind: b.kind,
          x: b.x,
          y: b.y,
          vx: b.vx,
          vy: b.vy,
          r: b.r,
          stuck: Boolean(b.stuck),
          returning: Boolean(b.returning),
        })),
      });
      if (this.netHistory.size > NET_HISTORY_SIZE) {
        const cutoff = this.tick - NET_HISTORY_SIZE;
        for (const k of this.netHistory.keys()) {
          if (k < cutoff) this.netHistory.delete(k);
        }
      }
    }

    _decayVisualOffsets(dt) {
      const decay = Math.exp(-dt * 22);
      for (const b of this.balls) {
        if (b.visOffX) {
          b.visOffX *= decay;
          if (Math.abs(b.visOffX) < 0.25) b.visOffX = 0;
        }
        if (b.visOffY) {
          b.visOffY *= decay;
          if (Math.abs(b.visOffY) < 0.25) b.visOffY = 0;
        }
      }
      for (const p of this.players.values()) {
        if (p.visOffX) {
          p.visOffX *= decay;
          if (Math.abs(p.visOffX) < 0.25) p.visOffX = 0;
        }
      }
    }

    _getBoardTemplateMap(boardNum) {
      if (!this._boardTemplateCache || this._boardTemplateCache.boardNum !== boardNum) {
        const meta = Levels.buildBoard(boardNum, null);
        const byKey = new Map();
        for (const br of meta.bricks) {
          byKey.set(br.row * 12 + br.col, br);
        }
        this._boardTemplateCache = { boardNum, meta, byKey };
      }
      return this._boardTemplateCache;
    }

    _applySnapshotState(snap, preserveVisualTrails = true) {
      const boardChanged = this.boardNum !== snap.boardNum;
      const tpl = this._getBoardTemplateMap(snap.boardNum);

      this.boardNum = snap.boardNum;
      this.levelMeta = tpl.meta;
      this.brickYOffset = snap.brickYOffset || 0;
      this.combo = snap.combo || 0;
      this.score = snap.score || 0;
      if (snap.peakScore) this.upgrades.recordScore(snap.peakScore);
      this.state = snap.state || 'playing';
      this.googolReached = Boolean(snap.googolReached);

      if (boardChanged) {
        this.iceTrails = [];
        this.frostClouds = [];
        this.particles = [];
        this.popups = [];
        this.shadowBalls = [];
      }

      // Reconstruct live bricks from deterministic pattern template + snapshot delta
      const prevBrickMap = new Map();
      for (const br of this.bricks) prevBrickMap.set(br.row * 12 + br.col, br);

      const nextBricks = [];
      for (let i = 0; i < snap.bricks.length; i++) {
        const sb = snap.bricks[i];
        const key = sb.row * 12 + sb.col;
        const base = tpl.byKey.get(key);
        if (!base) continue;
        const prev = prevBrickMap.get(key);
        nextBricks.push({
          ...base,
          y: base.y + this.brickYOffset,
          hp: sb.hp,
          frozenTimer: sb.frozenTimer,
          frozenMax: Math.max(sb.frozenTimer, prev?.frozenMax || 1.0),
          guaranteedPowerup: sb.guaranteedPowerup,
          hitFlash: prev ? prev.hitFlash : 0,
        });
      }
      this.bricks = nextBricks;

      // Sync players (preserve local player's predicted targetX for zero-latency feel!)
      const seenKeys = new Set();
      for (let i = 0; i < snap.players.length; i++) {
        const sp = snap.players[i];
        const key = `p_${sp.num}`;
        seenKeys.add(key);
        const existing = this.players.get(key);
        const isLocalRemote = sp.num === this.localRemotePlayerNum;
        if (existing) {
          if (!isLocalRemote || sp.frozenTimer > 0) {
            existing.x = sp.x;
            existing.vx = sp.vx;
            if (!isLocalRemote) existing.targetX = sp.x;
          }
          existing.y = sp.y;
          existing.laneIdx = sp.laneIdx;
          existing.width = sp.width;
          existing.wideDelta = sp.wideDelta;
          existing.laserLevel = sp.laserLevel;
          existing.laserCharge = sp.laserCharge;
          existing.laserChargeMax = sp.laserChargeMax;
          existing.frozenTimer = sp.frozenTimer;
          existing.ready = sp.ready;
          existing.inUpgrades = sp.inUpgrades;
          existing.color = sp.color;
        } else {
          this.players.set(key, {
            id: key,
            num: sp.num,
            name: `P${sp.num}`,
            color: sp.color,
            isLocal: isLocalRemote,
            isGamepad: false,
            ready: sp.ready,
            x: sp.x,
            targetX: sp.x,
            vx: sp.vx,
            laneIdx: sp.laneIdx,
            y: sp.y,
            width: sp.width,
            wideDelta: sp.wideDelta,
            widePickups: 0,
            laserLevel: sp.laserLevel,
            laserCharge: sp.laserCharge,
            laserChargeMax: sp.laserChargeMax,
            laserBurstQueue: [],
            flashTimer: 0,
            frozenTimer: sp.frozenTimer,
            actionHeld: false,
            inUpgrades: sp.inUpgrades,
            visOffX: 0,
          });
        }
      }
      for (const key of Array.from(this.players.keys())) {
        if (!seenKeys.has(key)) this.players.delete(key);
      }

      // Sync balls (match old balls by proximity + kind to preserve visual trails & contrails!)
      const usedOld = new Set();
      const nextBalls = [];
      for (let i = 0; i < snap.balls.length; i++) {
        const sb = snap.balls[i];
        let matched = null;
        let bestD = 90;
        if (preserveVisualTrails) {
          for (let j = 0; j < this.balls.length; j++) {
            if (usedOld.has(j)) continue;
            const ob = this.balls[j];
            if (ob.kind !== sb.kind) continue;
            const d = Math.hypot(ob.x - sb.x, ob.y - sb.y);
            if (d < bestD) {
              bestD = d;
              matched = { idx: j, ob };
            }
          }
        }
        if (matched) usedOld.add(matched.idx);
        nextBalls.push({
          kind: sb.kind,
          x: sb.x,
          y: sb.y,
          vx: sb.vx,
          vy: sb.vy,
          speed: sb.speed,
          r: sb.r,
          stuck: sb.stuck,
          stuckOwnerId: null,
          trail: matched ? matched.ob.trail : [],
          edgeTrail: matched ? matched.ob.edgeTrail : [],
          spin: sb.spin,
          rotAngle: sb.rotAngle,
          newAuraTimer: matched ? matched.ob.newAuraTimer : 0,
          returnsLeft: sb.returnsLeft,
          returning: sb.returning,
          returnTimer: sb.returnTimer,
          returnFromX: sb.returnFromX,
          returnTargetX: sb.returnTargetX,
          iceReflects: sb.iceReflects,
          iceTrailAccum: matched ? matched.ob.iceTrailAccum || 0 : 0,
          loopBounces: 0,
          loopPair: null,
          lastSurface: null,
          nonProductiveBounces: 0,
          visOffX: 0,
          visOffY: 0,
        });
      }
      this.balls = nextBalls;

      // Sync powerups
      this.powerups = snap.powerups.map((pu) => {
        const def = Levels.POWERUPS[pu.type] || Levels.POWERUPS.MULTI;
        return {
          type: def.id,
          label: def.label,
          color: def.color,
          bg: def.bg,
          x: pu.x,
          y: pu.y,
          vy: pu.vy,
          w: 24,
          h: 24,
        };
      });

      // Sync lasers
      this.lasers = snap.lasers.map((l) => ({
        x: l.x,
        y: l.y,
        vx: l.vx,
        vy: l.vy,
        color: l.color,
      }));

      // Sync energy wall
      if (snap.wallHp && snap.wallHp.length > 0) {
        this.wallSegments = snap.wallHp.map((hp, idx) => ({
          x: idx * WALL_SEG_W,
          w: WALL_SEG_W,
          hp,
          maxHp: WALL_MAX_HP,
          hitFlash: 0,
        }));
      } else {
        this.wallSegments = [];
      }
    }

    applyAuthoritativeSnapshot(snap, rttMs = 0) {
      if (!snap || snap.tick <= this.lastAuthTick) {
        return { rolledBack: false, reason: 'stale' };
      }
      this.lastAuthTick = snap.tick;
      this.netStats.snapshots += 1;
      this.netStats.lastSnapBytes = snap.byteLength || 0;

      // Desired client prediction lead = half RTT + 1 tick buffer (clamped to 1..20 ticks)
      const leadTicks = Math.max(1, Math.min(20, Math.ceil(((rttMs || 0) / 2) / (FIXED_DT * 1000)) + 1));
      const desiredTick = snap.tick + leadTicks;

      const hist = this.netHistory.get(snap.tick);
      let needsRollback = false;
      let reason = 'sync';

      if (!hist) {
        needsRollback = true;
        reason = 'init';
      } else if (hist.boardNum !== snap.boardNum) {
        needsRollback = true;
        reason = 'board';
      } else if (hist.balls.length !== snap.balls.length) {
        needsRollback = true;
        reason = 'ball_count';
      } else if (hist.powerupCount !== snap.powerups.length) {
        needsRollback = true;
        reason = 'powerup';
      } else {
        let snapBrickHp = 0;
        for (let i = 0; i < snap.bricks.length; i++) snapBrickHp += snap.bricks[i].hp || 0;
        const snapWallHp = snap.wallHp ? snap.wallHp.reduce((a, b) => a + b, 0) : 0;
        const snapLocal = snap.players.find((p) => p.num === this.localRemotePlayerNum);
        const snapLocalFrozen = snapLocal ? snapLocal.frozenTimer > 0.05 : false;

        if (hist.brickCount !== snap.bricks.length || hist.brickHpSum !== snapBrickHp) {
          needsRollback = true;
          reason = 'brick';
        } else if (hist.wallHpSum !== snapWallHp) {
          needsRollback = true;
          reason = 'wall';
        } else if (hist.localFrozen !== snapLocalFrozen) {
          needsRollback = true;
          reason = 'freeze';
        } else {
          // Compare each predicted ball against authoritative ball at tick snap.tick
          for (let i = 0; i < snap.balls.length; i++) {
            const sb = snap.balls[i];
            const hb = hist.balls[i];
            const posErr = Math.hypot(sb.x - hb.x, sb.y - hb.y);
            const velErr = Math.hypot(sb.vx - hb.vx, sb.vy - hb.vy);
            if (
              sb.kind !== hb.kind ||
              Math.abs(sb.r - hb.r) > 0.5 ||
              sb.stuck !== hb.stuck ||
              sb.returning !== hb.returning ||
              posErr > 2.5 ||
              velErr > 40
            ) {
              needsRollback = true;
              reason = posErr > 2.5 ? 'ball_pos' : 'ball_vel';
              break;
            }
          }
        }
      }

      // Fast path: prediction matched! Zero rollback needed — just sync non-physics metadata & remote paddles!
      if (!needsRollback) {
        this.score = snap.score;
        if (snap.peakScore) this.upgrades.recordScore(snap.peakScore);
        this.combo = snap.combo;
        this.state = snap.state;
        this.googolReached = Boolean(snap.googolReached);

        // Smoothly sync remote teammate paddles (leaving local player paddle untouched!)
        for (const sp of snap.players) {
          const p = this.players.get(`p_${sp.num}`);
          if (!p) continue;
          p.laserLevel = sp.laserLevel;
          p.laserCharge = sp.laserCharge;
          p.laserChargeMax = sp.laserChargeMax;
          p.inUpgrades = sp.inUpgrades;
          p.ready = sp.ready;
          p.color = sp.color;
          p.y = sp.y;
          p.laneIdx = sp.laneIdx;
          p.wideDelta = sp.wideDelta;
          if (sp.num !== this.localRemotePlayerNum) {
            const prevVisX = p.x + (p.visOffX || 0);
            const predX = sp.x + sp.vx * (leadTicks * FIXED_DT * 0.45);
            p.x = Math.max(p.width / 2, Math.min(W - p.width / 2, predX));
            p.vx = sp.vx;
            const errX = prevVisX - p.x;
            p.visOffX = Math.abs(errX) < 42 ? errX : 0;
          }
        }
        // Gently nudge clock if drifted far from desired lead
        if (Math.abs(this.tick - desiredTick) > 6) {
          this.tick = desiredTick;
        }
        return { rolledBack: false, reason: 'predicted' };
      }

      // --- TAILORED ROLLBACK & FAST-FORWARD RE-SIMULATION ---
      // 1) Capture pre-rollback rendered positions so we can visually blend micro-corrections!
      const preBalls = this.balls.map((b) => ({
        kind: b.kind,
        x: b.x + (b.visOffX || 0),
        y: b.y + (b.visOffY || 0),
      }));
      const prePaddles = new Map();
      for (const [k, p] of this.players.entries()) {
        prePaddles.set(k, p.x + (p.visOffX || 0));
      }

      // 2) Rewind to exact authoritative state at snap.tick
      const preserveTrails = hist && hist.boardNum === snap.boardNum;
      this._applySnapshotState(snap, preserveTrails);
      const targetTick = Math.abs(this.tick - desiredTick) > 10 ? desiredTick : Math.max(this.tick, desiredTick);
      const steps = Math.max(0, Math.min(24, targetTick - snap.tick));
      this.tick = snap.tick;

      // 3) Deterministically fast-forward silently from snap.tick -> targetTick replaying local inputs!
      this.inRollback = true;
      this.sfx = this._silentSfx;
      try {
        let lastKnownInput = null;
        for (let s = 1; s <= steps; s++) {
          const replayTick = snap.tick + s;
          const inp = this.localInputHistory.get(replayTick) || lastKnownInput;
          if (inp) {
            lastKnownInput = inp;
            if (this.localRemotePlayerNum !== null) {
              const localKey = `p_${this.localRemotePlayerNum}`;
              if (this.players.has(localKey)) {
                this.setPlayerInput(localKey, inp.normX, inp.flags);
              }
            }
          }
          this.update(FIXED_DT);
          this._recordNetHistory();
        }
      } finally {
        this.sfx = this._realSfx;
        this.inRollback = false;
      }

      // 4) Compute smooth visual offsets (no snapping!) when correction is small (< 42px)
      if (preserveTrails && reason !== 'init' && reason !== 'board') {
        const usedPre = new Set();
        for (const b of this.balls) {
          let best = null;
          let bestD = 42;
          for (let j = 0; j < preBalls.length; j++) {
            if (usedPre.has(j) || preBalls[j].kind !== b.kind) continue;
            const d = Math.hypot(preBalls[j].x - b.x, preBalls[j].y - b.y);
            if (d < bestD) {
              bestD = d;
              best = { idx: j, pb: preBalls[j] };
            }
          }
          if (best) {
            usedPre.add(best.idx);
            b.visOffX = best.pb.x - b.x;
            b.visOffY = best.pb.y - b.y;
          }
        }
        for (const [k, p] of this.players.entries()) {
          if (p.num === this.localRemotePlayerNum) continue;
          const prevX = prePaddles.get(k);
          if (typeof prevX === 'number') {
            const dx = prevX - p.x;
            p.visOffX = Math.abs(dx) < 42 ? dx : 0;
          }
        }
      }

      this.netStats.rollbacks += 1;
      this.netStats.lastRollbackTicks = steps;
      this.netStats.lastReason = reason;
      return { rolledBack: true, steps, reason };
    }
  }

  global.GoogolBonkGame = GoogolBonkGame;
})(window);
