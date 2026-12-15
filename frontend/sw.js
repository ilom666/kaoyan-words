/* ===== PWA Service Worker =====
 * - 应用壳（HTML/CSS/JS/图标）缓存优先 + 后台更新，离线可打开
 * - /api/words 缓存优先 + 后台 ETag 条件更新，避免每次启动重复下载 3MB 词库
 * - 其他 /api/*（登录态、状态读写、导出、AI 等）不拦截，交给页面自身处理离线回退
 */
'use strict';

const VERSION = 'v10';
const SHELL_CACHE = 'words-shell-' + VERSION;
const DATA_CACHE = 'words-data-' + VERSION;
const WORDS_KEY = '/api/words';
const WORDS_URL = new URL(WORDS_KEY, self.location.origin).href;

const SHELL = [
  '/index.html',
  '/login.html',
  '/css/style.css',
  '/css/feed.css',
  '/css/dashboard.css',
  '/js/nav-guard.js',
  '/js/auth.js',
  '/js/games.js',
  '/js/reading.js',
  '/js/feed.js',
  '/js/ebbinghaus.js',
  '/js/app.js',
  '/js/pwa.js',
  '/manifest.webmanifest',
  '/favicon.svg',
  '/assets/icons/icon-192.png',
  '/assets/icons/icon-512.png',
  '/assets/icons/icon-maskable-512.png',
  '/assets/icons/apple-touch-icon.png',
];

const OFFLINE_HTML = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>离线中 · 刷单词</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#eef0f6;color:#1b1f2e;font-family:-apple-system,"PingFang SC","Segoe UI",sans-serif;text-align:center;padding:24px}.box{background:#fff;border:1px solid #e4e7f0;border-radius:20px;padding:28px 24px;box-shadow:0 10px 34px rgba(35,45,90,.1);max-width:360px}h1{margin:0 0 8px;font-size:20px}p{margin:0;color:#6a7186;font-size:14px;line-height:1.7}</style></head><body><div class="box"><h1>📖 刷单词离线中</h1><p>还没有缓存到应用页面。请先联网打开一次本应用，之后即可离线使用缓存词库和进度。</p></div></body></html>`;

function offlinePage() {
  return new Response(OFFLINE_HTML, {
    status: 503,
    headers: { 'Content-Type': 'text/html; charset=utf-8' },
  });
}

function offlineJson() {
  return new Response(JSON.stringify({ ok: false, error: 'offline' }), {
    status: 503,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

/* ---------- 安装：预缓存应用壳（强制绕过 HTTP 缓存） ---------- */
self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL_CACHE);
    await Promise.all(SHELL.map(async (url) => {
      try {
        const res = await fetch(new Request(url, { cache: 'reload' }));
        if (!res || !res.ok) return;
        // 关键：index.html/login.html 需要登录态，未登录时可能被重定向到登录页；
        // 只缓存最终路径与目标一致的真实页面，避免把登录页当成首页缓存导致死循环
        if (res.redirected || new URL(res.url).pathname !== url) return;
        await cache.put(url, res.clone());
      } catch (_) { /* 单个资源失败不阻塞安装 */ }
    }));
    await self.skipWaiting();
  })());
});

/* ---------- 激活：清理旧版本缓存并接管页面 ---------- */
self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(
      keys.filter(k => k !== SHELL_CACHE && k !== DATA_CACHE).map(k => caches.delete(k))
    );
    await self.clients.claim();
  })());
});

/* ---------- 页面导航：缓存壳秒开 + 后台更新 ---------- */
async function handleNavigation(event, path) {
  const cache = await caches.open(SHELL_CACHE);
  let target = '/index.html';
  if (path === '/login.html') target = '/login.html';
  else if (path === '/admin.html') target = null;

  if (!target) {
    try { return await fetch(event.request); } catch (_) { return offlinePage(); }
  }

  const cached = await cache.match(target);
  // 后台更新壳：遵循重定向结果，仅当最终页面就是目标页时才写回，避免把登录页存成 index.html
  const network = fetch(event.request, { cache: 'no-store' }).then(async (res) => {
    try {
      if (res && res.ok && !res.redirected) {
        const finalPath = new URL(res.url).pathname;
        const matches = finalPath === target || (target === '/index.html' && finalPath === '/');
        if (matches) await cache.put(target, res.clone());
      }
    } catch (_) {}
    return res;
  }).catch(() => null);

  if (cached) {
    event.waitUntil(network);
    return cached;
  }
  const res = await network;
  return res || offlinePage();
}

/* ---------- 静态资源：缓存优先 + 后台更新（忽略 ?v= 版本参数） ---------- */
async function handleShell(event, path) {
  const cache = await caches.open(SHELL_CACHE);
  const cached = await cache.match(path);
  const network = fetch(new Request(path, { cache: 'no-store' })).then(async (res) => {
    if (res && res.ok) await cache.put(path, res.clone());
    return res;
  }).catch(() => null);

  if (cached) {
    event.waitUntil(network);
    return cached;
  }
  const res = await network;
  if (res) return res;
  return new Response('', { status: 503, headers: { 'Cache-Control': 'no-store' } });
}

/* ---------- 词库数据：缓存优先 + ETag 后台条件更新 ---------- */
async function fetchWords(cache, cached) {
  const headers = {};
  if (cached) {
    const etag = cached.headers.get('ETag');
    if (etag) headers['If-None-Match'] = etag;
  }
  try {
    const res = await fetch(WORDS_URL, {
      credentials: 'same-origin',
      cache: 'no-store',
      headers,
    });
    if (res.status === 304) return cached || res;
    if (res && res.ok) await cache.put(WORDS_KEY, res.clone());
    return res;
  } catch (_) {
    return null;
  }
}

async function handleWords(event) {
  const cache = await caches.open(DATA_CACHE);
  const cached = await cache.match(WORDS_KEY);
  const forceFresh = event.request.headers.get('X-Words-Fresh') === '1';

  if (forceFresh) {
    const res = await fetchWords(cache, null);
    return res || cached || offlineJson();
  }
  if (cached) {
    event.waitUntil(fetchWords(cache, cached).catch(() => null));
    return cached;
  }
  const res = await fetchWords(cache, null);
  return res || offlineJson();
}

/* ---------- 请求分发 ---------- */
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  const path = url.pathname;

  if (path === WORDS_KEY) {
    event.respondWith(handleWords(event));
    return;
  }
  // 其余接口（session/state/youdao/export/ai）保持直连，由页面处理离线与缓存
  if (path.startsWith('/api/')) return;

  if (req.mode === 'navigate') {
    event.respondWith(handleNavigation(event, path));
    return;
  }
  if (SHELL.includes(path)) {
    event.respondWith(handleShell(event, path));
  }
});

/* ---------- 页面消息：词库修改后失效缓存 / 退出登录清理 ---------- */
self.addEventListener('message', (event) => {
  const data = event.data || {};
  if (data.type === 'invalidate-words' || data.type === 'clear-user-cache') {
    event.waitUntil(caches.open(DATA_CACHE).then(cache => cache.delete(WORDS_KEY)));
  }
});
