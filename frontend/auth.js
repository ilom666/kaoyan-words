(() => {
  fetch('/api/auth/session', { cache: 'no-store' })
    .then(r => r.json())
    .then(d => {
      if (!d.authenticated) { location.replace('/login.html'); return; }
      const name = document.getElementById('auth-user');
      if (name) { name.textContent = d.user?.username || ''; name.title = '当前账号：' + name.textContent; }
      const admin = document.getElementById('btn-admin');
      if (admin && d.admin) admin.hidden = false;
    })
    .catch(() => location.replace('/login.html'));

  document.getElementById('btn-logout')?.addEventListener('click', async () => {
    await fetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
    location.replace('/login.html');
  });
})();
