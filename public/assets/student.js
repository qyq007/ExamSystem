/* ============================================================
 * 学生端
 * - 两种题面模式：翻页（一屏一题）/ 滚动（整卷连续）
 * - 单选 / 多选 / 填空（格式判分）/ 文件上传
 * - 富内容：图片、代码、流程图、音视频、可下载附件
 * - 断网续答：本机缓存 + 定时同步
 * ============================================================ */
(function () {
  'use strict';

  var $ = EX.$, $$ = EX.$$, esc = EX.esc, toast = EX.toast, api = EX.api;
  var CACHE_PREFIX = 'exam_v3_';

  var S = {
    token: '', paper: null, answers: {}, marked: {}, optOrder: null,
    layout: 'paged', index: 0, submitted: false,
    score: null, full: 0, review: null, allowReview: true,
    examState: null, serverOffset: 0,
    sid: '', name: '', account: '', loginMode: 'code',
    online: true, meta: null, syncing: false, needSync: false
  };
  var flat = [];
  var syncTimer = null, syncHandle = null, tickHandle = null, saveTimer = null;

  /* ============================ 缓存 ============================ */

  function cacheKey() { return CACHE_PREFIX + (S.paper ? S.paper.id : 'nopaper'); }

  function loadCache() {
    try { return JSON.parse(localStorage.getItem(cacheKey()) || '{}') || {}; } catch (e) { return {}; }
  }
  function saveCache() {
    try {
      localStorage.setItem(cacheKey(), JSON.stringify({
        token: S.token, sid: S.sid, name: S.name, account: S.account,
        answers: S.answers, marked: S.marked, index: S.index, layout: S.layout,
        paperId: S.paper ? S.paper.id : '', ts: Date.now()
      }));
    } catch (e) { }
  }
  function clearCache() {
    try { localStorage.removeItem(cacheKey()); } catch (e) { }
  }

  function saveLocalNow() {
    saveCache();
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  /** 作答变化：先落本机，再排队同步服务器 */
  function touch() {
    saveCache();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(function () { saveLocalNow(); }, 400);
    queueSync();
  }

  /* ============================ 结构 ============================ */

  function buildFlat() {
    flat = [];
    if (!S.paper) return;
    (S.paper.sections || []).forEach(function (sec) {
      (sec.questions || []).forEach(function (q) {
        flat.push({ q: q, no: flat.length + 1, sectionTitle: sec.title, section: sec });
      });
    });
  }

  function optionsOf(q) {
    var opts = (q.options || []).slice();
    var order = S.optOrder && S.optOrder[q.id];
    if (order && order.length) {
      var map = {};
      opts.forEach(function (o) { map[o.key] = o; });
      var out = [];
      order.forEach(function (k) { if (map[k]) out.push(map[k]); });
      opts.forEach(function (o) { if (out.indexOf(o) < 0) out.push(o); });
      return out;
    }
    return opts;
  }

  /* ============================ 视图 ============================ */

  function showLogin(msg) {
    $('loginView').classList.remove('hidden');
    $('examView').classList.add('hidden');
    $('resultView').classList.add('hidden');
    if (msg) {
      $('loginErr').textContent = msg;
      $('loginErr').classList.remove('hidden');
    }
  }

  function showExam() {
    $('loginView').classList.add('hidden');
    $('resultView').classList.add('hidden');
    $('examView').classList.remove('hidden');
    $('examTitle').textContent = S.paper.title;
    $('examWho').textContent = S.name + (S.sid ? ' · ' + S.sid : '');
    $('statTotal').textContent = flat.length;
    document.title = S.paper.title + ' · 学生端';
    applyLayoutSwitch();
    renderAll();
    startTimer();
    startHeartbeat();
  }

  function showResult() {
    $('loginView').classList.add('hidden');
    $('examView').classList.add('hidden');
    $('resultView').classList.remove('hidden');
    stopTimer(); stopHeartbeat();
  }

  function applyLayoutSwitch() {
    var can = S.meta && S.meta.exam && S.meta.exam.allowStudentSwitchLayout;
    $('layoutSwitch').style.display = can ? '' : 'none';
    $$('#layoutSwitch button').forEach(function (b) {
      b.classList.toggle('active', b.getAttribute('data-layout') === S.layout);
    });
  }

  function setLayout(mode) {
    if (mode !== 'paged' && mode !== 'scroll') return;
    if (mode === S.layout) return;
    S.layout = mode;
    applyLayoutSwitch();
    renderAll();
    touch();
  }

  function renderAll() {
    var paged = S.layout !== 'scroll';
    $('qcard').classList.toggle('hidden', !paged);
    $('scrollWrap').classList.toggle('hidden', paged);
    $('navbar').classList.toggle('hidden', !paged);
    if (paged) {
      if (S.index >= flat.length) S.index = Math.max(0, flat.length - 1);
      renderPaged();
    } else {
      renderScroll();
    }
    renderSheet();
  }

  /* ---------------------------- 单题 HTML ---------------------------- */

  function typeTag(q) {
    if (q.type === 'multiple') return '<span class="tag ok">多选题 · 可多选</span>';
    if (q.type === 'fill') return '<span class="tag warn">填空题</span>';
    if (q.type === 'file') return '<span class="tag gray">文件题 · 需上传</span>';
    return '';
  }

  function questionHtml(item, review) {
    var q = item.q;
    var stem = EX.stemHtml(q);
    var html = '<div class="qhead">' +
      '<span class="qno">' + item.no + '</span>' +
      '<span class="qsec">' + esc(item.sectionTitle || '') + '</span>' +
      '<span class="tag">' + q.score + ' 分</span>' +
      typeTag(q) +
      '</div>';

    html += EX.blocksHtml(q.blocks);
    if (stem.html) html += '<div class="qstem">' + stem.html + '</div>';

    // 填空题没有 {{}} 标记时的兜底输入
    if (q.type === 'fill' && stem.markers === 0) {
      html += '<div class="fill-list" data-fill-list>' +
        (q.blanks || []).map(function (b, i) {
          return '<div class="fill-row"><span class="k">第 ' + (i + 1) + ' 空</span>' +
            '<input class="input" type="text" data-blank="' + i + '" autocomplete="off"' +
            ' placeholder="' + esc(b.hint || '') + '" style="max-width:320px"></div>';
        }).join('') + '</div>';
    }
    if (q.type === 'fill') {
      html += '<div class="fill-hint">填空题：填写后自动保存；多空题按空计分。</div>';
    }

    if (q.type === 'single' || q.type === 'multiple') {
      var opts = optionsOf(q);
      html += '<div class="opts' + (opts.length > 4 ? '' : '') + '" data-opts>' +
        opts.map(function (o) {
          return '<div class="opt" data-k="' + esc(o.key) + '">' +
            '<div class="key">' + esc(o.key) + '</div>' +
            '<div class="txt">' + EX.richText(o.text || '') + '</div></div>';
        }).join('') + '</div>';
    }

    if (q.type === 'file') {
      html += '<div class="upload-box" data-upload>' +
        '<span class="big">⬆</span>点击选择文件，或把文件拖到这里<br>' +
        '<span class="small">最多 ' + ((q.fileCfg && q.fileCfg.maxFiles) || 3) + ' 个文件，单个不超过 ' +
        ((q.fileCfg && q.fileCfg.maxMB) || 20) + ' MB' + (q.fileCfg && q.fileCfg.types ? '，格式：' + esc(q.fileCfg.types) : '') + '</span>' +
        '</div>' +
        '<input type="file" multiple style="display:none" data-file-input>' +
        '<div class="file-list" data-file-list></div>';
    }

    return html;
  }

  /* ---------------------------- 翻页模式 ---------------------------- */

  function renderPaged() {
    var item = flat[S.index];
    var card = $('qcard');
    if (!item) { card.innerHTML = '<div class="empty">暂无题目</div>'; return; }
    card.innerHTML = questionHtml(item, S.submitted);

    bindQuestion(card, item);
    fillQuestion(card, item.q);
    if (S.submitted) lockQuestion(card);

    $('navHint').textContent = (S.index + 1) + ' / ' + flat.length + '　' + (item.sectionTitle || '');
    $('btnPrev').disabled = S.index <= 0;
    $('btnNext').disabled = S.index >= flat.length - 1;
    var mk = !!S.marked[item.q.id];
    $('btnMark').textContent = mk ? '★ 取消标记' : '☆ 标记本题';
    $('btnMark').classList.toggle('primary', mk);
    $('btnSubmit').disabled = S.submitted;
    $('btnSubmit').textContent = S.submitted ? '已交卷' : '交卷';

    EX.enhance(card);
    if (S.layout === 'paged') window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  /* ---------------------------- 滚动模式 ---------------------------- */

  function renderScroll() {
    var wrap = $('scrollWrap');
    var lastSec = null;
    var html = '';
    flat.forEach(function (item, i) {
      var sec = item.sectionTitle || '';
      if (sec !== lastSec) {
        lastSec = sec;
        html += '<div class="sec-title" style="margin:18px 4px 8px;font-size:13px;color:#1f4e79;font-weight:600">' + esc(sec) + '</div>';
      }
      html += '<section class="scroll-q" data-i="' + i + '" id="sq_' + i + '">' + questionHtml(item, S.submitted) + '</section>';
    });
    wrap.innerHTML = html;

    flat.forEach(function (item, i) {
      var el = wrap.querySelector('[data-i="' + i + '"]');
      if (!el) return;
      bindQuestion(el, item);
      fillQuestion(el, item.q);
      if (S.submitted) lockQuestion(el);
    });
    EX.enhance(wrap);
    setupObserver();
  }

  var observer = null;
  function setupObserver() {
    if (observer) observer.disconnect();
    if (!('IntersectionObserver' in window)) return;
    observer = new IntersectionObserver(function (entries) {
      var best = null;
      entries.forEach(function (en) {
        if (en.isIntersecting && (!best || en.intersectionRatio > best.intersectionRatio)) best = en;
      });
      if (best) {
        var i = parseInt(best.target.getAttribute('data-i'), 10);
        if (!isNaN(i) && i !== S.index) { S.index = i; renderSheet(); }
      }
    }, { rootMargin: '-70px 0px -55% 0px', threshold: [0.15, 0.5, 0.9] });
    $$('.scroll-q', $('scrollWrap')).forEach(function (el) { observer.observe(el); });
  }

  /* ---------------------------- 绑定交互 ---------------------------- */

  function bindQuestion(root, item) {
    var q = item.q;

    $$('.opt', root).forEach(function (el) {
      el.addEventListener('click', function () {
        if (S.submitted) return;
        var k = el.getAttribute('data-k');
        if (q.type === 'multiple') {
          var cur = Array.isArray(S.answers[q.id]) ? S.answers[q.id].slice() : [];
          var i = cur.indexOf(k);
          if (i >= 0) cur.splice(i, 1); else cur.push(k);
          cur.sort();
          S.answers[q.id] = cur;
        } else {
          S.answers[q.id] = k;
        }
        paintOptions(root, q);
        renderSheet();
        touch();
      });
    });

    $$('[data-blank]', root).forEach(function (inp) {
      inp.addEventListener('input', function () {
        if (S.submitted) return;
        var arr = Array.isArray(S.answers[q.id]) ? S.answers[q.id].slice() : [];
        var i = parseInt(inp.getAttribute('data-blank'), 10);
        while (arr.length < (q.blanks || []).length) arr.push('');
        arr[i] = inp.value;
        S.answers[q.id] = arr;
        renderSheet();
        touch();
      });
      inp.addEventListener('blur', function () { saveCache(); });
    });

    var box = root.querySelector('[data-upload]');
    var fileInput = root.querySelector('[data-file-input]');
    if (box && fileInput) {
      box.addEventListener('click', function () { if (!S.submitted) fileInput.click(); });
      ['dragenter', 'dragover'].forEach(function (ev) {
        box.addEventListener(ev, function (e) { e.preventDefault(); box.classList.add('over'); });
      });
      ['dragleave', 'drop'].forEach(function (ev) {
        box.addEventListener(ev, function (e) { e.preventDefault(); box.classList.remove('over'); });
      });
      box.addEventListener('drop', function (e) {
        if (S.submitted) return;
        var files = e.dataTransfer && e.dataTransfer.files;
        if (files && files.length) uploadFiles(q, files, root);
      });
      fileInput.addEventListener('change', function () {
        if (fileInput.files && fileInput.files.length) uploadFiles(q, fileInput.files, root);
        fileInput.value = '';
      });
      renderFileList(root, q);
    }

    paintOptions(root, q);
  }

  function paintOptions(root, q) {
    var val = S.answers[q.id];
    $$('.opt', root).forEach(function (el) {
      var k = el.getAttribute('data-k');
      var on = q.type === 'multiple' ? (Array.isArray(val) && val.indexOf(k) >= 0) : (val === k);
      el.classList.toggle('sel', !!on);
    });
  }

  function fillQuestion(root, q) {
    var val = S.answers[q.id];
    if (q.type === 'fill' && Array.isArray(val)) {
      $$('[data-blank]', root).forEach(function (inp) {
        var i = parseInt(inp.getAttribute('data-blank'), 10);
        if (typeof val[i] === 'string' && !inp.value) inp.value = val[i];
      });
    }
    if (q.type === 'file') renderFileList(root, q);
    paintOptions(root, q);
  }

  function renderFileList(root, q) {
    var box = root.querySelector('[data-file-list]');
    if (!box) return;
    var files = Array.isArray(S.answers[q.id]) ? S.answers[q.id] : [];
    if (!files.length) { box.innerHTML = ''; return; }
    box.innerHTML = files.map(function (f, i) {
      return '<div class="file-item">' +
        '<span class="tag ok">已上传</span>' +
        '<a class="fi-name" href="' + EX.fileUrl(f.file) + '" target="_blank" rel="noopener">' + esc(f.name) + '</a>' +
        '<span class="fi-size">' + EX.fmtBytes(f.size) + '</span>' +
        (S.submitted ? '' : '<button class="btn xs danger" data-rm="' + i + '" type="button">移除</button>') +
        '</div>';
    }).join('');
    $$('[data-rm]', box).forEach(function (btn) {
      btn.addEventListener('click', function (e) {
        e.preventDefault();
        var i = parseInt(btn.getAttribute('data-rm'), 10);
        var arr = (S.answers[q.id] || []).slice();
        arr.splice(i, 1);
        S.answers[q.id] = arr;
        renderFileList(root, q);
        renderSheet();
        touch();
      });
    });
  }

  function uploadFiles(q, fileList, root) {
    var maxFiles = (q.fileCfg && q.fileCfg.maxFiles) || 3;
    var maxMB = (q.fileCfg && q.fileCfg.maxMB) || 20;
    var cur = Array.isArray(S.answers[q.id]) ? S.answers[q.id].slice() : [];
    var arr = Array.prototype.slice.call(fileList);
    if (cur.length >= maxFiles) { toast('最多上传 ' + maxFiles + ' 个文件', 2600, true); return; }
    var room = maxFiles - cur.length;
    if (arr.length > room) { toast('只会上传前 ' + room + ' 个文件', 2600, true); arr = arr.slice(0, room); }
    var tooBig = arr.filter(function (f) { return f.size > maxMB * 1024 * 1024; });
    if (tooBig.length) { toast('「' + tooBig[0].name + '」超过 ' + maxMB + ' MB', 3000, true); return; }

    var box = root.querySelector('[data-upload]');
    if (box) { box.setAttribute('data-busy', '1'); box.style.opacity = '.6'; }
    var fd = new FormData();
    fd.append('token', S.token);
    arr.forEach(function (f) { fd.append('files', f, f.name); });

    fetch('/api/student/upload', { method: 'POST', body: fd })
      .then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (d) {
          if (!r.ok) throw new Error(d.error || '上传失败');
          return d;
        });
      })
      .then(function (d) {
        var list = (S.answers[q.id] || []).slice();
        (d.files || []).forEach(function (f) { list.push(f); });
        S.answers[q.id] = list;
        renderFileList(root, q);
        renderSheet();
        saveCache();
        queueSync();
        toast('已上传 ' + (d.files || []).length + ' 个文件');
      })
      .catch(function (e) { toast(e.message, 3200, true); })
      .then(function () {
        if (box) { box.removeAttribute('data-busy'); box.style.opacity = ''; }
      });
  }

  function lockQuestion(root) {
    $$('input, textarea, [data-upload]', root).forEach(function (el) {
      el.disabled = true;
      if (el.getAttribute('data-upload')) el.style.cursor = 'default';
    });
    $$('.opt', root).forEach(function (el) { el.style.cursor = 'default'; });
  }

  /* ---------------------------- 答题卡 ---------------------------- */

  function answeredCount() {
    return flat.filter(function (x) { return hasAnswer(x.q.id); }).length;
  }
  function hasAnswer(qid) {
    var v = S.answers[qid];
    if (v == null) return false;
    if (Array.isArray(v)) {
      return v.some(function (x) {
        if (x && typeof x === 'object') return !!(x.file || x.name);
        return String(x == null ? '' : x).trim() !== '';
      });
    }
    return String(v).trim() !== '';
  }

  function renderSheet() {
    var grid = $('gridNums');
    grid.innerHTML = flat.map(function (item, i) {
      var cls = 'gnum';
      if (i === S.index) cls += ' cur';
      else if (hasAnswer(item.q.id)) cls += ' done';
      if (S.marked[item.q.id]) cls += ' marked';
      return '<button class="' + cls + '" data-i="' + i + '">' + item.no + '</button>';
    }).join('');
    $$('.gnum', grid).forEach(function (el) {
      el.addEventListener('click', function () { goto(parseInt(el.getAttribute('data-i'), 10)); });
    });
    $('statDone').textContent = answeredCount();
    $('statTotal').textContent = flat.length;
    $('statMark').textContent = Object.keys(S.marked).length;
    if (S.layout === 'scroll') {
      $('sheetHint').textContent = '已按题号顺序连续展示全部题目，点击题号可跳转。';
    } else {
      $('sheetHint').textContent = '';
    }
  }

  function goto(i) {
    if (i < 0 || i >= flat.length) return;
    S.index = i;
    if (S.layout === 'scroll') {
      var el = $('sq_' + i);
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      renderSheet();
    } else {
      renderPaged();
      renderSheet();
    }
    saveCache();
    queueSync();
  }

  /* ---------------------------- 同步 ---------------------------- */

  function setSync(text, offline) {
    $('syncText').textContent = text;
    $('syncTip').classList.toggle('off', !!offline);
  }

  function elapsedSec() {
    if (!S.loginAt) return 0;
    return Math.max(0, Math.floor((Date.now() + S.serverOffset - S.loginAt) / 1000));
  }

  function queueSync() {
    clearTimeout(syncTimer);
    syncTimer = setTimeout(sync, 700);
  }

  function sync() {
    if (!S.token || S.submitted) return;
    if (S.syncing) { S.needSync = true; return; }
    S.syncing = true;
    api('POST', '/api/student/sync', {
      token: S.token,
      answers: S.answers,
      marked: S.marked,
      index: S.index,
      layout: S.layout,
      elapsed: elapsedSec()
    }).then(function (r) {
      S.online = true;
      if (r.examState) { S.examState = Object.assign({}, S.examState, r.examState); if (r.examState.serverTime) S.serverOffset = r.examState.serverTime - Date.now(); }
      if (r.forceSubmit) {
        setSync('已到结束时间');
        applySubmitResult(r.result);
        return;
      }
      setSync('已同步');
      S.syncing = false;
      if (r.pull) { setTimeout(sync, 120); return; }
      if (S.needSync) { S.needSync = false; setTimeout(sync, 500); }
    }).catch(function (e) {
      S.online = false;
      S.syncing = false;
      setSync(/登录状态/.test(e.message) ? '登录已失效' : '离线保存中', true);
      if (S.needSync) { S.needSync = false; setTimeout(sync, 3000); }
    });
  }

  function startHeartbeat() {
    stopHeartbeat();
    syncHandle = setInterval(sync, 3000);
  }
  function stopHeartbeat() {
    if (syncHandle) { clearInterval(syncHandle); syncHandle = null; }
  }

  /* ---------------------------- 计时 ---------------------------- */

  function startTimer() {
    stopTimer();
    tick();
    tickHandle = setInterval(tick, 1000);
  }
  function stopTimer() {
    if (tickHandle) { clearInterval(tickHandle); tickHandle = null; }
  }
  function tick() {
    var el = $('timer');
    var st = S.examState || {};
    var dur = Number(st.durationMin) || 0;
    if (!dur) {
      el.textContent = '不限时';
      el.className = 'timer';
      return;
    }
    var left = dur * 60 - elapsedSec();
    el.textContent = EX.fmtHMS(left);
    el.className = 'timer' + (left <= 60 ? ' danger' : (left <= 300 ? ' warn' : ''));
    if (left <= 0 && !S.submitted) {
      toast('考试时间已到，正在自动交卷…', 4000);
      doSubmit(true);
    }
  }

  /* ---------------------------- 交卷 ---------------------------- */

  function doSubmit(auto) {
    if (S.submitted) return;
    if (!auto) {
      var un = flat.length - answeredCount();
      var msg = un > 0 ? ('还有 ' + un + ' 题未作答，确定交卷吗？交卷后不可修改。') : '确定交卷吗？交卷后不可修改。';
      if (!confirm(msg)) return;
    }
    var btn = $('btnSubmit');
    btn.disabled = true;
    btn.textContent = '提交中…';
    api('POST', '/api/student/submit', { token: S.token, answers: S.answers, elapsed: elapsedSec() })
      .then(function (r) { applySubmitResult(r); })
      .catch(function (e) {
        toast('提交失败：' + e.message, 3600, true);
        btn.disabled = false;
        btn.textContent = '交卷';
      });
  }

  function applySubmitResult(r) {
    S.submitted = true;
    S.score = r.score;
    S.full = r.full;
    S.review = r.review || null;
    S.allowReview = !!r.review;
    saveCache();
    renderResult(r);
    stopTimer();
    stopHeartbeat();
  }

  function renderResult(r) {
    var score = r.score != null ? r.score : (S.score || 0);
    var full = r.full != null ? r.full : (S.full || 0);
    var pct = full ? Math.round(score / full * 100) : 0;
    var html = '<div class="score-card">' +
      '<div class="score-ring" style="--p:' + Math.max(0, Math.min(100, pct)) + '%">' +
      '<div class="num">' + score + '</div><div class="lbl">/ ' + full + ' 分</div></div>' +
      '<div class="score-meta">' +
      '<h2>' + esc(S.name || '') + '，已交卷</h2>' +
      '<p>' + esc(S.paper ? S.paper.title : '') + '　用时 ' + EX.fmtHMS(elapsedSec()) + '</p>' +
      '<div class="row">' +
      '<div>正确<b>' + (r.correct != null ? r.correct : '—') + '</b></div>' +
      '<div>错误<b>' + (r.wrong != null ? r.wrong : '—') + '</b></div>' +
      '<div>未答<b>' + (r.blank != null ? r.blank : '—') + '</b></div>' +
      (r.pending ? '<div>待评阅<b>' + r.pending + '</b></div>' : '') +
      '<div>得分率<b>' + pct + '%</b></div>' +
      '</div></div></div>';

    if (S.review && S.review.length) {
      html += '<div class="panel"><h3>逐题回顾</h3>' + S.review.map(function (x) {
        var cls = x.ok ? 'ok' : (x.blank ? 'warn' : 'bad');
        var txt = x.ok ? '正确' : (x.blank ? '未答' : (x.type === 'file' ? '待评阅' : '错误'));
        var ans = x.type === 'file' ? '教师评阅' : (x.answer || '—');
        return '<div class="review-item">' +
          '<div class="line1">' +
          '<span class="qno">' + x.no + '</span>' +
          '<span class="tag ' + cls + '">' + txt + '</span>' +
          '<span class="muted">我的答案：' + (esc(x.mine) || '—') + '</span>' +
          '<span style="color:#16a34a">正确答案：' + esc(ans) + '</span>' +
          '<span class="tag">' + esc(x.topic || '未分类') + '</span>' +
          '<span class="muted">' + (x.score != null ? x.score + ' / ' + x.full + ' 分' : '') + '</span>' +
          '</div>' +
          (x.explain ? '<div class="exp">' + EX.richText(x.explain) + '</div>' : '') +
          '</div>';
      }).join('') + '</div>';
    } else {
      html += '<div class="panel"><h3>说明</h3><p class="muted" style="margin:0">老师暂未开放答案解析，请等待讲评。</p></div>';
    }
    html += '<div style="margin-top:18px;text-align:center">' +
      '<button class="btn" id="btnAgain2">返回登录页</button></div>';

    $('resultBody').innerHTML = html;
    showResult();
    var b = $('btnAgain2');
    if (b) b.addEventListener('click', backToLogin);
    EX.enhance($('resultBody'));
  }

  function backToLogin() {
    clearCache();
    S.token = '';
    S.paper = null;
    S.answers = {};
    S.marked = {};
    S.index = 0;
    S.submitted = false;
    S.review = null;
    ['fName', 'fSid', 'fCode', 'fAccount', 'fPassword', 'fOpenName', 'fOpenSid'].forEach(function (id) {
      if ($(id)) $(id).value = '';
    });
    showLogin('');
    $('loginErr').classList.add('hidden');
    $('btnSubmit').disabled = false;
    $('btnSubmit').textContent = '交卷';
  }

  /* ---------------------------- 登录 ---------------------------- */

  function applyLoginMode(mode) {
    S.loginMode = ['account', 'open'].indexOf(mode) >= 0 ? mode : 'code';
    $('modeCode').classList.toggle('hidden', S.loginMode !== 'code');
    $('modeAccount').classList.toggle('hidden', S.loginMode !== 'account');
    $('modeOpen').classList.toggle('hidden', S.loginMode !== 'open');
    $('loginFoot').textContent = S.loginMode === 'account'
      ? '账号由老师统一发放；同一账号可换设备续答，答案自动保存到本机。'
      : '同一学号可换设备续答；答案自动保存到本机，断网也不丢。';
  }

  function loginError(msg) {
    $('loginErr').textContent = msg;
    $('loginErr').classList.remove('hidden');
  }

  function applySession(r, local) {
    S.paper = r.paper;
    S.examState = r.examState || S.examState;
    S.loginAt = r.session.loginAt;
    S.sid = r.session.sid || '';
    S.name = r.session.name || '';
    S.account = r.session.account || '';
    S.optOrder = r.session.optOrder || null;
    S.submitted = !!r.submitted;
    S.score = r.score;
    S.full = r.full;
    S.review = r.review || null;
    S.allowReview = !!r.allowReview;
    S.serverOffset = (r.examState && r.examState.serverTime ? r.examState.serverTime : Date.now()) - Date.now();

    buildFlat();
    var srvAnswers = (r.session && r.session.answers) || {};
    S.answers = Object.assign({}, srvAnswers);
    S.marked = Object.assign({}, (r.session && r.session.marked) || {});
    S.index = Math.max(0, Math.min(flat.length - 1, Number(r.session.index) || 0));

    // 本机未提交的缓存优先（可能是断网期间的作答）
    if (local && local.answers && !r.submitted) {
      Object.keys(local.answers).forEach(function (k) { S.answers[k] = local.answers[k]; });
      if (local.marked) Object.keys(local.marked).forEach(function (k) { S.marked[k] = local.marked[k]; });
    }
    var allowSwitch = r.examState && r.examState.allowStudentSwitchLayout;
    var defaultLayout = (r.examState && r.examState.layoutMode) || 'paged';
    S.layout = (r.session && r.session.layout) || (allowSwitch && local && local.layout) || defaultLayout;
    if (S.layout !== 'paged' && S.layout !== 'scroll') S.layout = 'paged';
    S.token = r.token;
    saveCache();
  }

  function doLogin(ev) {
    ev.preventDefault();
    var body = {};
    $('loginErr').classList.add('hidden');

    if (S.loginMode === 'account') {
      body.account = $('fAccount').value.trim();
      body.password = $('fPassword').value;
      if (!body.account || !body.password) { loginError('请填写账号和密码'); return; }
    } else if (S.loginMode === 'open') {
      body.name = $('fOpenName').value.trim();
      body.sid = $('fOpenSid').value.trim();
      if (!body.name || !body.sid) { loginError('请填写姓名和学号'); return; }
    } else {
      body.code = $('fCode').value.trim();
      body.name = $('fName').value.trim();
      body.sid = $('fSid').value.trim();
      if (!body.code || !body.name || !body.sid) { loginError('请完整填写考试码、姓名和学号'); return; }
    }

    var btn = $('btnLogin');
    btn.disabled = true;
    btn.textContent = '正在进入…';
    var local = loadCache();
    var sameUser = local && (
      S.loginMode === 'account' ? (local.account && local.account === body.account)
        : (local.sid === body.sid)
    );

    api('POST', '/api/student/login', body).then(function (r) {
      applySession(r, sameUser ? local : null);
      $('loginErr').classList.add('hidden');
      if (S.submitted) {
        renderResult({ score: r.score, full: r.full, review: r.review });
      } else {
        showExam();
        if (sameUser && local.answers && Object.keys(local.answers).length) sync();
      }
    }).catch(function (e) {
      loginError(e.message);
    }).then(function () {
      btn.disabled = false;
      btn.textContent = '进入答题';
    });
  }

  /* ---------------------------- 启动 ---------------------------- */

  function init() {
    api('GET', '/api/meta').then(function (meta) {
      S.meta = meta;
      applyLoginMode(meta.exam.loginMode);
      $('loginTitle').textContent = meta.exam.title;
      $('loginSub').textContent = meta.exam.notice || '请输入老师提供的登录信息';
      document.title = meta.exam.title + ' · 学生端';
      if (!meta.paperReady) {
        $('loginFoot').textContent = '当前还没有可用试卷，请联系老师准备试卷后再登录。';
      }
      var local = loadCache();
      if (local && local.token) {
        return api('GET', '/api/student/restore?token=' + encodeURIComponent(local.token))
          .then(function (r) {
            applySession(r, local);
            if (S.submitted) renderResult({ score: r.score, full: r.full, review: r.review });
            else showExam();
          })
          .catch(function () {
            if (local.sid) $('fSid').value = local.sid;
            if (local.name) $('fName').value = local.name;
            if (local.account) $('fAccount').value = local.account;
            showLogin('本机保存了未提交的作答，登录后可继续作答');
          });
      }
      showLogin('');
    }).catch(function () {
      showLogin('无法连接服务器，请确认老师端已经启动');
    });
  }

  function bind() {
    $('loginForm').addEventListener('submit', doLogin);
    $('btnPrev').addEventListener('click', function () { goto(S.index - 1); });
    $('btnNext').addEventListener('click', function () { goto(S.index + 1); });
    $('btnMark').addEventListener('click', function () {
      var item = flat[S.index];
      if (!item) return;
      if (S.marked[item.q.id]) delete S.marked[item.q.id];
      else S.marked[item.q.id] = 1;
      renderPaged();
      renderSheet();
      saveCache();
      queueSync();
    });
    $('btnSubmit').addEventListener('click', function () { doSubmit(false); });
    $('btnAgain').addEventListener('click', backToLogin);
    $('btnPrint').addEventListener('click', function () { window.print(); });
    $$('#layoutSwitch button').forEach(function (b) {
      b.addEventListener('click', function () { setLayout(b.getAttribute('data-layout')); });
    });

    document.addEventListener('keydown', function (e) {
      if (document.activeElement && /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) return;
      if ($('examView').classList.contains('hidden')) return;
      if (S.layout === 'scroll') return;
      if (e.key === 'ArrowLeft') goto(S.index - 1);
      if (e.key === 'ArrowRight') goto(S.index + 1);
      var item = flat[S.index];
      if (item && (item.q.type === 'single' || item.q.type === 'multiple') && /^[A-Ha-h]$/.test(e.key)) {
        if (S.submitted) return;
        var k = e.key.toUpperCase();
        var keys = optionsOf(item.q).map(function (o) { return o.key; });
        if (keys.indexOf(k) < 0) return;
        if (item.q.type === 'multiple') {
          var cur = Array.isArray(S.answers[item.q.id]) ? S.answers[item.q.id].slice() : [];
          var i = cur.indexOf(k);
          if (i >= 0) cur.splice(i, 1); else cur.push(k);
          S.answers[item.q.id] = cur.sort();
        } else {
          S.answers[item.q.id] = k;
        }
        renderPaged();
        renderSheet();
        touch();
      }
    });

    window.addEventListener('beforeunload', function (e) {
      if (S.token && !S.submitted) {
        saveLocalNow();
        try {
          var payload = JSON.stringify({
            token: S.token, answers: S.answers, marked: S.marked,
            index: S.index, layout: S.layout, elapsed: elapsedSec()
          });
          if (navigator.sendBeacon) {
            navigator.sendBeacon('/api/student/sync', new Blob([payload], { type: 'application/json' }));
          }
        } catch (err) { }
        e.returnValue = '';
      }
    });

    // 断网恢复后立即补同步
    window.addEventListener('online', function () { if (S.token && !S.submitted) sync(); });
  }

  document.addEventListener('DOMContentLoaded', function () {
    bind();
    init();
  });
})();
