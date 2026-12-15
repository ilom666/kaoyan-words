(() => {
  const AUTH_KEY = 'words.auth.cache';

  function applyUser(d) {
    try {
      localStorage.setItem(AUTH_KEY, JSON.stringify({ user: d.user || { username: '' }, admin: !!d.admin }));
    } catch (_) { /* 忽略 */ }
    const name = document.getElementById('auth-user');
    if (name) {
      name.textContent = d.user?.username || '';
      name.title = '当前账号：' + name.textContent;
    }
    const admin = document.getElementById('btn-admin');
    if (admin && d.admin) admin.hidden = false;
  }

  function applyCached() {
    let cached = null;
    try { cached = JSON.parse(localStorage.getItem(AUTH_KEY) || 'null'); } catch (_) { cached = null; }
    if (cached && cached.user) {
      applyUser(cached);
      return true;
    }
    return false;
  }

  fetch('/api/auth/session', { cache: 'no-store' })
    .then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
    .then(d => {
      if (!d.authenticated) {
        try { localStorage.removeItem(AUTH_KEY); } catch (_) {}
        location.replace('/login.html');
        return;
      }
      applyUser(d);
    })
    .catch(() => {
      // 离线或服务暂不可达：使用上次成功登录的本地标记，继续打开缓存中的 PWA 数据
      if (!applyCached()) location.replace('/login.html');
    });

  document.getElementById('btn-logout')?.addEventListener('click', async () => {
    try { await fetch('/api/auth/logout', { method: 'POST' }); } catch (_) {}
    try { window.WordPWA?.clearUserData?.(); } catch (_) {}
    try { localStorage.removeItem(AUTH_KEY); } catch (_) {}
    location.replace('/login.html');
  });
})();
