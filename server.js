const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { URL } = require('url');
const { WebSocketServer } = require('ws');
const QRCode = require('qrcode');
const selfsigned = require('selfsigned');

const HTTP_PORT = Number(process.env.PORT || 3000);
const HTTPS_PORT = Number(process.env.HTTPS_PORT || 3443);
const PREFERRED_QR_IP = (process.env.QR_IP || '').trim();
const SITE_HOST = (process.env.SITE_HOST || process.env.SITE_ORIGIN || '')
  .trim()
  .replace(/^https?:\/\//i, '')
  .replace(/\/.*$/, '');
const PUBLIC_DIR = path.join(__dirname, 'public');
const CERT_CACHE_PATH = path.join(__dirname, '.dev-cert.json');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.wav': 'audio/wav',
  '.ttf': 'font/ttf',
};

function getLanInterfaces() {
  const nets = os.networkInterfaces();
  const candidates = [];

  for (const [name, list] of Object.entries(nets)) {
    if (!list) continue;
    for (const info of list) {
      if (info.family !== 'IPv4' || info.internal) continue;
      if (info.address.startsWith('169.254.')) continue;

      const lower = name.toLowerCase();
      const isVirtual =
        lower.includes('wsl') ||
        lower.includes('vethernet') ||
        lower.includes('virtual') ||
        lower.includes('vbox') ||
        lower.includes('vmware') ||
        lower.includes('docker') ||
        lower.includes('hyper-v') ||
        lower.includes('tailscale') ||
        lower.includes('zerotier') ||
        lower.includes('loopback');

      let score = 0;
      if (!isVirtual) score += 100;
      if (info.address.startsWith('192.168.')) score += 40;
      else if (info.address.startsWith('10.')) score += 30;
      else if (/^172\.(1[6-9]|2\d|3[01])\./.test(info.address)) score += 20;
      if (lower.includes('wi-fi') || lower.includes('wifi') || lower.includes('wlan')) score += 15;
      if (lower.includes('ethernet')) score += 10;

      candidates.push({
        name,
        address: info.address,
        isVirtual,
        score,
      });
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  if (PREFERRED_QR_IP) {
    const existingIdx = candidates.findIndex((c) => c.address === PREFERRED_QR_IP);
    if (existingIdx >= 0) {
      const [match] = candidates.splice(existingIdx, 1);
      candidates.unshift(match);
    } else {
      candidates.unshift({
        name: 'Custom',
        address: PREFERRED_QR_IP,
        isVirtual: false,
        score: 999,
      });
    }
  }
  return candidates.map((c, idx) => ({
    name: c.name,
    address: c.address,
    isVirtual: c.isVirtual,
    preferred: idx === 0,
  }));
}

function loadOrCreateCertificate(hosts) {
  const uniqueHosts = [...new Set(hosts.filter(Boolean))];
  const ipKey = [...uniqueHosts].sort().join(',');
  try {
    if (fs.existsSync(CERT_CACHE_PATH)) {
      const cached = JSON.parse(fs.readFileSync(CERT_CACHE_PATH, 'utf8'));
      if (cached.ipKey === ipKey && cached.key && cached.cert && cached.expiresAt > Date.now() + 86400000) {
        return { key: cached.key, cert: cached.cert };
      }
    }
  } catch {
    // Regenerate on cache read error
  }

  const isIp = (v) => /^\d{1,3}(\.\d{1,3}){3}$/.test(v);
  const altNames = [
    { type: 2, value: 'localhost' },
    { type: 7, ip: '127.0.0.1' },
    ...uniqueHosts.map((h) => (isIp(h) ? { type: 7, ip: h } : { type: 2, value: h })),
  ];

  const pems = selfsigned.generate(
    [{ name: 'commonName', value: uniqueHosts[0] || 'localhost' }],
    {
      days: 30,
      keySize: 2048,
      algorithm: 'sha256',
      extensions: [
        { name: 'basicConstraints', cA: false },
        {
          name: 'keyUsage',
          digitalSignature: true,
          keyEncipherment: true,
        },
        {
          name: 'extKeyUsage',
          serverAuth: true,
        },
        {
          name: 'subjectAltName',
          altNames,
        },
      ],
    }
  );

  const bundle = {
    ipKey,
    key: pems.private,
    cert: pems.cert,
    expiresAt: Date.now() + 29 * 86400000,
  };

  try {
    fs.writeFileSync(CERT_CACHE_PATH, JSON.stringify(bundle), 'utf8');
  } catch {
    // Non-fatal if disk write fails
  }

  return { key: pems.private, cert: pems.cert };
}

async function handleRequest(req, res, httpsEnabled) {
  let url;
  try {
    url = new URL(req.url || '/', 'http://localhost');
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad Request');
    return;
  }
  const pathname = url.pathname;

  if (pathname === '/api/network') {
    const ips = getLanInterfaces();
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(
      JSON.stringify({
        ips,
        siteHost: SITE_HOST,
        httpPort: HTTP_PORT,
        httpsPort: HTTPS_PORT,
        httpsEnabled,
        hostname: os.hostname(),
      })
    );
    return;
  }

  if (pathname === '/api/qr') {
    const text = url.searchParams.get('text') || '';
    if (!text || text.length > 512) {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Invalid QR text');
      return;
    }
    try {
      const svg = await QRCode.toString(text, {
        type: 'svg',
        margin: 1,
        errorCorrectionLevel: 'M',
        color: { dark: '#000000', light: '#ffffff' },
      });
      res.writeHead(200, {
        'Content-Type': 'image/svg+xml; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(svg);
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('QR generation failed');
    }
    return;
  }

  // Static files from public/
  let relPath = pathname === '/' ? '/index.html' : pathname;
  relPath = path.posix.normalize(relPath).replace(/^(\.\.(\/|\\|$))+/, '');
  const fullPath = path.join(PUBLIC_DIR, relPath);

  if (!fullPath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  fs.stat(fullPath, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }
    const ext = path.extname(fullPath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    fs.createReadStream(fullPath).pipe(res);
  });
}

// Shared WebSocket signaling registry (shared across both HTTP and HTTPS servers)
// rooms: Map<roomId, { host: WebSocket | null, peers: Map<peerId, WebSocket> }>
const rooms = new Map();

function getOrCreateRoom(roomId) {
  let room = rooms.get(roomId);
  if (!room) {
    room = { host: null, peers: new Map() };
    rooms.set(roomId, room);
  }
  return room;
}

function sendJson(ws, obj) {
  if (ws && ws.readyState === 1) {
    ws.send(JSON.stringify(obj));
  }
}

function normalizeRemoteIp(addr) {
  const raw = String(addr || '').trim();
  if (raw.startsWith('::ffff:')) return raw.slice(7);
  return raw;
}

function attachSignaling(wss) {
  wss.on('error', () => {});
  wss.on('connection', (ws, req) => {
    ws.on('error', () => {});
    const remoteIp = normalizeRemoteIp(req && req.socket ? req.socket.remoteAddress : '');
    ws._remoteIp = remoteIp;
    let role = null;
    let roomId = null;
    let peerId = null;

    ws.on('message', (raw, isBinary) => {
      // Binary frames are only used for ultra-low-latency LAN WS fallback if WebRTC is unavailable
      if (isBinary) {
        if (!roomId) return;
        const room = rooms.get(roomId);
        if (!room) return;
        if (role === 'peer' && room.host && room.host.readyState === 1) {
          // Prefix 16-byte peerId header or forward tagged fallback? We use JSON/base64 or small JSON for fallback control,
          // and for binary fallback we wrap with peerId length prefix: [idLen, ...idBytes, ...payload]
          const idBuf = Buffer.from(peerId || '', 'utf8');
          const wrapped = Buffer.concat([Buffer.from([idBuf.length]), idBuf, Buffer.from(raw)]);
          room.host.send(wrapped, { binary: true });
        }
        return;
      }

      let msg;
      try {
        msg = JSON.parse(raw.toString('utf8'));
      } catch {
        return;
      }

      if (msg.type === 'host-register') {
        roomId = String(msg.roomId || '').toUpperCase().slice(0, 12);
        if (!roomId) return;
        role = 'host';
        const room = getOrCreateRoom(roomId);
        room.host = ws;
        sendJson(ws, { type: 'host-registered', roomId });
        // Notify any waiting peers that host is online
        for (const [pid, pws] of room.peers.entries()) {
          sendJson(pws, { type: 'host-ready', roomId });
          sendJson(ws, { type: 'peer-joined', peerId: pid, peerRole: pws._peerRole || 'phone', remoteIp: pws._remoteIp || '' });
        }
        return;
      }

      if (msg.type === 'peer-join') {
        roomId = String(msg.roomId || '').toUpperCase().slice(0, 12);
        peerId = String(msg.peerId || '').slice(0, 32);
        if (!roomId || !peerId) return;
        role = 'peer';
        ws._peerRole = msg.peerRole === 'remote' ? 'remote' : 'phone';
        const room = getOrCreateRoom(roomId);
        const existing = room.peers.get(peerId);
        if (existing && existing !== ws) {
          try { existing.close(); } catch {}
        }
        room.peers.set(peerId, ws);
        sendJson(ws, {
          type: 'peer-registered',
          roomId,
          peerId,
          remoteIp,
          hostOnline: Boolean(room.host && room.host.readyState === 1),
        });
        if (room.host && room.host.readyState === 1) {
          sendJson(room.host, { type: 'peer-joined', peerId, peerRole: ws._peerRole, remoteIp });
        }
        return;
      }

      if (msg.type === 'signal') {
        if (!roomId) return;
        const room = rooms.get(roomId);
        if (!room) return;

        if (role === 'host') {
          const target = room.peers.get(msg.to);
          if (target) {
            sendJson(target, { type: 'signal', from: 'host', payload: msg.payload });
          }
        } else if (role === 'peer') {
          if (room.host) {
            sendJson(room.host, { type: 'signal', from: peerId, payload: msg.payload });
          }
        }
        return;
      }

      // JSON fallback channel (used only if WebRTC is blocked on plain HTTP iOS Safari, etc.)
      if (msg.type === 'fallback-data') {
        if (!roomId) return;
        const room = rooms.get(roomId);
        if (!room) return;
        if (role === 'peer' && room.host) {
          sendJson(room.host, { type: 'fallback-data', from: peerId, payload: msg.payload });
        } else if (role === 'host' && msg.to) {
          const target = room.peers.get(msg.to);
          if (target) {
            sendJson(target, { type: 'fallback-data', from: 'host', payload: msg.payload });
          }
        }
        return;
      }
    });

    ws.on('close', () => {
      if (!roomId) return;
      const room = rooms.get(roomId);
      if (!room) return;

      if (role === 'host' && room.host === ws) {
        room.host = null;
        for (const pws of room.peers.values()) {
          sendJson(pws, { type: 'host-left' });
        }
      } else if (role === 'peer' && peerId && room.peers.get(peerId) === ws) {
        room.peers.delete(peerId);
        if (room.host) {
          sendJson(room.host, { type: 'peer-left', peerId });
        }
      }

      if (!room.host && room.peers.size === 0) {
        rooms.delete(roomId);
      }
    });
  });
}

function start() {
  const lanInterfaces = getLanInterfaces();
  const lanIps = lanInterfaces.map((i) => i.address);
  const siteHostname = SITE_HOST ? SITE_HOST.split(':')[0] : '';
  const certHosts = siteHostname ? [siteHostname, ...lanIps] : lanIps;

  let httpsEnabled = false;
  let httpsServer = null;

  const safeHandle = (req, res, isHttps) => {
    Promise.resolve(handleRequest(req, res, isHttps)).catch(() => {
      try {
        if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Internal Server Error');
      } catch {}
    });
  };

  try {
    const creds = loadOrCreateCertificate(certHosts);
    httpsServer = https.createServer(creds, (req, res) => safeHandle(req, res, true));
    httpsEnabled = true;
  } catch (err) {
    console.warn('[warn] Could not initialize HTTPS server:', err.message);
  }

  const httpServer = http.createServer((req, res) => safeHandle(req, res, httpsEnabled));

  const httpWss = new WebSocketServer({ server: httpServer, path: '/ws' });
  attachSignaling(httpWss);

  httpServer.listen(HTTP_PORT, '0.0.0.0', () => {
    console.log('');
    console.log('==========================================================');
    console.log('  GOOGOLBONK — LAN Phone-Gamepad Server Ready');
    console.log('==========================================================');
    console.log(`  Desktop Game (open on PC):  http://localhost:${HTTP_PORT}`);
    if (SITE_HOST) {
      const siteHasPort = SITE_HOST.includes(':');
      console.log(`  QR Site HTTP:               http://${siteHasPort ? SITE_HOST : `${SITE_HOST}:${HTTP_PORT}`}`);
      if (httpsEnabled && !siteHasPort) {
        console.log(`  QR Site HTTPS:              https://${SITE_HOST}:${HTTPS_PORT}`);
      }
    }
    if (lanInterfaces.length > 0) {
      const primary = lanInterfaces[0].address;
      console.log(`  LAN HTTP  (Phones):         http://${primary}:${HTTP_PORT}`);
      if (httpsEnabled) {
        console.log(`  LAN HTTPS (WebRTC P2P):     https://${primary}:${HTTPS_PORT}`);
      }
    }
    console.log('==========================================================');
    console.log('');
  });

  if (httpsEnabled && httpsServer) {
    const httpsWss = new WebSocketServer({ server: httpsServer, path: '/ws' });
    attachSignaling(httpsWss);
    httpsServer.listen(HTTPS_PORT, '0.0.0.0');
  }
}

start();
