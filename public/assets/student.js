(function () {
  'use strict';

  var KEY = 'exam_local_v1';
  var $ = function (id) { return document.getElementById(id); };

  var state = {
    token: '', paper: null, answers: {}, marked: {}, index: 0,
    submitted: false, score: null, full: 0, review: null,
    loginAt: 0, elapsed: 0, examState: null, serverOffset: 0,
    sid: '', name: '', account: '', online: true, lastSync: 0, cfg: null,
    loginMode: 'code'
  };
  var flat = [];
  var syncBusy = false, needSync = false, syncTimer = null, timerHandle = null;

  /* ---------------- 工具 ---------------- */
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function pad(n) { return n < 10 ? '0' + n : '' + n; }
  function hms(sec) {
    sec = Math.max(0, Math.floor(sec));
    var h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60), s = sec % 60;
    return (h > 0 ? pad(h) + ':' : '') + pad(m) + ':' + pad(s);
  }
  function toast(msg, ms) {
    var t = $('toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(t._h);
    t._h = setTimeout(function () { t.classList.remove('show'); }, ms || 2200);
  }
  async function api(method, url, body) {
    var opt = { method: method, headers: {} };
    if (body) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
    var res = await fetch(url, opt);
    var data = {};
    try { data = await res.json(); } catch (e) { }
    if (!res.ok) throw new Error(data.error || ('请求失败 ' + res.status));
    return data;
  }

  /* ---------------- 本地存储 ---------------- */
  function loadLocal() {
    try { return JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch (e) { return {}; }
  }
  function saveLocal() {
    try {
      localStorage.setItem(KEY, JSON.stringify({
        token: state.token, sid: state.sid, name: state.name, account: state.account,
        paperId: state.paper ? state.paper.id : '',
        answers: state.answers, marked: state.marked, index: state.index,
        loginAt: state.loginAt, elapsed: state.elapsed, ts: Date.now()
      }));
    } catch (e) { }
  }
  function clearLocal() {
    try { localStorage.removeItem(KEY); } catch (e) { }
  }

  /* ---------------- 视图切换 ---------------- */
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
    $('examTitle').textContent = state.paper.title;
    $('examWho').textContent = state.name + ' · ' + state.sid;
    $('statTotal').textContent = flat.length;
    renderQ(); updateSheet(); startTimer(); startHeartbeat();
  }
  function showResult() {
    $('loginView').classList.add('hidden');
    $('examView').classList.add('hidden');
    $('resultView').classList.remove('hidden');
    stopTimer(); stopHeartbeat();
  }

  /* ---------------- 数据就绪 ---------------- */
  function buildFlat() {
    flat = [];
    var p = state.paper;
    if (!p) return;
    p.sections.forEach(function (s) {
      s.groups.forEach(function (g) {
        g.items.forEach(function (it, ii) {
          flat.push({
            no: it.no, stem: it.stem, options: it.options || [], score: it.score || 2,
            code: it.code || '', section: s.title, sectionType: s.type,
            groupTitle: g.title || '', groupDesc: (g.desc || []).join(' '), groupCode: g.code || '',
            firstOfGroup: ii === 0
          });
        });
      });
    });
  }

  function applySession(r, localFirst) {
    state.paper = r.paper;
    state.examState = r.examState || state.examState;
    state.loginAt = r.session.loginAt;
    state.elapsed = r.session.elapsed || 0;
    state.sid = r.session.sid;
    state.name = r.session.name;
    state.account = r.session.account || '';
    state.submitted = !!r.submitted;
    state.score = r.score;
    state.full = r.full;
    state.review = r.review || null;
    state.serverOffset = (r.examState && r.examState.serverTime ? r.examState.serverTime : Date.now()) - Date.now();

    buildFlat();
    var srv = r.session.answers || {};
    if (localFirst) {
      state.answers = Object.assign({}, srv, localFirst.answers || {});
      state.marked = Object.assign({}, localFirst.marked || {});
      var li = localFirst.index;
      state.index = typeof li === 'number' ? clamp(li, 0, flat.length - 1) : (r.session.index || 0);
    } else {
      state.answers = srv;
      state.marked = {};
      state.index = clamp(r.session.index || 0, 0, flat.length - 1);
    }
    saveLocal();
  }

  /* ---------------- 渲染 ---------------- */
  function renderQ() {
    var q = flat[state.index];
    if (!q) { $('qcard').innerHTML = '<div class="empty">暂无题目</div>'; return; }

    var codeBlock = '';
    if (q.code) {
      codeBlock = '<pre class="code">' + esc(q.code) + '</pre>';
    } else if (q.groupCode) {
      codeBlock = '<details class="code-fold"' + (q.firstOfGroup ? ' open' : '') + '>' +
        '<summary>程序代码（点击展开 / 收起）</summary>' +
        '<pre class="code">' + esc(q.groupCode) + '</pre></details>';
    }
    var gdesc = (q.groupDesc && q.firstOfGroup) ? '<div class="gdesc">' + esc(q.groupDesc) + '</div>' : '';

    var opts = (q.options || []).map(function (o) {
      var sel = state.answers[q.no] === o[0] ? ' sel' : '';
      return '<div class="opt' + sel + '" data-k="' + o[0] + '">' +
        '<div class="key">' + o[0] + '</div><div class="txt">' + esc(o[1]) + '</div></div>';
    }).join('');

    $('qcard').innerHTML =
      '<div class="qhead">' +
      '<span class="qno">' + q.no + '</span>' +
      '<span class="qsec">' + esc(q.section) + (q.groupTitle ? ' · ' + esc(q.groupTitle) : '') + '</span>' +
      '<span class="tag">' + q.score + ' 分</span>' +
      '</div>' +
      gdesc + codeBlock +
      '<div class="qstem">' + esc(q.stem) + '</div>' +
      '<div class="opts">' + opts + '</div>';

    Array.prototype.forEach.call($('qcard').querySelectorAll('.opt'), function (el) {
      el.addEventListener('click', function () { choose(q.no, el.getAttribute('data-k')); });
    });

    $('navHint').textContent = (state.index + 1) + ' / ' + flat.length;
    $('btnPrev').disabled = state.index === 0;
    $('btnNext').disabled = state.index >= flat.length - 1;
    $('btnMark').textContent = state.marked[q.no] ? '★ 取消标记' : '☆ 标记本题';
    $('btnMark').classList.toggle('primary', !!state.marked[q.no]);

    if (state.submitted) {
      Array.prototype.forEach.call($('qcard').querySelectorAll('.opt'), function (el) { el.style.cursor = 'default'; });
      $('btnSubmit').disabled = true;
    }
  }

  function updateSheet() {
    var grid = $('gridNums');
    var html = flat.map(function (q, i) {
      var cls = 'gnum';
      if (i === state.index) cls += ' cur';
      else if (state.answers[q.no]) cls += ' done';
      if (state.marked[q.no]) cls += ' marked';
      return '<button class="' + cls + '" data-i="' + i + '">' + q.no + '</button>';
    }).join('');
    grid.innerHTML = html;
    Array.prototype.forEach.call(grid.querySelectorAll('.gnum'), function (el) {
      el.addEventListener('click', function () { go(parseInt(el.getAttribute('data-i'), 10)); });
    });
    var done = Object.keys(state.answers).filter(function (k) { return state.answers[k]; }).length;
    $('statDone').textContent = done;
    $('statMark').textContent = Object.keys(state.marked).length;
  }

  function choose(no, k) {
    if (state.submitted) return;
    state.answers[no] = k;
    saveLocal();
    Array.prototype.forEach.call($('qcard').querySelectorAll('.opt'), function (el) {
      el.classList.toggle('sel', el.getAttribute('data-k') === k);
    });
    updateSheet();
    queueSync();
  }

  function go(i) {
    if (state.submitted) return;
    state.index = clamp(i, 0, flat.length - 1);
    saveLocal();
    renderQ(); updateSheet();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  /* ---------------- 同步 ---------------- */
  function setSync(text, offline) {
    $('syncText').textContent = text;
    $('syncTip').classList.toggle('off', !!offline);
  }
  function elapsedSec() {
    if (!state.loginAt) return 0;
    return Math.max(0, Math.floor((Date.now() + state.serverOffset - state.loginAt) / 1000));
  }
  function queueSync() {
    clearTimeout(syncTimer);
    syncTimer = setTimeout(function () { sync(); }, 700);
  }
  async function sync() {
    if (!state.token || state.submitted) return;
    if (syncBusy) { needSync = true; return; }
    syncBusy = true;
    try {
      var r = await api('POST', '/api/student/sync', {
        token: state.token, answers: state.answers, index: state.index, elapsed: elapsedSec()
      });
      state.online = true;
      state.lastSync = Date.now();
      if (r.examState && r.examState.serverTime) {
        state.serverOffset = r.examState.serverTime - Date.now();
        state.examState = r.examState;
      }
      setSync('已同步');
      syncBusy = false;
      if (r.pull) { setTimeout(function () { sync(); }, 150); return; }
    } catch (e) {
      state.online = false;
      setSync('离线保存中', true);
      syncBusy = false;
    }
    if (needSync) { needSync = false; setTimeout(function () { sync(); }, 600); }
  }
  var hbHandle = null;
  function startHeartbeat() {
    stopHeartbeat();
    hbHandle = setInterval(function () { sync(); }, 3000);
  }
  function stopHeartbeat() {
    if (hbHandle) { clearInterval(hbHandle); hbHandle = null; }
  }

  /* ---------------- 计时 ---------------- */
  function startTimer() {
    stopTimer();
    tick();
    timerHandle = setInterval(tick, 1000);
  }
  function stopTimer() {
    if (timerHandle) { clearInterval(timerHandle); timerHandle = null; }
  }
  function tick() {
    var el = $('timer');
    if (!state.examState || !state.examState.durationMin) { el.textContent = '不限时'; el.className = 'timer'; return; }
    var total = state.examState.durationMin * 60;
    var left = total - elapsedSec();
    el.textContent = hms(left);
    el.className = 'timer' + (left <= 60 ? ' danger' : (left <= 300 ? ' warn' : ''));
    if (left <= 0 && !state.submitted) {
      toast('考试时间已到，正在自动交卷…', 4000);
      doSubmit(true);
    }
  }

  /* ---------------- 提交 ---------------- */
  async function doSubmit(auto) {
    if (state.submitted) return;
    if (!auto) {
      var un = flat.length - Object.keys(state.answers).filter(function (k) { return state.answers[k]; }).length;
      var msg = un > 0 ? ('还有 ' + un + ' 题未作答，确定交卷吗？交卷后不可修改。') : '确定交卷吗？交卷后不可修改。';
      if (!confirm(msg)) return;
    }
    $('btnSubmit').disabled = true;
    $('btnSubmit').textContent = '提交中…';
    try {
      var r = await api('POST', '/api/student/submit', { token: state.token, answers: state.answers });
      state.submitted = true;
      state.score = r.score;
      state.full = r.full;
      state.review = r.review || null;
      saveLocal();
      renderResult(r);
    } catch (e) {
      toast('提交失败：' + e.message);
      $('btnSubmit').disabled = false;
      $('btnSubmit').textContent = '交卷';
    }
  }

  function renderResult(r) {
    var score = r.score != null ? r.score : (state.score || 0);
    var full = r.full != null ? r.full : (state.full || 100);
    var pct = full ? Math.round(score / full * 100) : 0;
    var correct = r.correct != null ? r.correct : '—';
    var wrong = r.wrong != null ? r.wrong : '—';
    var blank = r.blank != null ? r.blank : '—';

    var html = '<div class="score-card">' +
      '<div class="score-ring" style="--p:' + pct + '%">' +
      '<div class="num">' + score + '</div><div class="lbl">/ ' + full + ' 分</div></div>' +
      '<div class="score-meta">' +
      '<h2>' + esc(state.name) + '，已交卷</h2>' +
      '<p>' + esc(state.paper.title) + '　用时 ' + hms(elapsedSec()) + '</p>' +
      '<div class="row">' +
      '<div>正确<b>' + correct + '</b></div>' +
      '<div>错误<b>' + wrong + '</b></div>' +
      '<div>未答<b>' + blank + '</b></div>' +
      '<div>得分率<b>' + pct + '%</b></div>' +
      '</div></div></div>';

    if (state.review && state.review.length) {
      html += '<div class="panel"><h3>逐题回顾</h3>' +
        state.review.map(function (x) {
          var cls = x.ok ? 'ok' : (x.mine ? 'bad' : 'warn');
          var txt = x.ok ? '正确' : (x.mine ? '答错' : '未答');
          return '<div class="review-item">' +
            '<div class="line1">' +
            '<span class="qno">' + x.no + '</span>' +
            '<span class="tag ' + cls + '">' + txt + '</span>' +
            '<span style="color:#64748b">你的答案：' + (x.mine || '—') + '</span>' +
            '<span style="color:#16a34a">正确答案：' + x.answer + '</span>' +
            '<span class="tag">' + esc(x.topic) + '</span>' +
            '</div>' +
            '<div class="exp">' + esc(x.explain || '') + '</div>' +
            '</div>';
        }).join('') + '</div>';
    } else {
      html += '<div class="panel"><h3>说明</h3><p style="color:#64748b;margin:0">教师暂未开放答案解析，请等待老师讲评。</p></div>';
    }
    html += '<div style="margin-top:18px;text-align:center">' +
      '<button class="btn" id="btnAgain2">返回登录页</button></div>';

    $('resultBody').innerHTML = html;
    showResult();
    var b = $('btnAgain2');
    if (b) b.addEventListener('click', backToLogin);
  }

  function backToLogin() {
    clearLocal();
    state.token = '';
    state.paper = null;
    state.answers = {}; state.marked = {}; state.index = 0;
    state.submitted = false; state.review = null;
    $('btnSubmit').disabled = false;
    $('btnSubmit').textContent = '交卷';
    $('fName').value = ''; $('fSid').value = ''; $('fCode').value = '';
    $('fAccount').value = ''; $('fPassword').value = '';
    state.account = '';
    showLogin('');
    $('loginErr').classList.add('hidden');
  }

  /* ---------------- 登录 ---------------- */
  function applyLoginMode(mode) {
    state.loginMode = mode === 'account' ? 'account' : 'code';
    var isAcc = state.loginMode === 'account';
    $('modeCode').classList.toggle('hidden', isAcc);
    $('modeAccount').classList.toggle('hidden', !isAcc);
    $('loginFoot').textContent = isAcc
      ? '账号由老师统一发放；同一账号可换设备续答，答案自动保存到本机。'
      : '同一学号可换设备续答；答案会自动保存到本机。';
  }

  function loginError(msg) {
    $('loginErr').textContent = msg;
    $('loginErr').classList.remove('hidden');
  }

  async function doLogin(ev) {
    ev.preventDefault();
    var isAcc = state.loginMode === 'account';
    var body = {};
    $('loginErr').classList.add('hidden');

    if (isAcc) {
      body.account = $('fAccount').value.trim();
      body.password = $('fPassword').value;
      if (!body.account || !body.password) {
        loginError('请填写账号和密码');
        return;
      }
    } else {
      body.code = $('fCode').value.trim();
      body.name = $('fName').value.trim();
      body.sid = $('fSid').value.trim();
      if (!body.code || !body.name || !body.sid) {
        loginError('请完整填写考试码、姓名和学号');
        return;
      }
    }

    $('btnLogin').disabled = true;
    $('btnLogin').textContent = '正在进入…';
    var local = loadLocal();
    try {
      var r = await api('POST', '/api/student/login', body);
      state.token = r.token;
      var sameUser = local && local.token && (
        isAcc ? (local.account && local.account === body.account)
              : (local.sid === body.sid)
      );
      applySession(r, sameUser ? local : null);
      if (sameUser && local.token !== r.token) {
        // 旧 token 失效但仍保留本机答案，登录后立即回传
        sync();
      }
      $('loginErr').classList.add('hidden');
      if (state.submitted) {
        renderResult(r);
      } else {
        showExam();
      }
    } catch (e) {
      loginError(e.message);
    } finally {
      $('btnLogin').disabled = false;
      $('btnLogin').textContent = '进入答题';
    }
  }

  /* ---------------- 启动 ---------------- */
  async function init() {
    var modeSet = false;
    try {
      var meta = await api('GET', '/api/meta');
      state.cfg = meta.exam;
      applyLoginMode(meta.exam.loginMode);
      modeSet = true;
      $('loginTitle').textContent = meta.exam.title;
      $('loginSub').textContent = meta.exam.notice || '请输入老师提供的登录信息';
      document.title = meta.exam.title + ' · 学生端';
      if (meta.paperReady === false) {
        $('loginFoot').textContent = '当前还没有可用试卷，请联系老师导入题库后再登录。';
      }
    } catch (e) {
      $('loginErr').textContent = '无法连接服务器，请确认老师端已启动';
      $('loginErr').classList.remove('hidden');
    }
    if (!modeSet) applyLoginMode('code');

    var local = loadLocal();
    if (local && local.token) {
      try {
        var r = await api('GET', '/api/student/restore?token=' + encodeURIComponent(local.token));
        state.token = local.token;
        applySession(r, local);
        if (state.submitted) {
          renderResult(r);
        } else {
          showExam();
        }
        return;
      } catch (e) {
        $('fName').value = local.name || '';
        $('fSid').value = local.sid || '';
        $('fAccount').value = local.account || '';
        showLogin('本机保存了未提交的作答记录，请重新登录继续作答');
        return;
      }
    }
    showLogin('');
  }

  document.addEventListener('DOMContentLoaded', function () {
    $('loginForm').addEventListener('submit', doLogin);
    $('btnPrev').addEventListener('click', function () { go(state.index - 1); });
    $('btnNext').addEventListener('click', function () { go(state.index + 1); });
    $('btnMark').addEventListener('click', function () {
      var q = flat[state.index];
      if (!q) return;
      if (state.marked[q.no]) delete state.marked[q.no];
      else state.marked[q.no] = 1;
      saveLocal(); renderQ(); updateSheet();
    });
    $('btnSubmit').addEventListener('click', function () { doSubmit(false); });
    $('btnAgain').addEventListener('click', backToLogin);
    document.addEventListener('keydown', function (e) {
      if (document.activeElement && /INPUT|TEXTAREA/.test(document.activeElement.tagName)) return;
      if ($('examView').classList.contains('hidden')) return;
      if (e.key === 'ArrowLeft') go(state.index - 1);
      if (e.key === 'ArrowRight') go(state.index + 1);
      if (/^[A-Da-d]$/.test(e.key)) {
        var q = flat[state.index];
        if (q && !state.submitted) choose(q.no, e.key.toUpperCase());
      }
    });
    window.addEventListener('beforeunload', function (e) {
      if (state.token && !state.submitted) {
        saveLocal();
        try { navigator.sendBeacon('/api/student/sync', new Blob([JSON.stringify({
          token: state.token, answers: state.answers, index: state.index, elapsed: elapsedSec()
        })], { type: 'application/json' })); } catch (err) { }
      }
    });
    init();
  });
})();
