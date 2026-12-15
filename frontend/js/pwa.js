/* ===== PWA 注册与缓存辅助 ===== */
(() => {
  'use strict';

  const hasSW = 'serviceWorker' in navigator;

  function postToSW(msg) {
    if (!hasSW) return;
    try {
      const sw = navigator.serviceWorker;
      if (sw.controller) {
        sw.controller.postMessage(msg);
      } else {
        sw.ready.then(reg => {
          if (reg.active) reg.active.postMessage(msg);
        }).catch(() => {});
      }
    } catch (_) { /* 忽略 */ }
  }

  window.WordPWA = {
    /** 词库内容被编辑/导入后通知 Service Worker 删掉旧缓存 */
    invalidateWords() {
      postToSW({ type: 'invalidate-words' });
    },
    /** 退出登录时清理本地用户缓存与状态缓存 */
    clearUserData() {
      try {
        localStorage.removeItem('words.state.cache');
        localStorage.removeItem('words.state.pending');
        localStorage.removeItem('words.auth.cache');
        localStorage.removeItem('words.feedOpen');
      } catch (_) { /* 忽略 */ }
      postToSW({ type: 'clear-user-cache' });
    },
    /** 判断当前是否处于可离线缓存的安全环境（HTTPS 或 localhost） */
    isSecureContext() {
      return window.isSecureContext !== false;
    },
  };

  if (!hasSW) return;

  window.addEventListener('load', () => {
    try {
      navigator.serviceWorker.register('/sw.js', { scope: '/' }).then((reg) => {
        try { reg.update().catch(() => {}); } catch (_) {}
      }).catch(() => { /* HTTP 局域网等非安全上下文会注册失败，不影响正常使用 */ });
    } catch (_) {}
  });

  // 请求持久化存储，降低浏览器清掉离线缓存和 IndexedDB 的概率
  if (navigator.storage && navigator.storage.persist) {
    navigator.storage.persist().catch(() => {});
  }
})();
