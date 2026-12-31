// SlingTiVo + CubeTV PWA server
// Runs on the same Windows PC as Slinger. No npm install needed (Node 18+).
// - Two independent FFmpeg/HLS pipelines: SlingTiVo + GearTV
// - Serves both PWAs: /SlingTiVo/ and /CubeTV/
// - Relays TiVo remote buttons to Slinger, Fire TV Cube buttons via ADB

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');

const CFG = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf8'));
const PUBLIC = path.join(__dirname, 'public');

// ── Auto-update from GitHub on startup ──
const GITHUB_REPO = 'dgtl/slingtivo-app';
const GITHUB_BRANCH = 'main';
const UPDATE_FILES = [
  'SlingTiVo/index.html', 'SlingTiVo/style.css', 'SlingTiVo/app.js', 'SlingTiVo/sw.js',
  'SlingTiVo/manifest.webmanifest',
  'SlingTiVo/icons/icon-180.png', 'SlingTiVo/icons/icon-192.png', 'SlingTiVo/icons/icon-512.png',
  'CubeTV/index.html', 'CubeTV/style.css', 'CubeTV/app.js', 'CubeTV/sw.js',
  'CubeTV/manifest.webmanifest',
  'CubeTV/icons/icon-180.png', 'CubeTV/icons/icon-192.png', 'CubeTV/icons/icon-512.png',
];

function fetchGitHub(filePath) {
  return new Promise((resolve, reject) => {
    const url = `https://raw.githubusercontent.com/${GITHUB_REPO}/${GITHUB_BRANCH}/${filePath}`;
    https.get(url, { headers: { 'User-Agent': 'SlingTiVoApp' } }, res => {
      if (res.statusCode === 301 || res.statusCode === 302) {
        https.get(res.headers.location, { headers: { 'User-Agent': 'SlingTiVoApp' } }, res2 => {
          const chunks = []; res2.on('data', c => chunks.push(c)); res2.on('end', () => resolve(Buffer.concat(chunks)));
        }).on('error', reject);
        return;
      }
      if (res.statusCode !== 200) return reject(new Error(`HTTP ${res.statusCode} for ${filePath}`));
      const chunks = []; res.on('data', c => chunks.push(c)); res.on('end', () => resolve(Buffer.concat(chunks)));
    }).on('error', reject);
  });
}

async function autoUpdate() {
  log('Checking GitHub for updates...');
  for (const file of UPDATE_FILES) {
    try {
      const content = await fetchGitHub(file);
      const dest = path.join(PUBLIC, file);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const existing = fs.existsSync(dest) ? fs.readFileSync(dest) : Buffer.alloc(0);
      if (!content.equals(existing)) {
        fs.writeFileSync(dest, content);
        log(`  Updated: ${file}`);
      } else {
        log(`  Current: ${file}`);
      }
    } catch (e) {
      log(`  Skip ${file}: ${e.message}`);
    }
  }
  log('Update check done.');
}

function log(...a) { console.log(new Date().toLocaleTimeString(), ...a); }

// ── Dual-stream FFmpeg pipelines ──
const BOXES = {
  slingtivo: {
    streamUrl: CFG.slingerStreamUrl,
    hlsDir: path.join(__dirname, 'hls-slingtivo'),
    hlsPath: '/hls/slingtivo/',
    ffmpeg: null, lastHit: 0, startedAt: 0,
  },
  geartv: {
    streamUrl: CFG.gearTvStreamUrl,
    hlsDir: path.join(__dirname, 'hls-geartv'),
    hlsPath: '/hls/geartv/',
    ffmpeg: null, lastHit: 0, startedAt: 0,
  },
};

function clearHls(box) {
  fs.mkdirSync(box.hlsDir, { recursive: true });
  for (const f of fs.readdirSync(box.hlsDir)) { try { fs.unlinkSync(path.join(box.hlsDir, f)); } catch {} }
}

function startStream(box) {
  if (box.ffmpeg) return;
  clearHls(box);
  const input = box.streamUrl;
  if (!input) { log('No stream URL configured for box'); return; }
  const video = CFG.transcode
    ? ['-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'zerolatency', '-b:v', CFG.videoBitrate || '3000k',
       '-g', '60', '-sc_threshold', '0', '-c:a', 'aac', '-b:a', '128k']
    : ['-c', 'copy'];
  const playlist = path.join(box.hlsDir, 'live.m3u8');
  const args = [
    '-hide_banner', '-loglevel', 'warning',
    '-fflags', '+genpts+discardcorrupt', '-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '5',
    '-i', input,
    ...video,
    '-f', 'hls',
    '-hls_time', String(CFG.segmentSeconds || 2),
    '-hls_list_size', '6',
    '-hls_flags', 'delete_segments+omit_endlist+independent_segments',
    '-hls_segment_filename', path.join(box.hlsDir, 'seg%05d.ts'),
    playlist,
    '-map', '0:a:0', '-vn', '-c:a', 'aac', '-b:a', '96k',
    '-f', 'hls',
    '-hls_time', String(CFG.segmentSeconds || 2),
    '-hls_list_size', '6',
    '-hls_flags', 'delete_segments+omit_endlist',
    '-hls_segment_filename', path.join(box.hlsDir, 'aud%05d.ts'),
    path.join(box.hlsDir, 'audio.m3u8'),
  ];
  log('Starting FFmpeg:', input);
  box.startedAt = Date.now();
  box.ffmpeg = spawn(CFG.ffmpegPath || 'ffmpeg', args, { windowsHide: true });
  box.ffmpeg.stderr.on('data', d => process.stdout.write('[ffmpeg] ' + d));
  box.ffmpeg.on('exit', code => {
    log('FFmpeg exited', code);
    box.ffmpeg = null;
    if (Date.now() - box.lastHit < 15000) setTimeout(() => startStream(box), 2000);
  });
}

function stopStream(box) {
  if (!box.ffmpeg) return;
  log('Stopping stream');
  const p = box.ffmpeg; box.ffmpeg = null;
  try { p.kill('SIGKILL'); } catch {}
}

setInterval(() => {
  for (const name of Object.keys(BOXES)) {
    const box = BOXES[name];
    if (box.ffmpeg && Date.now() - box.lastHit > (CFG.idleStopSeconds || 60) * 1000) {
      log(`No viewers for ${name}, stopping`);
      stopStream(box);
    }
  }
}, 5000);

// ── Slinger remote (TiVo IR) ──
function sendKey(name, value, digits) {
  const form = new URLSearchParams();
  form.set(name, String(value));
  if (digits !== undefined) form.set('Digits', String(digits));
  const body = form.toString();
  const u = new URL(CFG.slingerRemoteUrl);
  const port = u.port || '80';
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: u.hostname, port, path: u.pathname, method: 'POST', setHost: false,
      headers: {
        'Host': `${u.hostname}:${port}`,
        'User-Agent': 'Mozilla/5.0 SlingTiVoApp',
        'Content-Type': 'application/x-www-form-urlencoded',
        'Content-Length': Buffer.byteLength(body),
        'Connection': 'close',
      },
    }, res => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    req.setTimeout(8000, () => req.destroy(new Error('Slinger remote timed out')));
    req.on('error', reject);
    req.end(body);
  });
}

// ── Fire TV Cube ADB remote ──
const ADB_PATH = CFG.adbPath || 'C:\\platform-tools\\platform-tools\\adb.exe';
const FIRETV_IP = CFG.fireTvIp || '192.168.86.85';
const FIRETV_PORT = CFG.fireTvPort || 5555;

function adbCommand(args) {
  return new Promise((resolve, reject) => {
    execFile(ADB_PATH, args, { timeout: 8000 }, (err, stdout) => {
      if (err) reject(err); else resolve(stdout.trim());
    });
  });
}

async function adbConnect() {
  try {
    const result = await adbCommand(['connect', `${FIRETV_IP}:${FIRETV_PORT}`]);
    log('ADB:', result);
    return result;
  } catch (e) { log('ADB connect failed:', e.message); return null; }
}

// ── HTTP ──
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json',
  '.png': 'image/png', '.svg': 'image/svg+xml',
  '.m3u8': 'application/vnd.apple.mpegurl', '.ts': 'video/mp2t',
};

function sendFile(res, file, cache) {
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': cache });
    res.end(data);
  });
}

function json(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

function readBody(req) {
  return new Promise(r => { let b = ''; req.on('data', c => (b += c)); req.on('end', () => r(b)); });
}

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = decodeURIComponent(url.pathname);

  try {
    if (p === '/api/start' && req.method === 'POST') {
      const boxName = url.searchParams.get('box') || 'slingtivo';
      const box = BOXES[boxName];
      if (!box) return json(res, 400, { ok: false, error: 'Unknown box' });
      box.lastHit = Date.now();
      startStream(box);
      const playlist = path.join(box.hlsDir, 'live.m3u8');
      const deadline = Date.now() + 25000;
      while (Date.now() < deadline) {
        if (fs.existsSync(playlist)) return json(res, 200, { ok: true, url: box.hlsPath + 'live.m3u8' });
        await new Promise(r => setTimeout(r, 300));
      }
      return json(res, 504, { ok: false, error: 'Stream did not start. Is Slinger running?' });
    }

    if (p === '/api/key' && req.method === 'POST') {
      const { name, value, digits } = JSON.parse(await readBody(req) || '{}');
      if (!name || value === undefined) return json(res, 400, { ok: false });
      const status = await sendKey(name, value, digits);
      log('Key', name, digits || '', '->', status);
      return json(res, 200, { ok: status < 400, status });
    }

    if (p === '/api/restart-stream' && req.method === 'POST') {
      const boxName = url.searchParams.get('box') || 'slingtivo';
      const box = BOXES[boxName];
      if (!box) return json(res, 400, { ok: false, error: 'Unknown box' });
      log(`Stream restart for ${boxName}`);
      stopStream(box);
      box.lastHit = Date.now();
      setTimeout(() => { clearHls(box); startStream(box); }, 1500);
      return json(res, 200, { ok: true });
    }

    if (p === '/api/firetv/tap' && req.method === 'POST') {
      const { x, y } = JSON.parse(await readBody(req) || '{}');
      if (x === undefined || y === undefined) return json(res, 400, { ok: false });
      try { await adbCommand(['shell', 'input', 'tap', String(Math.round(x)), String(Math.round(y))]); return json(res, 200, { ok: true }); }
      catch (e) { return json(res, 500, { ok: false, error: e.message }); }
    }

    if (p === '/api/firetv/swipe' && req.method === 'POST') {
      const { x1, y1, x2, y2, duration } = JSON.parse(await readBody(req) || '{}');
      try { await adbCommand(['shell', 'input', 'swipe', String(Math.round(x1)), String(Math.round(y1)), String(Math.round(x2)), String(Math.round(y2)), String(duration || 300)]); return json(res, 200, { ok: true }); }
      catch (e) { return json(res, 500, { ok: false, error: e.message }); }
    }

    if (p === '/api/firetv/key' && req.method === 'POST') {
      const { keycode } = JSON.parse(await readBody(req) || '{}');
      if (!keycode && keycode !== 0) return json(res, 400, { ok: false });
      try { await adbCommand(['shell', 'input', 'keyevent', String(keycode)]); return json(res, 200, { ok: true }); }
      catch (e) { return json(res, 500, { ok: false, error: e.message }); }
    }

    if (p === '/api/firetv/text' && req.method === 'POST') {
      const { text } = JSON.parse(await readBody(req) || '{}');
      if (!text) return json(res, 400, { ok: false });
      try { await adbCommand(['shell', 'input', 'text', text.replace(/ /g, '%s')]); return json(res, 200, { ok: true }); }
      catch (e) { return json(res, 500, { ok: false, error: e.message }); }
    }

    if (p === '/api/firetv/app' && req.method === 'POST') {
      const { pkg } = JSON.parse(await readBody(req) || '{}');
      if (!pkg) return json(res, 400, { ok: false });
      try { await adbCommand(['shell', 'monkey', '-p', pkg, '-c', 'android.intent.category.LAUNCHER', '1']); return json(res, 200, { ok: true }); }
      catch (e) { return json(res, 500, { ok: false, error: e.message }); }
    }

    if (p === '/api/firetv/status') {
      try { const r = await adbCommand(['devices']); return json(res, 200, { ok: true, connected: r.includes(FIRETV_IP) }); }
      catch { return json(res, 200, { ok: false, connected: false }); }
    }

    if (p === '/api/firetv/connect' && req.method === 'POST') {
      try { const r = await adbConnect(); return json(res, 200, { ok: true, connected: r && (r.includes('connected') || r.includes('already')) }); }
      catch (e) { return json(res, 500, { ok: false, error: e.message }); }
    }

    if (p === '/api/update' && req.method === 'POST') { await autoUpdate(); return json(res, 200, { ok: true }); }

    if (p === '/api/status') {
      return json(res, 200, {
        slingtivo: { running: !!BOXES.slingtivo.ffmpeg },
        geartv: { running: !!BOXES.geartv.ffmpeg },
      });
    }

    if (p.startsWith('/hls/slingtivo/')) { BOXES.slingtivo.lastHit = Date.now(); return sendFile(res, path.join(BOXES.slingtivo.hlsDir, path.basename(p)), 'no-store'); }
    if (p.startsWith('/hls/geartv/')) { BOXES.geartv.lastHit = Date.now(); return sendFile(res, path.join(BOXES.geartv.hlsDir, path.basename(p)), 'no-store'); }

    if (p === '/') { res.writeHead(302, { Location: '/SlingTiVo/' }); return res.end(); }

    let fp = p;
    if (fp.endsWith('/')) fp += 'index.html';
    let f = path.join(PUBLIC, path.normalize(fp));
    if (!f.startsWith(PUBLIC)) { res.writeHead(403); return res.end(); }
    return sendFile(res, f, 'no-cache');
  } catch (e) {
    log('Error', e.message);
    json(res, 500, { ok: false, error: e.message });
  }
}).listen(CFG.port, async () => {
  log(`SlingTiVo + CubeTV on http://localhost:${CFG.port}`);
  await autoUpdate().catch(e => log('Auto-update failed:', e.message));
  adbConnect().catch(() => {});
});
