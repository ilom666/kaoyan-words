/* 移动端误触返回拦截：拦截侧滑返回/浏览器返回，停留在当前页面 */
(() => {
  'use strict';

  const GUARD_KEY = '__wordsNavGuard';
  const HINT = '已拦截滑动返回，避免误触退出';
  let hintTimer = null;

  function safeState(value) {
    return value && typeof value === 'object' ? value : {};
  }

  function arm() {
    const current = safeState(history.state);
    if (current[GUARD_KEY]) return;
    try {
      history.pushState({ ...current, [GUARD_KEY]: Date.now() }, '');
    } catch (_) {
      /* 少数环境不允许 pushState，仍保留 CSS 侧滑抑制 */
    }
  }

  function installStyles() {
    if (document.getElementById('nav-guard-style')) return;
    const style = document.createElement('style');
    style.id = 'nav-guard-style';
    style.textContent = `
      html, body { overscroll-behavior-x: none; }
      #nav-guard-toast {
        position: fixed;
        left: 50%;
        bottom: calc(20px + env(safe-area-inset-bottom, 0px));
        transform: translate(-50%, 8px);
        z-index: 2147483647;
        max-width: calc(100vw - 40px);
        padding: 10px 16px;
        border-radius: 999px;
        background: rgba(22, 26, 38, .92);
        color: #fff;
        font: 600 13px/1.4 -apple-system, "PingFang SC", "Segoe UI", sans-serif;
        box-shadow: 0 8px 26px rgba(0, 0, 0, .22);
        opacity: 0;
        visibility: hidden;
        transition: opacity .18s ease, transform .18s ease;
        pointer-events: none;
        white-space: nowrap;
      }
      #nav-guard-toast.show {
        opacity: 1;
        visibility: visible;
        transform: translate(-50%, 0);
      }
    `;
    document.head.appendChild(style);
  }

  function notify() {
    let toast = document.getElementById('nav-guard-toast');
    if (!toast) {
      toast = document.createElement('div');
      toast.id = 'nav-guard-toast';
      toast.setAttribute('role', 'status');
      toast.setAttribute('aria-live', 'polite');
      document.body.appendChild(toast);
    }
    toast.textContent = HINT;
    toast.classList.add('show');
    clearTimeout(hintTimer);
    hintTimer = setTimeout(() => toast.classList.remove('show'), 2000);
  }

  installStyles();
  arm();

  window.addEventListener('popstate', () => {
    installStyles();
    arm();
    notify();
  });
})();
