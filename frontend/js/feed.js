/* ===== 沉浸式刷词（短视频式）逻辑 =====
 * 交互参考「无痛单词」：
 *  - 全屏卡片流，上下滑切换，跟手动画
 *  - 无需手动选择认识/不认识，按停留时长自动判定熟悉度
 *  - 自动发音、点按查看词义、记忆/例句/词根等扩展详情在底部面板
 *  - 判定可撤销、熟悉度可手动校准、无任务压力随时退出并续刷
 */
(() => {
  'use strict';

  const FEED_DEFAULTS = {
    autoSpeak: true,
    autoJudge: true,
    mask: false,
    knownMs: 1200,
    unknownMs: 4000,
    invertSwipe: false,
  };
  const SKIP_MS = 400;           // 极快划过（<0.4s）视为误触，不判定
  const JUDGE_SHOW_MS = 3200;    // 判定提示停留时间
  const ANIM_MS = 290;           // 翻卡动画时长
  const POS_RE = /^\s*(n|v|adj|adv|prep|conj|pron|vt|vi|art|num|int(?:erj)?|abbr|pl)\s*[\.．、]\s*/i;
  const PART_ACCENT = {
    1: { accent: '#f0556e', deep: '#d63a58' },
    2: { accent: '#5b7cfa', deep: '#3f5fe0' },
    3: { accent: '#12a37c', deep: '#0c8563' },
  };
  const OPEN_KEY = 'words.feedOpen';

  let D = null;
  let bound = false;
  const F = {
    active: false,
    queue: [],
    qi: 0,
    round: 1,
    source: 'home',
    startedAt: 0,
    reviewMode: false,
    reviewDone: new Set(),
    revealed: true,
    manual: false,
    animating: false,
    pointer: null,
    dragging: false,
    dwellActive: false,
    dwellStart: 0,
    dwellAcc: 0,
    sheet: null,
    sheetTimer: null,
    lastJudge: null,
    judgeTimer: null,
    wheelAcc: 0,
    wheelLast: 0,
    wheelLockUntil: 0,
    nextPool: null,
    pendingNotice: '',
    audioHintShown: false,
  };

  /* ---------- 小工具 ---------- */
  const $id = (id) => document.getElementById(id);
  const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtSec = (ms) => {
    const s = (Math.max(0, ms) / 1000).toFixed(1);
    return s.replace(/\.0$/, '') + 's';
  };
  function todayStr() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }
  function getOpenFlag() { try { return localStorage.getItem(OPEN_KEY); } catch (_) { return null; } }
  function setOpenFlag(on) {
    try { if (on) localStorage.setItem(OPEN_KEY, '1'); else localStorage.removeItem(OPEN_KEY); } catch (_) { /* 忽略隐私模式 */ }
  }

  /* ---------- 设置 ---------- */
  function rawSettings() {
    const st = D?.getSettings?.() || {};
    return st.feed && typeof st.feed === 'object' ? st.feed : {};
  }
  function fs() {
    const f = rawSettings();
    const known = clamp(Number(f.knownMs) || FEED_DEFAULTS.knownMs, 500, 5000);
    const unknown = clamp(Number(f.unknownMs) || FEED_DEFAULTS.unknownMs, 1000, 12000);
    return {
      autoSpeak: f.autoSpeak !== false,
      autoJudge: f.autoJudge !== false,
      mask: !!f.mask,
      knownMs: known,
      unknownMs: Math.max(known + 500, unknown),
      invertSwipe: !!f.invertSwipe,
    };
  }
  function setSetting(key, val) {
    const st = D.getSettings();
    const f = { ...FEED_DEFAULTS, ...rawSettings() };
    if (key === 'knownMs') {
      val = clamp(Number(val) || FEED_DEFAULTS.knownMs, 500, 5000);
      f.knownMs = val;
      if (f.unknownMs < val + 500) f.unknownMs = Math.min(12000, val + 500);
    } else if (key === 'unknownMs') {
      val = clamp(Number(val) || FEED_DEFAULTS.unknownMs, 1000, 12000);
      f.unknownMs = val;
      if (f.knownMs > val - 500) f.knownMs = Math.max(500, val - 500);
    } else {
      f[key] = val;
    }
    st.feed = f;
    D.saveSettings();
    applySettingEffect(key, val);
    if (F.sheet === 'settings') renderSheet();
  }
  function applySettingEffect(key, val) {
    if (key === 'mask') {
      F.revealed = !val;
      applyMaskState();
    } else if (key === 'invertSwipe') {
      updateHint();
      if (F.active) renderCards();
    } else if (key === 'autoSpeak') {
      updateRail();
      if (val) autoSpeakCurrent();
    } else if (key === 'autoJudge') {
      if (!val) hideJudge();
    }
  }

  /* ---------- 词条辅助 ---------- */
  function curWord() { return F.queue[F.qi]; }
  function parseMeaning(w) {
    const raw = w?.meaning || '';
    const m = raw.match(POS_RE);
    if (m) return { pos: m[1], text: raw.slice(m[0].length) };
    return { pos: '', text: raw };
  }
  function cardPart(w) {
    const p = +(w?.part || 1);
    return PART_ACCENT[p] ? p : 1;
  }
  function setAccent(w) {
    const view = $id('view-feed');
    if (!view) return;
    const a = PART_ACCENT[cardPart(w)] || PART_ACCENT[1];
    view.style.setProperty('--feed-accent', a.accent);
    view.style.setProperty('--feed-accent-deep', a.deep);
  }
  function forwardSign() { return fs().invertSwipe ? -1 : 1; }
  function cardH() {
    const cur = $id('feed-stage')?.querySelector('.feed-card[data-role="cur"]');
    return (cur?.offsetHeight || $id('feed-stage')?.clientHeight || 560) + 28;
  }

  /* ---------- 卡片渲染 ---------- */
  function cardHTML(w, role) {
    const part = cardPart(w);
    const p = parseMeaning(w);
    const word = w.word || '(缺词)';
    const wcls = word.length > 16 ? 'fc-word-xlong' : word.length > 10 ? 'fc-word-long' : '';
    const phonetic = D.phoneticOf(w);
    const group = String(w.group || '').trim();
    const lesson = D.lessonLabelOf(w);
    const starred = !!D.getStarred()[w.id];
    const flags = [];
    if (w.suspect) flags.push(`<span class="fc-flag warn" title="${esc(w.suspect)}">待校对</span>`);
    if (starred) flags.push('<span class="fc-flag star">★ 已收藏</span>');
    const hints = (w.hints || []).filter(h => h && (h.text || h.type));
    const h0 = hints[0];
    const exHtml = (w.example_en || w.example_zh) ? `
      <div class="fc-example">
        <div class="fc-sec-label">例句</div>
        ${w.example_en ? `<div class="fc-ex-en">${esc(w.example_en)}<button class="fc-ex-speak" type="button" data-act="speak-ex" data-say="${esc(w.example_en)}" title="朗读例句" aria-label="朗读例句">🔊</button></div>` : ''}
        ${w.example_zh ? `<div class="fc-ex-zh">${esc(w.example_zh)}</div>` : ''}
      </div>` : '';
    const hintHtml = h0 ? `
      <div class="fc-hint">
        <div class="fc-hint-head">记忆提示${h0.type ? `<span class="fc-hint-type">${esc(h0.type)}</span>` : ''}</div>
        <div class="fc-hint-text">${esc(h0.text || '')}</div>
      </div>` : '';
    const masked = role === 'cur' ? !F.revealed : fs().mask;
    return `
      <article class="feed-card fc-part-${part}${masked ? ' is-masked' : ''}" data-role="${role}" data-id="${w.id}">
        <div class="fc-glow" aria-hidden="true"></div>
        <div class="fc-inner">
          <div class="fc-meta-row">
            ${group ? `<span class="fc-group-chip">${esc(group)}</span>` : (lesson ? `<span class="fc-group-chip">${esc(lesson)}</span>` : '')}
            ${flags.join('')}
          </div>
          <div class="fc-hero">
            <div class="fc-word-line">
              <h1 class="fc-word ${wcls}">${esc(word)}</h1>
              <button class="fc-speak" type="button" data-act="speak" title="朗读单词" aria-label="朗读单词">🔊</button>
            </div>
            <div class="fc-phonetic">${esc(phonetic || ' ')}</div>
          </div>
          <div class="fc-cover-wrap">
            <div class="fc-cover">
              <div class="fc-meaning">
                ${p.pos ? `<span class="fc-pos">${esc(p.pos)}.</span>` : ''}
                <span class="fc-meaning-text">${esc(p.text || '(无词义)')}</span>
              </div>
              ${exHtml}
              ${hintHtml}
            </div>
            <div class="fc-veil">
              <span class="fc-veil-ico" aria-hidden="true">👁</span>
              <b>轻点卡片显示词义</b>
              <span class="fc-veil-sub">点击任意处显示释义与例句</span>
            </div>
          </div>
          <div class="fc-foot">
            <button class="fc-detail-btn" type="button" data-act="detail">查看完整详情 <span class="fc-detail-arrow" aria-hidden="true">›</span></button>
            <span class="fc-foot-meta">${w.seq ? `第 ${esc(w.seq)} 词` : ''}</span>
          </div>
        </div>
      </article>`;
  }

  function buildNextRoundPool() {
    const q = F.queue;
    if (!q.length) return [];
    const known = D.getKnown();
    const unfamiliar = q.filter(w => known[w.id] !== 1);
    if (!unfamiliar.length) {
      F.pendingNotice = '本轮已全部认识 · 随机巩固一轮';
      return D.shuffle(q.slice());
    }
    F.pendingNotice = `第 ${F.round + 1} 轮 · 不熟词优先`;
    const a = D.shuffle(unfamiliar);
    if (a.length >= 8) return a;
    const b = D.shuffle(q.filter(w => known[w.id] === 1)).slice(0, 12);
    return D.shuffle([...a, ...b]);
  }

  function renderCards() {
    const stage = $id('feed-stage');
    if (!stage) return;
    const cur = curWord();
    if (!cur) return;
    setAccent(cur);
    const prev = F.qi > 0 ? F.queue[F.qi - 1] : null;
    let nextW = null;
    if (F.qi + 1 < F.queue.length) {
      nextW = F.queue[F.qi + 1];
    } else if (!F.reviewMode) {
      if (!F.nextPool) F.nextPool = buildNextRoundPool();
      nextW = F.nextPool && F.nextPool[0];
    }
    stage.innerHTML = '';
    if (prev) stage.insertAdjacentHTML('beforeend', cardHTML(prev, 'prev'));
    if (nextW) stage.insertAdjacentHTML('beforeend', cardHTML(nextW, 'next'));
    stage.insertAdjacentHTML('beforeend', cardHTML(cur, 'cur'));
    applyMaskState();
    positionCards(0);
    updateTopBar();
    updateRail();
  }

  function positionCards(dy) {
    const stage = $id('feed-stage');
    if (!stage) return;
    const f = forwardSign();
    const H = cardH();
    const fracNext = clamp((-f * dy) / H, 0, 1);
    const fracPrev = clamp((f * dy) / H, 0, 1);
    const pulled = Math.max(fracNext, fracPrev);
    const cur = stage.querySelector('.feed-card[data-role="cur"]');
    const next = stage.querySelector('.feed-card[data-role="next"]');
    const prev = stage.querySelector('.feed-card[data-role="prev"]');
    if (cur) {
      cur.style.transform = `translate(-50%, ${dy}px) scale(${(1 - 0.035 * pulled).toFixed(4)})`;
      cur.style.opacity = String(1 - 0.32 * pulled);
    }
    if (next) {
      const y = f * H + dy;
      next.style.transform = `translate(-50%, ${y}px) scale(${(0.94 + 0.06 * fracNext).toFixed(4)})`;
      next.style.opacity = String(0.3 + 0.7 * fracNext);
    }
    if (prev) {
      const y = -f * H + dy;
      prev.style.transform = `translate(-50%, ${y}px) scale(${(0.94 + 0.06 * fracPrev).toFixed(4)})`;
      prev.style.opacity = String(0.3 + 0.7 * fracPrev);
    }
  }

  function applyMaskState() {
    const stage = $id('feed-stage');
    if (!stage) return;
    const maskSetting = !!fs().mask;
    stage.querySelectorAll('.feed-card').forEach(card => {
      // 当前卡跟随显隐状态；上/下一张预览卡预置为切卡后的初始状态，避免滑动过程中先露出词义
      const masked = card.dataset.role === 'cur' ? !F.revealed : maskSetting;
      card.classList.toggle('is-masked', masked);
    });
  }

  function updateTopBar() {
    const w = curWord();
    if (!w) return;
    const lesson = D.lessonLabelOf(w);
    const group = String(w.group || '').trim();
    const lessonEl = $id('feed-lesson');
    if (lessonEl) {
      const base = [lesson, group].filter(Boolean).join(' · ') || '沉浸刷词';
      lessonEl.textContent = (F.reviewMode ? '艾宾浩斯复习 · ' : '') + base;
    }
    const posEl = $id('feed-pos');
    if (posEl) {
      const tail = F.reviewMode ? ' · 复习' : (F.round > 1 ? ` · 第${F.round}轮` : '');
      posEl.textContent = `${F.qi + 1} / ${F.queue.length}${tail}`;
    }
    const fill = $id('feed-progress-fill');
    if (fill) fill.style.width = `${F.queue.length ? Math.round((F.qi + 1) / F.queue.length * 100) : 0}%`;
  }

  function updateRail() {
    const w = curWord();
    if (!w) return;
    const starred = !!D.getStarred()[w.id];
    const starBtn = $id('feed-btn-star');
    if (starBtn) {
      starBtn.classList.toggle('is-on', starred);
      const ico = starBtn.querySelector('.frb-ico');
      const lbl = starBtn.querySelector('.frb-lbl');
      if (ico) ico.textContent = starred ? '★' : '☆';
      if (lbl) lbl.textContent = starred ? '已收藏' : '收藏';
    }
    const fam = D.getKnown()[w.id];
    const calBtn = $id('feed-btn-calibrate');
    if (calBtn) {
      calBtn.classList.toggle('is-fam1', fam === 1);
      calBtn.classList.toggle('is-fam2', fam === 2);
      calBtn.title = fam === 1 ? '当前：认识（点击校准）' : fam === 2 ? '当前：不认识（点击校准）' : '当前：未判定（点击校准）';
    }
    const soundBtn = $id('feed-sound');
    if (soundBtn) {
      const on = fs().autoSpeak;
      soundBtn.textContent = on ? '🔊' : '🔇';
      soundBtn.classList.toggle('off', !on);
      soundBtn.title = on ? '自动发音：开（点击关闭）' : '自动发音：关（点击开启）';
    }
    updateHint();
  }

  function updateHint() {
    const hint = $id('feed-hint');
    if (!hint) return;
    const f = fs();
    const dir = f.invertSwipe ? '下滑下一个 · 上滑上一个' : '上滑下一个 · 下滑上一个';
    hint.textContent = `${dir} · 轻点显示/隐藏词义`;
  }

  /* ---------- 停留时长与判定 ---------- */
  function startDwell() {
    F.dwellAcc = 0;
    F.dwellActive = false;
    if (!F.active) return;
    if (document.hidden || F.sheet === 'settings') return;
    F.dwellStart = performance.now();
    F.dwellActive = true;
  }
  function pauseDwell() {
    if (!F.dwellActive) return;
    F.dwellAcc += performance.now() - F.dwellStart;
    F.dwellActive = false;
  }
  function resumeDwell() {
    if (F.dwellActive || !F.active) return;
    if (document.hidden || F.sheet === 'settings' || F.animating) return;
    F.dwellStart = performance.now();
    F.dwellActive = true;
  }
  function stopDwell() {
    if (F.dwellActive) F.dwellAcc += performance.now() - F.dwellStart;
    F.dwellActive = false;
  }
  function currentDwell() {
    return F.dwellAcc + (F.dwellActive ? performance.now() - F.dwellStart : 0);
  }

  function ensureDaily() {
    const st = D.getState();
    const today = todayStr();
    let d = st.feedDaily;
    if (!d || d.date !== today) {
      d = { date: today, seen: 0, known: 0, unknown: 0 };
      st.feedDaily = d;
    }
    return d;
  }

  function judgeBeforeLeave() {
    const w = curWord();
    if (!w) return;
    const dwell = currentDwell();
    stopDwell();
    const f = fs();
    const known = D.getKnown();
    const prev = known[w.id];
    let val = 0;
    if (f.autoJudge && !F.manual) {
      if (dwell < SKIP_MS) val = 0;
      else if (dwell <= f.knownMs) val = 1;
      else if (dwell >= f.unknownMs) val = 2;
      else val = 0;
    }
    const st = D.getState();
    const stats = st.feedStats = st.feedStats || {};
    const oldStat = stats[w.id];
    const entry = { d: Math.round(dwell), j: val, t: Date.now(), n: (oldStat?.n || 0) + 1 };
    const daily = ensureDaily();
    daily.seen++;
    if (D.onWordSeen) D.onWordSeen(w);
    let counted = false;
    if (!F.manual && (val === 1 || val === 2)) {
      if (val === 1) daily.known++;
      if (val === 2) daily.unknown++;
      counted = true;
    }
    let changed = false;
    if (val === 1 || val === 2) {
      if (prev !== val) {
        known[w.id] = val;
        changed = true;
      }
    }
    stats[w.id] = entry;
    st.known = known;

    // 与艾宾浩斯复习/记忆打卡联动
    if (F.reviewMode) {
      if (!F.manual && !F.reviewDone.has(w.id)) {
        if (D.onKnownChange) D.onKnownChange(w, val, { review: true, prev, dwell });
        F.reviewDone.add(w.id);
      }
    } else if (changed && !F.manual) {
      if (D.onKnownChange) D.onKnownChange(w, val, { review: false, prev, dwell });
    }

    if (F.reviewMode) {
      if (!F.manual) {
        F.lastJudge = null;
        showJudge(val, dwell, false, { review: true, undoable: false });
      }
    } else if (changed) {
      F.lastJudge = {
        id: w.id, hadPrev: prev !== undefined, prev, val,
        counted, manual: false,
        prevStat: oldStat ? { ...oldStat } : null,
      };
      showJudge(val, dwell, false);
    } else if (!F.manual) {
      hideJudge();
      if (F.lastJudge) F.lastJudge = null;
    }
    D.persist();
  }

  function calibrate(val) {
    const w = curWord();
    if (!w) return;
    F.manual = true;
    const known = D.getKnown();
    const prev = known[w.id];
    if (val === 0) delete known[w.id];
    else known[w.id] = val;
    const st = D.getState();
    const stats = st.feedStats = st.feedStats || {};
    const oldStat = stats[w.id];
    const daily = ensureDaily();
    if (D.onWordSeen) D.onWordSeen(w);
    const counted = val === 1 || val === 2;
    if (counted) {
      if (val === 1) daily.known++;
      if (val === 2) daily.unknown++;
    }
    st.known = known;
    if (F.reviewMode) {
      if (!F.reviewDone.has(w.id)) {
        if (D.onKnownChange) D.onKnownChange(w, val, { review: true, prev, manual: true });
        F.reviewDone.add(w.id);
      }
      F.lastJudge = null;
    } else {
      if (D.onKnownChange) D.onKnownChange(w, val, { review: false, prev, manual: true });
      F.lastJudge = {
        id: w.id, hadPrev: prev !== undefined, prev, val,
        counted, manual: true,
        prevStat: oldStat ? { ...oldStat } : null,
      };
    }
    if (F.sheet === 'calibrate') closeSheet();
    D.persist();
    updateRail();
    showJudge(val, 0, true, { review: F.reviewMode, undoable: !F.reviewMode });
  }

  function undoJudge() {
    const j = F.lastJudge;
    if (!j || F.reviewMode) return;
    const known = D.getKnown();
    if (j.hadPrev) known[j.id] = j.prev;
    else delete known[j.id];
    const st = D.getState();
    const daily = ensureDaily();
    if (j.counted) {
      if (j.val === 1) daily.known = Math.max(0, daily.known - 1);
      if (j.val === 2) daily.unknown = Math.max(0, daily.unknown - 1);
    }
    const stats = st.feedStats = st.feedStats || {};
    if (j.prevStat) stats[j.id] = j.prevStat;
    else if (j.manual) delete stats[j.id];
    st.known = known;
    F.lastJudge = null;
    D.persist();
    hideJudge();
    updateRail();
    if (F.sheet === 'detail' || F.sheet === 'calibrate') renderSheet();
    D.toast('已撤销');
  }

  function showJudge(val, dwell, manual, opts = {}) {
    const el = $id('feed-judge');
    if (!el) return;
    const ico = $id('feed-judge-ico');
    const txt = $id('feed-judge-text');
    const undoBtn = $id('feed-undo');
    const review = !!opts.review;
    const undoable = opts.undoable !== false && !review;
    if (undoBtn) undoBtn.hidden = !undoable;
    el.classList.remove('is-unknown', 'is-fuzzy', 'is-manual', 'is-known', 'show');
    const labels = { 1: '认识', 2: '不认识', 0: '模糊 / 未定' };
    if (val === 1) el.classList.add('is-known');
    else if (val === 2) el.classList.add('is-unknown');
    else el.classList.add(manual ? 'is-manual' : 'is-fuzzy');
    if (ico) ico.textContent = val === 1 ? '✓' : val === 2 ? '!' : '~';
    let text;
    if (manual) text = `已校准：${labels[val]}`;
    else if (review) {
      if (val === 1) text = `复习：认识 · 停留 ${fmtSec(dwell)}`;
      else if (val === 2) text = `复习：不认识 · 稍后再复习`;
      else text = '复习：记忆模糊 · 保持待复习';
    } else text = `判定：${labels[val]} · 停留 ${fmtSec(dwell)}`;
    if (txt) txt.textContent = text;
    void el.offsetWidth;
    el.classList.add('show');
    clearTimeout(F.judgeTimer);
    F.judgeTimer = setTimeout(() => {
      hideJudge();
      F.lastJudge = null;
    }, JUDGE_SHOW_MS);
  }
  function hideJudge() {
    clearTimeout(F.judgeTimer);
    const el = $id('feed-judge');
    if (el) el.classList.remove('show');
  }

  /* ---------- 翻页 ---------- */
  function slideNext() {
    if (!F.active || F.animating) return;
    const atEnd = F.qi >= F.queue.length - 1;
    if (atEnd && F.reviewMode) {
      // 艾宾浩斯复习队列刷完：记录最后一个词的结果后结束本轮复习
      leaveAndAnimate('next', () => { finishReviewFeed(); });
      return;
    }
    if (atEnd) {
      if (!F.nextPool) F.nextPool = buildNextRoundPool();
      if (!F.nextPool || !F.nextPool.length) { D.toast('没有更多单词'); return; }
    }
    const previewWord = atEnd ? F.nextPool[0] : null;
    leaveAndAnimate('next', () => {
      if (atEnd) {
        // 判定当前词后再按最新熟悉度重组下一轮，并让动画里滑入的词作为下一轮第一张，避免画面跳变
        const fresh = buildNextRoundPool();
        const notice = F.pendingNotice;
        let pool = fresh;
        if (previewWord && previewWord.id != null) {
          pool = [previewWord, ...fresh.filter(w => w.id !== previewWord.id)];
        }
        F.queue = pool;
        F.qi = 0;
        F.round++;
        F.nextPool = null;
        D.toast(notice || `第 ${F.round} 轮 · 继续沉浸刷词`, 2000);
      } else {
        F.qi++;
      }
      F.manual = false;
      F.revealed = !fs().mask;
      renderCards();
      persistAll();
      startDwell();
      autoSpeakCurrent();
    });
  }

  function slidePrev() {
    if (!F.active || F.animating) return;
    if (F.qi <= 0) { snapBack(); return; }
    leaveAndAnimate('prev', () => {
      F.qi--;
      F.manual = false;
      F.revealed = !fs().mask;
      renderCards();
      persistAll();
      startDwell();
      autoSpeakCurrent();
    });
  }

  function leaveAndAnimate(kind, done) {
    F.animating = true;
    F.dragging = false;
    const stage = $id('feed-stage');
    if (stage) stage.classList.remove('is-dragging');
    try { D.stopSpeak?.(); } catch (_) { /* 忽略 */ }
    judgeBeforeLeave();
    const cards = stage ? [...stage.querySelectorAll('.feed-card')] : [];
    cards.forEach(c => c.classList.add('feed-anim'));
    const f = forwardSign();
    const H = cardH() + 30;
    const cur = stage?.querySelector('.feed-card[data-role="cur"]');
    const next = stage?.querySelector('.feed-card[data-role="next"]');
    const prev = stage?.querySelector('.feed-card[data-role="prev"]');
    if (kind === 'next') {
      if (cur) { cur.style.transform = `translate(-50%, ${-f * H}px) scale(.96)`; cur.style.opacity = '0'; }
      if (next) { next.style.transform = 'translate(-50%, 0px) scale(1)'; next.style.opacity = '1'; }
      if (prev) prev.style.opacity = '0';
    } else {
      if (cur) { cur.style.transform = `translate(-50%, ${f * H}px) scale(.96)`; cur.style.opacity = '0'; }
      if (prev) { prev.style.transform = 'translate(-50%, 0px) scale(1)'; prev.style.opacity = '1'; }
      if (next) next.style.opacity = '0';
    }
    setTimeout(() => {
      F.animating = false;
      if (done) done();
    }, ANIM_MS);
  }

  function snapBack() {
    if (!F.active) return;
    F.animating = true;
    F.dragging = false;
    const stage = $id('feed-stage');
    if (stage) stage.classList.remove('is-dragging');
    const cards = stage ? [...stage.querySelectorAll('.feed-card')] : [];
    cards.forEach(c => c.classList.add('feed-anim'));
    positionCards(0);
    setTimeout(() => {
      cards.forEach(c => c.classList.remove('feed-anim'));
      F.animating = false;
    }, ANIM_MS);
  }

  function toggleReveal() {
    if (!F.active || F.animating || F.sheet) return;
    F.revealed = !F.revealed;
    applyMaskState();
  }

  function toggleStar() {
    const w = curWord();
    if (!w) return;
    const starred = D.getStarred();
    const on = !starred[w.id];
    if (on) starred[w.id] = 1; else delete starred[w.id];
    D.persistStar();
    updateRail();
    if (F.sheet === 'detail') renderSheet();
    D.toast(on ? '已收藏 ★' : '已取消收藏');
  }

  /* ---------- 声音 ---------- */
  function manualSpeak(text) {
    if (!text) return;
    D.speak(text);
  }
  function autoSpeakCurrent() {
    if (!F.active || !fs().autoSpeak) return;
    const w = curWord();
    if (!w) return;
    try {
      const r = D.speak(w.word);
      if (r && typeof r.then === 'function') {
        r.then(ok => {
          if (ok === false && !F.audioHintShown) {
            F.audioHintShown = true;
            D.toast('浏览器限制了自动发音，点右侧 🔊 可手动朗读', 2600);
          }
        });
      }
    } catch (_) { /* 忽略发音异常 */ }
  }

  /* ---------- 手势 / 滚轮 ---------- */
  function onPointerDown(e) {
    if (!F.active || F.animating || F.sheet) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (e.target.closest('button, a, input, select, textarea')) return;
    if (F.pointer) return;
    const now = performance.now();
    F.pointer = {
      id: e.pointerId, startX: e.clientX, startY: e.clientY,
      dy: 0, effDy: 0, moved: false, cancelled: false,
      startT: now, samples: [{ t: now, y: e.clientY }],
    };
    try { $id('feed-stage').setPointerCapture(e.pointerId); } catch (_) { /* 忽略 */ }
  }

  function onPointerMove(e) {
    const p = F.pointer;
    if (!p || e.pointerId !== p.id) return;
    const dx = e.clientX - p.startX;
    const dy = e.clientY - p.startY;
    if (!p.moved) {
      if (Math.hypot(dx, dy) < 7) return;
      if (Math.abs(dx) > Math.abs(dy) * 1.35) {
        p.cancelled = true;
        F.pointer = null;
        return;
      }
      p.moved = true;
      F.dragging = true;
      $id('feed-stage')?.classList.add('is-dragging');
    }
    if (e.cancelable) e.preventDefault();
    const now = performance.now();
    const f = forwardSign();
    const H = cardH();
    let effDy = dy;
    // 第一张卡片下滑：阻尼回弹
    if (-f * dy < 0 && F.qi <= 0) effDy = dy * 0.22;
    // 超过一屏后阻尼
    const absA = -f * effDy;
    if (absA > H * 0.92) {
      const over = absA - H * 0.92;
      effDy = (Math.sign(effDy) || 1) * (H * 0.92 + over * 0.22);
    }
    p.dy = dy;
    p.effDy = effDy;
    p.samples.push({ t: now, y: e.clientY });
    while (p.samples.length > 2 && now - p.samples[0].t > 120) p.samples.shift();
    positionCards(effDy);
  }

  function onPointerUp(e) {
    const p = F.pointer;
    if (!p || e.pointerId !== p.id) return;
    F.pointer = null;
    F.dragging = false;
    $id('feed-stage')?.classList.remove('is-dragging');
    if (p.cancelled) return;
    const now = performance.now();
    if (!p.moved) {
      if (now - p.startT < 500) handleTap(e.target);
      return;
    }
    if (Number.isFinite(e.clientY)) {
      p.samples.push({ t: now, y: e.clientY });
      while (p.samples.length > 2 && now - p.samples[0].t > 120) p.samples.shift();
    }
    let vy = 0;
    if (p.samples.length >= 2) {
      const first = p.samples[0];
      const last = p.samples[p.samples.length - 1];
      const dt = Math.max(1, last.t - first.t);
      if (now - last.t < 90) vy = (last.y - first.y) / dt;
    }
    const f = forwardSign();
    const forwardDelta = -f * p.effDy;
    const forwardVel = -f * vy;
    const H = cardH();
    const threshold = Math.min(H * 0.17, 92);
    if (F.animating) return;
    if (forwardDelta > threshold || (forwardVel > 0.45 && forwardDelta > 16)) {
      slideNext();
    } else if ((forwardDelta < -threshold || (forwardVel < -0.45 && forwardDelta < -16)) && F.qi > 0) {
      slidePrev();
    } else {
      snapBack();
    }
  }

  function onPointerCancel(e) {
    if (!F.pointer || e.pointerId !== F.pointer.id) return;
    F.pointer = null;
    F.dragging = false;
    $id('feed-stage')?.classList.remove('is-dragging');
    snapBack();
  }

  function handleTap(target) {
    if (!F.active || F.animating || F.sheet) return;
    if (target.closest('button, a')) return;
    toggleReveal();
  }

  function onStageClick(e) {
    const btn = e.target.closest('button[data-act]');
    if (!btn) return;
    const card = btn.closest('.feed-card');
    if (card && card.dataset.role !== 'cur') return;
    const act = btn.dataset.act;
    if (act === 'speak') {
      const w = curWord();
      if (w) manualSpeak(w.word);
    } else if (act === 'speak-ex') {
      manualSpeak(btn.dataset.say);
    } else if (act === 'detail') {
      openSheet('detail');
    }
  }

  function onWheel(e) {
    if (!F.active || F.sheet) return;
    if (e.ctrlKey) return;
    e.preventDefault();
    const now = performance.now();
    if (now < F.wheelLockUntil) return;
    if (now - F.wheelLast > 220) F.wheelAcc = 0;
    F.wheelLast = now;
    F.wheelAcc += e.deltaY;
    if (F.animating) return;
    if (Math.abs(F.wheelAcc) >= 40) {
      const dir = F.wheelAcc > 0 ? 1 : -1;
      F.wheelAcc = 0;
      F.wheelLockUntil = now + 420;
      if (dir > 0) slideNext(); else slidePrev();
    }
  }

  /* ---------- 面板 ---------- */
  function openSheet(kind) {
    if (!F.active) return;
    if (kind === 'settings') pauseDwell();
    F.sheet = kind;
    renderSheet();
    const layer = $id('feed-sheet-layer');
    const body = $id('feed-sheet-body');
    if (body) body.scrollTop = 0;
    if (!layer) return;
    clearTimeout(F.sheetTimer);
    const wasHidden = layer.hidden;
    layer.hidden = false;
    if (wasHidden) requestAnimationFrame(() => layer.classList.add('open'));
    else layer.classList.add('open');
  }

  function closeSheet(instant) {
    const was = F.sheet;
    if (!was) return;
    F.sheet = null;
    const layer = $id('feed-sheet-layer');
    if (!layer) { if (was === 'settings') resumeDwell(); return; }
    clearTimeout(F.sheetTimer);
    layer.classList.remove('open');
    if (instant) {
      layer.hidden = true;
    } else {
      F.sheetTimer = setTimeout(() => { if (!F.sheet) layer.hidden = true; }, 240);
    }
    if (was === 'settings') resumeDwell();
  }

  function closeSheetInstant() {
    clearTimeout(F.sheetTimer);
    F.sheet = null;
    const layer = $id('feed-sheet-layer');
    if (layer) { layer.classList.remove('open'); layer.hidden = true; }
  }

  function renderSheet() {
    const body = $id('feed-sheet-body');
    if (!body || !F.sheet) return;
    if (F.sheet === 'detail') body.innerHTML = detailSheetHTML(curWord());
    else if (F.sheet === 'calibrate') body.innerHTML = calibrateSheetHTML(curWord());
    else if (F.sheet === 'settings') body.innerHTML = settingsSheetHTML();
  }

  function detailSheetHTML(w) {
    if (!w) return '';
    const p = parseMeaning(w);
    const st = D.getKnown()[w.id];
    const starred = !!D.getStarred()[w.id];
    const lesson = D.lessonLabelOf(w);
    const hints = (w.hints || []).filter(h => h && (h.text || h.type));
    const derivs = Array.isArray(w.derivatives) ? w.derivatives : [];
    const phrases = Array.isArray(w.phrases) ? w.phrases : [];
    const notes = Array.isArray(w.notes) ? w.notes : [];
    const related = Array.isArray(w.related) ? w.related : [];
    const blocks = [];
    if (hints.length) {
      blocks.push(`<div class="fs-block"><div class="fs-label">记忆提示</div>
        ${hints.map(h => `<div class="fs-hint-card"><div class="fs-hint-type">${esc(h.type || '记忆')}</div><div class="fs-hint-txt">${esc(h.text || '')}</div></div>`).join('')}
      </div>`);
    }
    if (w.example_en || w.example_zh) {
      blocks.push(`<div class="fs-block"><div class="fs-label">例句</div>
        <div class="fs-example-card">
          ${w.example_en ? `<div class="fs-ex-en">${esc(w.example_en)}<button class="fs-inline-speak" type="button" data-act="sheet-speak" data-say="${esc(w.example_en)}" title="朗读例句" aria-label="朗读例句">🔊</button></div>` : ''}
          ${w.example_zh ? `<div class="fs-ex-zh">${esc(w.example_zh)}</div>` : ''}
        </div>
      </div>`);
    }
    if (derivs.length) {
      blocks.push(`<div class="fs-block"><div class="fs-label">派生词</div><ul class="fs-list">
        ${derivs.map(d => {
          const m = String(d).match(/^([A-Za-z'’\-\s]+?)(\s*\/[^/]+\/)?\s*(.*)$/);
          return `<li>${m ? `<span class="fs-deriv-word">${esc(m[1])}</span>${m[2] ? `<span class="fs-deriv-ph">${esc(m[2])}</span>` : ''}<span>${esc(m[3] || '')}</span>` : esc(d)}</li>`;
        }).join('')}
      </ul></div>`);
    }
    if (w.synonyms) blocks.push(`<div class="fs-block"><div class="fs-label">近 / 同义词</div><div class="fs-text">${esc(w.synonyms)}</div></div>`);
    if (phrases.length) blocks.push(`<div class="fs-block"><div class="fs-label">短语搭配</div><ul class="fs-list">${phrases.map(x => `<li>${esc(x)}</li>`).join('')}</ul></div>`);
    if (w.compare) blocks.push(`<div class="fs-block"><div class="fs-extra-card"><div class="fs-label">辨析</div><div class="fs-text">${esc(w.compare)}</div></div></div>`);
    if (notes.length) blocks.push(`<div class="fs-block"><div class="fs-extra-card"><div class="fs-label">知识链接 / 备注</div><div class="fs-text">${esc(notes.join('\n'))}</div></div></div>`);
    if (related.length) blocks.push(`<div class="fs-block"><div class="fs-label">同组词</div><div class="fs-muted">${related.map(esc).join(' · ')}</div></div>`);
    if (!blocks.length) blocks.push('<div class="fs-block"><div class="fs-muted">这个词条暂时没有更多拓展内容。</div></div>');
    const stat = (D.getState().feedStats || {})[w.id];
    const metaParts = [];
    if (lesson) metaParts.push(lesson);
    if (w.group) metaParts.push(w.group);
    if (w.seq) metaParts.push(`第 ${w.seq} 词`);
    if (stat) metaParts.push(`上次停留 ${fmtSec(stat.d)}`);
    return `
      <div class="fs-word-head">
        <div>
          <h2>${esc(w.word || '(缺词)')}</h2>
          <div class="fs-phonetic">${esc(D.phoneticOf(w) || '—')}</div>
        </div>
        <div class="fs-head-actions">
          <button class="fs-chip-btn" type="button" data-act="sheet-speak" data-say="${esc(w.word || '')}" title="朗读">🔊 朗读</button>
          <button class="fs-chip-btn ${starred ? 'on' : ''}" type="button" data-act="sheet-star" title="收藏">${starred ? '★ 已收藏' : '☆ 收藏'}</button>
        </div>
      </div>
      <div class="fs-badges">
        ${w.group ? `<span class="fs-badge brand">${esc(w.group)}</span>` : ''}
        ${st === 1 ? '<span class="fs-badge ok">已认识</span>' : st === 2 ? '<span class="fs-badge bad">不认识</span>' : '<span class="fs-badge">未判定</span>'}
        ${starred ? '<span class="fs-badge star">★ 已收藏</span>' : ''}
        ${w.suspect ? `<span class="fs-badge bad" title="${esc(w.suspect)}">待校对</span>` : ''}
        ${w.no ? `<span class="fs-badge">#${esc(w.no)}</span>` : ''}
      </div>
      <div class="fs-block">
        <div class="fs-label">词义</div>
        <div class="fs-meaning">${p.pos ? `<span class="fs-badge brand">${esc(p.pos)}.</span> ` : ''}${esc(p.text || '(无词义)')}</div>
      </div>
      ${blocks.join('')}
      <div class="fs-meta">${esc(metaParts.join(' · '))}${metaParts.length ? '<br>' : ''}停留时长只用于自动判定，不会因查看详情而丢失进度。</div>`;
  }

  function calibrateSheetHTML(w) {
    if (!w) return '';
    const f = fs();
    const st = D.getKnown()[w.id];
    const cur = st === 1 ? '认识' : st === 2 ? '不认识' : '未判定';
    return `
      <div class="fs-title">校准熟悉度</div>
      <p class="fs-desc">当前词：<b>${esc(w.word || '')}</b> · 状态：<b>${cur}</b><br>
        自动判定规则：停留 ≤ <b>${fmtSec(f.knownMs)}</b> 记为认识，≥ <b>${fmtSec(f.unknownMs)}</b> 记为不认识；中间保持原状态。</p>
      <div class="fs-calib-btns">
        <button class="calib-btn known ${st === 1 ? 'on' : ''}" type="button" data-cal="1">😀 认识<small>熟悉，快速划过</small></button>
        <button class="calib-btn fuzzy ${st === 1 || st === 2 ? '' : 'on'}" type="button" data-cal="0">🤔 模糊 / 未定<small>清除当前标记</small></button>
        <button class="calib-btn unknown ${st === 2 ? 'on' : ''}" type="button" data-cal="2">😵 不认识<small>优先安排复习</small></button>
      </div>
      <p class="fs-note">手动校准后，本张卡片离开时不会再被停留时长自动改写；滑到下一张后恢复自动判定，仍可点提示上的「撤销」恢复原状态。</p>`;
  }

  function settingsSheetHTML() {
    const f = fs();
    const knownOpts = [800, 1000, 1200, 1500, 2000, 3000];
    const unknownOpts = [2500, 3000, 4000, 5000, 6000, 8000];
    return `
      <div class="fs-title">沉浸刷词设置</div>
      <p class="fs-desc">像刷短视频一样上滑切换，不用手动选“认识 / 不认识”。系统根据每张卡片的停留时长自动判断熟悉度，判定结果可随时撤销或校准。</p>
      <div class="fs-setting-group">
        <div class="fs-setting-row">
          <div class="fs-setting-main"><b>自动朗读</b><small>切到新卡片时自动朗读当前单词</small></div>
          <label class="fs-switch"><input type="checkbox" data-setting="autoSpeak" ${f.autoSpeak ? 'checked' : ''}><i></i></label>
        </div>
        <div class="fs-setting-row">
          <div class="fs-setting-main"><b>自动判定熟悉度</b><small>依据停留时长自动写入认识 / 不认识</small></div>
          <label class="fs-switch"><input type="checkbox" data-setting="autoJudge" ${f.autoJudge ? 'checked' : ''}><i></i></label>
        </div>
        <div class="fs-setting-row">
          <div class="fs-setting-main"><b>先隐藏词义</b><small>进入卡片时模糊词义与例句，轻点卡片再显示（主动回忆）</small></div>
          <label class="fs-switch"><input type="checkbox" data-setting="mask" ${f.mask ? 'checked' : ''}><i></i></label>
        </div>
      </div>
      <div class="fs-setting-group">
        <div class="fs-setting-row">
          <div class="fs-setting-main"><b>手势方向</b><small>默认上滑看下一个，也可改为下滑看下一个</small></div>
          <div class="fs-seg">
            <button type="button" data-seg="invertSwipe" data-val="0" class="${!f.invertSwipe ? 'on' : ''}">上滑下一个</button>
            <button type="button" data-seg="invertSwipe" data-val="1" class="${f.invertSwipe ? 'on' : ''}">下滑下一个</button>
          </div>
        </div>
      </div>
      <div class="fs-setting-group">
        <div class="fs-label" style="margin-bottom:10px">停留判定阈值</div>
        <div class="fs-threshold-row">
          <label class="fs-field">停留 ≤ 记为「认识」
            <select data-setting="knownMs">
              ${knownOpts.map(v => `<option value="${v}" ${f.knownMs === v ? 'selected' : ''}>${fmtSec(v)}</option>`).join('')}
              ${knownOpts.includes(f.knownMs) ? '' : `<option value="${f.knownMs}" selected>${fmtSec(f.knownMs)}</option>`}
            </select>
          </label>
          <label class="fs-field">停留 ≥ 记为「不认识」
            <select data-setting="unknownMs">
              ${unknownOpts.map(v => `<option value="${v}" ${f.unknownMs === v ? 'selected' : ''}>${fmtSec(v)}</option>`).join('')}
              ${unknownOpts.includes(f.unknownMs) ? '' : `<option value="${f.unknownMs}" selected>${fmtSec(f.unknownMs)}</option>`}
            </select>
          </label>
        </div>
        <div class="fs-rule-box">
          <b>判定规则</b><br>
          · 停留 <b>≤ ${fmtSec(f.knownMs)}</b>：<span class="ok">认识</span>（熟悉快速划过）<br>
          · 停留 <b>≥ ${fmtSec(f.unknownMs)}</b>：<span class="bad">不认识</span>（停留越久越不熟）<br>
          · 两者之间：模糊，保持原状态不改写<br>
          · 极速划过 &lt; 0.4s：视为误触，不判定<br>
          · 手动校准后，当前卡片离开时不再被自动改写
        </div>
      </div>`;
  }

  function onSheetClick(e) {
    const cal = e.target.closest('[data-cal]');
    if (cal) {
      calibrate(parseInt(cal.dataset.cal, 10) || 0);
      return;
    }
    const seg = e.target.closest('[data-seg]');
    if (seg) {
      setSetting(seg.dataset.seg, seg.dataset.val === '1');
      return;
    }
    const btn = e.target.closest('button[data-act]');
    if (!btn) return;
    const act = btn.dataset.act;
    if (act === 'sheet-speak') manualSpeak(btn.dataset.say || curWord()?.word);
    else if (act === 'sheet-star') toggleStar();
  }
  function onSheetChange(e) {
    const inp = e.target.closest('[data-setting]');
    if (!inp) return;
    const key = inp.dataset.setting;
    if (inp.type === 'checkbox') setSetting(key, inp.checked);
    else setSetting(key, Number(inp.value));
  }

  /* ---------- 会话持久化 ---------- */
  function sessionObj() {
    const sess = {
      v: 1,
      ids: F.queue.map(w => w.id),
      qi: F.qi,
      round: F.round,
      source: F.source,
      startedAt: F.startedAt,
      updatedAt: Date.now(),
    };
    if (F.reviewMode) {
      sess.review = true;
      sess.reviewDone = Array.from(F.reviewDone);
    }
    return sess;
  }
  function persistAll() {
    const st = D.getState();
    st.known = D.getKnown();
    st.feedSession = sessionObj();
    D.persist();
  }

  /* ---------- 生命周期 ---------- */
  function resetRuntime() {
    F.pointer = null;
    F.dragging = false;
    F.animating = false;
    F.dwellActive = false;
    F.dwellAcc = 0;
    F.wheelAcc = 0;
    F.wheelLockUntil = 0;
    F.nextPool = null;
    F.pendingNotice = '';
    F.lastJudge = null;
    F.audioHintShown = false;
    F.reviewMode = false;
    F.reviewDone = new Set();
    clearTimeout(F.judgeTimer);
    hideJudge();
    closeSheetInstant();
    try { D.stopSpeak?.(); } catch (_) { /* 忽略 */ }
  }

  function start(pool, from, label, opts = {}) {
    if (!D) return;
    bindUI();
    const list = (Array.isArray(pool) ? pool : []).filter(Boolean);
    if (!list.length) { D.toast('没有可刷的单词'); return; }
    resetRuntime();
    F.active = true;
    F.queue = list.slice();
    F.qi = 0;
    F.round = 1;
    F.source = from || 'home';
    F.startedAt = Date.now();
    F.reviewMode = !!opts.review;
    F.reviewDone = new Set();
    F.revealed = !fs().mask;
    F.manual = false;
    const st = D.getState();
    st.known = D.getKnown();
    ensureDaily();
    st.feedSession = sessionObj();
    D.persist();
    setOpenFlag(true);
    D.show('feed');
  }

  function resumeSession() {
    const st = D.getState();
    const sess = st.feedSession;
    if (!sess || !Array.isArray(sess.ids) || !sess.ids.length) return false;
    const queue = sess.ids.map(id => D.getById(Number(id))).filter(Boolean);
    if (!queue.length) return false;
    resetRuntime();
    F.active = true;
    F.queue = queue;
    F.qi = clamp(parseInt(sess.qi, 10) || 0, 0, queue.length - 1);
    F.round = Math.max(1, parseInt(sess.round, 10) || 1);
    F.source = sess.source || 'home';
    F.startedAt = sess.startedAt || Date.now();
    F.reviewMode = !!sess.review;
    F.reviewDone = new Set(Array.isArray(sess.reviewDone) ? sess.reviewDone : []);
    F.revealed = !fs().mask;
    F.manual = false;
    D.persist();
    setOpenFlag(true);
    D.show('feed');
    return true;
  }

  function resumeIfNeeded() {
    if (!D) return false;
    if (getOpenFlag() !== '1') return false;
    const ok = resumeSession();
    if (!ok) setOpenFlag(false);
    return ok;
  }

  function onShow() {
    if (!D || !F.active || !F.queue.length) {
      if (D) D.show('home');
      return;
    }
    bindUI();
    F.queue = F.queue.map(w => D.getById(w.id) || w);
    if (!curWord()) { F.active = false; D.show('home'); return; }
    F.revealed = !fs().mask;
    renderCards();
    startDwell();
    setOpenFlag(true);
    autoSpeakCurrent();
  }

  function returnViewFor(from) {
    if (from === 'list') return 'words';
    if (from === 'stats') return 'stats';
    return 'home';
  }

  function onHide() {
    if (!F.active) return;
    stopDwell();
    try { D.stopSpeak?.(); } catch (_) { /* 忽略 */ }
    setOpenFlag(false);
    hideJudge();
    F.active = false;
    F.queue = [];
    F.qi = 0;
    F.pointer = null;
    F.animating = false;
    F.manual = false;
    F.lastJudge = null;
    F.reviewMode = false;
    F.reviewDone = new Set();
    closeSheetInstant();
  }

  function exit() {
    if (!F.active) return;
    const from = F.source;
    const reviewSummary = { reviewed: F.reviewDone.size, total: F.queue.length };
    stopDwell();
    try { D.stopSpeak?.(); } catch (_) { /* 忽略 */ }
    if (F.sheet) closeSheetInstant();
    hideJudge();
    setOpenFlag(false);
    const st = D.getState();
    st.feedSession = sessionObj();
    const daily = ensureDaily();
    const reviewMsg = F.reviewMode && D.onReviewExit ? D.onReviewExit(reviewSummary) : '';
    D.persist();
    D.show(returnViewFor(from));
    D.toast(reviewMsg || `已退出沉浸刷词 · 进度已保留 · 今日已刷 ${daily.seen} 词`, 2400);
  }

  function finishReviewFeed() {
    if (!F.active) return;
    const from = F.source;
    const summary = { reviewed: F.reviewDone.size, total: F.queue.length };
    stopDwell();
    try { D.stopSpeak?.(); } catch (_) { /* 忽略 */ }
    if (F.sheet) closeSheetInstant();
    hideJudge();
    setOpenFlag(false);
    const st = D.getState();
    delete st.feedSession; // 本轮复习已完成，不再显示“继续上次复习”
    D.persist();
    const msg = D.onReviewComplete ? D.onReviewComplete(summary) : `艾宾浩斯复习完成 · 已复习 ${summary.reviewed} 词`;
    D.show(returnViewFor(from));
    D.toast(msg, 3200);
  }

  function refreshEntry() {
    if (!D) return;
    const btn = $id('btn-feed-resume');
    if (!btn) return;
    const sess = D.getState().feedSession;
    const total = sess && Array.isArray(sess.ids) ? sess.ids.length : 0;
    if (total > 0) {
      const qi = clamp(parseInt(sess.qi, 10) || 0, 0, total - 1);
      btn.hidden = false;
      const name = sess.review ? '艾宾浩斯复习' : '沉浸刷词';
      btn.textContent = `▶ 继续上次${name} · ${qi + 1}/${total}${sess.round > 1 ? ` · 第${sess.round}轮` : ''}`;
    } else {
      btn.hidden = true;
    }
  }

  function onResize() {
    if (!F.active || F.animating || F.pointer) return;
    positionCards(0);
  }

  function onKey(e) {
    if (!D || !F.active) return false;
    if (e.key === 'Escape') {
      if (F.sheet) { e.preventDefault(); closeSheet(); return true; }
      if (F.pointer) return false;
      e.preventDefault();
      exit();
      return true;
    }
    if (F.sheet) return false;
    const tag = e.target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return false;
    // 先尊重用户在「设置」中自定义的按键（如认识/不认识被改到 ↑↓ 时，优先按用户绑定执行）
    if (D.matchKey('known', e)) {
      e.preventDefault();
      calibrate(1);
      return true;
    }
    if (D.matchKey('unknown', e)) {
      e.preventDefault();
      calibrate(2);
      return true;
    }
    const isNext = e.key === 'ArrowUp' || D.matchKey('next', e);
    const isPrev = e.key === 'ArrowDown' || D.matchKey('prev', e);
    if (isNext) {
      e.preventDefault();
      slideNext();
      return true;
    }
    if (isPrev) {
      e.preventDefault();
      slidePrev();
      return true;
    }
    if (D.matchKey('reveal', e) || e.key === ' ') {
      e.preventDefault();
      toggleReveal();
      return true;
    }
    if (D.matchKey('speak', e)) {
      e.preventDefault();
      const w = curWord();
      if (w) manualSpeak(w.word);
      return true;
    }
    if (D.matchKey('star', e)) {
      e.preventDefault();
      toggleStar();
      return true;
    }
    return false;
  }

  /* ---------- 事件绑定 ---------- */
  function bindUI() {
    if (bound) return;
    bound = true;
    const stage = $id('feed-stage');
    if (stage) {
      stage.addEventListener('pointerdown', onPointerDown);
      stage.addEventListener('pointermove', onPointerMove);
      stage.addEventListener('pointerup', onPointerUp);
      stage.addEventListener('pointercancel', onPointerCancel);
      stage.addEventListener('click', onStageClick);
      stage.addEventListener('wheel', onWheel, { passive: false });
    }
    $id('feed-back')?.addEventListener('click', exit);
    $id('feed-sound')?.addEventListener('click', () => setSetting('autoSpeak', !fs().autoSpeak));
    $id('feed-settings-btn')?.addEventListener('click', () => openSheet('settings'));
    $id('feed-btn-star')?.addEventListener('click', toggleStar);
    $id('feed-btn-speak')?.addEventListener('click', () => {
      const w = curWord();
      if (w) manualSpeak(w.word);
    });
    $id('feed-btn-calibrate')?.addEventListener('click', () => openSheet('calibrate'));
    $id('feed-btn-detail')?.addEventListener('click', () => openSheet('detail'));
    $id('feed-undo')?.addEventListener('click', undoJudge);
    $id('feed-sheet-close')?.addEventListener('click', () => closeSheet());
    $id('feed-sheet-layer')?.addEventListener('click', (e) => {
      if (e.target.dataset && e.target.dataset.sheetClose) closeSheet();
    });
    const sheetBody = $id('feed-sheet-body');
    if (sheetBody) {
      sheetBody.addEventListener('click', onSheetClick);
      sheetBody.addEventListener('change', onSheetChange);
    }
    document.addEventListener('visibilitychange', () => {
      if (!F.active) return;
      if (document.hidden) pauseDwell();
      else resumeDwell();
    });
    window.addEventListener('resize', onResize);
  }

  /* ---------- 对外接口 ---------- */
  window.WordFeed = {
    FEED_DEFAULTS,
    init(deps) {
      D = deps;
      bindUI();
    },
    start,
    resume: resumeSession,
    exit,
    onShow,
    onHide,
    onKey,
    onResize,
    refreshEntry,
    resumeIfNeeded,
    toggleReveal,
    calibrate,
    // 调试与测试辅助
    _debug: () => F,
    _isActive: () => F.active,
  };
})();
