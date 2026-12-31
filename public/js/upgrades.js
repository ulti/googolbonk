// Cooperative Incremental Upgrade Tree for GoogolBonk — Tuned 7-Era Progression (0 -> 1e100)
(function (global) {
  const GOOGOL = 1e100;

  function formatPoints(n) {
    if (!Number.isFinite(n)) return 'MAX';
    if (n < 1e10) return Math.floor(n).toLocaleString('en-US');
    const exp = Math.floor(Math.log10(n));
    const mant = n / Math.pow(10, exp);
    return `${mant.toFixed(2)}e${exp}`;
  }

  function niceRound(n) {
    if (!Number.isFinite(n)) return Infinity;
    if (n < 1000) return Math.round(n / 10) * 10;
    const exp = Math.floor(Math.log10(n));
    const pow = Math.pow(10, exp - 1);
    return Math.round(n / pow) * pow;
  }

  // Super-exponential cost curves + peak-income unlock thresholds across all 7 eras:
  //   cost(lv) = niceRound(baseCost * costMult^lv * accel^(lv*(lv-1)/2))
  // Keeps every category (Core, Powerups, Wide, Econ, Shadow) meaningful from Board #1 all the way to 1e100!
  const DEFS = [
    // --- CORE TAB ---
    {
      id: 'basePaddle',
      tab: 'core',
      name: 'Base Width',
      baseCost: 6e3,
      costMult: 4.5,
      accel: 2.35,
      maxLevel: 12,
      unlockAt: 0,
      stat: (lv) => `${86 + lv * 10}px`,
    },
    {
      id: 'ballPower',
      tab: 'core',
      name: 'Ball Power',
      baseCost: 1.2e4,
      costMult: 5.0,
      accel: 2.15,
      maxLevel: 15,
      unlockAt: 0,
      stat: (lv) => `${1 + lv} dmg`,
    },
    {
      id: 'wideGain',
      tab: 'core',
      name: 'Wide Gain',
      baseCost: 3.5e4,
      costMult: 6.0,
      accel: 2.85,
      maxLevel: 10,
      unlockAt: 1.2e4,
      stat: (lv) => `+${Math.round(lv * 20)}%`,
    },
    {
      id: 'wideGuard',
      tab: 'core',
      name: 'Wide Guard',
      baseCost: 6e4,
      costMult: 10,
      accel: 6.5,
      maxLevel: 6,
      unlockAt: 2e4,
      stat: (lv) => `-${Math.round((1 - Math.max(0.25, 1 - lv * 0.125)) * 100)}% loss`,
    },
    {
      id: 'startBall',
      tab: 'core',
      name: 'Start Balls',
      baseCost: 2.5e5,
      costMult: 22,
      accel: 5.8,
      maxLevel: 8,
      unlockAt: 6e4,
      stat: (lv) => {
        if (lv === 0) return '1 Normal';
        if (lv === 1) return '2 Normal';
        if (lv === 2) return '1 Normal + 1 Lava';
        if (lv === 3) return '2 Normal + 1 Lava';
        if (lv === 4) return '1 Normal + 1 Lava + 1 Boom';
        return `${lv - 2} Normal + 1 Lava + 1 Boom`;
      },
    },
    {
      id: 'lavaPower',
      tab: 'core',
      name: 'Lava Power',
      baseCost: 4e6,
      costMult: 6.0,
      accel: 2.2,
      maxLevel: 15,
      unlockAt: 1e6,
      stat: (lv) => `${2 + lv * 2} dmg`,
    },
    {
      id: 'startLasers',
      tab: 'core',
      name: 'Start Lasers',
      baseCost: 2e7,
      costMult: 35,
      accel: 6.5,
      maxLevel: 8,
      unlockAt: 5e6,
      stat: (lv) => (lv === 0 ? 'None' : `Lv.${lv}`),
    },
    {
      id: 'boomPower',
      tab: 'core',
      name: 'Boom Power',
      baseCost: 8e7,
      costMult: 6.5,
      accel: 2.25,
      maxLevel: 15,
      unlockAt: 2e7,
      stat: (lv) => `${5 + lv * 4} dmg`,
    },
    {
      id: 'iceRadius',
      tab: 'core',
      name: 'Frost Radius',
      baseCost: 1.8e6,
      costMult: 7.5,
      accel: 2.8,
      maxLevel: 10,
      unlockAt: 4e5,
      stat: (lv) => `${23 + lv * 8}px`,
    },
    {
      id: 'iceDuration',
      tab: 'core',
      name: 'Freeze Time',
      baseCost: 2.4e6,
      costMult: 8.0,
      accel: 2.9,
      maxLevel: 10,
      unlockAt: 6e5,
      stat: (lv) => `${(1.0 + lv * 0.5).toFixed(1)}s`,
    },
    {
      id: 'iceDamage',
      tab: 'core',
      name: 'Frost Shatter',
      baseCost: 3.5e6,
      costMult: 7.0,
      accel: 2.4,
      maxLevel: 12,
      unlockAt: 8e5,
      stat: (lv) => `${(2.0 + lv * 0.5).toFixed(1)}x dmg`,
    },
    {
      id: 'icePaddleThaw',
      tab: 'core',
      name: 'Thermal Grip',
      baseCost: 2.2e6,
      costMult: 8.5,
      accel: 3.2,
      maxLevel: 8,
      unlockAt: 5e5,
      stat: (lv) => `${Math.max(0.2, 1.0 - lv * 0.1).toFixed(1)}s freeze`,
    },
    {
      id: 'iceMaxGrowth',
      tab: 'core',
      name: 'Glacier Cap',
      baseCost: 6e6,
      costMult: 45,
      accel: 12,
      maxLevel: 2,
      unlockAt: 1.5e6,
      stat: (lv) => `${3 + lv} max`,
    },

    // --- POWERUPS IN STARTING GRID TAB ---
    {
      id: 'gridMulti',
      tab: 'powerups',
      name: 'Extra Ball Bricks',
      baseCost: 1e4,
      costMult: 5.5,
      accel: 2.45,
      maxLevel: 12,
      unlockAt: 0,
      stat: (lv) => `${lv} in grid`,
    },
    {
      id: 'gridWide',
      tab: 'powerups',
      name: 'Wide Bricks',
      baseCost: 3e4,
      costMult: 5.5,
      accel: 2.45,
      maxLevel: 12,
      unlockAt: 1e4,
      stat: (lv) => `${lv} in grid`,
    },
    {
      id: 'gridLava',
      tab: 'powerups',
      name: 'Lava Bricks',
      baseCost: 1.2e6,
      costMult: 8.5,
      accel: 3.1,
      maxLevel: 10,
      unlockAt: 3e5,
      stat: (lv) => `${lv} in grid`,
    },
    {
      id: 'gridIce',
      tab: 'powerups',
      name: 'Ice Bricks',
      baseCost: 1.5e6,
      costMult: 8.5,
      accel: 3.1,
      maxLevel: 10,
      unlockAt: 3.5e5,
      stat: (lv) => `${lv} in grid`,
    },
    {
      id: 'gridLaser',
      tab: 'powerups',
      name: 'Laser Bricks',
      baseCost: 8e6,
      costMult: 9.5,
      accel: 3.2,
      maxLevel: 10,
      unlockAt: 2e6,
      stat: (lv) => `${lv} in grid`,
    },
    {
      id: 'gridBoom',
      tab: 'powerups',
      name: 'Boomerang Bricks',
      baseCost: 4e7,
      costMult: 11,
      accel: 3.3,
      maxLevel: 10,
      unlockAt: 1e7,
      stat: (lv) => `${lv} in grid`,
    },
    {
      id: 'gridWall',
      tab: 'powerups',
      name: 'Wall Bricks',
      baseCost: 2e8,
      costMult: 18,
      accel: 4.8,
      maxLevel: 8,
      unlockAt: 5e7,
      stat: (lv) => `${lv} in grid`,
    },

    // --- WIDE TREES TAB (two mutually independent trees; only ONE active at a time!) ---
    {
      id: 'wideMaxTree',
      tab: 'wide',
      tree: 'max',
      name: 'Expand Ceiling',
      baseCost: 6e4,
      costMult: 7.5,
      accel: 3.1,
      maxLevel: 10,
      unlockAt: 2e4,
      stat: (lv) => `+${lv * 40} max / -${lv * 6} min`,
    },
    {
      id: 'wideMinTree',
      tab: 'wide',
      tree: 'min',
      name: 'Raise Floor',
      baseCost: 6e4,
      costMult: 7.5,
      accel: 3.1,
      maxLevel: 10,
      unlockAt: 2e4,
      stat: (lv) => `+${lv * 10} min / -${lv * 18} max`,
    },

    // --- ECONOMY TAB ---
    {
      id: 'bonkMult',
      tab: 'econ',
      name: 'Bonk Multiplier',
      baseCost: 8e3,
      costMult: 5.8,
      accel: 1.045,
      maxLevel: 40,
      unlockAt: 0,
      stat: (lv) => `x${formatPoints(Math.pow(3, lv))}`,
    },
    {
      id: 'gridMult',
      tab: 'econ',
      name: 'Board Scaling',
      baseCost: 7.5e4,
      costMult: 8.5,
      accel: 1.1,
      maxLevel: 25,
      unlockAt: 2.5e4,
      stat: (lv) => (lv === 0 ? 'x1.00' : `^${(lv * 0.65).toFixed(2)} brd`),
    },
    {
      id: 'comboSurge',
      tab: 'econ',
      name: 'Combo Surge',
      baseCost: 5e5,
      costMult: 11,
      accel: 1.16,
      maxLevel: 20,
      unlockAt: 1.5e5,
      stat: (lv) => `+${lv * 22}%/hit`,
    },
    {
      id: 'unlockShadow',
      tab: 'econ',
      name: 'Shadow Balls',
      baseCost: 5e11,
      costMult: 1,
      accel: 1,
      maxLevel: 1,
      unlockAt: 5e10,
      stat: (lv) => (lv ? 'Unlocked' : 'Locked'),
    },
    {
      id: 'hyperBonk',
      tab: 'econ',
      name: 'Hyper Bonk',
      baseCost: 5e19,
      costMult: 2.2e3,
      accel: 1.04,
      maxLevel: 24,
      unlockAt: 5e17,
      stat: (lv) => `x${formatPoints(Math.pow(6e2, lv))}`,
    },

    // --- SHADOW SUB-TREE (revealed once Shadow Balls unlocked!) ---
    {
      id: 'shadowMult',
      tab: 'shadow',
      name: 'Shadow Value',
      baseCost: 1.5e12,
      costMult: 8.5,
      accel: 1.055,
      maxLevel: 40,
      unlockAt: 0,
      requires: (levels) => (levels.unlockShadow || 0) >= 1,
      stat: (lv) => `x${formatPoints(Math.pow(5, lv))}`,
    },
    {
      id: 'shadowDuration',
      tab: 'shadow',
      name: 'Shadow Duration',
      baseCost: 4e12,
      costMult: 18,
      accel: 2.2,
      maxLevel: 12,
      unlockAt: 0,
      requires: (levels) => (levels.unlockShadow || 0) >= 1,
      stat: (lv) => `${(1.0 + lv * 0.45).toFixed(2)}s`,
    },
    {
      id: 'shadowReflectSpawn',
      tab: 'shadow',
      name: 'On Reflect Spawn',
      baseCost: 1.2e13,
      costMult: 40,
      accel: 3.6,
      maxLevel: 8,
      unlockAt: 0,
      requires: (levels) => (levels.unlockShadow || 0) >= 1,
      stat: (lv) => `${1 + lv}`,
    },
    {
      id: 'shadowBreakSpawn',
      tab: 'shadow',
      name: 'On Break Spawn',
      baseCost: 3e13,
      costMult: 48,
      accel: 3.8,
      maxLevel: 8,
      unlockAt: 0,
      requires: (levels) => (levels.unlockShadow || 0) >= 1,
      stat: (lv) => `${1 + lv}`,
    },
    {
      id: 'shadowHitSpawn',
      tab: 'shadow',
      name: 'On Hit Spawn',
      baseCost: 2e15,
      costMult: 150,
      accel: 5.8,
      maxLevel: 6,
      unlockAt: 4e14,
      requires: (levels) => (levels.unlockShadow || 0) >= 1,
      stat: (lv) => `${lv}`,
    },
    {
      id: 'shadowEcho',
      tab: 'shadow',
      name: 'Shadow Echo',
      baseCost: 2e20,
      costMult: 220,
      accel: 3.0,
      maxLevel: 10,
      unlockAt: 2e19,
      requires: (levels) => (levels.unlockShadow || 0) >= 1,
      stat: (lv) => `${Math.min(100, lv * 10)}%`,
    },
    {
      id: 'shadowSingularity',
      tab: 'shadow',
      name: 'Shadow Singularity',
      baseCost: 5e36,
      costMult: 4.5e4,
      accel: 1.05,
      maxLevel: 20,
      unlockAt: 5e34,
      requires: (levels) => (levels.unlockShadow || 0) >= 1,
      stat: (lv) => `x${formatPoints(Math.pow(1.4e4, lv))}`,
    },
  ];

  const DEF_MAP = new Map(DEFS.map((d) => [d.id, d]));

  class UpgradeState {
    constructor(persist = true) {
      this.persist = persist;
      this.levels = {};
      for (const d of DEFS) this.levels[d.id] = 0;
      this.activeWideTree = 'max'; // 'max' | 'min'
      this.peakScore = 0;
      if (this.persist) this.load();
    }

    getLevel(id) {
      return this.levels[id] || 0;
    }

    recordScore(score) {
      if (typeof score !== 'number' || !Number.isFinite(score) || score <= this.peakScore) return false;
      const prevVis = this.getVisibleCount();
      this.peakScore = score;
      const nextVis = this.getVisibleCount();
      if (nextVis !== prevVis) {
        if (this.persist) this.save();
        return true; // Newly unlocked upgrade(s) discovered!
      }
      return false;
    }

    getCost(id) {
      const def = DEF_MAP.get(id);
      if (!def) return Infinity;
      const lv = this.getLevel(id);
      if (lv >= def.maxLevel) return Infinity;
      const accel = def.accel || 1;
      const raw = def.baseCost * Math.pow(def.costMult, lv) * Math.pow(accel, (lv * (lv - 1)) / 2);
      return niceRound(raw);
    }

    isVisible(id) {
      const def = DEF_MAP.get(id);
      if (!def) return false;
      if (def.requires && !def.requires(this.levels)) return false;
      if ((this.levels[id] || 0) > 0) return true;
      if (def.unlockAt && this.peakScore < def.unlockAt) return false;
      return true;
    }

    getVisibleCount() {
      let n = 0;
      for (const d of DEFS) {
        if (this.isVisible(d.id)) n++;
      }
      return n;
    }

    isTabVisible(tab) {
      for (const d of DEFS) {
        if (d.tab === tab && this.isVisible(d.id)) return true;
      }
      return false;
    }

    canAfford(id, points) {
      if (!this.isVisible(id)) return false;
      const cost = this.getCost(id);
      return Number.isFinite(cost) && points >= cost;
    }

    canAffordAny(points) {
      for (const d of DEFS) {
        if (this.canAfford(d.id, points)) return true;
      }
      return false;
    }

    buy(id, spendFn) {
      const def = DEF_MAP.get(id);
      if (!def || !this.isVisible(id)) return false;
      const cost = this.getCost(id);
      if (!Number.isFinite(cost)) return false;
      if (!spendFn(cost)) return false;
      this.levels[id] = this.getLevel(id) + 1;
      if (this.persist) this.save();
      return true;
    }

    setActiveWideTree(tree) {
      if (tree === 'max' || tree === 'min') {
        this.activeWideTree = tree;
        if (this.persist) this.save();
      }
    }

    serialize() {
      return {
        levels: { ...this.levels },
        activeWideTree: this.activeWideTree,
        peakScore: this.peakScore,
      };
    }

    applySnapshot(snap) {
      if (!snap) return;
      if (snap.levels) {
        for (const d of DEFS) {
          const val = snap.levels[d.id];
          this.levels[d.id] = typeof val === 'number' ? Math.max(0, Math.min(d.maxLevel, Math.floor(val))) : 0;
        }
      }
      if (snap.activeWideTree === 'max' || snap.activeWideTree === 'min') {
        this.activeWideTree = snap.activeWideTree;
      }
      if (typeof snap.peakScore === 'number' && Number.isFinite(snap.peakScore)) {
        this.peakScore = Math.max(0, snap.peakScore);
      }
    }

    // Derived physical & economic stats used by the engine
    getBaseWidth() {
      return 86 + this.getLevel('basePaddle') * 10;
    }

    getWideBounds() {
      const rawBase = this.getBaseWidth();
      let minW = Math.max(40, rawBase - 26);
      let maxW = 240 + this.getLevel('basePaddle') * 8;

      if (this.activeWideTree === 'max') {
        const lv = this.getLevel('wideMaxTree');
        maxW += lv * 40;
        minW = Math.max(24, minW - lv * 6);
      } else {
        const lv = this.getLevel('wideMinTree');
        minW = Math.min(200, minW + lv * 10);
        maxW = Math.max(minW + 24, maxW - lv * 18);
      }
      const base = Math.max(minW, Math.min(maxW, rawBase));
      return { base, minW, maxW: Math.max(maxW, base + 12) };
    }

    getWideGainStep() {
      return 34 * (1 + this.getLevel('wideGain') * 0.2);
    }

    getWideLossAmount() {
      return Math.max(0.25, 1 - this.getLevel('wideGuard') * 0.125);
    }

    getGridPowerupCounts() {
      return {
        MULTI: this.getLevel('gridMulti'),
        WIDE: this.getLevel('gridWide'),
        LAVA: this.getLevel('gridLava'),
        ICE: this.getLevel('gridIce'),
        BOOM: this.getLevel('gridBoom'),
        LASER: this.getLevel('gridLaser'),
        WALL: this.getLevel('gridWall'),
      };
    }

    getIceFrostRadius() {
      return 23 + this.getLevel('iceRadius') * 8;
    }

    getIceFreezeDuration() {
      return 1.0 + this.getLevel('iceDuration') * 0.5;
    }

    getIceDamageMult() {
      return 2.0 + this.getLevel('iceDamage') * 0.5;
    }

    getIcePaddleFreezeDuration() {
      return Math.max(0.2, 1.0 - this.getLevel('icePaddleThaw') * 0.1);
    }

    getIceMaxGrowth() {
      return 3 + this.getLevel('iceMaxGrowth');
    }

    getBallDamage(kind) {
      if (kind === 'boomerang') return 5 + this.getLevel('boomPower') * 4;
      if (kind === 'lava') return 2 + this.getLevel('lavaPower') * 2;
      return 1 + this.getLevel('ballPower');
    }

    getStartLaserLevel() {
      return this.getLevel('startLasers');
    }

    getPointMultiplier(boardNum, combo, isShadow) {
      let mult = Math.pow(3.0, this.getLevel('bonkMult'));
      const gridLv = this.getLevel('gridMult');
      if (gridLv > 0) {
        const boardFactor = 1 + Math.min(40, Math.max(1, boardNum)) * 0.14;
        mult *= Math.pow(boardFactor, gridLv * 0.65);
      }
      const comboLv = this.getLevel('comboSurge');
      if (comboLv > 0 && combo > 1) {
        mult *= 1 + Math.min(200, combo - 1) * 0.22 * comboLv;
      }
      const hyperLv = this.getLevel('hyperBonk');
      if (hyperLv > 0) {
        mult *= Math.pow(6e2, hyperLv);
      }
      if (isShadow) {
        mult *= Math.pow(5.0, this.getLevel('shadowMult'));
        const singLv = this.getLevel('shadowSingularity');
        if (singLv > 0) mult *= Math.pow(1.4e4, singLv);
      }
      return mult;
    }

    isShadowUnlocked() {
      return this.getLevel('unlockShadow') >= 1;
    }

    getShadowOnReflect() {
      return this.isShadowUnlocked() ? 1 + this.getLevel('shadowReflectSpawn') : 0;
    }

    getShadowOnBreak() {
      return this.isShadowUnlocked() ? 1 + this.getLevel('shadowBreakSpawn') : 0;
    }

    getShadowOnHit() {
      return this.isShadowUnlocked() ? this.getLevel('shadowHitSpawn') : 0;
    }

    getShadowDuration() {
      return 1.0 + this.getLevel('shadowDuration') * 0.45;
    }

    getShadowEchoChance() {
      return Math.min(1, this.getLevel('shadowEcho') * 0.1);
    }

    resetAll() {
      for (const d of DEFS) this.levels[d.id] = 0;
      this.activeWideTree = 'max';
      this.peakScore = 0;
      if (this.persist) this.save();
    }

    save() {
      try {
        localStorage.setItem(
          'googolbonk_upgrades_v3',
          JSON.stringify({
            levels: this.levels,
            activeWideTree: this.activeWideTree,
            peakScore: this.peakScore,
          })
        );
      } catch {}
    }

    load() {
      try {
        const raw = localStorage.getItem('googolbonk_upgrades_v3');
        if (!raw) return;
        const parsed = JSON.parse(raw);
        this.applySnapshot(parsed);
      } catch {}
    }
  }

  global.BonkUpgrades = {
    GOOGOL,
    DEFS,
    DEF_MAP,
    formatPoints,
    niceRound,
    UpgradeState,
  };
})(window);
