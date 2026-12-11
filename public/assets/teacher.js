(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var TOKEN_KEY = 'cpp_exam_teacher_token';

  var T = {
    token: '', tab: 'students', overview: null, selected: '',
    detail: null, analysis: null, filter: '', pollTimer: null,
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
    $('tMain').innerHTML =
      '<div class="t-card"><h2>' + esc(o ? o.exam.title : '') + '</h2>' +
      '<div class="desc">' + esc(o && o.paperTitle ? o.paperTitle : '') +
      '　共 ' + (o ? o.totalQuestions : 0) + ' 题 / ' + (o ? o.fullScore : 0) + ' 分</div>' +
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
      '<div class="field"><label>考试码（学生凭此进入）</label><input class="input" id="sCode" value="' + esc(e.code) + '"></div>' +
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
        durationMin: parseInt($('sDur').value, 10) || 0,
        startAt: $('sStart').value,
        endAt: $('sEnd').value,
        notice: $('sNotice').value,
        allowReview: $('sReview').value === '1'
      }
    };
    var pwd = $('sPwd').value.trim();
    if (pwd) body.exam.teacherPassword = pwd;
    api('POST', '/api/admin/config' + q(T.token), body).then(function () {
      toast('设置已保存');
      return loadOverview();
    }).catch(function (e) { toast(e.message); });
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
