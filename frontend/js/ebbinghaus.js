/* ===== 艾宾浩斯抗遗忘复习 / 记忆打卡 =====
 * 规则：新学或已学过的单词按遗忘曲线间隔复习
 * 5分钟 → 30分钟 → 12小时 → 1天 → 2天 → 4天 → 7天 → 15天 → 30天
 * 数据保存在既有 STATE 的 eb 顶层字段中（随 /api/state 同步）。
 */
(() => {
  'use strict';

  const $id = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const MIN = 60 * 1000;
  const HOUR = 60 * MIN;
  const DAY = 24 * HOUR;
  const INTERVALS = [
    { ms: 5 * MIN, label: '5分钟' },
    { ms: 30 * MIN, label: '30分钟' },
    { ms: 12 * HOUR, label: '12小时' },
    { ms: 1 * DAY, label: '1天' },
    { ms: 2 * DAY, label: '2天' },
    { ms: 4 * DAY, label: '4天' },
    { ms: 7 * DAY, label: '7天' },
    { ms: 15 * DAY, label: '15天' },
    { ms: 30 * DAY, label: '30天' },
  ];

  let D = null;
  let bound = false;
  // 传统刷词复习会话（独立于首页选课；仅当从艾宾浩斯卡片进入传统复习时存在）
  let studyReview = null;

  function dateStr(d) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }
  function todayStr() { return dateStr(new Date()); }
  function newItem(now) {
    return { stage: 0, due: now, first: now, last: 0, reps: 0, lapses: 0 };
  }

  function ensureState() {
    if (!D) return null;
    const st = D.getState();
    let eb = st.eb;
    if (!eb || typeof eb !== 'object') {
      eb = st.eb = { v: 1, seeded: false, items: {}, checkins: {} };
    }
    if (!eb.items || typeof eb.items !== 'object') eb.items = {};
    if (!eb.checkins || typeof eb.checkins !== 'object') eb.checkins = {};
    if (eb.v !== 1) eb.v = 1;
    return eb;
  }

  /** 首次升级时，把已有的「认识」单词全部纳入复习队列（立即到期，可刷一遍） */
  function seedKnown(eb) {
    const known = D.getKnown();
    const now = Date.now();
    let added = 0;
    for (const w of D.getWords()) {
      if (known[w.id] === 1 && !eb.items[w.id]) {
        eb.items[w.id] = newItem(now);
        added++;
      }
    }
    return added;
  }

  function ensureSeeded() {
    const eb = ensureState();
    if (!eb) return null;
    if (!eb.seeded) {
      seedKnown(eb);
      eb.seeded = true;
      D.persist();
    }
    return eb;
  }

  /** 导入恢复进度后，为新增的「认识」单词补齐复习项 */
  function syncKnown() {
    const eb = ensureState();
    if (!eb) return;
    const added = seedKnown(eb);
    if (added) {
      eb.seeded = true;
      D.persist();
    }
  }

  function ensureDailyCheckin(eb, now) {
    const day = dateStr(new Date(now));
    const cur = Number(eb.checkins[day] || 0);
    eb.checkins[day] = cur + 1;
  }

  function calcStreak(eb) {
    const checkins = eb.checkins || {};
    const has = (d) => Number(checkins[dateStr(d)] || 0) > 0;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const cur = new Date(today);
    if (!has(cur)) cur.setDate(cur.getDate() - 1);
    let n = 0;
    while (has(cur) && n < 3650) {
      n++;
      cur.setDate(cur.getDate() - 1);
    }
    return n;
  }

  function dueEntries(now = Date.now()) {
    const eb = ensureSeeded();
    if (!eb) return [];
    const out = [];
    for (const key of Object.keys(eb.items)) {
      const it = eb.items[key];
      if (!it) continue;
      const w = D.getById(Number(key));
      if (!w) continue;
      if ((Number(it.due) || 0) <= now) out.push({ w, it });
    }
    out.sort((a, b) => (Number(a.it.due) || 0) - (Number(b.it.due) || 0) || (Number(a.w.id) - Number(b.w.id)));
    return out;
  }
  function dueList() { return dueEntries().map(x => x.w); }

  function stats() {
    const eb = ensureSeeded();
    if (!eb) return { dueCount: 0, today: 0, streak: 0, total: 0 };
    return {
      dueCount: dueEntries().length,
      today: Number(eb.checkins[todayStr()] || 0),
      streak: calcStreak(eb),
      total: Object.keys(eb.items).length,
    };
  }

  /* ---------- 熟悉度变化（非复习场景：新学 / 忘记 / 模糊） ---------- */
  function learnKnown(w, v, prev) {
    if (!w) return;
    const eb = ensureState();
    if (!eb) return;
    const now = Date.now();
    const prevVal = prev;
    let changed = false;
    if (v === 1) {
      const it = eb.items[w.id];
      if (!it) {
        eb.items[w.id] = newItem(now);
        changed = true;
      } else if (prevVal !== 1) {
        // 之前不认识/模糊，现在重新标为认识：按新学重新安排首次复习
        it.stage = 0;
        it.due = now;
        it.first = it.first || now;
        changed = true;
      }
    } else if (v === 2) {
      const it = eb.items[w.id];
      if (it) {
        it.stage = 0;
        it.due = now + INTERVALS[0].ms;
        it.last = now;
        it.lapses = (Number(it.lapses) || 0) + 1;
        changed = true;
      }
    } else if (v === 0 || v == null) {
      const it = eb.items[w.id];
      if (it && prevVal === 1) {
        // 标成模糊/清除认识：放回复习队列待再次确认
        it.stage = 0;
        it.due = now;
        changed = true;
      }
    }
    if (changed) D.persist();
  }

  /* ---------- 复习结果（艾宾浩斯复习场景） ---------- */
  function recordReview(w, val) {
    if (!w) return null;
    const eb = ensureState();
    if (!eb) return null;
    const now = Date.now();
    let it = eb.items[w.id];
    if (!it) {
      it = eb.items[w.id] = newItem(now);
      it.due = now;
    }
    const prevStage = Number(it.stage) || 0;
    it.last = now;
    it.reps = (Number(it.reps) || 0) + 1;
    if (val === 1) {
      it.stage = Math.min(prevStage + 1, INTERVALS.length);
      const idx = Math.max(0, Math.min(it.stage - 1, INTERVALS.length - 1));
      it.due = now + INTERVALS[idx].ms;
    } else if (val === 2) {
      it.stage = 0;
      it.lapses = (Number(it.lapses) || 0) + 1;
      it.due = now + INTERVALS[0].ms;
    } else {
      // 模糊：保持待复习状态，下次仍会到期
      it.stage = prevStage;
      if ((Number(it.due) || 0) > now) it.due = now;
    }
    ensureDailyCheckin(eb, now);
    D.persist();
    return it;
  }

  /* ---------- 传统刷词会话联动 ---------- */
  function isStudyReviewActive() { return !!studyReview; }

  function onStudyMark(w, v, prev) {
    if (studyReview && studyReview.ids && studyReview.ids.has(w.id)) {
      if (!studyReview.done.has(w.id)) {
        recordReview(w, v);
        studyReview.done.add(w.id);
      }
      return true;
    }
    learnKnown(w, v, prev);
    return false;
  }

  function finishStudyReview(k, u) {
    const done = studyReview ? studyReview.done.size : 0;
    const total = studyReview ? studyReview.total : 0;
    studyReview = null;
    const s = stats();
    return `艾宾浩斯复习完成！已复习 ${done}/${total} 词（认识 ${k} · 不认识 ${u}）· 剩余到期 ${s.dueCount} 词${s.streak ? ` · 连续打卡 ${s.streak} 天` : ''}`;
  }
  function cancelStudyReview() { studyReview = null; }

  function feedReviewComplete(summary) {
    const s = stats();
    return `艾宾浩斯复习完成 🎉 已复习 ${summary.reviewed} 词 · 剩余到期 ${s.dueCount} 词${s.streak ? ` · 连续打卡 ${s.streak} 天` : ''}`;
  }
  function feedReviewExit(summary) {
    const s = stats();
    return `已退出艾宾浩斯复习 · 已复习 ${summary.reviewed} 词 · 剩余到期 ${s.dueCount} 词`;
  }

  /* ---------- 启动复习 ---------- */
  function startReview(mode) {
    if (!D) return false;
    ensureSeeded();
    const words = dueList();
    if (!words.length) {
      D.toast('当前没有到期复习的单词');
      return false;
    }
    const view = D.getCurrentView ? D.getCurrentView() : 'home';
    const from = view === 'stats' ? 'stats' : 'home';
    if (mode === 'feed') {
      if (!D.startFeed) { D.toast('沉浸刷词暂不可用'); return false; }
      D.startFeed(words, from, `艾宾浩斯复习 · ${words.length} 词`, { review: true });
      return true;
    }
    studyReview = {
      ids: new Set(words.map(w => w.id)),
      done: new Set(),
      total: words.length,
      startedAt: Date.now(),
    };
    D.startStudy(words, from);
    D.toast(`艾宾浩斯复习：${words.length} 词 · 认识进入下个间隔，不认识 5 分钟后再复习`, 2800);
    return true;
  }

  /* ---------- 卡片 & 复习面板 ---------- */
  function statCardHTML() {
    if (!D) return '';
    const s = stats();
    let sub;
    if (s.today > 0) sub = `今日 ${s.today}${s.streak ? ` · 连签 ${s.streak} 天` : ''}`;
    else if (s.dueCount > 0) sub = '点击开始复习';
    else if (s.total > 0) sub = '今日已按时完成';
    else sub = '学完新词自动安排';
    return `<div class="stat-box kind-eb clickable" data-review="1" title="艾宾浩斯抗遗忘记忆打卡：按 5分钟→30分钟→12小时→1/2/4/7/15/30天 间隔复习到期单词">
      <div class="stat-ico ico-eb" aria-hidden="true">🧠</div>
      <div class="stat-main">
        <div class="num">${s.dueCount}</div>
        <div class="lbl">记忆打卡 <span class="stat-go">›</span></div>
        <div class="stat-sub">${esc(sub)}</div>
      </div>
    </div>`;
  }

  function renderPanel() {
    const body = $id('eb-body');
    if (!body) return;
    const s = stats();
    const chain = INTERVALS.map(x => `<span>${x.label}</span>`).join('<i>→</i>');
    body.innerHTML = `
      <div class="eb-summary">
        <div class="eb-sum"><b>${s.dueCount}</b><span>到期待复习</span></div>
        <div class="eb-sum ok"><b>${s.today}</b><span>今日已复习</span></div>
        <div class="eb-sum star"><b>${s.streak}</b><span>连续打卡</span></div>
      </div>
      <div class="eb-rule">
        <div class="eb-rule-title">艾宾浩斯遗忘曲线复习间隔</div>
        <div class="eb-chain">${chain}</div>
        <p>新学或以前标记为「认识」的单词会自动进入复习队列（首次立即到期）。复习时：<b class="ok">认识</b>进入下一个间隔；<b class="bad">不认识</b>回到 5 分钟后重新复习；<b>模糊</b>保持待复习。每天有复习记录即自动打卡。</p>
      </div>
      ${s.dueCount > 0
        ? `<p class="eb-hint">当前有 <b>${s.dueCount}</b> 个单词到期（含新学与以前学过的词），选一种方式刷一遍即可推进下次复习时间。</p>`
        : `<p class="eb-done">✅ 当前没有到期单词，按时复习就是最好的抗遗忘。</p>`}
      ${s.total ? `<div class="eb-meta">复习队列共 ${s.total} 个已学单词</div>` : ''}`;
    const feedBtn = $id('eb-start-feed');
    const studyBtn = $id('eb-start-study');
    if (feedBtn) feedBtn.disabled = !s.dueCount;
    if (studyBtn) studyBtn.disabled = !s.dueCount;
  }

  function openPanel() {
    if (!D) return;
    ensureSeeded();
    renderPanel();
    const modal = $id('eb-modal');
    if (modal) modal.hidden = false;
  }
  function closePanel() {
    const modal = $id('eb-modal');
    if (modal) modal.hidden = true;
  }
  function onKey(e) {
    const modal = $id('eb-modal');
    if (!modal || modal.hidden) return false;
    if (e.key === 'Escape') {
      e.preventDefault();
      closePanel();
    }
    return true;
  }

  function reset() {
    if (!D) return;
    const st = D.getState();
    st.eb = { v: 1, seeded: true, items: {}, checkins: {} };
    studyReview = null;
    D.persist();
  }

  function bindUI() {
    if (bound) return;
    bound = true;
    $id('eb-close')?.addEventListener('click', closePanel);
    $id('eb-cancel')?.addEventListener('click', closePanel);
    $id('eb-modal')?.addEventListener('click', (e) => { if (e.target === $id('eb-modal')) closePanel(); });
    $id('eb-start-feed')?.addEventListener('click', () => {
      closePanel();
      startReview('feed');
    });
    $id('eb-start-study')?.addEventListener('click', () => {
      closePanel();
      startReview('study');
    });
  }

  window.WordEB = {
    INTERVALS,
    init(deps) {
      D = deps;
      bindUI();
    },
    ensureSeeded,
    syncKnown,
    learnKnown,
    recordReview,
    onStudyMark,
    isStudyReviewActive,
    finishStudyReview,
    cancelStudyReview,
    feedReviewComplete,
    feedReviewExit,
    startReview,
    stats,
    dueList,
    statCardHTML,
    openPanel,
    closePanel,
    onKey,
    reset,
    _debug: () => ({ studyReview }),
  };
})();
