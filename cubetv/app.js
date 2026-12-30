// CubeTV — Fire TV Cube remote control
(() => {
  const $ = s => document.querySelector(s);
  const statusEl = $('#status');
  const searchInput = $('#searchInput');
  const buzz = () => navigator.vibrate && navigator.vibrate(15);

  // ---------- ADB key send ----------
  async function sendKey(keycode) {
    buzz();
    try {
      const r = await fetch('/api/firetv/key', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ keycode: Number(keycode) }),
      });
      const j = await r.json();
      if (!j.ok) showStatus(false);
      else showStatus(true);
    } catch {
      showStatus(false);
    }
  }

  // ---------- App launch ----------
  async function launchApp(pkg) {
    buzz();
    try {
      const r = await fetch('/api/firetv/app', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pkg }),
      });
      const j = await r.json();
      if (!j.ok) showStatus(false);
      else showStatus(true);
    } catch {
      showStatus(false);
    }
  }

  // ---------- Text input ----------
  async function sendText(text) {
    if (!text) return;
    buzz();
    try {
      const r = await fetch('/api/firetv/text', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text }),
      });
      const j = await r.json();
      if (j.ok) {
        searchInput.value = '';
        showStatus(true);
      } else showStatus(false);
    } catch {
      showStatus(false);
    }
  }

  // ---------- Status indicator ----------
  function showStatus(online) {
    statusEl.className = 'status ' + (online ? 'online' : 'offline');
    statusEl.querySelector('.label').textContent = online ? 'Connected' : 'Offline';
  }

  // Check connection on load
  async function checkConnection() {
    try {
      const r = await fetch('/api/firetv/status');
      const j = await r.json();
      showStatus(j.connected);
      if (!j.connected) {
        // Try to reconnect
        await fetch('/api/firetv/connect', { method: 'POST' });
        const r2 = await fetch('/api/firetv/status');
        const j2 = await r2.json();
        showStatus(j2.connected);
      }
    } catch {
      showStatus(false);
    }
  }

  // ---------- Button handlers ----------
  document.querySelector('.remote').addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;

    if (b.dataset.key) {
      if (b.dataset.confirm && !confirm(b.dataset.confirm)) return;
      sendKey(b.dataset.key);
    } else if (b.dataset.app) {
      launchApp(b.dataset.app);
    } else if (b.dataset.act === 'recents') {
      // Long-press home = recents on Fire TV, or use the app switcher key
      sendKey(187); // KEYCODE_APP_SWITCH
    }
  });

  // Send text button
  $('#sendText').addEventListener('click', () => {
    sendText(searchInput.value.trim());
  });

  // Enter key in search input
  searchInput.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      e.preventDefault();
      sendText(searchInput.value.trim());
    }
  });

  // ---------- Swipe gestures on d-pad area for quick nav ----------
  const dpad = document.querySelector('.dpad');
  let sx = 0, sy = 0;
  dpad.addEventListener('touchstart', e => {
    if (e.target.closest('button')) return;
    sx = e.touches[0].clientX; sy = e.touches[0].clientY;
  });
  dpad.addEventListener('touchend', e => {
    if (e.target.closest('button')) return;
    const dx = e.changedTouches[0].clientX - sx;
    const dy = e.changedTouches[0].clientY - sy;
    const ax = Math.abs(dx), ay = Math.abs(dy);
    if (ax < 20 && ay < 20) return;
    if (ay > ax) sendKey(dy < 0 ? 19 : 20); // up:19 down:20
    else sendKey(dx < 0 ? 21 : 22);          // left:21 right:22
  });

  // ---------- Init ----------
  checkConnection();
  // Poll connection every 30s
  setInterval(checkConnection, 30000);

  // Service worker
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/cubetv/sw.js').catch(() => {});
})();
