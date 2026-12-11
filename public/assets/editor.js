/* ============================================================
 * 试卷编辑器（教师端「题库」页）
 * 题型：单选 / 多选 / 填空（可设格式）/ 文件上传
 * 富内容块：文字、图片、代码、流程图、音频、视频、可下载附件
 * ============================================================ */
(function (global) {
  'use strict';

  var EX = global.EX;
  var esc = EX.esc, $ = EX.$, $$ = EX.$$;

  var M = {
    root: null,
    paper: null,
    token: '',
    opts: {},
    dirty: false,
    focusSel: null
  };

  var TYPE_LABEL = { single: '单选题', multiple: '多选题', fill: '填空题', file: '文件题' };
  var MATCH_LABEL = {
    trim: '宽松（忽略大小写/空格）',
    exact: '严格（完全一致）',
    number: '数值（可设容差）',
    regex: '正则表达式',
    contains: '包含关键词'
  };
  var CHART_TPL = 'graph TD\n  A([开始]) --> B[处理步骤]\n  B --> C{判断条件?}\n  C -- 是 --> D[分支一]\n  C -- 否 --> E[分支二]\n  D --> F([结束])\n  E --> F';

  function uid(p) {
    return (p || 'x') + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  }

  function dirty() {
    M.dirty = true;
    var dot = M.root && M.root.querySelector('#edStatus');
    if (dot) { dot.textContent = '未保存'; dot.className = 'tag warn'; }
  }

  function markSaved() {
    M.dirty = false;
    var dot = M.root && M.root.querySelector('#edStatus');
    if (dot) { dot.textContent = '已保存'; dot.className = 'tag ok'; }
  }

  /* ---------------------------- 数据工具 ---------------------------- */

  function newBlock(type) {
    var b = { id: uid('b'), type: type };
    if (type === 'text') b.text = '';
    if (type === 'code') { b.lang = 'text'; b.code = ''; }
    if (type === 'mermaid') b.code = CHART_TPL;
    return b;
  }

  function newQuestion(type) {
    var q = {
      id: uid('q'), type: type || 'single', score: 2, topic: '', stem: '',
      blocks: [], options: [], answer: [], blanks: [], explain: ''
    };
    if (q.type === 'single' || q.type === 'multiple') {
      ['A', 'B', 'C', 'D'].forEach(function (k) { q.options.push({ key: k, text: '' }); });
    }
    if (q.type === 'fill') {
      q.blanks = [{ id: 'bl1', answer: '', accept: [], match: 'trim', tolerance: 0, width: 10, hint: '' }];
    }
    if (q.type === 'file') {
      q.fileCfg = { maxFiles: 3, maxMB: 20, types: '' };
    }
    return q;
  }

  function flatten(p) {
    var out = [];
    (p.sections || []).forEach(function (sec) {
      (sec.questions || []).forEach(function (q) { out.push({ q: q, no: out.length + 1, sec: sec }); });
    });
    return out;
  }

  function paperStats(p) {
    var list = flatten(p);
    var full = 0;
    list.forEach(function (x) { full += Number(x.q.score) || 0; });
    return { count: list.length, full: Math.round(full * 100) / 100 };
  }

  function totalForSec(sec) {
    var full = 0;
    (sec.questions || []).forEach(function (q) { full += Number(q.score) || 0; });
    return { count: (sec.questions || []).length, full: Math.round(full * 100) / 100 };
  }

  /* ---------------------------- 渲染 ---------------------------- */

  function render() {
    if (!M.root) return;
    var p = M.paper;
    var st = paperStats(p);
    var html = '';

    html += '<div class="ed-toolbar">' +
      '<button class="btn primary sm" data-act="save">保存试卷</button>' +
      '<button class="btn sm" data-act="preview">预览</button>' +
      '<button class="btn sm" data-act="import">导入题目</button>' +
      '<button class="btn sm" data-act="export-json">导出 JSON</button>' +
      '<button class="btn sm" data-act="export-md">导出 Markdown</button>' +
      '<button class="btn sm" data-act="export-md-student">导出学生版</button>' +
      '<span class="grow"></span>' +
      '<span class="tag" id="edStatus">' + (M.dirty ? '未保存' : '已保存') + '</span>' +
      '<span class="hint nowrap">' + st.count + ' 题 / ' + st.full + ' 分</span>' +
      '<button class="btn sm ghost" data-act="set-active">设为当前试卷</button>' +
      '<button class="btn sm danger" data-act="delete">删除</button>' +
      '</div>';

    html += '<div class="row" style="gap:12px;margin-bottom:10px;align-items:flex-start">' +
      '<div class="field" style="flex:2;min-width:240px;margin:0"><label>试卷标题</label>' +
      '<input class="input" id="edTitle" value="' + esc(p.title) + '" placeholder="例如：2026 春季期末测试"></div>' +
      '<div class="field" style="flex:2;min-width:200px;margin:0"><label>备注（仅教师可见）</label>' +
      '<input class="input" id="edNote" value="' + esc(p.note || '') + '" placeholder="选填"></div>' +
      '</div>';

    html += '<div class="ed-sec"><div class="ed-sec-head"><b style="font-size:14px;color:#1f4e79">卷首说明</b>' +
      '<span class="hint">显示在试卷最前面，可放考试须知、图片等</span>' +
      '<span class="grow"></span>' + blockAddButtons('intro', -1, -1) + '</div>' +
      '<div class="ed-sec-body">' + blocksEditor(p.intro || (p.intro = []), 'intro', -1, -1) + '</div></div>';

    var noMap = numberMap(p);
    (p.sections || []).forEach(function (sec, si) {
      html += sectionEditor(sec, si, p, noMap);
    });

    html += '<div class="row" style="margin:8px 0 30px"><button class="btn" data-act="add-sec">+ 添加大题</button>' +
      '<span class="hint">大题用来分组（如“一、单项选择题”），同一大题下的题目连续编号</span></div>';

    M.root.innerHTML = html;
    bindAll();
  }

  function numberMap(p) {
    var m = [];
    (p.sections || []).forEach(function (sec) {
      (sec.questions || []).forEach(function (q) { m.push(q); });
    });
    return m;
  }

  function sectionEditor(sec, si, p, noMap) {
    var st = totalForSec(sec);
    var html = '<div class="ed-sec" data-si="' + si + '">';
    html += '<div class="ed-sec-head">' +
      '<input class="sec-title" data-sec-title value="' + esc(sec.title) + '" placeholder="大题名称">' +
      '<span class="hint nowrap">' + st.count + ' 题 / ' + st.full + ' 分</span>' +
      '<span class="grow"></span>' +
      '<button class="btn xs" data-act="sec-up">↑</button>' +
      '<button class="btn xs" data-act="sec-down">↓</button>' +
      '<button class="btn xs danger" data-act="sec-del">删除大题</button>' +
      '</div>';
    html += '<div class="ed-sec-body">';
    html += '<div class="field" style="margin-bottom:10px"><label>大题说明（选填，显示在题目上方）</label>' +
      '<textarea class="textarea" data-sec-desc rows="2" placeholder="例如：本大题共 5 小题，每题 2 分">' + esc(sec.desc || '') + '</textarea></div>';

    html += '<div style="margin-bottom:8px">' + blockAddButtons('sec', si, -1) + '</div>';
    html += blocksEditor(sec.blocks || (sec.blocks = []), 'sec', si, -1);

    (sec.questions || []).forEach(function (q, qi) {
      html += questionEditor(q, si, qi, noMap.indexOf(q) + 1);
    });

    html += '<div class="row" style="margin-top:10px">' +
      '<span class="hint">添加题目：</span>' +
      '<button class="btn sm" data-act="add-q" data-type="single">+ 单选</button>' +
      '<button class="btn sm" data-act="add-q" data-type="multiple">+ 多选</button>' +
      '<button class="btn sm" data-act="add-q" data-type="fill">+ 填空</button>' +
      '<button class="btn sm" data-act="add-q" data-type="file">+ 文件上传</button>' +
      '</div>';
    html += '</div></div>';
    return html;
  }

  function questionEditor(q, si, qi, no) {
    no = no || (qi + 1);

    var html = '<div class="q-ed" data-si="' + si + '" data-qi="' + qi + '">';
    html += '<div class="q-ed-head">' +
      '<span class="qn">' + no + '</span>' +
      '<span class="type-pill">' +
      Object.keys(TYPE_LABEL).map(function (t) {
        return '<button data-act="q-type" data-type="' + t + '" class="' + (q.type === t ? 'active' : '') + '">' + TYPE_LABEL[t] + '</button>';
      }).join('') +
      '</span>' +
      '<input class="input" data-q-score type="number" min="0" step="0.5" value="' + (Number(q.score) || 0) + '" style="width:78px;padding:4px 8px" title="分值">' +
      '<input class="input" data-q-topic value="' + esc(q.topic || '') + '" placeholder="考点（用于错因分析）" style="width:180px;padding:4px 8px">' +
      '<span class="grow"></span>' +
      '<button class="btn xs" data-act="q-preview">预览</button>' +
      '<button class="btn xs" data-act="q-dup">复制</button>' +
      '<button class="btn xs" data-act="q-up">↑</button>' +
      '<button class="btn xs" data-act="q-down">↓</button>' +
      '<button class="btn xs danger" data-act="q-del">删除</button>' +
      '</div>';

    html += '<div class="q-ed-body">';
    html += '<div class="field"><label>题干' + (q.type === 'fill' ? '（用 <code>{{}}</code> 标记空位，多个空就写多个）' : '') + '</label>' +
      '<textarea class="textarea" data-q-stem rows="3" placeholder="输入题干文字，支持 **粗体**、`代码`、换行">' + esc(q.stem || '') + '</textarea></div>';

    html += '<div class="field"><label>题干素材（图片 / 代码 / 流程图 / 音视频 / 附件，显示在题干上方）</label>' +
      '<div style="margin-bottom:6px">' + blockAddButtons('q', si, qi) + '</div>' +
      blocksEditor(q.blocks || (q.blocks = []), 'q', si, qi) + '</div>';

    if (q.type === 'single' || q.type === 'multiple') {
      html += optionsEditor(q, si, qi);
    } else if (q.type === 'fill') {
      html += blanksEditor(q, si, qi);
    } else if (q.type === 'file') {
      var fc = q.fileCfg || (q.fileCfg = { maxFiles: 3, maxMB: 20, types: '' });
      html += '<div class="q-ed-body" style="padding:0 0 10px"><div class="grid3">' +
        '<div class="field"><label>最多上传文件数</label><input class="input" data-file-max type="number" min="1" max="20" value="' + fc.maxFiles + '"></div>' +
        '<div class="field"><label>单个文件上限（MB）</label><input class="input" data-file-mb type="number" min="1" max="500" value="' + fc.maxMB + '"></div>' +
        '<div class="field"><label>允许的格式（留空不限）</label><input class="input" data-file-types value="' + esc(fc.types || '') + '" placeholder=".pdf,.docx,.zip"></div>' +
        '</div></div>';
    }

    html += '<div class="field" style="margin-bottom:0"><label>解析（学生交卷且允许查看时显示）</label>' +
      '<textarea class="textarea" data-q-explain rows="2">' + esc(q.explain || '') + '</textarea></div>';
    html += '</div></div>';
    return html;
  }

  function optionsEditor(q, si, qi) {
    var correct = q.answer || [];
    var html = '<div class="field"><label>选项（点击左侧字母标记正确答案' +
      (q.type === 'multiple' ? '，可多选' : '') + '）</label>';
    (q.options || []).forEach(function (o, oi) {
      var on = correct.indexOf(o.key) >= 0;
      html += '<div class="opt-ed' + (on ? ' correct' : '') + '">' +
        '<div class="key" data-act="opt-correct" data-oi="' + oi + '" title="标记为正确答案" style="cursor:pointer">' + esc(o.key) + '</div>' +
        '<textarea class="textarea" data-opt-text data-oi="' + oi + '" rows="1" placeholder="选项内容">' + esc(o.text) + '</textarea>' +
        '<button class="btn xs danger" data-act="opt-del" data-oi="' + oi + '" title="删除该选项">×</button>' +
        '</div>';
    });
    html += '<div class="row" style="margin-top:4px">' +
      '<button class="btn xs" data-act="opt-add">+ 添加选项</button>' +
      '<span class="hint">答案：<b style="color:#16a34a">' + (correct.join('') || '未设置') + '</b></span>' +
      '</div></div>';
    return html;
  }

  function blanksEditor(q, si, qi) {
    var html = '<div class="field"><label>空的答案与判分格式</label>';
    (q.blanks || []).forEach(function (b, bi) {
      html += '<div class="blank-ed" style="grid-template-columns:34px 1fr 150px 76px 64px 120px 26px">' +
        '<div class="idx">' + (bi + 1) + '</div>' +
        '<input class="input" data-bl-answer data-bi="' + bi + '" value="' + esc(b.answer || '') + '" placeholder="正确答案，多个等价答案用 | 分隔">' +
        '<select class="select" data-bl-match data-bi="' + bi + '">' +
        Object.keys(MATCH_LABEL).map(function (k) {
          return '<option value="' + k + '"' + (b.match === k ? ' selected' : '') + '>' + MATCH_LABEL[k] + '</option>';
        }).join('') +
        '</select>' +
        '<input class="input" data-bl-tol data-bi="' + bi + '" type="number" step="0.01" value="' + (Number(b.tolerance) || 0) + '" title="数值容差（仅数值格式）">' +
        '<input class="input" data-bl-width data-bi="' + bi + '" type="number" min="4" max="60" value="' + (Number(b.width) || 10) + '" title="输入框宽度（字）">' +
        '<input class="input" data-bl-hint data-bi="' + bi + '" value="' + esc(b.hint || '') + '" placeholder="格式提示">' +
        '<button class="btn xs danger" data-act="bl-del" data-bi="' + bi + '">×</button>' +
        '</div>';
    });
    html += '<div class="row" style="margin-top:4px"><button class="btn xs" data-act="bl-add">+ 添加一个空</button>' +
      '<button class="btn xs" data-act="bl-insert">在题干末尾插入 {{}}</button>' +
      '<span class="hint">宽松格式会自动忽略大小写、全半角与多余空格；"包含关键词"适合主观简答。</span></div></div>';
    return html;
  }

  function blockAddButtons(target, si, qi) {
    var attrs = ' data-target="' + target + '" data-si="' + si + '" data-qi="' + qi + '"';
    return '<span class="row" style="gap:6px">' +
      '<button class="btn xs" data-act="blk-add" data-btype="text"' + attrs + '>+ 文字</button>' +
      '<button class="btn xs" data-act="blk-add" data-btype="image"' + attrs + '>+ 图片</button>' +
      '<button class="btn xs" data-act="blk-add" data-btype="code"' + attrs + '>+ 代码</button>' +
      '<button class="btn xs" data-act="blk-add" data-btype="mermaid"' + attrs + '>+ 流程图</button>' +
      '<button class="btn xs" data-act="blk-add" data-btype="audio"' + attrs + '>+ 音频</button>' +
      '<button class="btn xs" data-act="blk-add" data-btype="video"' + attrs + '>+ 视频</button>' +
      '<button class="btn xs" data-act="blk-add" data-btype="file"' + attrs + '>+ 附件</button>' +
      '</span>';
  }

  function blocksEditor(list, target, si, qi) {
    var wrapStart = '<div class="blk-list" data-target="' + target + '" data-si="' + si + '" data-qi="' + qi + '">';
    if (!list.length) return wrapStart + '<div class="hint" style="padding:2px 0 8px">还没有素材块，点上方按钮添加</div></div>';
    return wrapStart + list.map(function (b, bi) {
      var head = '<div class="blk-ed-head">' +
        '<span class="tag gray">' + ({ text: '文字', image: '图片', code: '代码', mermaid: '流程图', audio: '音频', video: '视频', file: '附件' }[b.type] || b.type) + '</span>' +
        '<span class="grow"></span>' +
        '<button class="btn xs" data-act="blk-up" data-bi="' + bi + '">↑</button>' +
        '<button class="btn xs" data-act="blk-down" data-bi="' + bi + '">↓</button>' +
        '<button class="btn xs danger" data-act="blk-del" data-bi="' + bi + '">删除</button>' +
        '</div>';
      var body = '';
      if (b.type === 'text') {
        body = '<textarea class="textarea" data-blk-text rows="2" placeholder="文字内容，支持 **粗体**、`代码`">' + esc(b.text || '') + '</textarea>';
      } else if (b.type === 'code') {
        body = '<div class="row" style="margin-bottom:6px"><input class="input" data-blk-lang value="' + esc(b.lang || 'text') + '" placeholder="语言，如 javascript / python" style="width:200px;padding:4px 8px;font-size:12px">' +
          '<span class="hint">代码会按等宽字体显示，可一键复制</span></div>' +
          '<textarea class="textarea" data-blk-code rows="5" style="font-family:Consolas,monospace;font-size:12.5px">' + esc(b.code || '') + '</textarea>';
      } else if (b.type === 'mermaid') {
        body = '<textarea class="textarea" data-blk-code rows="6" style="font-family:Consolas,monospace;font-size:12.5px" placeholder="graph TD&#10;  A --> B">' + esc(b.code || '') + '</textarea>' +
          '<div class="row" style="margin-top:4px"><button class="btn xs" data-act="blk-tpl" data-bi="' + bi + '">插入流程图模板</button>' +
          '<input class="input" data-blk-caption value="' + esc(b.caption || '') + '" placeholder="图注（选填）" style="width:200px;padding:4px 8px">' +
          '<span class="hint">支持 mermaid 语法：graph TD / sequenceDiagram 等</span></div>';
      } else {
        var thumb = b.type === 'image'
          ? '<img class="thumb" src="' + EX.fileUrl(b.file) + '" alt="">'
          : '';
        body = '<div class="row">' + thumb +
          '<span class="small">' + esc(b.name || b.file) + '</span>' +
          '<span class="grow"></span>' +
          '<button class="btn xs" data-act="blk-reup" data-bi="' + bi + '">更换文件</button></div>' +
          '<input class="input" data-blk-caption value="' + esc(b.caption || '') + '" placeholder="说明文字 / 下载显示名（选填）" style="margin-top:6px;padding:4px 8px">';
      }
      return '<div class="blk-ed" data-bi="' + bi + '">' + head + body + '</div>';
    }).join('') + '</div>';
  }

  /* ---------------------------- 绑定 ---------------------------- */

  function bindAll() {
    var root = M.root, p = M.paper;

    var title = root.querySelector('#edTitle');
    if (title) title.addEventListener('input', function () { p.title = title.value; dirty(); });
    var note = root.querySelector('#edNote');
    if (note) note.addEventListener('input', function () { p.note = note.value; dirty(); });

    // 所有素材块容器统一绑定（卷首 / 大题 / 题目）
    $$('.blk-list', root).forEach(function (box) {
      bindBlockList(box);
    });

    (p.sections || []).forEach(function (sec, si) {
      var secEl = root.querySelector('.ed-sec[data-si="' + si + '"]');
      if (!secEl) return;
      var t = secEl.querySelector('[data-sec-title]');
      if (t) t.addEventListener('input', function () { sec.title = t.value; dirty(); });
      var d = secEl.querySelector('[data-sec-desc]');
      if (d) d.addEventListener('input', function () { sec.desc = d.value; dirty(); });

      (sec.questions || []).forEach(function (q, qi) {
        var qEl = secEl.querySelector('.q-ed[data-si="' + si + '"][data-qi="' + qi + '"]');
        if (!qEl) return;
        var stem = qEl.querySelector('[data-q-stem]');
        if (stem) stem.addEventListener('input', function () { q.stem = stem.value; dirty(); });
        var sc = qEl.querySelector('[data-q-score]');
        if (sc) sc.addEventListener('input', function () { q.score = Number(sc.value) || 0; dirty(); updateSecStatLabels(); });
        var tp = qEl.querySelector('[data-q-topic]');
        if (tp) tp.addEventListener('input', function () { q.topic = tp.value; dirty(); });
        var ex = qEl.querySelector('[data-q-explain]');
        if (ex) ex.addEventListener('input', function () { q.explain = ex.value; dirty(); });

        // 题干粘贴图片后自动转成图片素材块
        if (stem) {
          stem.addEventListener('paste', function (e) {
            var items = (e.clipboardData && e.clipboardData.items) || [];
            for (var i = 0; i < items.length; i++) {
              if (items[i].type && items[i].type.indexOf('image') === 0) {
                var file = items[i].getAsFile();
                if (file) {
                  e.preventDefault();
                  uploadOne(file, function (f) {
                    q.blocks.push({ id: uid('b'), type: 'image', file: f.file, name: f.name, size: f.size, caption: '' });
                    render();
                    EX.toast('已插入图片');
                  });
                }
                break;
              }
            }
          });
        }

        (q.options || []).forEach(function (o, oi) {
          var ta = qEl.querySelector('[data-opt-text][data-oi="' + oi + '"]');
          if (ta) ta.addEventListener('input', function () { o.text = ta.value; dirty(); });
        });

        (q.blanks || []).forEach(function (b, bi) {
          var a = qEl.querySelector('[data-bl-answer][data-bi="' + bi + '"]');
          if (a) a.addEventListener('input', function () { b.answer = a.value; dirty(); });
          var m = qEl.querySelector('[data-bl-match][data-bi="' + bi + '"]');
          if (m) m.addEventListener('change', function () { b.match = m.value; dirty(); });
          var tol = qEl.querySelector('[data-bl-tol][data-bi="' + bi + '"]');
          if (tol) tol.addEventListener('input', function () { b.tolerance = Number(tol.value) || 0; dirty(); });
          var w = qEl.querySelector('[data-bl-width][data-bi="' + bi + '"]');
          if (w) w.addEventListener('input', function () { b.width = Number(w.value) || 10; dirty(); });
          var h = qEl.querySelector('[data-bl-hint][data-bi="' + bi + '"]');
          if (h) h.addEventListener('input', function () { b.hint = h.value; dirty(); });
        });

        var fMax = qEl.querySelector('[data-file-max]');
        if (fMax) fMax.addEventListener('input', function () { q.fileCfg.maxFiles = Number(fMax.value) || 3; dirty(); });
        var fMB = qEl.querySelector('[data-file-mb]');
        if (fMB) fMB.addEventListener('input', function () { q.fileCfg.maxMB = Number(fMB.value) || 20; dirty(); });
        var fT = qEl.querySelector('[data-file-types]');
        if (fT) fT.addEventListener('input', function () { q.fileCfg.types = fT.value; dirty(); });
      });
    });

    root.addEventListener('click', onClick);
  }

  /** 绑定一个素材块容器（data-list 已经在渲染时写好指向） */
  function bindBlockList(box) {
    var target = box.getAttribute('data-target');
    var si = parseInt(box.getAttribute('data-si'), 10);
    var qi = parseInt(box.getAttribute('data-qi'), 10);
    var list = getBlockList(target, si, qi);
    if (!list) return;
    $$('.blk-ed', box).forEach(function (card) {
      var bi = parseInt(card.getAttribute('data-bi'), 10);
      var b = list[bi];
      if (!b) return;
      var ta = card.querySelector('[data-blk-text]');
      if (ta) ta.addEventListener('input', function () { b.text = ta.value; dirty(); });
      var code = card.querySelector('[data-blk-code]');
      if (code) code.addEventListener('input', function () { b.code = code.value; dirty(); });
      var lang = card.querySelector('[data-blk-lang]');
      if (lang) lang.addEventListener('input', function () { b.lang = lang.value; dirty(); });
      var cap = card.querySelector('[data-blk-caption]');
      if (cap) cap.addEventListener('input', function () { b.caption = cap.value; dirty(); });
    });
  }

  function updateSecStatLabels() {
    // 分值改动后刷新右上角统计，简单起见整页重绘会丢焦点，这里只更新面板头部
    var st = paperStats(M.paper);
    var lbl = M.root.querySelector('.ed-toolbar .hint.nowrap');
    if (lbl) lbl.textContent = st.count + ' 题 / ' + st.full + ' 分';
  }

  function getBlockList(target, si, qi) {
    if (target === 'intro') return M.paper.intro;
    if (target === 'sec') return M.paper.sections[si].blocks;
    var q = M.paper.sections[si].questions[qi];
    return q.blocks;
  }

  function onClick(e) {
    var btn = e.target.closest('[data-act]');
    if (!btn) return;
    var act = btn.getAttribute('data-act');
    var si = parseInt(btn.getAttribute('data-si'), 10);
    var qi = parseInt(btn.getAttribute('data-qi'), 10);
    var bi = parseInt(btn.getAttribute('data-bi'), 10);
    var oi = parseInt(btn.getAttribute('data-oi'), 10);
    var p = M.paper;

    // 题目卡片上的按钮可能没有写 data-si/data-qi，从最近的卡片推断
    if (isNaN(si) || isNaN(qi)) {
      var card = btn.closest('.q-ed');
      if (card) {
        if (isNaN(si)) si = parseInt(card.getAttribute('data-si'), 10);
        if (isNaN(qi)) qi = parseInt(card.getAttribute('data-qi'), 10);
      }
    }
    if (isNaN(si)) {
      var secCard = btn.closest('.ed-sec[data-si]');
      if (secCard) si = parseInt(secCard.getAttribute('data-si'), 10);
    }

    function sec() { return p.sections[si]; }
    function qst() { return p.sections[si].questions[qi]; }

    switch (act) {
      /* ---------- 工具栏 ---------- */
      case 'save': if (M.opts.onSave) M.opts.onSave(p); break;
      case 'preview': preview(); break;
      case 'import': if (M.opts.onImport) M.opts.onImport(); break;
      case 'export-json': if (M.opts.onExport) M.opts.onExport(p.id, 'json'); break;
      case 'export-md': if (M.opts.onExport) M.opts.onExport(p.id, 'md'); break;
      case 'export-md-student': if (M.opts.onExport) M.opts.onExport(p.id, 'md-student'); break;
      case 'set-active': if (M.opts.onSetActive) M.opts.onSetActive(p.id); break;
      case 'delete': if (M.opts.onDelete) M.opts.onDelete(p.id); break;

      /* ---------- 大题 ---------- */
      case 'add-sec':
        p.sections.push({ id: uid('sec'), title: '第 ' + (p.sections.length + 1) + ' 大题', desc: '', blocks: [], questions: [] });
        dirty(); render(); break;
      case 'sec-up':
        if (si > 0) { var a = p.sections.splice(si, 1)[0]; p.sections.splice(si - 1, 0, a); dirty(); render(); }
        break;
      case 'sec-down':
        if (si < p.sections.length - 1) { var b2 = p.sections.splice(si, 1)[0]; p.sections.splice(si + 1, 0, b2); dirty(); render(); }
        break;
      case 'sec-del':
        if (!confirm('删除「' + sec().title + '」及其下 ' + sec().questions.length + ' 道题？')) return;
        p.sections.splice(si, 1);
        if (!p.sections.length) p.sections.push({ id: uid('sec'), title: '一、单项选择题', desc: '', blocks: [], questions: [] });
        dirty(); render(); break;

      /* ---------- 题目 ---------- */
      case 'add-q':
        sec().questions.push(newQuestion(btn.getAttribute('data-type')));
        dirty(); render(); break;
      case 'q-type': {
        var type = btn.getAttribute('data-type');
        var q = qst();
        if (q.type === type) return;
        if (!confirm('切换题型会重置该题的部分设置（选项/填空/上传配置），继续？')) return;
        var nq = newQuestion(type);
        nq.id = q.id; nq.stem = q.stem; nq.score = q.score; nq.topic = q.topic;
        nq.blocks = q.blocks; nq.explain = q.explain;
        if ((type === 'single' || type === 'multiple') && q.options.length) nq.options = q.options;
        if (type === 'fill' && q.blanks.length) nq.blanks = q.blanks;
        p.sections[si].questions[qi] = nq;
        dirty(); render(); break;
      }
      case 'q-dup': {
        var copy = JSON.parse(JSON.stringify(qst()));
        copy.id = uid('q');
        (copy.blocks || []).forEach(function (x) { x.id = uid('b'); });
        sec().questions.splice(qi + 1, 0, copy);
        dirty(); render(); break;
      }
      case 'q-up':
        if (qi > 0) { var qq = sec().questions.splice(qi, 1)[0]; sec().questions.splice(qi - 1, 0, qq); dirty(); render(); }
        break;
      case 'q-down':
        if (qi < sec().questions.length - 1) { var q2 = sec().questions.splice(qi, 1)[0]; sec().questions.splice(qi + 1, 0, q2); dirty(); render(); }
        break;
      case 'q-del':
        if (!confirm('删除第 ' + (qi + 1) + ' 题？')) return;
        sec().questions.splice(qi, 1);
        dirty(); render(); break;
      case 'q-preview': previewQuestion(qst()); break;

      /* ---------- 选项 ---------- */
      case 'opt-correct': {
        var q3 = qst();
        var key = q3.options[oi].key;
        if (q3.type === 'multiple') {
          var idx = q3.answer.indexOf(key);
          if (idx >= 0) q3.answer.splice(idx, 1); else q3.answer.push(key);
          q3.answer.sort();
        } else {
          q3.answer = [key];
        }
        dirty(); render(); break;
      }
      case 'opt-add': {
        var q4 = qst();
        var nextKey = String.fromCharCode(65 + q4.options.length);
        if (q4.options.length >= 8) { EX.toast('最多 8 个选项', 2400, true); return; }
        q4.options.push({ key: nextKey, text: '' });
        dirty(); render(); break;
      }
      case 'opt-del': {
        var q5 = qst();
        if (q5.options.length <= 2) { EX.toast('至少保留 2 个选项', 2400, true); return; }
        q5.options.splice(oi, 1);
        q5.options.forEach(function (o, i) { o.key = String.fromCharCode(65 + i); });
        q5.answer = q5.answer.filter(function (k) { return q5.options.some(function (o) { return o.key === k; }); });
        dirty(); render(); break;
      }

      /* ---------- 填空 ---------- */
      case 'bl-add': {
        var q6 = qst();
        q6.blanks.push({ id: 'bl' + (q6.blanks.length + 1), answer: '', accept: [], match: 'trim', tolerance: 0, width: 10, hint: '' });
        dirty(); render(); break;
      }
      case 'bl-del': {
        var q7 = qst();
        q7.blanks.splice(bi, 1);
        if (!q7.blanks.length) q7.blanks.push({ id: 'bl1', answer: '', accept: [], match: 'trim', tolerance: 0, width: 10, hint: '' });
        dirty(); render(); break;
      }
      case 'bl-insert': {
        var q8 = qst();
        q8.stem = (q8.stem || '') + ' {{}}';
        if (q8.blanks.length < (String(q8.stem).match(/\{\{/g) || []).length) {
          q8.blanks.push({ id: 'bl' + (q8.blanks.length + 1), answer: '', accept: [], match: 'trim', tolerance: 0, width: 10, hint: '' });
        }
        dirty(); render(); break;
      }

      /* ---------- 素材块 ---------- */
      case 'blk-add': {
        var target = btn.getAttribute('data-target');
        var btype = btn.getAttribute('data-btype');
        var list = getBlockList(target, si, qi);
        if (!list) return;
        if (btype === 'image' || btype === 'audio' || btype === 'video' || btype === 'file') {
          var accept = btype === 'image' ? 'image/*' : (btype === 'audio' ? 'audio/*' : (btype === 'video' ? 'video/*' : ''));
          pickFile(accept, function (f) {
            list.push({ id: uid('b'), type: btype, file: f.file, name: f.name, size: f.size, caption: '' });
            dirty(); render();
            EX.toast('已插入' + ({ image: '图片', audio: '音频', video: '视频', file: '附件' }[btype]));
          });
        } else {
          list.push(newBlock(btype));
          dirty(); render();
        }
        break;
      }
      case 'blk-del': {
        var l1 = findByCard(btn);
        if (l1) { l1.splice(bi, 1); dirty(); render(); }
        break;
      }
      case 'blk-up': {
        var l2 = findByCard(btn);
        if (l2 && bi > 0) { var it = l2.splice(bi, 1)[0]; l2.splice(bi - 1, 0, it); dirty(); render(); }
        break;
      }
      case 'blk-down': {
        var l3 = findByCard(btn);
        if (l3 && bi < l3.length - 1) { var it2 = l3.splice(bi, 1)[0]; l3.splice(bi + 1, 0, it2); dirty(); render(); }
        break;
      }
      case 'blk-tpl': {
        var l4 = findByCard(btn);
        if (l4 && l4[bi]) { l4[bi].code = CHART_TPL; dirty(); render(); }
        break;
      }
      case 'blk-reup': {
        var l5 = findByCard(btn);
        if (!l5 || !l5[bi]) return;
        var bb = l5[bi];
        var acc2 = bb.type === 'image' ? 'image/*' : (bb.type === 'audio' ? 'audio/*' : (bb.type === 'video' ? 'video/*' : ''));
        pickFile(acc2, function (f) {
          bb.file = f.file; bb.name = f.name; bb.size = f.size;
          dirty(); render();
        });
        break;
      }
    }
  }

  /** 从块的 DOM 位置反查它属于哪个列表 */
  function findByCard(btn) {
    var card = btn.closest('.blk-ed');
    if (!card) return null;
    var qEd = card.closest('.q-ed');
    if (qEd) {
      var si = parseInt(qEd.getAttribute('data-si'), 10);
      var qi = parseInt(qEd.getAttribute('data-qi'), 10);
      return M.paper.sections[si].questions[qi].blocks;
    }
    var secEd = card.closest('.ed-sec[data-si]');
    if (secEd && card.closest('.ed-sec-body')) {
      var si2 = parseInt(secEd.getAttribute('data-si'), 10);
      var secB = M.paper.sections[si2];
      // 卷首说明在第一个 .ed-sec（没有 data-si）
      return secB.blocks;
    }
    return M.paper.intro;
  }

  /* ---------------------------- 上传 ---------------------------- */

  function pickFile(accept, cb) {
    var inp = document.createElement('input');
    inp.type = 'file';
    if (accept) inp.accept = accept;
    inp.style.display = 'none';
    document.body.appendChild(inp);
    inp.addEventListener('change', function () {
      var f = inp.files && inp.files[0];
      document.body.removeChild(inp);
      if (f) uploadOne(f, cb);
    });
    inp.click();
  }

  function uploadOne(file, cb) {
    var fd = new FormData();
    fd.append('files', file, file.name);
    EX.toast('正在上传 ' + file.name + ' …', 6000);
    fetch('/api/admin/upload?token=' + encodeURIComponent(M.token), { method: 'POST', body: fd })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { if (!r.ok) throw new Error(d.error || '上传失败'); return d; }); })
      .then(function (d) {
        if (!d.files || !d.files.length) throw new Error('上传失败');
        EX.toast('上传完成');
        cb(d.files[0]);
      })
      .catch(function (e) { EX.toast(e.message, 3200, true); });
  }

  /* ---------------------------- 预览 ---------------------------- */

  function previewQuestion(q) {
    var item = { q: q, no: 1, sectionTitle: '题目预览' };
    var html = '<div class="modal-mask"><div class="modal wide">' +
      '<h3>题目预览 <span class="tag">' + TYPE_LABEL[q.type] + '</span></h3>' +
      '<div class="qcard" style="box-shadow:none;border:1px solid #eef2f7">' + questionHtmlForPreview(item) + '</div>' +
      '<div class="acts"><button class="btn" data-close>关闭</button></div></div></div>';
    showModal(html);
  }

  function questionHtmlForPreview(item) {
    var q = item.q;
    var stem = EX.stemHtml(q);
    var html = '<div class="qhead"><span class="qno">' + item.no + '</span>' +
      '<span class="qsec">' + esc(item.sectionTitle) + '</span>' +
      '<span class="tag">' + q.score + ' 分</span></div>';
    html += EX.blocksHtml(q.blocks);
    html += '<div class="qstem">' + stem.html + '</div>';
    if (q.type === 'fill' && stem.markers === 0) {
      html += '<div class="fill-list">' + (q.blanks || []).map(function (b, i) {
        return '<div class="fill-row"><span class="k">第 ' + (i + 1) + ' 空</span><input class="input" style="max-width:280px" placeholder="' + esc(b.hint || '') + '" disabled></div>';
      }).join('') + '</div>';
    }
    if (q.type === 'single' || q.type === 'multiple') {
      html += '<div class="opts">' + (q.options || []).map(function (o) {
        var on = (q.answer || []).indexOf(o.key) >= 0;
        return '<div class="opt' + (on ? ' right' : '') + '"><div class="key">' + esc(o.key) + '</div><div class="txt">' + EX.richText(o.text) + '</div></div>';
      }).join('') + '</div>';
    }
    if (q.type === 'file') {
      html += '<div class="upload-box"><span class="big">⬆</span>学生在这里选择或拖入文件</div>';
    }
    if (q.explain) html += '<div class="hint" style="margin-top:12px">解析：' + EX.richText(q.explain) + '</div>';
    html += '<div class="hint" style="margin-top:10px;color:#16a34a">正确答案：' +
      ((q.type === 'single' || q.type === 'multiple') ? ((q.answer || []).join('') || '未设置')
        : (q.type === 'fill' ? (q.blanks || []).map(function (b) { return b.answer || '—'; }).join(' | ') : '教师评阅')) + '</div>';
    return html;
  }

  function preview() {
    var p = M.paper;
    var list = flatten(p);
    var html = '<div class="modal-mask"><div class="modal wide" style="max-width:900px">' +
      '<h3>' + esc(p.title) + '　<span class="tag">' + list.length + ' 题</span></h3>' +
      '<div style="max-height:70vh;overflow:auto;background:#f7f9fc;padding:12px;border-radius:10px">' +
      (p.intro && p.intro.length ? '<div class="scroll-q">' + EX.blocksHtml(p.intro) + '</div>' : '') +
      list.map(function (x) {
        return '<div class="scroll-q">' + questionHtmlForPreview(x) + '</div>';
      }).join('') +
      '</div><div class="acts"><button class="btn" data-close>关闭</button></div></div></div>';
    showModal(html);
  }

  function showModal(html) {
    var root = $('modalRoot');
    root.innerHTML = html;
    var mask = root.querySelector('.modal-mask');
    if (!mask) return;
    mask.addEventListener('click', function (e) {
      if (e.target === mask || e.target.closest('[data-close]')) root.innerHTML = '';
    });
    EX.enhance(mask);
  }

  /* ---------------------------- 对外 ---------------------------- */

  function mount(root, paper, opts) {
    M.root = root;
    M.paper = paper;
    M.opts = opts || {};
    M.token = M.opts.token || '';
    M.dirty = false;
    render();
    try { root.scrollTop = 0; } catch (e) { }
  }

  function isDirty() { return M.dirty; }
  function markClean() { markSaved(); }
  function getPaper() { return M.paper; }
  function setPaper(p) { M.paper = p; M.dirty = false; render(); }

  global.PaperEditor = {
    mount: mount,
    isDirty: isDirty,
    markClean: markClean,
    getPaper: getPaper,
    setPaper: setPaper,
    rerender: render,
    newQuestion: newQuestion,
    uid: uid
  };
})(window);
