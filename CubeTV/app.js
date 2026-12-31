// CubeTV — GearTV Slingbox stream + Fire TV Cube remote
(() => {
  const $ = s => document.querySelector(s);
  const app = $('#app'), stage = $('#stage'), video = $('#video');
  const splash = $('#splash'), splashMsg = $('#splashMsg'), spinner = $('#spinner');
  const toastEl = $('#toast'), searchInput = $('#searchInput');

  let hls = null, watching = false, restarting = false;

  // ---------- helpers ----------
  let toastTimer;
  function toast(text, ms = 1100) {
    toastEl.textContent = text;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), ms);
  }
  const buzz = () => navigator.vibrate && navigator.vibrate(15);

  // ---------- Fire TV screen resolution ----------
  const FTV_W = 1920, FTV_H = 1080;

  // Map a touch on the video element to Fire TV screen coordinates
  function videoToFtvCoords(clientX, clientY) {
    const rect = video.getBoundingClientRect();
    // Account for object-fit: contain (letterboxing)
    const videoRatio = FTV_W / FTV_H;
    const elemRatio = rect.width / rect.height;
    let renderW, renderH, offsetX, offsetY;
    if (elemRatio > videoRatio) {
      // Pillarboxed (bars on sides)
      renderH = rect.height;
      renderW = rect.height * videoRatio;
      offsetX = (rect.width - renderW) / 2;
      offsetY = 0;
    } else {
      // Letterboxed (bars top/bottom)
      renderW = rect.width;
      renderH = rect.width / videoRatio;
      offsetX = 0;
      offsetY = (rect.height - renderH) / 2;
    }
    const relX = (clientX - rect.left - offsetX) / renderW;
    const relY = (clientY - rect.top - offsetY) / renderH;
    if (relX < 0 || relX > 1 || relY < 0 || relY > 1) return null;
    return { x: relX * FTV_W, y: relY * FTV_H };
  }

  async function sendTap(x, y) {
    buzz();
    try {
      const r = await fetch('/api/firetv/tap', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ x, y }),
      });
      const j = await r.json();
      if (!j.ok) toast('Tap error', 1000);
    } catch { toast('No connection', 1500); }
  }

  async function sendSwipe(x1, y1, x2, y2, duration) {
    buzz();
    try {
      await fetch('/api/firetv/swipe', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ x1, y1, x2, y2, duration }),
      });
    } catch { toast('No connection', 1500); }
  }

  // ---------- Fire TV ADB key send ----------
  async function sendFtvKey(keycode) {
    buzz();
    try {
      const r = await fetch('/api/firetv/key', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ keycode: Number(keycode) }),
      });
      const j = await r.json();
      if (!j.ok) toast('Remote error', 1500);
    } catch { toast('No connection', 1500); }
  }

  async function launchApp(pkg) {
    buzz();
    try {
      const r = await fetch('/api/firetv/app', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pkg }),
      });
      const j = await r.json();
      if (!j.ok) toast('App launch error', 1500);
      else toast('Launching...', 1500);
    } catch { toast('No connection', 1500); }
  }

  async function sendText(text) {
    if (!text) return;
    buzz();
    try {
      const r = await fetch('/api/firetv/text', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text }),
      });
      const j = await r.json();
      if (j.ok) { searchInput.value = ''; toast('Sent', 800); }
      else toast('Text error', 1500);
    } catch { toast('No connection', 1500); }
  }

  // ---------- video ----------
  async function startStream() {
    if (restarting) return;
    restarting = true;
    spinner.hidden = false;
    splashMsg.textContent = 'Connecting to GearTV…';
    stopPlayer();
    try {
      const r = await fetch('/api/start?box=geartv', { method: 'POST' });
      const j = await r.json();
      if (!j.ok) throw new Error(j.error || 'Could not start');
      attach(j.url + '?t=' + Date.now());
      splash.classList.add('gone');
      watching = true;
      showHint();
    } catch (e) {
      spinner.hidden = true;
      splash.classList.remove('gone');
      splashMsg.textContent = e.message || 'Could not connect';
    } finally {
      restarting = false;
    }
  }

  function attach(url) {
    if (window.Hls && Hls.isSupported()) {
      hls = new Hls({
        liveSyncDurationCount: 1, liveMaxLatencyDurationCount: 3,
        maxLiveSyncPlaybackRate: 1.5, backBufferLength: 5,
        manifestLoadingMaxRetry: 6, levelLoadingMaxRetry: 6, lowLatencyMode: true,
      });
      hls.on(Hls.Events.ERROR, (_, d) => {
        if (!d.fatal) return;
        if (d.type === Hls.ErrorTypes.MEDIA_ERROR) hls.recoverMediaError();
        else setTimeout(startStream, 2000);
      });
      hls.loadSource(url);
      hls.attachMedia(video);
      hls.on(Hls.Events.MANIFEST_PARSED, () => video.play().catch(() => {}));
    } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = url; video.play().catch(() => {});
    } else {
      splashMsg.textContent = 'This browser cannot play the stream.';
    }
  }

  function stopPlayer() {
    if (typeof stopAudio === 'function' && audioMode) stopAudio();
    if (hls) { hls.destroy(); hls = null; }
    video.removeAttribute('src'); video.load();
  }

  video.addEventListener('playing', () => (spinner.hidden = true));
  video.addEventListener('waiting', () => (spinner.hidden = false));

  // stall watchdog
  let lastT = 0, stuckFor = 0;
  setInterval(() => {
    if (!watching || video.paused) { stuckFor = 0; return; }
    if (video.currentTime === lastT) stuckFor += 3; else stuckFor = 0;
    lastT = video.currentTime;
    if (stuckFor >= 12) { stuckFor = 0; toast('Reconnecting…'); startStream(); }
  }, 3000);

  // ---------- background audio ----------
  const audio = new Audio();
  audio.preload = 'auto';
  let hlsA = null, audioMode = false, userPaused = false, pausedAt = 0;

  function startAudio() {
    if (audioMode || !watching) return;
    audioMode = true;
    const url = '/hls/geartv/audio.m3u8?t=' + Date.now();
    if (window.Hls && Hls.isSupported()) {
      hlsA = new Hls({ liveSyncDurationCount: 2, manifestLoadingMaxRetry: 6, levelLoadingMaxRetry: 6 });
      hlsA.on(Hls.Events.ERROR, (_, d) => { if (d.fatal && audioMode) { stopAudio(); setTimeout(startAudio, 2000); } });
      hlsA.loadSource(url); hlsA.attachMedia(audio);
    } else { audio.src = url; }
    audio.play().catch(() => {}); setMediaState();
  }

  function stopAudio() {
    audioMode = false;
    if (hlsA) { hlsA.destroy(); hlsA = null; }
    audio.pause(); audio.removeAttribute('src'); audio.load();
  }

  function backToVideo() {
    stopAudio();
    if (!watching || userPaused) return;
    if (hls && hls.liveSyncPosition) video.currentTime = hls.liveSyncPosition;
    video.play().catch(() => startStream());
  }

  video.addEventListener('pause', () => {
    if (document.hidden && watching && !userPaused && !document.pictureInPictureElement) startAudio();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      setTimeout(() => {
        if (document.hidden && watching && !userPaused && video.paused && !document.pictureInPictureElement) startAudio();
      }, 1500);
    } else if (watching) backToVideo();
  });

  function pausePlayback() { userPaused = true; pausedAt = Date.now(); video.pause(); audio.pause(); setMediaState(); }
  function resumePlayback() {
    userPaused = false;
    if (Date.now() - pausedAt > 30000) { stopAudio(); startStream(); return; }
    if (audioMode) { if (hlsA && hlsA.liveSyncPosition) audio.currentTime = hlsA.liveSyncPosition; audio.play().catch(() => {}); }
    else { if (hls && hls.liveSyncPosition) video.currentTime = hls.liveSyncPosition; video.play().catch(() => {}); }
    setMediaState();
  }

  function setMediaState() {
    if (!('mediaSession' in navigator)) return;
    const el = audioMode ? audio : video;
    navigator.mediaSession.playbackState = el.paused ? 'paused' : 'playing';
  }
  audio.addEventListener('play', setMediaState); audio.addEventListener('pause', setMediaState);

  // ---------- floating ----------
  async function floatVideo() {
    if (video.paused) video.play().catch(() => {});
    if (document.pictureInPictureEnabled && video.requestPictureInPicture) {
      try {
        if (document.pictureInPictureElement) await document.exitPictureInPicture();
        else await video.requestPictureInPicture();
        return;
      } catch {}
    }
    try {
      await video.requestFullscreen({ navigationUI: 'hide' });
      try { await screen.orientation.lock('landscape'); } catch {}
      toast('Now swipe up / press Home to float', 3000);
    } catch {
      if (video.webkitEnterFullscreen) video.webkitEnterFullscreen();
      else toast('Float not supported here', 1800);
    }
  }
  video.addEventListener('enterpictureinpicture', () => { if (audioMode) backToVideo(); });

  if ('mediaSession' in navigator) {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: 'CubeTV', artist: 'Live TV',
      artwork: [
        { src: '/CubeTV/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
        { src: '/CubeTV/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
      ],
    });
    navigator.mediaSession.setActionHandler('play', resumePlayback);
    navigator.mediaSession.setActionHandler('pause', pausePlayback);
  }
  video.addEventListener('play', setMediaState); video.addEventListener('pause', setMediaState);

  $('#watchBtn').addEventListener('click', () => { video.muted = false; startStream(); });

  // ---------- gestures on video: tap-to-select + swipe-to-scroll ----------
  let sx = 0, sy = 0, st = 0, tracking = false;
  stage.addEventListener('pointerdown', e => {
    if (e.target.closest('button')) return;
    tracking = true; sx = e.clientX; sy = e.clientY; st = Date.now();
  });
  stage.addEventListener('pointerup', e => {
    if (!tracking) return; tracking = false;
    const dx = e.clientX - sx, dy = e.clientY - sy, ax = Math.abs(dx), ay = Math.abs(dy);
    const elapsed = Date.now() - st;
    const minSwipe = Math.max(30, Math.min(stage.clientWidth, stage.clientHeight) * 0.08);

    if (ax > minSwipe || ay > minSwipe) {
      // Swipe → send swipe to Fire TV
      if (watching) {
        const start = videoToFtvCoords(sx, sy);
        const end = videoToFtvCoords(e.clientX, e.clientY);
        if (start && end) {
          sendSwipe(start.x, start.y, end.x, end.y, Math.min(elapsed, 500));
          return;
        }
      }
    } else if (ax < 12 && ay < 12 && elapsed < 400) {
      // Tap
      if (watching) {
        const coords = videoToFtvCoords(e.clientX, e.clientY);
        if (coords) {
          sendTap(coords.x, coords.y);
          return;
        }
      }
      // Tap outside video area → toggle controls
      if (app.classList.contains('remote-open')) app.classList.remove('remote-open');
      else {
        toggleControls();
        if (window.matchMedia('(orientation: portrait)').matches) app.classList.toggle('remote-hidden');
      }
    }
  });
  stage.addEventListener('pointercancel', () => (tracking = false));

  let ctrlTimer;
  function toggleControls(force) {
    const on = force ?? !app.classList.contains('controls');
    app.classList.toggle('controls', on);
    clearTimeout(ctrlTimer);
    if (on) ctrlTimer = setTimeout(() => app.classList.remove('controls'), 4000);
  }
  function showHint() {
    if (localStorageGet('cubeHintSeen')) return;
    app.classList.add('hint');
    setTimeout(() => app.classList.remove('hint'), 5000);
    localStorageSet('cubeHintSeen', '1');
  }

  // ---------- remote handle ----------
  const remoteHandle = $('#remoteHandle');
  if (remoteHandle) {
    remoteHandle.addEventListener('click', () => app.classList.toggle('remote-hidden'));
    let handleY = 0;
    remoteHandle.addEventListener('touchstart', e => { handleY = e.touches[0].clientY; });
    remoteHandle.addEventListener('touchend', e => {
      const dy = handleY - e.changedTouches[0].clientY;
      if (dy > 30) app.classList.remove('remote-hidden');
      else if (dy < -30) app.classList.add('remote-hidden');
    });
  }

  // ---------- top bar ----------
  $('#topbar').addEventListener('click', async e => {
    const b = e.target.closest('button'); if (!b) return;
    toggleControls(true);
    const act = b.dataset.act;
    if (act === 'mute') { video.muted = !video.muted; b.textContent = video.muted ? '🔇' : '🔊'; }
    else if (act === 'float') floatVideo();
    else if (act === 'reload') { toast('Reconnecting…'); startStream(); }
    else if (act === 'remote') { app.classList.add('remote-open'); app.classList.remove('controls'); }
    else if (act === 'fullscreen') {
      try {
        if (document.fullscreenElement) await document.exitFullscreen();
        else { await document.documentElement.requestFullscreen({ navigationUI: 'hide' }); try { await screen.orientation.lock('landscape'); } catch {} }
      } catch { if (video.webkitEnterFullscreen) video.webkitEnterFullscreen(); }
    }
  });

  // ---------- remote buttons ----------
  const remote = $('#remote');
  remote.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.ftv) {
      if (b.dataset.confirm && !confirm(b.dataset.confirm)) return;
      sendFtvKey(b.dataset.ftv);
    } else if (b.dataset.app) {
      launchApp(b.dataset.app);
    } else if (b.dataset.act === 'recents') {
      sendFtvKey(187);
    }
  });

  // Search
  $('#sendText').addEventListener('click', () => sendText(searchInput.value.trim()));
  searchInput.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); sendText(searchInput.value.trim()); } });

  // ---------- misc ----------
  function localStorageGet(k) { try { return localStorage.getItem(k); } catch { return null; } }
  function localStorageSet(k, v) { try { localStorage.setItem(k, v); } catch {} }

  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/CubeTV/sw.js').catch(() => {});
})();
