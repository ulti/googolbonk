// Builds non-antialiased TrueType fonts from Wine's clean-room LGPL-2.1+ sserife bitmap source:
//   Source: public/fonts/src/ms_sans_serif.sfd (Copyright (C) 2004 Huw D M Davies, Dmitry Timoshkov, LGPL-2.1+)
//   Output:
//     public/fonts/wine-sserife-8pt.ttf       (Regular, 1300 UPM -> exact 1:1 pixels at font-size: 13px)
//     public/fonts/wine-sserife-8pt-bold.ttf  (Bold, classic 1px horizontal smear bold)

const fs = require('fs');
const path = require('path');

const SFD_PATH = path.join(__dirname, '..', 'public', 'fonts', 'src', 'ms_sans_serif.sfd');
const PX = 100;

// Extra UI symbols not in sserife bitmap strike (aligned to exact 13px height / 11px ascent, baseline y=0)
const EXTRA_SYMBOLS = {
  0x25b6: { w: 6, rows: ['......', '......', '#.....', '##....', '###...', '####..', '###...', '##....', '#.....', '......', '......', '......', '......'] }, // ▶
  0x25c0: { w: 6, rows: ['......', '......', '...#..', '..##..', '.###..', '####..', '.###..', '..##..', '...#..', '......', '......', '......', '......'] }, // ◀
  0x25a0: { w: 7, rows: ['.......', '.......', '.......', '#####..', '#####..', '#####..', '#####..', '#####..', '.......', '.......', '.......', '.......', '.......'] }, // ■
  0x25a1: { w: 7, rows: ['.......', '.......', '.......', '#####..', '#...#..', '#...#..', '#...#..', '#####..', '.......', '.......', '.......', '.......', '.......'] }, // □
  0x2665: { w: 8, rows: ['........', '........', '.##.##..', '#######.', '#######.', '.#####..', '..###...', '...#....', '........', '........', '........', '........', '........'] }, // ♥
  0x2713: { w: 8, rows: ['........', '........', '......#.', '.....#..', '....#...', '#..#....', '.##.....', '........', '........', '........', '........', '........', '........'] }, // ✓
  0x2014: { w: 9, rows: ['.........', '.........', '.........', '.........', '.........', '########.', '.........', '.........', '.........', '.........', '.........', '.........', '.........'] }, // —
};

function decodeAscii85(str) {
  const out = [];
  let i = 0;
  while (i < str.length) {
    const ch = str[i];
    if (ch === ' ' || ch === '\t') {
      i++;
      continue;
    }
    if (ch === 'z') {
      out.push(0, 0, 0, 0);
      i++;
      continue;
    }
    const chunk = str.slice(i, i + 5);
    i += chunk.length;
    let val = 0;
    const pad = 5 - chunk.length;
    for (let j = 0; j < chunk.length; j++) {
      val = val * 85 + (chunk.charCodeAt(j) - 33);
    }
    for (let j = 0; j < pad; j++) val = val * 85 + 84;
    const bytes = [(val >>> 24) & 255, (val >>> 16) & 255, (val >>> 8) & 255, val & 255];
    for (let j = 0; j < 4 - pad; j++) out.push(bytes[j]);
  }
  return Buffer.from(out);
}

function parseWineSfd13px(sfdPath) {
  const txt = fs.readFileSync(sfdPath, 'utf8');
  const lines = txt.split(/\r?\n/);

  const gidToUnicode = new Map();
  for (const l of lines) {
    if (l.startsWith('Encoding:')) {
      const parts = l.split(/\s+/);
      const uni = Number(parts[2]);
      const gid = Number(parts[3]);
      if (uni >= 0 && uni <= 0xffff && Number.isFinite(gid)) {
        gidToUnicode.set(gid, uni);
      }
    }
  }

  const bfIdx = lines.findIndex((l) => l.startsWith('BitmapFont: 13 '));
  if (bfIdx < 0) throw new Error('Could not find 13px BitmapFont strike in ' + sfdPath);

  const bfHeader = lines[bfIdx].split(/\s+/);
  const pixH = Number(bfHeader[1]) || 13;
  const ascent = Number(bfHeader[3]) || 11;

  // Each glyph stored as { w, pixels: Array<{x, y}> } where y=0 is baseline row (ascent-1 down to -descent)
  const glyphs = new Map();
  for (let i = bfIdx + 1; i < lines.length; i++) {
    const l = lines[i];
    if (l.startsWith('EndBitmapFont')) break;
    if (!l.startsWith('BDFChar:')) continue;

    const parts = l.split(/\s+/);
    const gid = Number(parts[1]);
    const w = Number(parts[3]);
    const xmin = Number(parts[4]);
    const xmax = Number(parts[5]);
    const ymin = Number(parts[6]);
    const ymax = Number(parts[7]);

    // FontForge may wrap long ASCII85 payloads across multiple lines until next BDFChar/EndBitmapFont
    let b85 = '';
    while (i + 1 < lines.length && !lines[i + 1].startsWith('BDFChar:') && !lines[i + 1].startsWith('EndBitmapFont')) {
      b85 += lines[++i].trim();
    }

    const uni = gidToUnicode.get(gid);
    if (uni === undefined) continue;

    const bytes = decodeAscii85(b85);
    const bw = xmax - xmin + 1;
    const bh = ymax - ymin + 1;
    const bpr = Math.ceil(bw / 8);

    const pixels = [];
    if (bw > 0 && bh > 0 && b85 !== 'z') {
      for (let row = 0; row < bh; row++) {
        const y = ymax - row;
        for (let col = 0; col < bw; col++) {
          const byteVal = bytes[row * bpr + Math.floor(col / 8)] || 0;
          if (byteVal & (0x80 >> (col % 8))) {
            pixels.push({ x: xmin + col, y });
          }
        }
      }
    }
    glyphs.set(uni, { w, pixels });
  }

  return { pixH, ascent, glyphs };
}

function rowsToPixels(rows, ascentPx) {
  const pixels = [];
  for (let r = 0; r < rows.length; r++) {
    const line = rows[r];
    const y = ascentPx - 1 - r;
    for (let c = 0; c < line.length; c++) {
      if (line[c] === '#') pixels.push({ x: c, y });
    }
  }
  return pixels;
}

function makeBoldPixels(g) {
  const seen = new Set();
  const pixels = [];
  for (const pt of g.pixels) {
    for (const dx of [0, 1]) {
      const nx = pt.x + dx;
      const key = `${nx},${pt.y}`;
      if (!seen.has(key)) {
        seen.add(key);
        pixels.push({ x: nx, y: pt.y });
      }
    }
  }
  return { w: g.w + 1, pixels };
}

function u16(v) { const b = Buffer.alloc(2); b.writeUInt16BE(v & 0xffff, 0); return b; }
function s16(v) { const b = Buffer.alloc(2); b.writeInt16BE(v, 0); return b; }
function u32(v) { const b = Buffer.alloc(4); b.writeUInt32BE(v >>> 0, 0); return b; }

function pixelsToGlyph(pixels, advPx) {
  const byY = new Map();
  for (const pt of pixels) {
    let arr = byY.get(pt.y);
    if (!arr) { arr = []; byY.set(pt.y, arr); }
    arr.push(pt.x);
  }

  const rects = [];
  const ys = Array.from(byY.keys()).sort((a, b) => b - a);
  for (const y of ys) {
    const xs = byY.get(y).sort((a, b) => a - b);
    let idx = 0;
    while (idx < xs.length) {
      const startX = xs[idx];
      let endX = startX + 1;
      idx++;
      while (idx < xs.length && xs[idx] <= endX) {
        if (xs[idx] === endX) endX++;
        idx++;
      }
      rects.push({
        x1: startX * PX,
        x2: endX * PX,
        yBot: y * PX,
        yTop: (y + 1) * PX,
      });
    }
  }

  const advWidth = Math.max(0, advPx) * PX;
  if (rects.length === 0) return { buf: Buffer.alloc(0), advWidth, lsb: 0 };

  let xMin = Infinity, yMin = Infinity, xMax = -Infinity, yMax = -Infinity;
  const points = [];
  const endPts = [];
  for (const rc of rects) {
    if (rc.x1 < xMin) xMin = rc.x1;
    if (rc.x2 > xMax) xMax = rc.x2;
    if (rc.yBot < yMin) yMin = rc.yBot;
    if (rc.yTop > yMax) yMax = rc.yTop;
    points.push(
      { x: rc.x1, y: rc.yBot },
      { x: rc.x1, y: rc.yTop },
      { x: rc.x2, y: rc.yTop },
      { x: rc.x2, y: rc.yBot }
    );
    endPts.push(points.length - 1);
  }

  const header = Buffer.concat([s16(rects.length), s16(xMin), s16(yMin), s16(xMax), s16(yMax)]);
  const endPtsBuf = Buffer.concat(endPts.map((e) => u16(e)));
  const flagsBuf = Buffer.alloc(points.length, 0x01);
  const xBufs = [], yBufs = [];
  let prevX = 0, prevY = 0;
  for (const pt of points) {
    xBufs.push(s16(pt.x - prevX));
    yBufs.push(s16(pt.y - prevY));
    prevX = pt.x;
    prevY = pt.y;
  }

  let glyf = Buffer.concat([header, endPtsBuf, u16(0), flagsBuf, ...xBufs, ...yBufs]);
  while (glyf.length % 4 !== 0) glyf = Buffer.concat([glyf, Buffer.from([0])]);
  return { buf: glyf, advWidth, lsb: xMin };
}

function calcChecksum(buf) {
  let sum = 0;
  const padded = buf.length % 4 === 0 ? buf : Buffer.concat([buf, Buffer.alloc(4 - (buf.length % 4))]);
  for (let i = 0; i < padded.length; i += 4) sum = (sum + padded.readUInt32BE(i)) >>> 0;
  return sum;
}

function writeTtf({ parsed, outFile, familyName, subFamily, isBold }) {
  const { pixH, ascent, glyphs } = parsed;
  const descent = pixH - ascent;
  const unitsPerEm = pixH * PX; // 1300 UPM -> 13px is exact 1:1 native sserife 8pt

  const merged = new Map(glyphs);
  for (const [cp, g] of Object.entries(EXTRA_SYMBOLS)) {
    const num = Number(cp);
    if (!merged.has(num)) {
      merged.set(num, { w: g.w, pixels: rowsToPixels(g.rows, ascent) });
    }
  }

  const codes = Array.from(merged.keys()).sort((a, b) => a - b);
  const glyphEntries = [];
  glyphEntries.push(
    pixelsToGlyph(
      rowsToPixels(
        ['.....', '.###.', '.#.#.', '.#.#.', '.#.#.', '.#.#.', '.###.', '.....', '.....', '.....', '.....', '.....', '.....'],
        ascent
      ),
      6
    )
  );

  const charToGid = new Map();
  for (const cp of codes) {
    const raw = merged.get(cp);
    const g = isBold && cp !== 32 && raw.pixels.length > 0 ? makeBoldPixels(raw) : raw;
    charToGid.set(cp, glyphEntries.length);
    glyphEntries.push(pixelsToGlyph(g.pixels, g.w));
  }

  const numGlyphs = glyphEntries.length;
  const glyfChunks = [], locaOffsets = [];
  let offset = 0, maxPts = 0, maxContours = 0, maxAdv = 0;
  for (const g of glyphEntries) {
    locaOffsets.push(offset);
    glyfChunks.push(g.buf);
    offset += g.buf.length;
    if (g.advWidth > maxAdv) maxAdv = g.advWidth;
    if (g.buf.length > 0) {
      const nc = g.buf.readInt16BE(0);
      if (nc > maxContours) maxContours = nc;
      if (nc * 4 > maxPts) maxPts = nc * 4;
    }
  }
  locaOffsets.push(offset);

  const glyfTable = Buffer.concat(glyfChunks);
  const locaTable = Buffer.concat(locaOffsets.map((o) => u32(o)));

  const segs = [];
  for (const cp of codes) {
    const gid = charToGid.get(cp);
    const last = segs[segs.length - 1];
    if (last && cp === last.end + 1 && gid === last.startGid + (cp - last.start)) last.end = cp;
    else segs.push({ start: cp, end: cp, startGid: gid });
  }
  segs.push({ start: 0xffff, end: 0xffff, startGid: 0, isEnd: true });

  const segCount = segs.length;
  const segCountX2 = segCount * 2;
  let searchRange = 2, entrySelector = 0;
  while (searchRange * 2 <= segCountX2) { searchRange *= 2; entrySelector++; }
  const subtableBody = Buffer.concat([
    u16(segCountX2), u16(searchRange), u16(entrySelector), u16(segCountX2 - searchRange),
    Buffer.concat(segs.map((s) => u16(s.end))),
    u16(0),
    Buffer.concat(segs.map((s) => u16(s.start))),
    Buffer.concat(segs.map((s) => u16(s.isEnd ? 1 : (s.startGid - s.start) & 0xffff))),
    Buffer.alloc(segCount * 2, 0),
  ]);
  const format4 = Buffer.concat([u16(4), u16(6 + subtableBody.length), u16(0), subtableBody]);
  const cmapTable = Buffer.concat([
    u16(0), u16(2),
    u16(0), u16(3), u32(20),
    u16(3), u16(1), u32(20),
    format4,
  ]);

  const headTable = Buffer.alloc(54, 0);
  headTable.writeUInt32BE(0x00010000, 0);
  headTable.writeUInt32BE(0x00010000, 4);
  headTable.writeUInt32BE(0x5f0f3cf5, 12);
  headTable.writeUInt16BE(0x000b, 16);
  headTable.writeUInt16BE(unitsPerEm, 18);
  headTable.writeInt16BE(-PX, 36);
  headTable.writeInt16BE(-descent * PX, 38);
  headTable.writeInt16BE(maxAdv, 40);
  headTable.writeInt16BE(ascent * PX, 42);
  headTable.writeUInt16BE(isBold ? 1 : 0, 44);
  headTable.writeUInt16BE(8, 46);
  headTable.writeInt16BE(2, 48);
  headTable.writeInt16BE(1, 50);

  const hheaTable = Buffer.alloc(36, 0);
  hheaTable.writeUInt32BE(0x00010000, 0);
  hheaTable.writeInt16BE(ascent * PX, 4);
  hheaTable.writeInt16BE(-descent * PX, 6);
  hheaTable.writeInt16BE(0, 8);
  hheaTable.writeUInt16BE(maxAdv, 10);
  hheaTable.writeUInt16BE(numGlyphs, 34);

  const hmtxTable = Buffer.concat(glyphEntries.map((g) => Buffer.concat([u16(g.advWidth), s16(g.lsb)])));

  const maxpTable = Buffer.alloc(32, 0);
  maxpTable.writeUInt32BE(0x00010000, 0);
  maxpTable.writeUInt16BE(numGlyphs, 4);
  maxpTable.writeUInt16BE(maxPts, 6);
  maxpTable.writeUInt16BE(maxContours, 8);

  // GASP gridfit-only disables antialiasing at all sizes
  const gaspTable = Buffer.concat([u16(0), u16(1), u16(0xffff), u16(0x0001)]);

  const os2Table = Buffer.alloc(96, 0);
  os2Table.writeUInt16BE(2, 0);
  os2Table.writeInt16BE(500, 2);
  os2Table.writeUInt16BE(isBold ? 700 : 400, 4);
  os2Table.writeUInt16BE(5, 6);
  os2Table.writeUInt16BE(isBold ? 0x0020 : 0x0040, 62);
  os2Table.writeUInt16BE(32, 64);
  os2Table.writeUInt16BE(0x2713, 66);
  os2Table.writeInt16BE(ascent * PX, 68);
  os2Table.writeInt16BE(-descent * PX, 70);
  os2Table.writeUInt16BE(ascent * PX, 74);
  os2Table.writeUInt16BE(descent * PX, 76);
  os2Table.writeInt16BE(600, 86);
  os2Table.writeInt16BE(800, 88);

  const postTable = Buffer.alloc(32, 0);
  postTable.writeUInt32BE(0x00030000, 0);
  postTable.writeInt16BE(-100, 8);
  postTable.writeInt16BE(100, 10);

  const fullName = isBold ? `${familyName} Bold` : familyName;
  const nameRecords = [
    { id: 0, val: 'Copyright (C) 2004 Huw D M Davies, Dmitry Timoshkov (Wine Project)' },
    { id: 1, val: familyName },
    { id: 2, val: subFamily },
    { id: 4, val: fullName },
    { id: 5, val: 'Version 1.0' },
    { id: 6, val: fullName.replace(/\s+/g, '') },
    { id: 13, val: 'GNU Lesser General Public License v2.1 or later (LGPL-2.1-or-later)' },
  ];
  const strChunks = [], recChunks = [];
  let strOff = 0;
  for (const r of nameRecords) {
    const u16Buf = Buffer.alloc(r.val.length * 2);
    for (let i = 0; i < r.val.length; i++) u16Buf.writeUInt16BE(r.val.charCodeAt(i), i * 2);
    recChunks.push(Buffer.concat([u16(3), u16(1), u16(0x0409), u16(r.id), u16(u16Buf.length), u16(strOff)]));
    strChunks.push(u16Buf);
    strOff += u16Buf.length;
  }
  const nameTable = Buffer.concat([u16(0), u16(recChunks.length), u16(6 + recChunks.length * 12), ...recChunks, ...strChunks]);

  const tables = [
    { tag: 'OS/2', buf: os2Table },
    { tag: 'cmap', buf: cmapTable },
    { tag: 'gasp', buf: gaspTable },
    { tag: 'glyf', buf: glyfTable },
    { tag: 'head', buf: headTable },
    { tag: 'hhea', buf: hheaTable },
    { tag: 'hmtx', buf: hmtxTable },
    { tag: 'loca', buf: locaTable },
    { tag: 'maxp', buf: maxpTable },
    { tag: 'name', buf: nameTable },
    { tag: 'post', buf: postTable },
  ].sort((a, b) => (a.tag < b.tag ? -1 : 1));

  const numTables = tables.length;
  let sr = 16, es = 0;
  while (sr * 2 <= numTables * 16) { sr *= 2; es++; }
  const sfntHeader = Buffer.concat([u32(0x00010000), u16(numTables), u16(sr), u16(es), u16(numTables * 16 - sr)]);

  let dataOffset = 12 + numTables * 16;
  const dirEntries = [], paddedTables = [];
  for (const t of tables) {
    dirEntries.push(Buffer.concat([Buffer.from(t.tag, 'ascii'), u32(calcChecksum(t.buf)), u32(dataOffset), u32(t.buf.length)]));
    const padLen = (4 - (t.buf.length % 4)) % 4;
    const padded = padLen ? Buffer.concat([t.buf, Buffer.alloc(padLen)]) : t.buf;
    paddedTables.push({ tag: t.tag, offset: dataOffset, buf: padded });
    dataOffset += padded.length;
  }

  const fullFont = Buffer.concat([sfntHeader, ...dirEntries, ...paddedTables.map((p) => p.buf)]);
  const headEntry = paddedTables.find((p) => p.tag === 'head');
  fullFont.writeUInt32BE((0xb1b0afba - calcChecksum(fullFont)) >>> 0, headEntry.offset + 8);

  const outDir = path.join(__dirname, '..', 'public', 'fonts');
  fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, outFile);
  fs.writeFileSync(outPath, fullFont);
  console.log(`Generated ${outPath} (${fullFont.length} bytes, ${numGlyphs} glyphs, Wine sserife ${pixH}px ${subFamily})`);
}

const parsed = parseWineSfd13px(SFD_PATH);
writeTtf({ parsed, outFile: 'wine-sserife-8pt.ttf', familyName: 'WineSserife8pt', subFamily: 'Regular', isBold: false });
writeTtf({ parsed, outFile: 'wine-sserife-8pt-bold.ttf', familyName: 'WineSserife8pt', subFamily: 'Bold', isBold: true });
