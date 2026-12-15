/* 移动端误触返回拦截：安卓边缘手势拦截 + History 哨兵，持续阻止返回/退出 */
(() => {
  'use strict';

  const GUARD_KEY = '__wordsNavGuard';
  const HINT = '已拦截滑动返回，避免误触退出';
  let hintTimer = null;

  function safeState(value) {
    return value && typeof value === 'object' ? value : {};
  }

  function pushGuard() {
    const current = safeState(history.state);
    try {
      history.pushState({ ...current, [GUARD_KEY]: Date.now(), seq: (current.seq || 0) + 1 }, '');
    } catch (_) {
      /* 少数环境不允许 pushState，仍保留触摸层拦截 */
    }
  }

  function arm(force) {
    if (force || !safeState(history.state)[GUARD_KEY]) pushGuard();
  }

  function installStyles() {
    if (document.getElementById('nav-guard-style')) return;
    const style = document.createElement('style');
    style.id = 'nav-guard-style';
    style.textContent = `
      html, body { overscroll-behavior-x: none; touch-action: pan-y pinch-zoom; }
      [data-nav-guard-scroll] { touch-action: auto !important; }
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

  const EDGE = 28;
  let touch = null;
  let bouncing = false;

  function markHorizontalScroller(target) {
    let el = target;
    while (el && el !== document.body) {
      const style = getComputedStyle(el);
      if (/auto|scroll/.test(style.overflowX) && el.scrollWidth > el.clientWidth) {
        el.setAttribute('data-nav-guard-scroll', '1');
        return true;
      }
      el = el.parentElement;
    }
    return false;
  }

  document.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1) { touch = null; return; }
    const t = e.touches[0];
    touch = {
      x: t.clientX,
      y: t.clientY,
      blocked: false,
      scrollable: markHorizontalScroller(e.target),
    };
  }, { passive: true });

  document.addEventListener('touchmove', (e) => {
    if (!touch || e.touches.length !== 1) return;
    const t = e.touches[0];
    const dx = t.clientX - touch.x;
    const dy = t.clientY - touch.y;
    if (!touch.blocked && !touch.scrollable &&
        (touch.x <= EDGE || touch.x >= window.innerWidth - EDGE) &&
        Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * 1.2) {
      touch.blocked = true;
      if (e.cancelable) e.preventDefault();
      arm(true);
      notify();
    }
  }, { passive: false });

  ['touchend', 'touchcancel'].forEach(type =>
    document.addEventListener(type, () => { touch = null; }, { passive: true }));

  installStyles();
  arm();

  window.addEventListener('popstate', () => {
    installStyles();
    if (bouncing) { bouncing = false; return; }
    notify();
    bouncing = true;
    try { history.go(1); } catch (_) { /* 无前进记录时忽略 */ }
    pushGuard();
    setTimeout(() => { bouncing = false; }, 300);
  });
})();
