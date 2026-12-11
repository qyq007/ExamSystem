(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var TOKEN_KEY = 'exam_teacher_token';

  var T = {
    token: '', tab: 'students', overview: null, selected: '',
    detail: null, analysis: null, accounts: null, filter: '', pollTimer: null,
    lastDetailAt: 0, busy: false
  };

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function toast(msg, ms) {
    var t = $('toast');
    t.textContent = msg; t.classList.add('show');
    clearTimeout(t._h);
    t._h = setTimeout(function () { t.classList.remove('show'); }, ms || 2200);
  }
  function api(method, url, body) {
    var opt = { method: method, headers: {} };
    if (body) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
    return fetch(url, opt).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok) throw new Error(data.error || ('请求失败 ' + res.status));
        return data;
      });
    });
  }
  function q(token, extra) {
    var u = '?token=' + encodeURIComponent(token);
    return extra ? u + '&' + extra : u;
  }
  function hms(sec) {
    sec = Math.max(0, Math.floor(sec || 0));
    var h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60), s = sec % 60;
    function p(n) { return n < 10 ? '0' + n : n; }
    return h > 0 ? p(h) + ':' + p(m) + ':' + p(s) : p(m) + ':' + p(s);
  }
  function timeAgo(ts) {
    if (!ts) return '—';
    var d = Math.floor((Date.now() - ts) / 1000);
    if (d < 5) return '刚刚';
    if (d < 60) return d + ' 秒前';
    if (d < 3600) return Math.floor(d / 60) + ' 分钟前';
    return new Date(ts).toLocaleTimeString('zh-CN');
  }
  var STATUS_TXT = { online: '作答中', offline: '离线', submitted: '已提交' };

  /* ---------------- 登录 ---------------- */
  function doLogin(ev) {
    ev.preventDefault();
    var pwd = $('fPwd').value.trim();
    $('loginErr').classList.add('hidden');
    $('btnLogin').disabled = true;
    api('POST', '/api/admin/login', { password: pwd }).then(function (r) {
      T.token = r.token;
      try { sessionStorage.setItem(TOKEN_KEY, r.token); } catch (e) { }
      enterApp();
    }).catch(function (e) {
      $('loginErr').textContent = e.message;
      $('loginErr').classList.remove('hidden');
    }).finally(function () {
      $('btnLogin').disabled = false;
    });
  }

  function enterApp() {
    $('loginView').classList.add('hidden');
    $('appView').classList.remove('hidden');
    $('entryTip').textContent = '学生入口：' + location.origin + '/';
    loadOverview(true);
    startPolling();
  }

  function logout() {
    T.token = '';
    try { sessionStorage.removeItem(TOKEN_KEY); } catch (e) { }
    stopPolling();
    $('appView').classList.add('hidden');
    $('loginView').classList.remove('hidden');
    $('fPwd').value = '';
  }

  /* ---------------- 概览 ---------------- */
  function loadOverview(render) {
    return api('GET', '/api/admin/overview' + q(T.token)).then(function (r) {
      T.overview = r;
      $('examTitle').textContent = r.exam.title;
      document.title = r.exam.title + ' · 教师端';
      if (render !== false) renderStudents();
      if (T.tab === 'settings') renderSettings();
      return r;
    }).catch(function (e) {
      if (/未登录/.test(e.message)) logout();
    });
  }

  function renderStudents() {
    var o = T.overview;
    if (!o) return;
    $('stuCount').textContent = o.stats.total;
    $('onlineCount').textContent = '在线 ' + o.stats.online;
    var kw = T.filter.trim().toLowerCase();
    var list = o.students.filter(function (s) {
      if (!kw) return true;
      return (s.name || '').toLowerCase().indexOf(kw) >= 0 || (s.sid || '').toLowerCase().indexOf(kw) >= 0;
    });

    if (!list.length) {
      $('stuItems').innerHTML = '<div class="empty" style="padding:36px 10px">' +
        '<div class="big">👥</div>暂无学生进入<br><span style="font-size:12px">请让学生访问 ' + esc(location.origin) + '/</span></div>';
    } else {
      $('stuItems').innerHTML = list.map(function (s) {
        var right = s.status === 'submitted'
          ? '<b style="color:#1f4e79;font-size:15px">' + s.score + '</b> 分'
          : s.answered + '/' + s.total;
        return '<div class="stu' + (T.selected === s.id ? ' active' : '') + '" data-id="' + s.id + '">' +
          '<div class="avatar">' + esc((s.name || '?').slice(0, 1)) + '</div>' +
          '<div class="info"><div class="nm">' + esc(s.name) +
          '<span class="dot-status ' + s.status + '" title="' + STATUS_TXT[s.status] + '"></span></div>' +
          '<div class="sub">' + esc(s.sid) + '</div></div>' +
          '<div class="right">' + right + '</div></div>';
      }).join('');
      Array.prototype.forEach.call($('stuItems').querySelectorAll('.stu'), function (el) {
        el.addEventListener('click', function () { selectStudent(el.getAttribute('data-id'), true); });
      });
    }

    if (T.tab === 'students') {
      if (!T.selected) renderEmptyMain();
      else if (!T.detail || T.detail.session.id !== T.selected) selectStudent(T.selected, true);
    }
  }

  function renderEmptyMain() {
    var o = T.overview;
    var st = o ? o.stats : { total: 0, online: 0, submitted: 0, avg: 0 };
    var hasPaper = !!(o && o.totalQuestions);
    var paperLine = hasPaper
      ? esc(o.paperTitle || '') + '　共 ' + o.totalQuestions + ' 题 / ' + o.fullScore + ' 分'
      : '尚未导入可用试卷 —— 请把 .md 试卷放进 papers 目录，再到「考试设置」点「重新加载题库」';
    $('tMain').innerHTML =
      '<div class="t-card"><h2>' + esc(o ? o.exam.title : '') + '</h2>' +
      '<div class="desc">' + paperLine + '</div>' +
      '<div class="kpis">' +
      '<div class="kpi"><div class="k">参考学生</div><div class="v">' + st.total + '<small> 人</small></div></div>' +
      '<div class="kpi"><div class="k">当前在线</div><div class="v">' + st.online + '<small> 人</small></div></div>' +
      '<div class="kpi"><div class="k">已交卷</div><div class="v">' + st.submitted + '<small> 人</small></div></div>' +
      '<div class="kpi"><div class="k">平均分</div><div class="v">' + st.avg + '<small> 分</small></div></div>' +
      '</div></div>' +
      '<div class="t-card"><div class="empty"><div class="big">👈</div>点击左侧学生，查看其答题卡与错因</div></div>';
  }

  /* ---------------- 学生详情 ---------------- */
  function selectStudent(id, withPull) {
    T.selected = id;
    if (T.tab !== 'students') setTab('students');
    Array.prototype.forEach.call($('stuItems').querySelectorAll('.stu'), function (el) {
      el.classList.toggle('active', el.getAttribute('data-id') === id);
    });
    loadDetail(id, withPull);
  }

  function loadDetail(id, withPull) {
    api('GET', '/api/admin/student' + q(T.token, 'id=' + encodeURIComponent(id) + '&pull=' + (withPull ? 1 : 0)))
      .then(function (r) {
        if (T.selected !== id) return;
        T.detail = r;
        T.lastDetailAt = Date.now();
        renderDetail();
      }).catch(function (e) {
        toast(e.message);
      });
  }

  function renderDetail() {
    var d = T.detail;
    if (!d) return;
    var s = d.session, g = d.grade, p = d.paper;
    var answered = Object.keys(s.answers || {}).filter(function (k) { return s.answers[k]; }).length;

    var qgrid = g.detail.map(function (x) {
      var cls = x.blank ? 'blank' : (x.ok ? 'ok' : 'bad');
      return '<div class="qg ' + cls + '" title="第' + x.no + '题 你的答案:' + (x.mine || '未答') + ' 正确答案:' + x.answer + '">' + x.no + '</div>';
    }).join('');

    var topics = g.topics.slice(0, 8).map(function (t) {
      var bad = (t.wrong + t.blank) / (t.total || 1);
      var cls = bad >= 0.5 ? 'bad' : (bad >= 0.25 ? 'low' : '');
      var pct = Math.round((1 - bad) * 100);
      return '<div class="bar-row"><div class="lab" title="' + esc(t.topic) + '">' + esc(t.topic) + '</div>' +
        '<div class="bar-track"><div class="bar-fill ' + cls + '" style="width:' + pct + '%"></div></div>' +
        '<div class="val">' + (t.wrong + t.blank) + '错/' + t.total + '</div></div>';
    }).join('');

    var wrongs = g.detail.filter(function (x) { return !x.ok; });
    var wrongRows = wrongs.length ? wrongs.map(function (x) {
      var item = findItem(p, x.no);
      return '<tr>' +
        '<td class="num"><b>' + x.no + '</b></td>' +
        '<td class="num" style="color:' + (x.blank ? '#94a3b8' : '#dc2626') + '">' + (x.mine || '未答') + '</td>' +
        '<td class="num" style="color:#16a34a"><b>' + x.answer + '</b></td>' +
        '<td>' + esc(x.topic) + '</td>' +
        '<td>' + esc(item ? item.stem.slice(0, 46) : '') + (item && item.stem.length > 46 ? '…' : '') + '</td>' +
        '<td><details><summary style="cursor:pointer;color:#2e6da4;font-size:12px">解析</summary>' +
        '<div style="font-size:12px;color:#64748b;margin-top:6px;white-space:pre-wrap;max-width:420px">' +
        esc(item ? item.explain : '') + '</div></details></td>' +
        '</tr>';
    }).join('') : '<tr><td colspan="6" style="text-align:center;color:#16a34a;padding:20px">全部答对 🎉</td></tr>';

    $('tMain').innerHTML =
      '<div class="t-card">' +
      '<div style="display:flex;align-items:flex-start;gap:16px">' +
      '<div class="avatar" style="width:52px;height:52px;border-radius:12px;font-size:20px;background:linear-gradient(145deg,#dbe8f6,#c3d8ee);color:#1f4e79;display:flex;align-items:center;justify-content:center;font-weight:700">' +
      esc((s.name || '?').slice(0, 1)) + '</div>' +
      '<div style="flex:1">' +
      '<h2 style="margin:0 0 2px;font-size:19px">' + esc(s.name) +
      ' <span class="tag ' + (s.status === 'submitted' ? 'ok' : 'warn') + '">' + (STATUS_TXT[d.status] || d.status) + '</span></h2>' +
      '<div class="desc">学号 ' + esc(s.sid) + ' · IP ' + esc(s.ip || '—') +
      ' · 最近活动 ' + timeAgo(s.lastSeen) + '</div>' +
      '</div>' +
      '<div style="text-align:right">' +
      '<div style="font-size:34px;font-weight:700;font-family:Consolas,monospace;color:' +
      (s.status === 'submitted' ? '#1f4e79' : '#94a3b8') + '">' + (s.status === 'submitted' ? g.score : '—') +
      '<span style="font-size:14px;color:#64748b"> / ' + g.full + '</span></div>' +
      '<div class="desc">用时 ' + hms(s.elapsed) + ' · 已答 ' + answered + '/' + p.total + '</div>' +
      '</div></div>' +
      '<div style="display:flex;gap:8px;margin-top:14px">' +
      '<button class="btn sm" id="btnPull">立即刷新该生数据</button>' +
      '<button class="btn sm danger" id="btnDelStu">清除该生记录</button>' +
      '</div>' +
      '</div>' +

      '<div class="t-card"><h3 style="margin:0 0 12px;font-size:15px;color:#1f4e79">答题卡</h3>' +
      '<div class="qgrid">' + qgrid + '</div>' +
      '<div class="legend" style="margin-top:12px"><span><i style="background:#e8f6ec;border:1px solid #bfe3c9"></i>正确 ' + g.correct + '</span>' +
      '<span><i style="background:#fdeaea;border:1px solid #f3c4c4"></i>错误 ' + g.wrong + '</span>' +
      '<span><i style="background:#f8fafc;border:1px solid #e2e8f0"></i>未答 ' + g.blank + '</span></div></div>' +

      '<div class="t-card"><h3 style="margin:0 0 12px;font-size:15px;color:#1f4e79">薄弱考点（正确率越低越薄弱，条形为正确率）</h3>' +
      (topics || '<div class="empty" style="padding:20px">暂无数据</div>') + '</div>' +

      '<div class="t-card"><h3 style="margin:0 0 12px;font-size:15px;color:#1f4e79">错题清单（' + wrongs.length + '）</h3>' +
      '<div style="overflow:auto"><table class="tbl"><thead><tr>' +
      '<th style="width:56px">题号</th><th style="width:80px">作答</th><th style="width:70px">答案</th>' +
      '<th style="width:110px">考点</th><th>题干</th><th style="width:90px">解析</th>' +
      '</tr></thead><tbody>' + wrongRows + '</tbody></table></div></div>';

    $('btnPull').addEventListener('click', function () {
      toast('已请求该学生立即上传最新数据');
      loadDetail(T.selected, true);
    });
    $('btnDelStu').addEventListener('click', function () {
      if (!confirm('确定清除「' + s.name + '」的全部作答记录吗？该操作不可撤销。')) return;
      api('POST', '/api/admin/reset' + q(T.token), { id: s.id }).then(function () {
        T.selected = ''; T.detail = null;
        loadOverview(); renderEmptyMain(); toast('已清除');
      });
    });
  }

  function findItem(paper, no) {
    if (!paper) return null;
    for (var i = 0; i < paper.sections.length; i++) {
      var gs = paper.sections[i].groups;
      for (var j = 0; j < gs.length; j++) {
        for (var k = 0; k < gs[j].items.length; k++) {
          if (gs[j].items[k].no === no) return gs[j].items[k];
        }
      }
    }
    return null;
  }

  /* ---------------- 分析 ---------------- */
  function loadAnalysis() {
    api('GET', '/api/admin/analysis' + q(T.token)).then(function (r) {
      T.analysis = r;
      renderAnalysis();
    }).catch(function (e) { toast(e.message); });
  }

  function renderAnalysis() {
    var a = T.analysis;
    if (!a) { $('tMain').innerHTML = '<div class="t-card"><div class="empty">加载中…</div></div>'; return; }
    var o = T.overview;

    if (!a.submitted) {
      $('tMain').innerHTML = '<div class="t-card"><h2>错因分析</h2>' +
        '<div class="desc">' + esc(a.paperTitle) + '</div>' +
        '<div class="empty"><div class="big">📊</div>还没有学生交卷，暂无法统计。<br>' +
        '<span style="font-size:12px">学生交卷后，这里会自动生成每题正确率、考点薄弱排行与高频错选。</span></div></div>';
      return;
    }

    var shortSec = function (t) { return String(t).split('（')[0].split('(')[0]; };
    var secRows = a.sections.map(function (s) {
      var cls = s.rate < 50 ? 'bad' : (s.rate < 80 ? 'low' : '');
      return '<div class="bar-row"><div class="lab" title="' + esc(s.section) + '">' + esc(shortSec(s.section)) + '</div>' +
        '<div class="bar-track"><div class="bar-fill ' + cls + '" style="width:' + s.rate + '%"></div></div>' +
        '<div class="val">' + s.rate + '%</div></div>';
    }).join('');

    var topRows = a.topics.slice(0, 10).map(function (t) {
      var cls = t.rate < 50 ? 'bad' : (t.rate < 80 ? 'low' : '');
      return '<div class="bar-row"><div class="lab" title="' + esc(t.topic) + '">' + esc(t.topic) + '</div>' +
        '<div class="bar-track"><div class="bar-fill ' + cls + '" style="width:' + t.rate + '%"></div></div>' +
        '<div class="val">' + t.rate + '%</div></div>';
    }).join('');

    var qRows = a.questions.map(function (q) {
      var wrongPick = '';
      var best = 0;
      Object.keys(q.dist).forEach(function (k) {
        if (k === q.answer || k === '-') return;
        if (q.dist[k] > best) { best = q.dist[k]; wrongPick = k; }
      });
      var cls = q.rate < 50 ? 'bad' : (q.rate < 80 ? 'low' : '');
      return '<tr><td class="num"><b>' + q.no + '</b></td>' +
        '<td class="num" style="color:#16a34a">' + q.answer + '</td>' +
        '<td><div class="bar-track" style="width:120px"><div class="bar-fill ' + cls + '" style="width:' + q.rate + '%"></div></div></td>' +
        '<td class="num">' + q.rate + '%</td>' +
        '<td class="num">' + q.wrong + '</td>' +
        '<td class="num">' + q.blank + '</td>' +
        '<td class="num" style="color:' + (wrongPick ? '#dc2626' : '#94a3b8') + '">' +
        (wrongPick ? wrongPick + '（' + best + '人）' : '—') + '</td>' +
        '<td style="font-size:12px;color:#64748b">' + esc(q.topic) + '</td></tr>';
    }).join('');

    $('tMain').innerHTML =
      '<div class="t-card"><h2>错因分析</h2><div class="desc">' + esc(a.paperTitle) +
      '　已有 ' + a.submitted + ' 人交卷</div>' +
      '<div class="kpis">' +
      '<div class="kpi"><div class="k">交卷人数</div><div class="v">' + a.submitted + '</div></div>' +
      '<div class="kpi"><div class="k">平均分</div><div class="v">' + (o ? o.stats.avg : 0) + '</div></div>' +
      '<div class="kpi"><div class="k">最薄弱章节</div><div class="v" style="font-size:15px">' +
      (a.sections.length ? esc(shortSec(a.sections.slice().sort(function (x, y) { return x.rate - y.rate; })[0].section)) : '—') + '</div></div>' +
      '<div class="kpi"><div class="k">最难题目</div><div class="v" style="font-size:15px">第 ' +
      (a.questions.length ? a.questions.slice().sort(function (x, y) { return x.rate - y.rate; })[0].no : '—') + ' 题</div></div>' +
      '</div></div>' +

      '<div class="t-card"><h3 style="margin:0 0 12px;font-size:15px;color:#1f4e79">章节得分率</h3>' + secRows + '</div>' +
      '<div class="t-card"><h3 style="margin:0 0 12px;font-size:15px;color:#1f4e79">考点薄弱排行（越低越薄弱）</h3>' + topRows + '</div>' +

      '<div class="t-card"><h3 style="margin:0 0 12px;font-size:15px;color:#1f4e79">逐题统计</h3>' +
      '<div style="overflow:auto"><table class="tbl"><thead><tr>' +
      '<th style="width:52px">题号</th><th style="width:56px">答案</th><th style="width:140px">正确率</th>' +
      '<th style="width:56px">比例</th><th style="width:56px">错</th><th style="width:56px">未答</th>' +
      '<th style="width:110px">最高频错选</th><th>考点</th></tr></thead><tbody>' + qRows + '</tbody></table></div>' +
      '<div class="hint" style="margin-top:10px">「最高频错选」指除正确答案外被选得最多的选项，人数越多说明该选项的迷惑性越强，讲评时应重点辨析。</div>' +
      '</div>';
  }

  /* ---------------- 设置 ---------------- */
  function renderSettings() {
    var o = T.overview;
    if (!o) return;
    var e = o.exam;
    var paperOpts = (o.papers || []).map(function (p) {
      return '<option value="' + esc(p.id) + '"' + (p.id === e.paperId ? ' selected' : '') + '>' +
        esc(p.title) + '（' + p.total + ' 题）</option>';
    }).join('');
    if (!paperOpts) paperOpts = '<option value="">（题库为空，请先导入试卷）</option>';
    var isAcc = e.loginMode === 'account';
    function dt(v) {
      if (!v) return '';
      var d = new Date(v);
      if (isNaN(d.getTime())) return '';
      var p = function (n) { return n < 10 ? '0' + n : n; };
      return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + 'T' + p(d.getHours()) + ':' + p(d.getMinutes());
    }

    $('tMain').innerHTML =
      '<div class="t-card"><h2>考试设置</h2><div class="desc">修改后立即生效，学生刷新页面即可获取新配置</div>' +
      '<div style="display:grid;grid-template-columns:1fr 1fr;gap:0 20px;margin-top:16px">' +
      '<div class="field"><label>考试名称</label><input class="input" id="sTitle" value="' + esc(e.title) + '"></div>' +
      '<div class="field"><label>考试码（仅考试码登录时使用）</label><input class="input" id="sCode" value="' + esc(e.code) + '"></div>' +
      '<div class="field" style="grid-column:1/3"><label>学生登录方式</label>' +
      '<select class="select" id="sLoginMode">' +
      '<option value="code"' + (!isAcc ? ' selected' : '') + '>考试码登录 —— 学生输入考试码 + 姓名 + 学号</option>' +
      '<option value="account"' + (isAcc ? ' selected' : '') + '>账号密码登录 —— 学生输入教师发放的账号 + 密码</option>' +
      '</select><div class="hint" id="loginModeHint"></div></div>' +
      '<div class="field"><label>使用试卷</label><select class="select" id="sPaper">' + paperOpts + '</select></div>' +
      '<div class="field"><label>考试时长（分钟，0 表示不限时）</label><input class="input" id="sDur" type="number" min="0" value="' + (e.durationMin || 0) + '"></div>' +
      '<div class="field"><label>开始时间（留空表示随时可进）</label><input class="input" id="sStart" type="datetime-local" value="' + dt(e.startAt) + '"></div>' +
      '<div class="field"><label>结束时间（可选，到点强制收卷）</label><input class="input" id="sEnd" type="datetime-local" value="' + dt(e.endAt) + '"></div>' +
      '<div class="field" style="grid-column:1/3"><label>登录页提示语</label><input class="input" id="sNotice" value="' + esc(e.notice || '') + '"></div>' +
      '<div class="field"><label>允许学生交卷后查看答案解析</label>' +
      '<select class="select" id="sReview"><option value="1"' + (e.allowReview ? ' selected' : '') + '>允许</option>' +
      '<option value="0"' + (!e.allowReview ? ' selected' : '') + '>不允许</option></select></div>' +
      '<div class="field"><label>教师密码（留空则不修改）</label><input class="input" id="sPwd" type="password" placeholder="••••••"></div>' +
      '</div>' +
      '<div style="display:flex;gap:10px;margin-top:6px">' +
      '<button class="btn primary" id="btnSave">保存设置</button>' +
      '<button class="btn" id="btnReload">重新加载题库</button>' +
      '<button class="btn danger" id="btnResetAll">清空全部作答数据</button>' +
      '</div>' +
      '<div class="hint" style="margin-top:14px">题库目录：程序所在文件夹 / papers / *.md　—— 修改 md 后点「重新加载题库」即可生效，无需重启服务。</div>' +
      '</div>' +

      '<div class="t-card"><h3 style="margin:0 0 10px;font-size:15px;color:#1f4e79">学生访问地址</h3>' +
      '<div class="code" style="font-family:Consolas,monospace;background:#f7f9fc;border:1px solid #eef2f7;border-radius:8px;padding:10px 12px">' +
      esc(location.origin) + '/</div>' +
      '<div class="hint">请确保学生电脑与本机在同一局域网，并允许防火墙放行端口。教师端地址为本页面的 /teacher。</div></div>';

    function refreshLoginHint() {
      $('loginModeHint').textContent = $('sLoginMode').value === 'account'
        ? '学生端会显示「账号 + 密码」登录框；账号请在顶部「学生账号」页添加或批量导入，改动即时生效。'
        : '学生端会显示「考试码 + 姓名 + 学号」登录框；请把考试码提前告知学生。';
    }
    $('sLoginMode').addEventListener('change', refreshLoginHint);
    refreshLoginHint();

    $('btnSave').addEventListener('click', saveSettings);
    $('btnReload').addEventListener('click', function () {
      api('POST', '/api/admin/reload' + q(T.token), {}).then(function (r) {
        toast('题库已重新加载，共 ' + r.papers.length + ' 套');
        loadOverview();
      }).catch(function (e) { toast(e.message); });
    });
    $('btnResetAll').addEventListener('click', function () {
      if (!confirm('确定清空所有学生的作答数据吗？此操作不可撤销。建议先导出成绩。')) return;
      if (!confirm('再次确认：所有作答记录将被删除。')) return;
      api('POST', '/api/admin/reset' + q(T.token), { scope: 'all' }).then(function () {
        T.selected = ''; T.detail = null; T.analysis = null;
        toast('已清空全部作答数据');
        loadOverview(); renderEmptyMain();
      });
    });
  }

  function saveSettings() {
    var body = {
      exam: {
        title: $('sTitle').value,
        code: $('sCode').value,
        paperId: $('sPaper').value,
        loginMode: $('sLoginMode').value,
        durationMin: parseInt($('sDur').value, 10) || 0,
        startAt: $('sStart').value,
        endAt: $('sEnd').value,
        notice: $('sNotice').value,
        allowReview: $('sReview').value === '1'
      }
    };
    var prevMode = T.overview && T.overview.exam ? T.overview.exam.loginMode : '';
    if (body.exam.loginMode === 'account' && !(T.overview && T.overview.accountTotal)) {
      if (!confirm('「学生账号」里还没有任何账号，切到账号密码登录后学生将无法进入考试。\n\n仍要保存吗？（可先到「学生账号」页添加或导入）')) return;
    }
    var pwd = $('sPwd').value.trim();
    if (pwd) body.exam.teacherPassword = pwd;
    api('POST', '/api/admin/config' + q(T.token), body).then(function () {
      toast(prevMode !== body.exam.loginMode ? '登录方式已切换，请通知学生刷新页面' : '设置已保存', 3000);
      return loadOverview();
    }).catch(function (e) { toast(e.message); });
  }

  /* ---------------- 学生账号 ---------------- */
  function loadAccounts(render) {
    return api('GET', '/api/admin/accounts' + q(T.token)).then(function (r) {
      T.accounts = r;
      if (render !== false) renderAccounts();
      return r;
    }).catch(function (e) { toast(e.message); });
  }

  function postAccount(body, okMsg) {
    return api('POST', '/api/admin/accounts' + q(T.token), body).then(function () {
      if (okMsg) toast(okMsg);
      return loadAccounts();
    }).catch(function (e) { toast(e.message); });
  }

  function renderAccounts() {
    var a = T.accounts || { accounts: [], loginMode: 'code' };
    var list = a.accounts || [];
    var isAcc = a.loginMode === 'account';

    var modeCard =
      '<div class="t-card"><h2>学生账号</h2>' +
      '<div class="desc">账号密码登录时，学生凭下方账号与密码进入考试；考试码登录时此表暂不生效，账号会保留，随时可切回。</div>' +
      '<div style="margin-top:12px">' +
      (isAcc ? '<span class="tag ok">当前登录方式：账号 + 密码</span>'
             : '<span class="tag warn">当前登录方式：考试码</span>') +
      '　<span class="tag">账号总数 ' + list.length + '</span>' +
      '</div>' +
      (isAcc ? '' : '<div class="hint">要启用账号密码登录，请到「考试设置 → 学生登录方式」切换后保存。</div>') +
      '<div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:16px;align-items:flex-end">' +
      '<div class="field" style="margin:0;flex:1 1 140px"><label>账号</label><input class="input" id="aAcc" placeholder="如 s001" autocomplete="off"></div>' +
      '<div class="field" style="margin:0;flex:1 1 140px"><label>密码</label><input class="input" id="aPwd" placeholder="如 123456" autocomplete="off"></div>' +
      '<div class="field" style="margin:0;flex:1 1 120px"><label>姓名（选填）</label><input class="input" id="aName" placeholder="默认同账号" autocomplete="off"></div>' +
      '<div class="field" style="margin:0;flex:1 1 120px"><label>学号（选填）</label><input class="input" id="aSid" placeholder="默认同账号" autocomplete="off"></div>' +
      '<button class="btn primary" id="btnAddAcc">添加 / 覆盖</button>' +
      '</div></div>';

    var rows = list.length ? list.map(function (x, i) {
      return '<tr>' +
        '<td class="num"><b>' + esc(x.account) + '</b></td>' +
        '<td>' + esc(x.name || '—') + '</td>' +
        '<td class="num">' + esc(x.sid || '—') + '</td>' +
        '<td class="num">' + esc(x.password || '') + '</td>' +
        '<td style="white-space:nowrap">' +
        '<button class="btn sm" data-act="pwd" data-i="' + i + '">改密</button> ' +
        '<button class="btn sm danger" data-act="del" data-i="' + i + '">删除</button>' +
        '</td></tr>';
    }).join('') : '<tr><td colspan="5" style="text-align:center;color:#94a3b8;padding:20px">还没有学生账号，可用上面的表单添加，或在下方批量导入</td></tr>';

    var tableCard =
      '<div class="t-card"><h3 style="margin:0 0 12px;font-size:15px;color:#1f4e79">账号列表（' + list.length + '）</h3>' +
      '<div style="overflow:auto;max-height:460px"><table class="tbl"><thead><tr>' +
      '<th style="width:140px">账号</th><th style="width:120px">姓名</th><th style="width:140px">学号</th>' +
      '<th style="width:120px">密码</th><th style="width:150px">操作</th>' +
      '</tr></thead><tbody>' + rows + '</tbody></table></div></div>';

    var importCard =
      '<div class="t-card"><h3 style="margin:0 0 10px;font-size:15px;color:#1f4e79">批量导入</h3>' +
      '<div class="hint" style="margin-bottom:8px">每行一条，格式 <b>账号,密码[,姓名][,学号]</b>，支持逗号 / 制表符 / 竖线分隔；从 Excel 复制两列直接粘贴即可，已存在的账号会被覆盖。</div>' +
      '<textarea class="textarea" id="aImport" rows="8" style="font-family:Consolas,monospace;font-size:13px" placeholder="s001,123456,张三,2026001&#10;s002,123456,李四,2026002"></textarea>' +
      '<div style="display:flex;gap:10px;margin-top:12px;flex-wrap:wrap">' +
      '<button class="btn primary" id="btnImport">导入</button>' +
      '<button class="btn" id="btnCopyAcc">复制账号密码表</button>' +
      '<button class="btn danger" id="btnClearAcc">清空全部账号</button>' +
      '</div>' +
      '<div class="hint" style="margin-top:12px">切到账号密码登录后，学生端只剩「账号 + 密码」两个输入框；姓名与学号取自上表，用于教师端识别和成绩导出。</div></div>';

    $('tMain').innerHTML = modeCard + tableCard + importCard;

    $('btnAddAcc').addEventListener('click', function () {
      var acc = $('aAcc').value.trim();
      var pwd = $('aPwd').value.trim();
      if (!acc || !pwd) { toast('账号和密码都要填'); return; }
      postAccount({
        action: 'add',
        account: { account: acc, password: pwd, name: $('aName').value.trim(), sid: $('aSid').value.trim() }
      }, '已保存账号 ' + acc);
    });

    Array.prototype.forEach.call($('tMain').querySelectorAll('button[data-act]'), function (b) {
      b.addEventListener('click', function () {
        var x = list[parseInt(b.getAttribute('data-i'), 10)];
        if (!x) return;
        if (b.getAttribute('data-act') === 'del') {
          if (!confirm('删除账号「' + x.account + '」？该生已有作答记录不受影响。')) return;
          postAccount({ action: 'remove', account: x.account }, '已删除 ' + x.account);
        } else {
          var np = prompt('为「' + x.account + '」设置新密码：', x.password || '');
          if (np == null) return;
          np = np.trim();
          if (!np) { toast('密码不能为空'); return; }
          postAccount({ action: 'update', account: { account: x.account, password: np, name: x.name, sid: x.sid } }, '密码已更新');
        }
      });
    });

    $('btnImport').addEventListener('click', function () {
      var text = $('aImport').value;
      if (!text.trim()) { toast('请先粘贴账号数据'); return; }
      api('POST', '/api/admin/accounts' + q(T.token), { action: 'import', text: text }).then(function (r) {
        toast('导入完成：新增 ' + r.added + '，更新 ' + r.updated + (r.bad ? '，跳过 ' + r.bad + ' 行' : ''), 3200);
        return loadAccounts();
      }).catch(function (e) { toast(e.message); });
    });

    $('btnCopyAcc').addEventListener('click', function () {
      if (!list.length) { toast('还没有账号'); return; }
      var txt = list.map(function (x) { return [x.account, x.password, x.name, x.sid].join('\t'); }).join('\n');
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(txt)
          .then(function () { toast('已复制 ' + list.length + ' 条，可直接粘贴到 Excel'); })
          .catch(function () { toast('复制失败，请手动选中表格复制'); });
      } else {
        toast('当前浏览器不支持一键复制，请手动复制表格');
      }
    });

    $('btnClearAcc').addEventListener('click', function () {
      if (!list.length) { toast('没有账号可清空'); return; }
      if (!confirm('清空全部 ' + list.length + ' 个学生账号？此操作不可撤销。')) return;
      postAccount({ action: 'clear' }, '已清空全部账号');
    });
  }

  /* ---------------- tab / 轮询 ---------------- */
  function setTab(tab) {
    T.tab = tab;
    Array.prototype.forEach.call(document.querySelectorAll('.t-tab'), function (b) {
      b.classList.toggle('active', b.getAttribute('data-tab') === tab);
    });
    $('stuList').style.display = tab === 'students' ? '' : 'none';
    if (tab === 'students') {
      loadOverview();
      if (T.selected) loadDetail(T.selected, false); else renderEmptyMain();
    } else if (tab === 'analysis') {
      loadAnalysis();
    } else if (tab === 'accounts') {
      loadAccounts();
    } else if (tab === 'settings') {
      renderSettings();
    }
  }

  function startPolling() {
    stopPolling();
    T.pollTimer = setInterval(function () {
      if (T.busy) return;
      T.busy = true;
      var p;
      if (T.tab === 'students') {
        p = loadOverview().then(function () {
          if (T.selected && Date.now() - T.lastDetailAt > 2000) loadDetail(T.selected, false);
        });
      } else if (T.tab === 'analysis') {
        p = loadAnalysis();
      }
      Promise.resolve(p).catch(function () { }).then(function () { T.busy = false; });
    }, 2200);
  }
  function stopPolling() {
    if (T.pollTimer) { clearInterval(T.pollTimer); T.pollTimer = null; }
  }

  /* ---------------- 启动 ---------------- */
  document.addEventListener('DOMContentLoaded', function () {
    $('loginForm').addEventListener('submit', doLogin);
    $('btnLogout').addEventListener('click', logout);
    $('fSearch').addEventListener('input', function () {
      T.filter = this.value;
      renderStudents();
    });
    $('btnExport').addEventListener('click', function () {
      window.location.href = '/api/admin/export' + q(T.token);
    });
    Array.prototype.forEach.call(document.querySelectorAll('.t-tab'), function (b) {
      b.addEventListener('click', function () { setTab(b.getAttribute('data-tab')); });
    });

    var saved = '';
    try { saved = sessionStorage.getItem(TOKEN_KEY) || ''; } catch (e) { }
    if (saved) {
      T.token = saved;
      api('GET', '/api/admin/overview' + q(T.token)).then(function () {
        enterApp();
      }).catch(function () {
        logout();
      });
    } else {
      $('loginView').classList.remove('hidden');
    }
  });
})();
