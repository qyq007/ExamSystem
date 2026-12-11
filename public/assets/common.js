/* ============================================================
 * 公共工具 + 富内容渲染
 * 学生端、教师端共用（普通脚本，非模块，兼容老浏览器）
 * ============================================================ */
(function (global) {
  'use strict';

  function $(id) { return typeof id === 'string' ? document.getElementById(id) : id; }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  var toastTimer = null;
  function toast(msg, ms, isErr) {
    var el = $('toast');
    if (!el) { el = document.createElement('div'); el.id = 'toast'; el.className = 'toast'; document.body.appendChild(el); }
    el.textContent = msg;
    el.className = 'toast show' + (isErr ? ' err' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.className = 'toast' + (isErr ? ' err' : ''); }, ms || 2400);
  }

  /** 统一 API 请求；失败抛出 Error(消息) */
  function api(method, url, body, opts) {
    opts = opts || {};
    var opt = { method: method, headers: {} };
    if (body !== undefined && body !== null) {
      opt.headers['Content-Type'] = 'application/json';
      opt.body = JSON.stringify(body);
    }
    if (opts.token) opt.headers['x-admin-token'] = opts.token;
    return fetch(url, opt).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok) {
          var err = new Error(data.error || ('请求失败 ' + res.status));
          err.status = res.status;
          err.data = data;
          throw err;
        }
        return data;
      });
    });
  }

  function fmtHMS(sec) {
    sec = Math.max(0, Math.floor(Number(sec) || 0));
    var h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60), s = sec % 60;
    var p = function (n) { return n < 10 ? '0' + n : '' + n; };
    return h > 0 ? p(h) + ':' + p(m) + ':' + p(s) : p(m) + ':' + p(s);
  }

  function timeAgo(ts) {
    if (!ts) return '—';
    var d = Math.floor((Date.now() - ts) / 1000);
    if (d < 5) return '刚刚';
    if (d < 60) return d + ' 秒前';
    if (d < 3600) return Math.floor(d / 60) + ' 分钟前';
    if (d < 86400) return Math.floor(d / 3600) + ' 小时前';
    return new Date(ts).toLocaleString('zh-CN');
  }

  function fmtBytes(n) {
    n = Number(n) || 0;
    if (n < 1024) return n + ' B';
    if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
    if (n < 1073741824) return (n / 1048576).toFixed(1) + ' MB';
    return (n / 1073741824).toFixed(2) + ' GB';
  }

  function fmtTime(ts) {
    if (!ts) return '—';
    var d = new Date(ts);
    var p = function (n) { return n < 10 ? '0' + n : '' + n; };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  /* ---------------------------- 轻量 Markdown ---------------------------- */

  /** 行内格式：粗体、斜体、行内代码、链接（先转义再替换，避免 XSS） */
  function mdInline(s) {
    s = esc(s);
    s = s.replace(/`([^`\n]+)`/g, '<code>$1</code>');
    s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/(^|[\s（(])\*([^*\n]+)\*/g, '$1<em>$2</em>');
    s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
    return s;
  }

  function richText(text) {
    return mdInline(text).replace(/\n/g, '<br>');
  }

  /* ---------------------------- 富内容块 ---------------------------- */

  function fileUrl(name, download) {
    return '/files/' + encodeURIComponent(name) + (download ? '?download=1' : '');
  }

  function blockHtml(b) {
    if (!b || !b.type) return '';
    if (b.type === 'text') {
      return '<div class="blk blk-text">' + richText(b.text || '') + '</div>';
    }
    if (b.type === 'code') {
      return '<div class="blk blk-code">' +
        '<span class="lang">' + esc(b.lang || 'text') + '</span>' +
        '<button class="btn xs copy-code" type="button" data-copy style="position:absolute;right:10px;bottom:8px;opacity:.75">复制</button>' +
        '<pre>' + esc(b.code || '') + '</pre>' +
        (b.caption ? '<div class="cap small muted" style="margin-top:4px">' + richText(b.caption) + '</div>' : '') +
        '</div>';
    }
    if (b.type === 'mermaid') {
      return '<div class="blk blk-chart">' +
        '<div class="mermaid-src" style="display:none">' + esc(b.code || '') + '</div>' +
        '<div class="mermaid-out muted small">流程图渲染中…</div>' +
        (b.caption ? '<div class="cap">' + esc(b.caption) + '</div>' : '') +
        '</div>';
    }
    if (b.type === 'image') {
      return '<div class="blk blk-image">' +
        '<img src="' + fileUrl(b.file) + '" alt="' + esc(b.caption || b.name || '') + '" loading="lazy">' +
        (b.caption ? '<div class="cap">' + esc(b.caption) + '</div>' : '') +
        '</div>';
    }
    if (b.type === 'audio') {
      return '<div class="blk blk-media">' +
        '<audio controls preload="metadata" src="' + fileUrl(b.file) + '"></audio>' +
        '<div class="cap">' + esc(b.caption || b.name || '音频') + '</div>' +
        '</div>';
    }
    if (b.type === 'video') {
      return '<div class="blk blk-media">' +
        '<video controls preload="metadata" playsinline src="' + fileUrl(b.file) + '"></video>' +
        '<div class="cap">' + esc(b.caption || b.name || '视频') + '</div>' +
        '</div>';
    }
    // file
    return '<div class="blk"><a class="blk-file" href="' + fileUrl(b.file, true) + '" download>' +
      '<span class="tag gray">附件</span>' +
      '<span class="fname">' + esc(b.caption || b.name || b.file) + '</span>' +
      '<span class="fsize">' + (b.size ? fmtBytes(b.size) : '下载') + '</span>' +
      '</a></div>';
  }

  function blocksHtml(list) {
    if (!list || !list.length) return '';
    return list.map(blockHtml).join('');
  }

  /** 题干：填空题把 {{}} 换成输入框（值由调用方填充） */
  function stemHtml(q) {
    var text = String(q.stem || '');
    var parts = text.split(/(\{\{[^}]*\}\})/g);
    var idx = 0, out = '', markers = 0;
    parts.forEach(function (part) {
      if (/^\{\{/.test(part)) {
        var b = (q.blanks || [])[idx] || {};
        var w = Math.max(4, Number(b.width) || 10);
        out += '<span class="blank" data-i="' + idx + '">' +
          '<span class="bno">' + (idx + 1) + '</span>' +
          '<input type="text" data-blank="' + idx + '" autocomplete="off" spellcheck="false" ' +
          'style="width:' + (w * 14) + 'px" placeholder="' + esc(b.hint || '') + '"' +
          (b.hint ? ' title="' + esc(b.hint) + '"' : '') + '>' +
          '</span>';
        idx++; markers++;
      } else {
        out += richText(part);
      }
    });
    // 有标记但题里配置的空更多：补在末尾
    if (markers > 0 && (q.blanks || []).length > markers) {
      for (var i = markers; i < q.blanks.length; i++) {
        var bb = q.blanks[i] || {};
        out += '<br><span class="blank" data-i="' + i + '"><span class="bno">' + (i + 1) + '</span>' +
          '<input type="text" data-blank="' + i + '" style="width:' + (Math.max(4, bb.width || 10) * 14) + 'px"></span>';
      }
    }
    return { html: out, markers: markers };
  }

  /* ---------------------------- 增强：mermaid / 灯箱 / 复制 ---------------------------- */

  var mermaidSeq = 0;
  var mermaidReady = false;

  function initMermaid() {
    if (mermaidReady || !global.mermaid) return;
    try {
      global.mermaid.initialize({
        startOnLoad: false,
        theme: 'neutral',
        securityLevel: 'loose',
        fontFamily: '"Microsoft YaHei","PingFang SC","Noto Sans CJK SC",sans-serif',
        flowchart: { htmlLabels: true, curve: 'basis', useMaxWidth: true },
        sequence: { useMaxWidth: true },
        gantt: { useMaxWidth: true }
      });
      mermaidReady = true;
    } catch (e) { }
  }

  function renderCharts(root) {
    var nodes = $$('.blk-chart', root);
    if (!nodes.length) return;
    if (!global.mermaid) {
      nodes.forEach(function (n) {
        var out = n.querySelector('.mermaid-out');
        if (out) out.textContent = '（流程图组件未加载，下面显示原始内容）';
        var src = n.querySelector('.mermaid-src');
        if (src && out) {
          var pre = document.createElement('pre');
          pre.className = 'code';
          pre.textContent = src.textContent;
          n.insertBefore(pre, out);
        }
      });
      return;
    }
    initMermaid();
    nodes.forEach(function (n) {
      if (n.getAttribute('data-done')) return;
      n.setAttribute('data-done', '1');
      var src = n.querySelector('.mermaid-src');
      var out = n.querySelector('.mermaid-out');
      var code = src ? src.textContent : '';
      var id = 'mmd_' + (++mermaidSeq) + '_' + Date.now().toString(36);
      try {
        var done = function (svg) {
          if (!svg) return;
          if (out) { out.innerHTML = svg; out.className = 'mermaid-out'; }
        };
        var res = global.mermaid.render(id, code, done);
        if (res && typeof res.then === 'function') {
          res.then(function (svg) { done(svg); }).catch(function (e) { showChartError(n, code, e); });
        }
      } catch (e) {
        showChartError(n, code, e);
      }
    });
  }

  function showChartError(n, code, e) {
    var out = n.querySelector('.mermaid-out');
    if (!out) return;
    out.className = 'mermaid-out';
    out.innerHTML = '<div class="hint" style="color:#dc2626">流程图语法有误：' + esc(e && e.message ? e.message : e) + '</div>' +
      '<pre class="code" style="text-align:left">' + esc(code) + '</pre>';
  }

  function bindLightbox(root) {
    $$('img', root).forEach(function (img) {
      if (img.getAttribute('data-lb')) return;
      img.setAttribute('data-lb', '1');
      if (!img.closest('.blk-image')) return;
      img.addEventListener('click', function () {
        var box = document.createElement('div');
        box.className = 'lightbox';
        box.innerHTML = '<img src="' + img.src + '" alt="">';
        box.addEventListener('click', function () { box.remove(); });
        document.body.appendChild(box);
      });
    });
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text);
    }
    return new Promise(function (resolve, reject) {
      try {
        var ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
        resolve();
      } catch (e) { reject(e); }
    });
  }

  function bindCopy(root) {
    $$('[data-copy]', root).forEach(function (btn) {
      if (btn.getAttribute('data-copy-bound')) return;
      btn.setAttribute('data-copy-bound', '1');
      btn.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        var block = btn.closest('.blk-code');
        var pre = block ? block.querySelector('pre') : null;
        if (!pre) return;
        copyText(pre.textContent).then(function () { toast('已复制代码'); })
          .catch(function () { toast('复制失败，请手动选择', 2400, true); });
      });
    });
  }

  /** 统一增强：渲染流程图、绑定灯箱与复制 */
  function enhance(root) {
    root = root || document;
    renderCharts(root);
    bindLightbox(root);
    bindCopy(root);
  }

  /* ---------------------------- 题目类型 ---------------------------- */

  var TYPE_NAME = { single: '单选题', multiple: '多选题', fill: '填空题', file: '文件题' };
  var TYPE_COLOR = { single: '', multiple: 'ok', fill: 'warn', file: 'gray' };

  global.EX = {
    $: $, $$: $$, esc: esc, toast: toast, api: api,
    fmtHMS: fmtHMS, timeAgo: timeAgo, fmtBytes: fmtBytes, fmtTime: fmtTime,
    mdInline: mdInline, richText: richText,
    blockHtml: blockHtml, blocksHtml: blocksHtml, stemHtml: stemHtml,
    enhance: enhance, copyText: copyText,
    fileUrl: fileUrl,
    TYPE_NAME: TYPE_NAME, TYPE_COLOR: TYPE_COLOR
  };
})(window);
