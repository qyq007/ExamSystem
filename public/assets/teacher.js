/* ============================================================
 * 教师端
 * 学生监控 / 错因分析 / 题库编辑 / 学生账号 / 考试设置 / 备份迁移
 * ============================================================ */
(function () {
  'use strict';

  var EX = window.EX;
  var $ = EX.$, $$ = EX.$$, esc = EX.esc, toast = EX.toast, api = EX.api;
  var TOKEN_KEY = 'exam_teacher_token_v3';

  var T = {
    token: '', tab: 'students', overview: null, selected: '', detail: null,
    analysis: null, accounts: null, filter: '', pollTimer: null,
    papers: [], editingId: '', config: null, busy: false, lastDetailAt: 0
  };

  var STATUS_TXT = { online: '作答中', offline: '离线', submitted: '已交卷' };
  var TYPE_NAME = { single: '单选', multiple: '多选', fill: '填空', file: '文件' };

  /* ============================ 登录 ============================ */

  function doLogin(ev) {
    ev.preventDefault();
    var pwd = $('fPwd').value;
    var btn = $('btnLogin');
    btn.disabled = true;
    $('loginErr').classList.add('hidden');
    api('POST', '/api/admin/login', { password: pwd }).then(function (r) {
      T.token = r.token;
      try { sessionStorage.setItem(TOKEN_KEY, r.token); } catch (e) { }
      enterApp();
    }).catch(function (e) {
      $('loginErr').textContent = e.message;
      $('loginErr').classList.remove('hidden');
    }).then(function () { btn.disabled = false; });
  }

  function authUrl(path) {
    return path + (path.indexOf('?') >= 0 ? '&' : '?') + 'token=' + encodeURIComponent(T.token);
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

  function apiAdmin(method, path, body) {
    return api(method, authUrl(path), body);
  }

  /* ============================ 概览 ============================ */

  function loadOverview(render) {
    return apiAdmin('GET', '/api/admin/overview').then(function (r) {
      T.overview = r;
      T.papers = r.papers || [];
      $('examTitle').textContent = r.exam.title;
      document.title = r.exam.title + ' · 教师端';
      if (render !== false) renderStudents();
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
    var list = (o.students || []).filter(function (s) {
      if (!kw) return true;
      return (s.name || '').toLowerCase().indexOf(kw) >= 0 || (s.sid || '').toLowerCase().indexOf(kw) >= 0;
    });

    if (!list.length) {
      $('stuItems').innerHTML = '<div class="empty" style="padding:32px 8px">' +
        '<div class="big">👥</div>暂无学生进入<br><span class="small">请让学生访问 ' + esc(location.origin) + '/</span></div>';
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
      $$('.stu', $('stuItems')).forEach(function (el) {
        el.addEventListener('click', function () { selectStudent(el.getAttribute('data-id'), true); });
      });
    }

    if (T.tab === 'students') {
      if (!T.selected) renderDashboard();
      else if (!T.detail || T.detail.session.id !== T.selected) selectStudent(T.selected, true);
    }
  }

  function renderDashboard() {
    var o = T.overview;
    var st = o ? o.stats : { total: 0, online: 0, submitted: 0, avg: 0 };
    var line = o && o.totalQuestions
      ? esc(o.paperTitle) + '　共 ' + o.totalQuestions + ' 题 / ' + o.fullScore + ' 分'
      : '还没有试卷 —— 请到「题库」新建或导入';
    var byType = o ? o.byType || {} : {};
    $('tMain').innerHTML =
      '<div class="t-card"><h2>' + esc(o ? o.exam.title : '') + '</h2>' +
      '<div class="desc">' + line + '</div>' +
      '<div class="kpis">' +
      '<div class="kpi"><div class="k">参考学生</div><div class="v">' + st.total + '<small> 人</small></div></div>' +
      '<div class="kpi"><div class="k">当前在线</div><div class="v">' + st.online + '<small> 人</small></div></div>' +
      '<div class="kpi"><div class="k">已交卷</div><div class="v">' + st.submitted + '<small> 人</small></div></div>' +
      '<div class="kpi"><div class="k">平均分</div><div class="v">' + st.avg + '<small> 分</small></div></div>' +
      '</div>' +
      '<div class="row" style="margin-top:14px;gap:8px">' +
      '<span class="tag">单选 ' + (byType.single || 0) + '</span>' +
      '<span class="tag ok">多选 ' + (byType.multiple || 0) + '</span>' +
      '<span class="tag warn">填空 ' + (byType.fill || 0) + '</span>' +
      '<span class="tag gray">文件 ' + (byType.file || 0) + '</span>' +
      '<span class="tag">题面：' + (o && o.exam.layoutMode === 'scroll' ? '滚动模式' : '翻页模式') + '</span>' +
      '</div></div>' +
      '<div class="t-card"><div class="empty"><div class="big">👈</div>点击左侧学生查看答题卡与错因<br>' +
      '<span class="small">学生访问：' + esc(location.origin) + '/</span></div></div>';
  }

  /* ============================ 学生详情 ============================ */

  function selectStudent(id, pull) {
    T.selected = id;
    if (T.tab !== 'students') setTab('students');
    $$('.stu', $('stuItems')).forEach(function (el) {
      el.classList.toggle('active', el.getAttribute('data-id') === id);
    });
    loadDetail(id, pull);
  }

  function loadDetail(id, pull) {
    apiAdmin('GET', '/api/admin/student?id=' + encodeURIComponent(id) + '&pull=' + (pull ? 1 : 0))
      .then(function (r) {
        if (T.selected !== id) return;
        T.detail = r;
        T.lastDetailAt = Date.now();
        renderDetail();
      }).catch(function (e) { toast(e.message, 3000, true); });
  }

  function findQ(paper, qid) {
    var found = null;
    (paper.sections || []).forEach(function (s) {
      (s.questions || []).forEach(function (q) { if (q.id === qid) found = { q: q, sec: s }; });
    });
    return found;
  }

  function renderDetail() {
    var d = T.detail;
    if (!d) return;
    var s = d.session, g = d.grade;
    var answered = Object.keys(d.answers || {}).filter(function (k) {
      var v = d.answers[k];
      return Array.isArray(v) ? v.length : (v != null && String(v).trim() !== '');
    }).length;

    var qgrid = g.detail.map(function (x) {
      var cls = x.blank ? 'blank' : (x.pending ? 'blank' : (x.ok ? 'ok' : 'bad'));
      return '<div class="qg ' + cls + '" title="第' + x.no + '题">' + x.no + '</div>';
    }).join('');

    var topics = g.detail.reduce(function (acc, x) {
      var t = x.topic || '未分类';
      if (!acc[t]) acc[t] = { topic: t, total: 0, right: 0 };
      acc[t].total++;
      if (x.ok) acc[t].right++;
      return acc;
    }, {});
    var topicRows = Object.keys(topics).map(function (k) { return topics[k]; })
      .sort(function (a, b) { return (a.right / a.total) - (b.right / b.total); })
      .slice(0, 8).map(function (t) {
        var pct = Math.round(t.right / t.total * 100);
        var cls = pct < 50 ? 'bad' : (pct < 80 ? 'low' : '');
        return '<div class="bar-row"><div class="lab" title="' + esc(t.topic) + '">' + esc(t.topic) + '</div>' +
          '<div class="bar-track"><div class="bar-fill ' + cls + '" style="width:' + pct + '%"></div></div>' +
          '<div class="val">' + pct + '%</div></div>';
      }).join('') || '<div class="empty" style="padding:14px">暂无数据</div>';

    // 待评阅（文件题）
    var fileRows = g.detail.filter(function (x) { return x.type === 'file'; }).map(function (x) {
      var found = findQ(d.paper, x.qid);
      var files = d.answers[x.qid] || [];
      var links = (Array.isArray(files) ? files : []).map(function (f) {
        if (!f || !f.file) return '';
        return '<a href="' + EX.fileUrl(f.file) + '" target="_blank" rel="noopener" class="tag">' + esc(f.name) + '</a>';
      }).join(' ');
      var manualVal = (d.manual && typeof d.manual[x.qid] === 'number') ? d.manual[x.qid] : '';
      return '<tr><td class="num"><b>' + x.no + '</b></td>' +
        '<td>' + (found ? esc((found.q.stem || '').slice(0, 60)) : '') + '</td>' +
        '<td>' + (links || '<span class="muted">未上传</span>') + '</td>' +
        '<td class="num">' + x.full + '</td>' +
        '<td><div class="row" style="gap:6px;flex-wrap:nowrap">' +
        '<input class="input" type="number" min="0" max="' + x.full + '" step="0.5" value="' + manualVal + '" ' +
        'data-manual="' + x.qid + '" style="width:80px;padding:3px 8px">' +
        '<button class="btn xs primary" data-grade="' + x.qid + '">打分</button></div></td></tr>';
    }).join('');

    var wrongs = g.detail.filter(function (x) { return !x.ok && x.type !== 'file'; });
    var wrongRows = wrongs.length ? wrongs.map(function (x) {
      var found = findQ(d.paper, x.qid);
      return '<tr><td class="num"><b>' + x.no + '</b></td>' +
        '<td class="num" style="color:' + (x.blank ? '#94a3b8' : '#dc2626') + '">' + esc(x.mine || '未答') + '</td>' +
        '<td class="num" style="color:#16a34a"><b>' + esc(x.answer) + '</b></td>' +
        '<td>' + esc(x.topic) + '</td>' +
        '<td>' + esc(found ? (found.q.stem || '').slice(0, 46) : '') + '</td>' +
        '<td><details><summary class="small" style="cursor:pointer;color:#2e6da4">解析</summary>' +
        '<div class="small muted" style="margin-top:6px;white-space:pre-wrap;max-width:420px">' +
        esc(found ? found.q.explain : '') + '</div></details></td></tr>';
    }).join('') : '<tr><td colspan="6" style="text-align:center;color:#16a34a;padding:18px">全部答对 🎉</td></tr>';

    $('tMain').innerHTML =
      '<div class="t-card">' +
      '<div class="row" style="align-items:flex-start;gap:16px;flex-wrap:nowrap">' +
      '<div class="avatar" style="width:52px;height:52px;border-radius:12px;font-size:20px;background:linear-gradient(145deg,#dbe8f6,#c3d8ee);color:#1f4e79;display:flex;align-items:center;justify-content:center;font-weight:700">' +
      esc((s.name || '?').slice(0, 1)) + '</div>' +
      '<div style="flex:1;min-width:0">' +
      '<h2 style="margin:0 0 2px;font-size:19px">' + esc(s.name) +
      ' <span class="tag ' + (s.status === 'submitted' ? 'ok' : 'warn') + '">' + (STATUS_TXT[s.status] || s.status) + '</span></h2>' +
      '<div class="desc">学号 ' + esc(s.sid) + (s.account ? ' · 账号 ' + esc(s.account) : '') +
      ' · IP ' + esc(s.ip || '—') + ' · 最近活动 ' + EX.timeAgo(s.lastSeen) + '</div>' +
      '</div>' +
      '<div style="text-align:right;white-space:nowrap">' +
      '<div style="font-size:32px;font-weight:700;font-family:Consolas,monospace;color:' +
      (s.status === 'submitted' ? '#1f4e79' : '#94a3b8') + '">' + (s.status === 'submitted' ? g.score : '—') +
      '<span style="font-size:14px;color:#64748b"> / ' + g.full + '</span></div>' +
      '<div class="desc">用时 ' + EX.fmtHMS(s.elapsed) + ' · 已答 ' + answered + '</div>' +
      '</div></div>' +
      '<div class="row" style="margin-top:12px">' +
      '<button class="btn sm" id="btnPull">立即刷新该生数据</button>' +
      '<button class="btn sm danger" id="btnDelStu">清除该生记录</button>' +
      (s.status === 'submitted' ? '' : '<span class="hint">学生端每 3 秒自动上传一次，这里最多滞后 3 秒</span>') +
      '</div></div>' +

      '<div class="t-card"><h3>答题卡</h3><div class="qgrid">' + qgrid + '</div>' +
      '<div class="legend" style="margin-top:12px">' +
      '<span><i style="background:#e8f6ec;border:1px solid #bfe3c9"></i>正确 ' + g.correct + '</span>' +
      '<span><i style="background:#fdeaea;border:1px solid #f3c4c4"></i>错误 ' + g.wrong + '</span>' +
      '<span><i style="background:#f8fafc;border:1px solid #e2e8f0"></i>未答 ' + g.blank + '</span>' +
      (g.pending ? '<span><i style="background:#fdf3e3;border:1px solid #f0dcb4"></i>待评阅 ' + g.pending + '</span>' : '') +
      '</div></div>' +

      (g.detail.some(function (x) { return x.type === 'file'; })
        ? '<div class="t-card"><h3>文件题评阅（可下载学生上传的文件并打分）</h3>' +
        '<div style="overflow:auto"><table class="tbl"><thead><tr>' +
        '<th style="width:48px">题号</th><th>题干</th><th style="width:220px">上传文件</th>' +
        '<th style="width:52px">满分</th><th style="width:170px">得分</th></tr></thead><tbody>' +
        (fileRows || '<tr><td colspan="5" class="muted" style="text-align:center;padding:16px">没有文件题</td></tr>') +
        '</tbody></table></div></div>'
        : '') +

      '<div class="t-card"><h3>薄弱考点（条形为正确率）</h3>' + topicRows + '</div>' +

      '<div class="t-card"><h3>错题清单（' + wrongs.length + '）</h3>' +
      '<div style="overflow:auto"><table class="tbl"><thead><tr>' +
      '<th style="width:48px">题号</th><th style="width:80px">作答</th><th style="width:70px">答案</th>' +
      '<th style="width:110px">考点</th><th>题干</th><th style="width:80px">解析</th>' +
      '</tr></thead><tbody>' + wrongRows + '</tbody></table></div></div>';

    var pull = $('btnPull');
    if (pull) pull.addEventListener('click', function () {
      toast('已请求该学生立即上传最新数据');
      loadDetail(T.selected, true);
    });
    var del = $('btnDelStu');
    if (del) del.addEventListener('click', function () {
      if (!confirm('确定清除「' + s.name + '」的全部作答记录吗？该操作不可撤销。')) return;
      apiAdmin('POST', '/api/admin/reset', { id: s.id }).then(function () {
        T.selected = ''; T.detail = null;
        loadOverview(); renderDashboard(); toast('已清除');
      });
    });
    $$('[data-grade]', $('tMain')).forEach(function (btn) {
      btn.addEventListener('click', function () {
        var qid = btn.getAttribute('data-grade');
        var inp = $('tMain').querySelector('[data-manual="' + qid + '"]');
        var val = Number(inp.value);
        if (!isFinite(val) || val < 0) { toast('请输入 0 或正数', 2400, true); return; }
        apiAdmin('POST', '/api/admin/grade', { id: s.id, qid: qid, score: val }).then(function (r) {
          toast('已打分，当前总分 ' + r.score);
          loadDetail(s.id, false);
        }).catch(function (e) { toast(e.message, 3000, true); });
      });
    });
  }

  /* ============================ 分析 ============================ */

  function loadAnalysis() {
    apiAdmin('GET', '/api/admin/analysis').then(function (r) {
      T.analysis = r;
      renderAnalysis();
    }).catch(function (e) { toast(e.message, 3000, true); });
  }

  function renderAnalysis() {
    var a = T.analysis;
    if (!a) { $('tMain').innerHTML = '<div class="t-card"><div class="empty">加载中…</div></div>'; return; }
    if (!a.submitted) {
      $('tMain').innerHTML = '<div class="t-card"><h2>错因分析</h2><div class="desc">' + esc(a.paperTitle) + '</div>' +
        '<div class="empty"><div class="big">📊</div>还没有学生交卷，暂无法统计。<br>' +
        '<span class="small">学生交卷后，这里会自动生成每题正确率、考点薄弱排行与高频错选。</span></div></div>';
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
    }).join('') || '<div class="empty" style="padding:14px">暂无数据</div>';

    var qRows = a.questions.map(function (q) {
      var best = 0, wrongPick = '';
      Object.keys(q.dist || {}).forEach(function (k) {
        if (k === q.answer) return;
        if (q.dist[k] > best) { best = q.dist[k]; wrongPick = k; }
      });
      var cls = q.rate < 50 ? 'bad' : (q.rate < 80 ? 'low' : '');
      return '<tr><td class="num"><b>' + q.no + '</b></td>' +
        '<td class="num" style="color:#16a34a">' + esc(q.answer) + '</td>' +
        '<td><div class="bar-track" style="width:110px"><div class="bar-fill ' + cls + '" style="width:' + q.rate + '%"></div></div></td>' +
        '<td class="num">' + q.rate + '%</td>' +
        '<td class="num">' + q.wrong + '</td>' +
        '<td class="num">' + q.blank + '</td>' +
        '<td class="num" style="color:' + (wrongPick ? '#dc2626' : '#94a3b8') + '">' +
        (wrongPick ? esc(wrongPick) + '（' + best + '人）' : '—') + '</td>' +
        '<td class="small muted">' + esc(q.topic) + '</td></tr>';
    }).join('');

    $('tMain').innerHTML =
      '<div class="t-card"><h2>错因分析</h2><div class="desc">' + esc(a.paperTitle) + '　已有 ' + a.submitted + ' 人交卷</div>' +
      '<div class="kpis">' +
      '<div class="kpi"><div class="k">交卷人数</div><div class="v">' + a.submitted + '</div></div>' +
      '<div class="kpi"><div class="k">平均分</div><div class="v">' + a.avg + '</div></div>' +
      '<div class="kpi"><div class="k">最薄弱章节</div><div class="v" style="font-size:15px">' +
      (a.sections.length ? esc(shortSec(a.sections.slice().sort(function (x, y) { return x.rate - y.rate; })[0].section)) : '—') + '</div></div>' +
      '<div class="kpi"><div class="k">最难题目</div><div class="v" style="font-size:15px">第 ' +
      (a.questions.length ? a.questions.slice().sort(function (x, y) { return x.rate - y.rate; })[0].no : '—') + ' 题</div></div>' +
      '</div></div>' +
      '<div class="t-card"><h3>章节得分率</h3>' + (secRows || '<div class="empty" style="padding:14px">暂无数据</div>') + '</div>' +
      '<div class="t-card"><h3>考点薄弱排行（越低越薄弱）</h3>' + topRows + '</div>' +
      '<div class="t-card"><h3>逐题统计</h3>' +
      '<div style="overflow:auto"><table class="tbl"><thead><tr>' +
      '<th style="width:48px">题号</th><th style="width:70px">答案</th><th style="width:130px">正确率</th>' +
      '<th style="width:52px">比例</th><th style="width:48px">错</th><th style="width:54px">未答</th>' +
      '<th style="width:110px">最高频错选</th><th>考点</th></tr></thead><tbody>' + qRows + '</tbody></table></div>' +
      '<div class="hint" style="margin-top:10px">「最高频错选」是除正确答案外被选得最多的选项，人数越多说明干扰性越强，讲评时应重点辨析。</div>' +
      '</div>';
  }

  /* ============================ 题库 ============================ */

  function renderBank() {
    $('tMain').innerHTML =
      '<div class="row" style="align-items:flex-start;gap:14px;flex-wrap:nowrap">' +
      '<div style="width:270px;flex:0 0 270px">' +
      '<div class="t-card" style="padding:12px">' +
      '<h3 style="margin-bottom:8px">试卷库</h3>' +
      '<div class="row" style="gap:6px;margin-bottom:10px">' +
      '<button class="btn sm primary" id="btnNewPaper">新建</button>' +
      '<button class="btn sm" id="btnImportPaper">导入</button>' +
      '<button class="btn sm" id="btnRefreshPapers">刷新</button>' +
      '</div>' +
      '<div id="paperList"></div>' +
      '<div class="hint" style="margin-top:10px">每份试卷就是 <span class="mono">data/papers/</span> 里的一个 JSON 文件，可以用 VS Code 直接看、直接改。</div>' +
      '</div></div>' +
      '<div style="flex:1;min-width:0" id="editorHost"></div></div>';

    renderPaperList();

    // 切回题库页时恢复上次编辑的试卷
    if (T.editingId) {
      apiAdmin('GET', '/api/admin/paper?id=' + encodeURIComponent(T.editingId)).then(function (r) {
        var host = $('editorHost');
        if (!host) return;
        PaperEditor.mount(host, r.paper, editorOpts(r.paper));
        PaperEditor.markClean();
      }).catch(function () { T.editingId = ''; });
    }

    $('btnNewPaper').addEventListener('click', function () {
      apiAdmin('GET', '/api/admin/paper/new').then(function (r) {
        openEditor(r.paper, false);
      }).catch(function (e) { toast(e.message, 3000, true); });
    });
    $('btnImportPaper').addEventListener('click', importPaperDialog);
    $('btnRefreshPapers').addEventListener('click', function () {
      apiAdmin('GET', '/api/admin/papers').then(function (r) {
        T.papers = r.papers;
        renderPaperList();
        toast('已刷新题库');
      });
    });
  }

  function renderPaperList() {
    var host = $('paperList');
    if (!host) return;
    if (!T.papers.length) {
      host.innerHTML = '<div class="empty" style="padding:18px 0">还没有试卷</div>';
      return;
    }
    host.innerHTML = T.papers.map(function (p) {
      return '<div class="paper-item' + (p.id === T.editingId ? ' active' : '') + '" data-pid="' + esc(p.id) + '">' +
        '<div style="flex:1;min-width:0">' +
        '<div class="pi-title">' + esc(p.title) + '</div>' +
        '<div class="pi-sub">' + p.totalQuestions + ' 题 · ' + p.fullScore + ' 分' +
        (T.overview && T.overview.paperId === p.id ? ' · <span style="color:#16a34a">当前</span>' : '') + '</div>' +
        '</div></div>';
    }).join('');
    $$('.paper-item', host).forEach(function (el) {
      el.addEventListener('click', function () { openPaper(el.getAttribute('data-pid')); });
    });
  }

  function openPaper(id) {
    if (PaperEditor.isDirty() && !confirm('当前试卷有未保存的修改，确定切换吗？')) return;
    apiAdmin('GET', '/api/admin/paper?id=' + encodeURIComponent(id)).then(function (r) {
      openEditor(r.paper, true);
    }).catch(function (e) { toast(e.message, 3000, true); });
  }

  function editorOpts(paper) {
    return {
      token: T.token,
      onSave: function (p) { savePaper(p); },
      onExport: doExportPaper,
      onSetActive: setActivePaper,
      onDelete: deletePaper,
      onImport: importPaperDialog
    };
  }

  function openEditor(paper, exists) {
    T.editingId = paper.id;
    var host = $('editorHost');
    T.papers = T.papers || [];
    var cur = T.papers.filter(function (p) { return p.id === paper.id; })[0];
    if (!cur) {
      T.papers.unshift({ id: paper.id, title: paper.title, totalQuestions: 0, fullScore: 0 });
    }
    renderPaperList();
    PaperEditor.mount(host, paper, editorOpts(paper));
    if (exists === false) {
      // 新卷第一次保存时用 POST，成功后按已存在处理
      PaperEditor.markClean();
    }
  }

  function savePaper(paper) {
    paper.updatedAt = Date.now();
    apiAdmin('POST', '/api/admin/paper', { paper: paper }).then(function (r) {
      PaperEditor.markClean();
      T.editingId = r.paper.id;
      toast('试卷已保存' + (r.warnings && r.warnings.length ? '（有 ' + r.warnings.length + ' 条提醒）' : ''));
      if (r.warnings && r.warnings.length) showWarnings(r.warnings);
      return apiAdmin('GET', '/api/admin/papers').then(function (list) {
        T.papers = list.papers;
        renderPaperList();
        loadOverview(false);
      });
    }).catch(function (e) {
      if (e.data && e.data.errors && e.data.errors.length) {
        openModal('<h3>试卷还不能保存</h3>' +
          '<div class="hint" style="margin-bottom:10px">请先修正下面的问题，再点保存：</div>' +
          '<ol class="small" style="margin:0;padding-left:20px;line-height:2;color:#b91c1c">' +
          e.data.errors.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') +
          '</ol><div class="acts"><button class="btn primary" data-close>去修改</button></div>');
      } else {
        toast(e.message, 4000, true);
      }
    });
  }

  function showWarnings(list) {
    openModal('<h3>提醒（不影响保存）</h3><div class="small muted" style="line-height:1.9">' +
      list.map(function (x) { return '· ' + esc(x); }).join('<br>') +
      '</div><div class="acts"><button class="btn" data-close>知道了</button></div>');
  }

  function setActivePaper(id) {
    apiAdmin('POST', '/api/admin/config', { exam: { paperId: id } }).then(function () {
      toast('已设为当前试卷');
      loadOverview(false).then(function () { renderPaperList(); });
    }).catch(function (e) { toast(e.message, 3000, true); });
  }

  function deletePaper(id) {
    if (!confirm('删除这份试卷？试卷文件会从 data/papers 里移除，已产生的作答记录保留。')) return;
    apiAdmin('POST', '/api/admin/paper/delete', { id: id }).then(function (r) {
      T.papers = r.papers;
      T.editingId = '';
      renderPaperList();
      $('editorHost').innerHTML = '<div class="t-card"><div class="empty"><div class="big">📄</div>试卷已删除，选择左侧试卷或新建一份</div></div>';
      toast('已删除');
      loadOverview(false);
    }).catch(function (e) { toast(e.message, 3000, true); });
  }

  function doExportPaper(id, kind) {
    var url;
    if (kind === 'json') url = '/api/admin/paper/export?id=' + encodeURIComponent(id) + '&format=json&embed=1';
    else if (kind === 'md') url = '/api/admin/paper/export?id=' + encodeURIComponent(id) + '&format=md&withAnswers=1';
    else url = '/api/admin/paper/export?id=' + encodeURIComponent(id) + '&format=md&withAnswers=0';
    window.location.href = authUrl(url);
  }

  /* ---------------------------- 导入 ---------------------------- */

  function importPaperDialog() {
    openModal(
      '<h3>导入题目</h3>' +
      '<div class="hint" style="margin-bottom:10px">支持两种格式：' +
      '① 本系统导出的 <b>.paper.json</b>（含图片等附件）；' +
      '② Markdown 文本（见下方示例）。</div>' +
      '<div class="field"><label>方式一：选择文件</label>' +
      '<input type="file" id="impFile" accept=".json,.md,.txt" class="input" style="padding:6px"></div>' +
      '<div class="field"><label>方式二：直接粘贴</label>' +
      '<textarea class="textarea" id="impText" rows="9" style="font-family:Consolas,monospace;font-size:12.5px" placeholder="# 试卷标题&#10;&#10;## 一、单项选择题&#10;&#10;### 1. 题干（　）&#10;A. 选项一&#10;B. 选项二&#10;答案: B&#10;考点: 知识点&#10;解析: 说明"></textarea></div>' +
      '<div class="acts"><button class="btn" data-close>取消</button>' +
      '<button class="btn primary" id="impGo">导入</button></div>'
    );
    $('impFile').addEventListener('change', function () {
      var f = this.files && this.files[0];
      if (!f) return;
      var rd = new FileReader();
      rd.onload = function () { $('impText').value = String(rd.result || ''); toast('已读取文件，点击「导入」'); };
      rd.readAsText(f, 'utf-8');
    });
    $('impGo').addEventListener('click', function () {
      var text = $('impText').value;
      if (!text.trim()) { toast('请选择文件或粘贴内容', 2600, true); return; }
      var payload = null;
      try {
        var obj = JSON.parse(text);
        if (obj && obj.format === 'examsystem-backup') { toast('这是整机备份文件，请到「备份迁移」页恢复', 3600, true); return; }
        payload = { paper: obj.paper || obj, assets: obj.assets || {} };
      } catch (e) {
        payload = { format: 'md', text: text };
      }
      apiAdmin('POST', '/api/admin/paper/import', payload).then(function (r) {
        closeModal();
        toast('导入成功：' + r.paper.title);
        return apiAdmin('GET', '/api/admin/papers').then(function (list) {
          T.papers = list.papers;
          renderPaperList();
          openEditor(r.paper, true);
        });
      }).catch(function (e) { toast(e.message, 4000, true); });
    });
  }

  /* ============================ 账号 ============================ */

  function loadAccounts() {
    apiAdmin('GET', '/api/admin/accounts').then(function (r) {
      T.accounts = r;
      renderAccounts();
    }).catch(function (e) { toast(e.message, 3000, true); });
  }

  function postAccount(body, okMsg) {
    return apiAdmin('POST', '/api/admin/accounts', body).then(function (r) {
      if (okMsg) toast(okMsg);
      loadAccounts();
      return r;
    }).catch(function (e) { toast(e.message, 3000, true); });
  }

  function renderAccounts() {
    var a = T.accounts || { accounts: [], loginMode: 'code' };
    var list = a.accounts || [];
    var isAcc = a.loginMode === 'account';

    var head = '<div class="t-card"><h2>学生账号</h2>' +
      '<div class="desc">账号密码登录时，学生凭下方账号与密码进入；考试码 / 免登录模式下此表不生效，账号会保留，随时可切回。</div>' +
      '<div class="row" style="margin-top:12px">' +
      (isAcc ? '<span class="tag ok">当前登录方式：账号 + 密码</span>' : '<span class="tag warn">当前登录方式：' + ({ code: '考试码', open: '免登录' }[a.loginMode] || a.loginMode) + '</span>') +
      '<span class="tag">账号总数 ' + list.length + '</span>' +
      '</div>' +
      '<div class="row" style="margin-top:14px;align-items:flex-end">' +
      '<div class="field" style="margin:0;flex:1 1 130px"><label>账号</label><input class="input" id="aAcc" placeholder="如 s001"></div>' +
      '<div class="field" style="margin:0;flex:1 1 130px"><label>密码</label><input class="input" id="aPwd" placeholder="如 123456"></div>' +
      '<div class="field" style="margin:0;flex:1 1 110px"><label>姓名</label><input class="input" id="aName" placeholder="默认同账号"></div>' +
      '<div class="field" style="margin:0;flex:1 1 110px"><label>学号</label><input class="input" id="aSid" placeholder="默认同账号"></div>' +
      '<button class="btn primary" id="btnAddAcc">添加 / 覆盖</button>' +
      '</div></div>';

    var rows = list.length ? list.map(function (x, i) {
      return '<tr><td class="num"><b>' + esc(x.account) + '</b></td>' +
        '<td>' + esc(x.name || '—') + '</td>' +
        '<td class="num">' + esc(x.sid || '—') + '</td>' +
        '<td class="num">' + esc(x.password || '') + '</td>' +
        '<td style="white-space:nowrap">' +
        '<button class="btn xs" data-act="pwd" data-i="' + i + '">改密</button> ' +
        '<button class="btn xs danger" data-act="del" data-i="' + i + '">删除</button></td></tr>';
    }).join('') : '<tr><td colspan="5" style="text-align:center;color:#94a3b8;padding:18px">还没有学生账号</td></tr>';

    var table = '<div class="t-card"><h3>账号列表（' + list.length + '）</h3>' +
      '<div style="overflow:auto;max-height:420px"><table class="tbl"><thead><tr>' +
      '<th style="width:150px">账号</th><th style="width:110px">姓名</th><th style="width:140px">学号</th>' +
      '<th style="width:120px">密码</th><th style="width:150px">操作</th></tr></thead><tbody>' + rows + '</tbody></table></div></div>';

    var imp = '<div class="t-card"><h3>批量导入</h3>' +
      '<div class="hint" style="margin-bottom:8px">每行一条，格式 <b>账号,密码[,姓名][,学号]</b>；逗号 / 制表符 / 竖线均可；从 Excel 复制两列直接粘贴即可，重复账号会被覆盖。</div>' +
      '<textarea class="textarea" id="aImport" rows="7" style="font-family:Consolas,monospace;font-size:13px" placeholder="s001,123456,张三,2026001&#10;s002,123456,李四,2026002"></textarea>' +
      '<div class="row" style="margin-top:10px">' +
      '<button class="btn primary" id="btnImportAcc">导入</button>' +
      '<button class="btn" id="btnCopyAcc">复制账号密码表</button>' +
      '<button class="btn danger" id="btnClearAcc">清空全部账号</button>' +
      '</div></div>';

    $('tMain').innerHTML = head + table + imp;

    $('btnAddAcc').addEventListener('click', function () {
      var acc = $('aAcc').value.trim(), pwd = $('aPwd').value.trim();
      if (!acc || !pwd) { toast('账号和密码都要填', 2400, true); return; }
      postAccount({ action: 'add', account: { account: acc, password: pwd, name: $('aName').value.trim(), sid: $('aSid').value.trim() } }, '已保存账号 ' + acc);
    });

    $$('#tMain button[data-act]').forEach(function (b) {
      b.addEventListener('click', function () {
        var x = list[parseInt(b.getAttribute('data-i'), 10)];
        if (!x) return;
        if (b.getAttribute('data-act') === 'del') {
          if (!confirm('删除账号「' + x.account + '」？该生已有作答记录不受影响。')) return;
          postAccount({ action: 'remove', account: x.account }, '已删除 ' + x.account);
        } else {
          var np = prompt('为「' + x.account + '」设置新密码：', x.password || '');
          if (np == null) return;
          if (!np.trim()) { toast('密码不能为空', 2400, true); return; }
          postAccount({ action: 'update', account: { account: x.account, password: np.trim(), name: x.name, sid: x.sid } }, '密码已更新');
        }
      });
    });

    $('btnImportAcc').addEventListener('click', function () {
      var text = $('aImport').value;
      if (!text.trim()) { toast('请先粘贴账号数据', 2400, true); return; }
      apiAdmin('POST', '/api/admin/accounts', { action: 'import', text: text }).then(function (r) {
        toast('导入完成：新增 ' + r.added + '，更新 ' + r.updated + (r.bad ? '，跳过 ' + r.bad + ' 行' : ''), 3200);
        loadAccounts();
      }).catch(function (e) { toast(e.message, 3000, true); });
    });

    $('btnCopyAcc').addEventListener('click', function () {
      if (!list.length) { toast('还没有账号', 2400, true); return; }
      var txt = list.map(function (x) { return [x.account, x.password, x.name, x.sid].join('\t'); }).join('\n');
      EX.copyText(txt).then(function () { toast('已复制 ' + list.length + ' 条，可直接粘贴到 Excel'); })
        .catch(function () { toast('复制失败，请手动选择表格复制', 2600, true); });
    });

    $('btnClearAcc').addEventListener('click', function () {
      if (!list.length) return;
      if (!confirm('清空全部 ' + list.length + ' 个学生账号？此操作不可撤销。')) return;
      postAccount({ action: 'clear' }, '已清空全部账号');
    });
  }

  /* ============================ 设置 ============================ */

  function loadConfig() {
    apiAdmin('GET', '/api/admin/config').then(function (r) {
      T.config = r;
      renderSettings();
    }).catch(function (e) { toast(e.message, 3000, true); });
  }

  function dtLocal(v) {
    if (!v) return '';
    var d = new Date(v);
    if (isNaN(d.getTime())) return '';
    var p = function (n) { return n < 10 ? '0' + n : n; };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + 'T' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  function renderSettings() {
    var c = T.config;
    if (!c) { $('tMain').innerHTML = '<div class="t-card"><div class="empty">加载中…</div></div>'; return; }
    var e = c.exam || {};
    var papers = (T.overview && T.overview.papers) || c.papers || [];
    var paperOpts = papers.map(function (p) {
      return '<option value="' + esc(p.id) + '"' + (p.id === e.paperId ? ' selected' : '') + '>' +
        esc(p.title) + '（' + p.totalQuestions + ' 题）</option>';
    }).join('') || '<option value="">（题库为空，请先新建试卷）</option>';

    $('tMain').innerHTML =
      '<div class="t-card"><h2>考试设置</h2><div class="desc">修改后立即生效，学生刷新页面即可获取新配置</div>' +
      '<div class="grid2" style="display:grid;grid-template-columns:1fr 1fr;gap:0 20px;margin-top:14px">' +
      '<div class="field"><label>考试名称</label><input class="input" id="sTitle" value="' + esc(e.title) + '"></div>' +
      '<div class="field"><label>考试码（考试码登录时使用）</label><input class="input" id="sCode" value="' + esc(e.code) + '"></div>' +
      '<div class="field" style="grid-column:1/3"><label>学生登录方式</label>' +
      '<select class="select" id="sLoginMode">' +
      '<option value="code"' + (e.loginMode === 'code' ? ' selected' : '') + '>考试码 + 姓名 + 学号（适合临时测验）</option>' +
      '<option value="account"' + (e.loginMode === 'account' ? ' selected' : '') + '>账号 + 密码（身份由老师统一发放）</option>' +
      '<option value="open"' + (e.loginMode === 'open' ? ' selected' : '') + '>免登录：只填姓名 + 学号（适合公开练习）</option>' +
      '</select></div>' +
      '<div class="field"><label>使用试卷</label><select class="select" id="sPaper">' + paperOpts + '</select></div>' +
      '<div class="field"><label>考试时长（分钟，0 表示不限时）</label><input class="input" id="sDur" type="number" min="0" value="' + (e.durationMin || 0) + '"></div>' +
      '<div class="field"><label>开始时间（留空表示随时可进）</label><input class="input" id="sStart" type="datetime-local" value="' + dtLocal(e.startAt) + '"></div>' +
      '<div class="field"><label>结束时间（可选，到点自动收卷）</label><input class="input" id="sEnd" type="datetime-local" value="' + dtLocal(e.endAt) + '"></div>' +
      '<div class="field" style="grid-column:1/3"><label>登录页提示语</label><input class="input" id="sNotice" value="' + esc(e.notice || '') + '"></div>' +
      '<div class="field"><label>题面模式</label><select class="select" id="sLayout">' +
      '<option value="paged"' + (e.layoutMode !== 'scroll' ? ' selected' : '') + '>翻页：一次一题，前后翻页</option>' +
      '<option value="scroll"' + (e.layoutMode === 'scroll' ? ' selected' : '') + '>滚动：整卷连续，像纸质卷</option>' +
      '</select></div>' +
      '<div class="field"><label>允许学生自己切换题面模式</label><select class="select" id="sAllowSwitch">' +
      '<option value="1"' + (e.allowStudentSwitchLayout ? ' selected' : '') + '>允许</option>' +
      '<option value="0"' + (!e.allowStudentSwitchLayout ? ' selected' : '') + '>不允许</option></select></div>' +
      '<div class="field"><label>允许学生交卷后查看答案解析</label><select class="select" id="sReview">' +
      '<option value="1"' + (e.allowReview ? ' selected' : '') + '>允许</option>' +
      '<option value="0"' + (!e.allowReview ? ' selected' : '') + '>不允许</option></select></div>' +
      '<div class="field"><label>到结束时间自动收卷</label><select class="select" id="sAutoSubmit">' +
      '<option value="1"' + (e.autoSubmitAtEnd ? ' selected' : '') + '>是</option>' +
      '<option value="0"' + (!e.autoSubmitAtEnd ? ' selected' : '') + '>否</option></select></div>' +
      '<div class="field"><label>选项顺序打乱（每名学生不同）</label><select class="select" id="sShuffle">' +
      '<option value="0"' + (!e.shuffleOptions ? ' selected' : '') + '>不打乱</option>' +
      '<option value="1"' + (e.shuffleOptions ? ' selected' : '') + '>打乱</option></select></div>' +
      '<div class="field"><label>教师密码（留空则不修改）</label><input class="input" id="sPwd" type="password" placeholder="••••••" autocomplete="new-password"></div>' +
      '<div class="field"><label>教师上传素材上限（MB）</label><input class="input" id="sMaxMB" type="number" min="1" value="' + ((c.upload && c.upload.maxMB) || 50) + '"></div>' +
      '<div class="field"><label>学生上传文件上限（MB）</label><input class="input" id="sStuMB" type="number" min="1" value="' + ((c.upload && c.upload.studentMaxMB) || 30) + '"></div>' +
      '</div>' +
      '<div class="row" style="margin-top:6px">' +
      '<button class="btn primary" id="btnSaveCfg">保存设置</button>' +
      '<button class="btn danger" id="btnResetAll">清空全部作答数据</button>' +
      '</div>' +
      '<div class="hint" style="margin-top:12px">数据目录：<span class="mono">' + esc(c.dataDir || '') + '</span>　—— 试题在 <span class="mono">papers/</span>，作答记录在 <span class="mono">records/</span>，换机时整目录复制或到「备份迁移」导出。</div>' +
      '</div>' +

      '<div class="t-card"><h3>学生访问地址</h3>' +
      '<div class="mono" style="background:#f7f9fc;border:1px solid #eef2f7;border-radius:8px;padding:10px 12px">' + esc(location.origin) + '/</div>' +
      '<div class="hint">确保学生电脑和本机在同一局域网，并允许防火墙放行端口。教师端就是当前页面（/teacher）。</div></div>';

    $('btnSaveCfg').addEventListener('click', saveSettings);
    $('btnResetAll').addEventListener('click', function () {
      if (!confirm('确定清空所有学生的作答数据吗？此操作不可撤销，建议先导出成绩或备份。')) return;
      if (!confirm('再次确认：全部作答记录将被删除。')) return;
      apiAdmin('POST', '/api/admin/reset', { scope: 'all' }).then(function () {
        T.selected = ''; T.detail = null; T.analysis = null;
        toast('已清空全部作答数据');
        loadOverview(); renderDashboard();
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
        layoutMode: $('sLayout').value,
        allowStudentSwitchLayout: $('sAllowSwitch').value === '1',
        allowReview: $('sReview').value === '1',
        autoSubmitAtEnd: $('sAutoSubmit').value === '1',
        shuffleOptions: $('sShuffle').value === '1'
      },
      upload: {
        maxMB: parseInt($('sMaxMB').value, 10) || 50,
        studentMaxMB: parseInt($('sStuMB').value, 10) || 30
      }
    };
    var pwd = $('sPwd').value;
    if (pwd) body.exam.teacherPassword = pwd;
    apiAdmin('POST', '/api/admin/config', body).then(function () {
      toast('设置已保存');
      loadOverview(false);
      loadConfig();
    }).catch(function (e) { toast(e.message, 3000, true); });
  }

  /* ============================ 备份迁移 ============================ */

  function renderTransfer() {
    var dir = (T.overview && T.overview.dataDir) || '';
    $('tMain').innerHTML =
      '<div class="t-card"><h2>备份与换机</h2>' +
      '<div class="desc">所有数据都在同一个文件夹里，整个文件夹拷走即可换电脑。</div>' +
      '<div class="mono" style="background:#f7f9fc;border:1px solid #eef2f7;border-radius:8px;padding:10px 12px;margin-top:10px;word-break:break-all">' + esc(dir) + '</div>' +
      '<div class="hint" style="margin-top:6px">config.json 配置 · accounts.json 账号 · papers/ 试卷 · records/ 作答记录 · uploads/ 图片音视频附件</div>' +
      '<div class="row" style="margin-top:16px">' +
      '<button class="btn primary" id="btnBackup">导出整机备份（.exambak）</button>' +
      '<span class="hint">包含配置、账号、试卷、作答记录和全部附件</span>' +
      '</div></div>' +

      '<div class="t-card"><h3>从备份恢复</h3>' +
      '<div class="field"><label>选择备份文件（.exambak 或 .json）</label>' +
      '<input type="file" id="rsFile" class="input" accept=".exambak,.json" style="padding:6px"></div>' +
      '<div class="field"><label>恢复方式</label><select class="select" id="rsMode">' +
      '<option value="replace">覆盖：清空现有试卷与记录，完全还原备份</option>' +
      '<option value="merge">合并：保留现有数据，同名项用备份覆盖</option>' +
      '</select></div>' +
      '<div class="row"><button class="btn primary" id="btnRestore">开始恢复</button>' +
      '<span class="hint">恢复后请刷新页面；建议恢复前先导出一份当前备份。</span></div></div>' +

      '<div class="t-card"><h3>换机步骤</h3>' +
      '<ol class="small muted" style="margin:0;padding-left:20px;line-height:2">' +
      '<li>旧电脑点「导出整机备份」，得到 <span class="mono">.exambak</span> 文件（可拷到 U 盘）。</li>' +
      '<li>新电脑安装并打开本程序（Windows 安装包 / macOS dmg / Linux AppImage 或 deb）。</li>' +
      '<li>进入「备份迁移」，选择该文件，用「覆盖」恢复即可，学生、试卷、成绩全部回来。</li>' +
      '<li>同一局域网内学生仍然访问新电脑的 IP 地址，考试码与账号密码不变。</li>' +
      '</ol></div>' +

      '<div class="t-card"><h3>仅迁移配置与账号</h3>' +
      '<div class="hint">只带走「考试设置 + 学生账号」，不带试卷和作答记录（适合多间教室用同一套设置）。</div>' +
      '<div class="row" style="margin-top:10px">' +
      '<button class="btn" id="btnCfgExport">导出配置</button>' +
      '<button class="btn" id="btnCfgImport">导入配置</button>' +
      '<input type="file" id="cfgFile" accept=".json" style="display:none">' +
      '</div></div>' +

      '<div class="t-card"><h3>仅迁移作答记录</h3>' +
      '<div class="hint">记录目录里一人一个 JSON 文件，文件名就是记录 ID。把 <span class="mono">records/</span> 目录整体复制到另一台机器的同目录，重启程序即可看到全部成绩；试卷需同时存在才能判分。</div>' +
      '<div class="row" style="margin-top:10px"><button class="btn" id="btnOpenDir">复制数据目录路径</button></div></div>';
    $('btnBackup').addEventListener('click', function () {
      window.location.href = authUrl('/api/admin/backup');
    });
    $('btnOpenDir').addEventListener('click', function () {
      EX.copyText(dir).then(function () { toast('路径已复制'); }).catch(function () { });
    });

    $('btnCfgExport').addEventListener('click', function () {
      Promise.all([
        apiAdmin('GET', '/api/admin/config'),
        apiAdmin('GET', '/api/admin/accounts')
      ]).then(function (rs) {
        var payload = {
          format: 'examsystem-config',
          version: 3,
          exportedAt: new Date().toISOString(),
          exam: rs[0].exam,
          upload: rs[0].upload,
          accounts: rs[1].accounts
        };
        var blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
        var a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = '考试系统配置-' + new Date().toISOString().slice(0, 10) + '.json';
        document.body.appendChild(a);
        a.click();
        setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
        toast('已导出配置与 ' + payload.accounts.length + ' 个账号');
      }).catch(function (e) { toast(e.message, 3000, true); });
    });

    $('btnCfgImport').addEventListener('click', function () { $('cfgFile').click(); });
    $('cfgFile').addEventListener('change', function () {
      var f = this.files && this.files[0];
      if (!f) return;
      var rd = new FileReader();
      rd.onload = function () {
        var obj;
        try { obj = JSON.parse(String(rd.result || '')); } catch (e) { toast('不是合法的 JSON 文件', 3000, true); return; }
        if (obj.format === 'examsystem-backup') { toast('这是整机备份，请用上面的「从备份恢复」', 3600, true); return; }
        if (!obj.exam) { toast('文件里没有考试配置', 3000, true); return; }
        if (!confirm('导入后会覆盖当前的考试设置（账号会合并）。继续？')) return;
        apiAdmin('POST', '/api/admin/config', { exam: obj.exam, upload: obj.upload || {} }).then(function () {
          return apiAdmin('POST', '/api/admin/accounts', {
            action: 'import',
            text: (obj.accounts || []).map(function (a) {
              return [a.account, a.password, a.name, a.sid].join(',');
            }).join('\n')
          });
        }).then(function () {
          toast('配置已导入，页面将刷新');
          setTimeout(function () { location.reload(); }, 900);
        }).catch(function (e) { toast(e.message, 3600, true); });
      };
      rd.readAsText(f, 'utf-8');
    });
    $('btnRestore').addEventListener('click', function () {
      var f = $('rsFile').files && $('rsFile').files[0];
      if (!f) { toast('请先选择备份文件', 2600, true); return; }
      var mode = $('rsMode').value;
      if (mode === 'replace' && !confirm('覆盖恢复会删除当前所有试卷与作答记录，确定继续？')) return;
      var rd = new FileReader();
      rd.onload = function () {
        var text = String(rd.result || '');
        var bundle;
        try { bundle = JSON.parse(text); } catch (e) { toast('文件不是合法 JSON', 3000, true); return; }
        toast('正在恢复，请稍候…', 6000);
        apiAdmin('POST', '/api/admin/restore', { bundle: bundle, mode: mode }).then(function (r) {
          toast('恢复完成：试卷 ' + r.stat.papers + '，记录 ' + r.stat.records + '，附件 ' + r.stat.files, 4000);
          T.selected = ''; T.detail = null;
          loadOverview();
          renderDashboard();
        }).catch(function (e) { toast(e.message, 4000, true); });
      };
      rd.readAsText(f, 'utf-8');
    });
  }

  /* ============================ 弹窗 ============================ */

  function openModal(inner) {
    var root = $('modalRoot');
    root.innerHTML = '<div class="modal-mask"><div class="modal">' + inner + '</div></div>';
    var mask = root.querySelector('.modal-mask');
    mask.addEventListener('click', function (e) {
      if (e.target === mask || e.target.closest('[data-close]')) closeModal();
    });
  }
  function closeModal() { $('modalRoot').innerHTML = ''; }

  /* ============================ tab / 轮询 ============================ */

  function setTab(tab) {
    if (tab !== 'bank' && window.PaperEditor && PaperEditor.isDirty()) {
      if (!confirm('题库里有未保存的修改，切换页签会丢失，继续？')) return;
    }
    T.tab = tab;
    $$('.t-tab').forEach(function (b) {
      b.classList.toggle('active', b.getAttribute('data-tab') === tab);
    });
    var isStudents = tab === 'students';
    $('stuList').style.display = isStudents ? '' : 'none';
    $('tBody').classList.toggle('single', !isStudents);

    if (tab === 'students') {
      loadOverview();
      if (T.selected) loadDetail(T.selected, false); else renderDashboard();
    } else if (tab === 'analysis') {
      loadAnalysis();
    } else if (tab === 'bank') {
      renderBank();
    } else if (tab === 'accounts') {
      loadAccounts();
    } else if (tab === 'settings') {
      loadConfig();
    } else if (tab === 'transfer') {
      renderTransfer();
    }
  }

  function isEditingMain() {
    var a = document.activeElement;
    var main = $('tMain');
    return !!(a && main && main.contains(a) && /INPUT|TEXTAREA|SELECT/.test(a.tagName));
  }

  function startPolling() {
    stopPolling();
    T.pollTimer = setInterval(function () {
      if (T.busy) return;
      T.busy = true;
      var p = null;
      if (T.tab === 'students') {
        p = loadOverview().then(function () {
          // 教师正在输入分数/搜索时不要刷新详情，避免输入被覆盖
          if (T.selected && Date.now() - T.lastDetailAt > 2200 && !isEditingMain()) loadDetail(T.selected, false);
        });
      } else if (T.tab === 'analysis') {
        p = loadAnalysis();
      }
      Promise.resolve(p).catch(function () { }).then(function () { T.busy = false; });
    }, 2400);
  }
  function stopPolling() {
    if (T.pollTimer) { clearInterval(T.pollTimer); T.pollTimer = null; }
  }

  /* ============================ 启动 ============================ */

  document.addEventListener('DOMContentLoaded', function () {
    $('loginForm').addEventListener('submit', doLogin);
    $('btnLogout').addEventListener('click', function () {
      if (window.PaperEditor && PaperEditor.isDirty() && !confirm('有未保存的修改，确定退出？')) return;
      logout();
    });
    $('fSearch').addEventListener('input', function () { T.filter = this.value; renderStudents(); });
    $('btnExport').addEventListener('click', function () {
      window.location.href = authUrl('/api/admin/export');
    });
    $$('.t-tab').forEach(function (b) {
      b.addEventListener('click', function () { setTab(b.getAttribute('data-tab')); });
    });
    window.addEventListener('beforeunload', function (e) {
      if (window.PaperEditor && PaperEditor.isDirty()) {
        e.returnValue = '题库有未保存的修改';
      }
    });

    var saved = '';
    try { saved = sessionStorage.getItem(TOKEN_KEY) || ''; } catch (e) { }
    if (saved) {
      T.token = saved;
      api('GET', authUrl('/api/admin/overview')).then(function () { enterApp(); }).catch(function () { logout(); });
    } else {
      $('loginView').classList.remove('hidden');
    }
  });
})();
