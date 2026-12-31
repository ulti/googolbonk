// 500-Pattern Fixed Cycle Board Builder + Powerup Seeding for GoogolBonk
(function (global) {
  const COLS = 12;
  const ROWS = 10;
  const BRICK_W = 46;
  const BRICK_H = 18;
  const GAP_X = 4;
  const GAP_Y = 4;
  const MARGIN_X = 22;
  const TOP_Y = 46;

  const CELL_COLORS = {
    '1': '#e62020',
    '2': '#ff7f00',
    '3': '#f2d600',
    '4': '#20c020',
    '5': '#00b8d4',
    '6': '#cc33ff',
  };

  // Weighted powerup pool: 10 BALL : 1 LAVA, ICE = BOOM = LASER = LAVA, WALL = 1/10 LAVA
  const POWERUPS = {
    MULTI: { id: 'MULTI', label: 'B+', color: '#00e5ff', bg: '#003855', weight: 100 },
    WIDE:  { id: 'WIDE',  label: 'W',  color: '#24e030', bg: '#0b3d10', weight: 25  },
    LAVA:  { id: 'LAVA',  label: 'F',  color: '#ff5500', bg: '#4d1400', weight: 10  },
    ICE:   { id: 'ICE',   label: 'I',  color: '#8cf4ff', bg: '#0b2d45', weight: 10  },
    BOOM:  { id: 'BOOM',  label: 'R',  color: '#ffe600', bg: '#3e3000', weight: 10  },
    LASER: { id: 'LASER', label: 'L',  color: '#ff33aa', bg: '#470930', weight: 10  },
    WALL:  { id: 'WALL',  label: 'S',  color: '#66d9ff', bg: '#0c2648', weight: 1   },
  };

  const FALLBACK_PATTERN = {
    name: 'Classic Prism',
    grid: [
      '111111111111',
      '222222222222',
      '333333333333',
      '444444444444',
      '555555555555',
      '............',
      '............',
      '............',
      '............',
      '............',
    ],
  };

  function pickWeightedPowerup(allowedIds) {
    if (!allowedIds || allowedIds.length === 0) return null;
    let total = 0;
    for (const id of allowedIds) {
      if (POWERUPS[id]) total += POWERUPS[id].weight;
    }
    if (total <= 0) return null;
    let r = Math.random() * total;
    for (const id of allowedIds) {
      const def = POWERUPS[id];
      if (!def) continue;
      r -= def.weight;
      if (r <= 0) return id;
    }
    return allowedIds[allowedIds.length - 1];
  }

  function makeBrick(col, row, opts = {}) {
    return {
      col,
      row,
      x: MARGIN_X + col * (BRICK_W + GAP_X),
      y: TOP_Y + row * (BRICK_H + GAP_Y),
      w: BRICK_W,
      h: BRICK_H,
      hp: opts.hp ?? 1,
      maxHp: opts.hp ?? 1,
      steel: Boolean(opts.steel),
      indestructible: Boolean(opts.indestructible),
      color: opts.color || '#e62020',
      points: opts.points ?? (opts.steel ? 200 : 100),
      moveSpeed: opts.moveSpeed || 0,
      guaranteedPowerup: opts.guaranteedPowerup || null,
      hitFlash: 0,
      frozenTimer: 0,
      frozenMax: 0,
    };
  }

  function getPatternList() {
    const list = global.BonkPatterns;
    if (Array.isArray(list) && list.length > 0) return list;
    return [FALLBACK_PATTERN];
  }

  function buildBoard(boardNum, gridPowerupCounts = null) {
    const num = Math.max(1, Math.floor(boardNum || 1));
    const patterns = getPatternList();
    const patIdx = (num - 1) % patterns.length;
    const pat = patterns[patIdx] || FALLBACK_PATTERN;
    const bricks = [];

    const baseHp = 1 + Math.floor((num - 1) / 3);
    const steelHp = baseHp + 2 + Math.floor((num - 1) / 4);

    for (let r = 0; r < Math.min(ROWS, pat.grid.length); r++) {
      const line = pat.grid[r];
      for (let c = 0; c < Math.min(COLS, line.length); c++) {
        const ch = line[c];
        if (ch === '.') continue;
        if (ch === 'I') {
          bricks.push(
            makeBrick(c, r, {
              hp: 999,
              indestructible: true,
              steel: true,
              color: '#6e7682',
              points: 0,
            })
          );
        } else if (ch === 'S') {
          bricks.push(
            makeBrick(c, r, {
              hp: steelHp,
              steel: true,
              color: '#b8b8c0',
              points: 200 + (num - 1) * 15,
            })
          );
        } else {
          const color = CELL_COLORS[ch] || CELL_COLORS['1'];
          const rowBonus = Math.max(1, ROWS - r) * 15;
          bricks.push(
            makeBrick(c, r, {
              hp: baseHp,
              color,
              points: 80 + rowBonus + (num - 1) * 10,
            })
          );
        }
      }
    }

    // Seed guaranteed powerups purchased via cooperative upgrades into distinct destructible bricks
    if (gridPowerupCounts) {
      const queue = [];
      const order = ['MULTI', 'WIDE', 'LAVA', 'ICE', 'BOOM', 'LASER', 'WALL'];
      for (const pid of order) {
        const cnt = Math.max(0, Math.floor(gridPowerupCounts[pid] || 0));
        for (let k = 0; k < cnt; k++) queue.push(pid);
      }
      if (queue.length > 0) {
        const candidates = bricks.filter((b) => !b.indestructible && !b.guaranteedPowerup);
        // Fisher-Yates shuffle for fair spatial distribution across the pattern
        for (let i = candidates.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          const tmp = candidates[i];
          candidates[i] = candidates[j];
          candidates[j] = tmp;
        }
        for (let i = 0; i < Math.min(queue.length, candidates.length); i++) {
          candidates[i].guaranteedPowerup = queue[i];
        }
      }
    }

    const baseSpeed = Math.min(445, 310 + Math.min(22, num - 1) * 6);
    const powerupPool =
      num === 1
        ? []
        : num === 2
          ? ['MULTI', 'WIDE']
          : num === 3
            ? ['MULTI', 'WIDE', 'LAVA', 'ICE']
            : ['MULTI', 'WIDE', 'LAVA', 'ICE', 'BOOM', 'LASER', 'WALL'];

    return {
      num,
      patternIndex: patIdx,
      patternTotal: patterns.length,
      title: pat.name || `Grid ${num}`,
      baseSpeed,
      powerupChance: num === 1 ? 0 : Math.min(0.42, 0.24 + Math.min(10, num - 2) * 0.018),
      powerupPool,
      descendInterval: num >= 6 ? Math.max(11, 20 - Math.floor((num - 6) / 3)) : 0,
      bricks,
    };
  }

  global.BonkLevels = {
    COLS,
    ROWS,
    BRICK_W,
    BRICK_H,
    GAP_X,
    GAP_Y,
    MARGIN_X,
    TOP_Y,
    POWERUPS,
    pickWeightedPowerup,
    buildBoard,
    buildLevel: buildBoard, // alias
  };
})(window);
