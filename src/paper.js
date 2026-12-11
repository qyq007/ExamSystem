'use strict';
/**
 * 试卷模型 / 校验 / 公开视图 / Markdown 互转
 * ------------------------------------------------------------
 * 一份试卷 paper：
 * {
 *   id, title, intro:[block], updatedAt,
 *   sections: [ { id, title, desc, blocks:[block], questions:[question] } ]
 * }
 *
 * 题目 question：
 * {
 *   id, type: 'single' | 'multiple' | 'fill' | 'file',
 *   score, topic, stem, blocks:[block], options:[{key,text}],
 *   answer:['B'], blanks:[{...}], explain, fileCfg:{maxFiles,maxMB}
 * }
 *
 * 富内容块 block（题干与材料里都能用）：
 *   { type:'text',    text }
 *   { type:'image',   file, name, caption }
 *   { type:'code',    lang, code }
 *   { type:'mermaid', code, caption }     // 流程图 / 时序图
 *   { type:'audio',   file, name }
 *   { type:'video',   file, name }
 *   { type:'file',    file, name, size }  // 可下载附件
 */
const util = require('./util');

const TYPES = ['single', 'multiple', 'fill', 'file'];
const BLOCK_TYPES = ['text', 'image', 'code', 'mermaid', 'audio', 'video', 'file'];
const MATCH_MODES = ['trim', 'exact', 'number', 'regex', 'contains'];

function str(v, d) {
  return typeof v === 'string' ? v : (v == null ? (d || '') : String(v));
}

function num(v, d) {
  const n = Number(v);
  return isFinite(n) ? n : d;
}

/** 规范化一个内容块 */
function normalizeBlock(b, seen) {
  if (!b || typeof b !== 'object') return null;
  let type = BLOCK_TYPES.indexOf(b.type) >= 0 ? b.type : 'text';
  const out = { id: b.id || util.id('b'), type: type };
  if (type === 'text') {
    out.text = str(b.text);
    if (!out.text.trim()) return null;
  } else if (type === 'code' || type === 'mermaid') {
    out.code = str(b.code);
    if (!out.code.trim()) return null;
    if (type === 'code') out.lang = str(b.lang, 'text') || 'text';
    if (b.caption) out.caption = str(b.caption);
  } else {
    out.file = str(b.file);
    out.name = util.safeName(b.name || b.file || '', '附件');
    if (b.caption) out.caption = str(b.caption);
    if (b.size) out.size = num(b.size, 0);
    if (!out.file) return null;
  }
  return out;
}

function normalizeBlocks(list) {
  if (!Array.isArray(list)) return [];
  return list.map(function (b) { return normalizeBlock(b); }).filter(Boolean);
}

function normalizeOptions(list) {
  const out = [];
  const arr = Array.isArray(list) ? list : [];
  arr.forEach(function (o, i) {
    if (o == null) return;
    let key, text;
    if (typeof o === 'string') { key = String.fromCharCode(65 + out.length); text = o; }
    else if (Array.isArray(o)) { key = str(o[0], String.fromCharCode(65 + i)).toUpperCase(); text = str(o[1]); }
    else { key = str(o.key, String.fromCharCode(65 + out.length)).toUpperCase(); text = str(o.text); }
    key = key.replace(/[^A-Z]/g, '').slice(0, 1) || String.fromCharCode(65 + out.length);
    // 保证唯一
    while (out.some(function (x) { return x.key === key; })) {
      key = String.fromCharCode(key.charCodeAt(0) + 1);
    }
    out.push({ key: key, text: text });
  });
  return out;
}

function normalizeBlanks(list) {
  if (!Array.isArray(list)) return [];
  return list.map(function (b, i) {
    b = b || {};
    let accept = [];
    if (Array.isArray(b.accept)) accept = b.accept.map(function (x) { return str(x); });
    else if (typeof b.accept === 'string' && b.accept.trim()) accept = b.accept.split('\n');
    const answer = str(b.answer);
    // 答案里用 | 分隔多个等价答案
    const alts = [];
    if (answer.indexOf('|') >= 0) {
      answer.split('|').forEach(function (x) {
        const t = x.trim();
        if (t) alts.push(t);
      });
    }
    accept = accept.map(function (x) { return x.trim(); }).filter(Boolean).concat(alts);
    const mode = MATCH_MODES.indexOf(b.match) >= 0 ? b.match : 'trim';
    return {
      id: b.id || ('bl' + (i + 1)),
      answer: answer,
      accept: accept,
      match: mode,
      tolerance: num(b.tolerance, 0),
      width: util.clamp(num(b.width, 10), 4, 60),
      hint: str(b.hint)
    };
  });
}

/** 规范化一道题 */
function normalizeQuestion(q, fallbackNo) {
  q = q || {};
  const type = TYPES.indexOf(q.type) >= 0 ? q.type : 'single';
  const out = {
    id: q.id || util.id('q'),
    type: type,
    score: Math.max(0, num(q.score, 2)),
    topic: str(q.topic),
    stem: str(q.stem),
    blocks: normalizeBlocks(q.blocks),
    options: [],
    answer: [],
    blanks: [],
    explain: str(q.explain)
  };
  if (type === 'single' || type === 'multiple') {
    out.options = normalizeOptions(q.options);
    const keys = out.options.map(function (o) { return o.key; });
    let ans = [];
    if (Array.isArray(q.answer)) ans = q.answer;
    else if (typeof q.answer === 'string') {
      ans = q.answer.toUpperCase().replace(/[^A-Z]/g, '').split('');
    }
    ans = ans.map(function (x) { return str(x).toUpperCase().slice(0, 1); })
      .filter(function (x) { return keys.indexOf(x) >= 0; });
    out.answer = type === 'single' ? ans.slice(0, 1) : ans.filter(function (x, i) { return ans.indexOf(x) === i; }).sort();
  } else if (type === 'fill') {
    out.blanks = normalizeBlanks(q.blanks);
    if (!out.blanks.length) out.blanks = [{ id: 'bl1', answer: '', accept: [], match: 'trim', tolerance: 0, width: 10, hint: '' }];
  } else if (type === 'file') {
    out.fileCfg = {
      maxFiles: util.clamp(num(q.fileCfg && q.fileCfg.maxFiles, 3), 1, 20),
      maxMB: util.clamp(num(q.fileCfg && q.fileCfg.maxMB, 20), 1, 500),
      types: str(q.fileCfg && q.fileCfg.types) // 例如 ".pdf,.docx,image/*"
    };
  }
  if (fallbackNo) out._no = fallbackNo;
  return out;
}

/** 规范化一份试卷 */
function normalizePaper(raw) {
  raw = raw || {};
  const paper = {
    id: str(raw.id) || util.id('paper'),
    title: str(raw.title, '未命名试卷') || '未命名试卷',
    intro: normalizeBlocks(raw.intro),
    note: str(raw.note),
    updatedAt: num(raw.updatedAt, util.now()),
    sections: []
  };
  const secs = Array.isArray(raw.sections) ? raw.sections : [];
  secs.forEach(function (s, i) {
    s = s || {};
    paper.sections.push({
      id: s.id || util.id('sec'),
      title: str(s.title) || ('第 ' + (i + 1) + ' 大题'),
      desc: str(s.desc),
      blocks: normalizeBlocks(s.blocks),
      questions: (Array.isArray(s.questions) ? s.questions : []).map(function (q) {
        return normalizeQuestion(q);
      })
    });
  });
  if (!paper.sections.length) {
    paper.sections.push({ id: util.id('sec'), title: '一、单项选择题', desc: '', blocks: [], questions: [] });
  }
  // 保证题目 ID 唯一
  const seen = {};
  paper.sections.forEach(function (s) {
    s.questions.forEach(function (q) {
      if (seen[q.id]) q.id = util.id('q');
      seen[q.id] = 1;
    });
  });
  return paper;
}

/** 展平：带题号（按出现顺序自动编号） */
function flatten(paper) {
  const list = [];
  (paper.sections || []).forEach(function (s, si) {
    (s.questions || []).forEach(function (q) {
      list.push({
        q: q,
        no: list.length + 1,
        sectionIndex: si,
        sectionTitle: s.title,
        section: s
      });
    });
  });
  return list;
}

function stats(paper) {
  const list = flatten(paper);
  const full = list.reduce(function (a, x) { return a + (Number(x.q.score) || 0); }, 0);
  const byType = { single: 0, multiple: 0, fill: 0, file: 0 };
  list.forEach(function (x) { byType[x.q.type] = (byType[x.q.type] || 0) + 1; });
  return { totalQuestions: list.length, fullScore: Math.round(full * 100) / 100, byType: byType };
}

/** 校验，返回给编辑器的提示 */
function validate(paper) {
  const errors = [];
  const warnings = [];
  if (!paper.title || !paper.title.trim()) errors.push('试卷标题不能为空');
  const list = flatten(paper);
  if (!list.length) errors.push('试卷里还没有题目');
  list.forEach(function (x) {
    const q = x.q;
    const tag = '第 ' + x.no + ' 题';
    if (!q.stem.trim() && !q.blocks.length) errors.push(tag + '：题干不能为空');
    if (!(Number(q.score) > 0)) warnings.push(tag + '：分值应大于 0');
    if (q.type === 'single' || q.type === 'multiple') {
      if (q.options.length < 2) errors.push(tag + '：至少需要 2 个选项');
      if (!q.answer.length) errors.push(tag + '：还没有设置正确答案');
      if (q.type === 'single' && q.answer.length > 1) errors.push(tag + '：单选题只能有一个正确答案');
    }
    if (q.type === 'fill') {
      const markers = countBlankMarkers(q.stem);
      if (markers > 0 && markers !== q.blanks.length) {
        warnings.push(tag + '：题干里有 ' + markers + ' 个填空标记，但配置了 ' + q.blanks.length + ' 个空');
      }
      if (markers === 0) warnings.push(tag + '：题干里没有 {{}} 标记，填空题将按顺序显示在题干下方');
      q.blanks.forEach(function (b, i) {
        if (!b.answer && !b.accept.length) errors.push(tag + '：第 ' + (i + 1) + ' 个空还没有答案');
        if (b.match === 'regex') {
          try { new RegExp(b.answer); } catch (e) { errors.push(tag + '：第 ' + (i + 1) + ' 个空的正则不合法'); }
        }
      });
    }
  });
  return { ok: errors.length === 0, errors: errors, warnings: warnings };
}

function countBlankMarkers(stem) {
  const m = String(stem || '').match(/\{\{[^}]*\}\}/g);
  return m ? m.length : 0;
}

/** 去掉答案，给学生看 */
function publicPaper(paper, withAnswers) {
  const p = JSON.parse(JSON.stringify(paper));
  flatten(p).forEach(function (x) {
    const q = x.q;
    if (!withAnswers) {
      delete q.explain;
      if (q.type === 'single' || q.type === 'multiple') q.answer = [];
      if (q.type === 'fill') {
        q.blanks = q.blanks.map(function (b) {
          return { id: b.id, width: b.width, hint: b.hint, match: b.match };
        });
      }
    }
  });
  return p;
}

/** 收集试卷引用到的附件文件名 */
function collectAssets(paper) {
  const set = {};
  function add(b) {
    if (!b) return;
    if (b.file) set[b.file] = 1;
    if (b.type === 'text' && b.text) {
      // 文本里可能内联了 /files/xxx
      const m = b.text.match(/\/files\/([A-Za-z0-9_.\-]+)/g);
      if (m) m.forEach(function (s) { set[s.replace('/files/', '')] = 1; });
    }
  }
  (paper.intro || []).forEach(add);
  (paper.sections || []).forEach(function (s) {
    (s.blocks || []).forEach(add);
    (s.questions || []).forEach(function (q) {
      (q.blocks || []).forEach(add);
    });
  });
  return Object.keys(set);
}

/* ============================================================
 * Markdown 互转（轻量格式，方便用 VS Code / 记事本直接写题）
 * ============================================================ */

const RE_Q_HEAD = /^(#{3,4})\s*(?:第\s*)?(\d+)\s*[.、．)）]\s*(.*)$/;
const RE_GROUP = /^#{3}\s*【材料[^】]*】\s*(.*)$/;
const RE_SECTION = /^##\s+(.*)$/;
const RE_OPTION = /^([A-Ha-h])\s*[.、．:：)）]\s*(.*)$/;

function fenceOf(text) {
  return '```';
}

/**
 * 解析 Markdown 试卷
 * 支持旧版格式：`### 1. 题干` + `A. 选项` + `答案: B`，以及扩展块（图片/代码/音视频/附件）
 */
function parseMarkdown(md, opts) {
  opts = opts || {};
  const lines = String(md || '').replace(/\r\n?/g, '\n').split('\n');
  const paper = {
    id: opts.id || util.id('paper'),
    title: opts.title || '',
    intro: [],
    sections: [],
    updatedAt: util.now()
  };
  let sec = null;
  let cur = null;          // 正在编辑的题
  let mode = '';           // answer / topic / explain / stem / sectionDesc
  let pendingBlocks = [];  // 题目前的材料块
  let fence = null;        // {lang, lines}
  let introLines = [];
  let secDescLines = [];

  function ensureSec() {
    if (!sec) {
      sec = { id: util.id('sec'), title: '题目', desc: '', blocks: pendingBlocks, questions: [] };
      pendingBlocks = [];
      paper.sections.push(sec);
    }
    return sec;
  }
  function flushBlocks(target) {
    if (!target) return;
    (target.blocks || (target.blocks = [])).push.apply(target.blocks, pendingBlocks);
    pendingBlocks = [];
  }
  function closeQuestion() {
    if (!cur) return;
    cur.stem = cur.stem.trim();
    cur.blocks = cur.blocks.concat(pendingBlocks);
    pendingBlocks = [];
    cur.explain = cur.explain.trim();
    // 选项文本收尾
    cur.options.forEach(function (o) { o.text = o.text.trim(); });
    ensureSec().questions.push(normalizeQuestion(cur));
    cur = null;
    mode = '';
  }

  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];

    // 代码围栏
    const fm = /^\s*```+\s*([A-Za-z0-9+#._-]*)\s*$/.exec(line);
    if (fm) {
      if (!fence) {
        fence = { lang: fm[1] || 'text', lines: [] };
      } else {
        const code = fence.lines.join('\n');
        if (cur) cur.blocks.push({ id: util.id('b'), type: 'code', lang: fence.lang, code: code });
        else if (sec) sec.blocks.push({ id: util.id('b'), type: 'code', lang: fence.lang, code: code });
        else introLines.push('```' + fence.lang + '\n' + code + '\n```');
        fence = null;
      }
      continue;
    }
    if (fence) { fence.lines.push(line); continue; }

    if (/^\s*---+\s*$/.test(line)) { closeQuestion(); continue; }

    // 一级标题
    let m = /^#\s+(.+)$/.exec(line);
    if (m && !paper.title) { paper.title = m[1].trim(); continue; }

    // 二级：大题
    m = RE_SECTION.exec(line);
    if (m) {
      closeQuestion();
      if (sec) flushBlocks(sec);
      sec = { id: util.id('sec'), title: m[1].trim(), desc: '', blocks: [], questions: [] };
      paper.sections.push(sec);
      secDescLines = [];
      mode = 'sectionDesc';
      continue;
    }

    // 材料组
    m = RE_GROUP.exec(line);
    if (m) {
      closeQuestion();
      if (sec) flushBlocks(sec);
      sec = { id: util.id('sec'), title: '材料 · ' + (m[1].trim() || '阅读材料'), desc: '', blocks: pendingBlocks, questions: [] };
      pendingBlocks = [];
      paper.sections.push(sec);
      mode = 'sectionDesc';
      continue;
    }

    // 题目
    m = RE_Q_HEAD.exec(line);
    if (m) {
      closeQuestion();
      ensureSec();
      cur = {
        id: util.id('q'), type: 'single', score: opts.defaultScore || 2, topic: '',
        stem: m[3] || '', blocks: [], options: [], answer: [], blanks: [], explain: ''
      };
      mode = 'stem';
      continue;
    }

    if (cur) {
      // 选项
      const om = RE_OPTION.exec(line);
      if (om && mode !== 'code') {
        cur.options.push({ key: om[1].toUpperCase(), text: om[2] || '' });
        mode = 'option';
        continue;
      }
      // 字段
      const f = /^\s*(答案|正确答案|考点|知识点|解析|分值|题型|填空答案)\s*[:：]\s*(.*)$/.exec(line);
      if (f) {
        const k = f[1];
        const v = f[2].trim();
        if (k === '答案' || k === '正确答案') {
          // 支持 "B"、"AC"、"A,C"、"A、C" 等写法
          cur.answer = (v.toUpperCase().match(/[A-H]/g) || []);
          if (cur.answer.length > 1) cur.type = 'multiple';
          mode = 'answer';
          continue;
        }
        if (k === '考点' || k === '知识点') { cur.topic = v; mode = 'topic'; continue; }
        if (k === '解析') { cur.explain = v; mode = 'explain'; continue; }
        if (k === '分值') { cur.score = num(v, cur.score); mode = ''; continue; }
        if (k === '题型') {
          const t = /多选/.test(v) ? 'multiple' : (/填空/.test(v) ? 'fill' : (/文件|上传|附件/.test(v) ? 'file' : 'single'));
          cur.type = t;
          mode = '';
          continue;
        }
        if (k === '填空答案') {
          cur.type = 'fill';
          // | 分隔多个空；单个空内的等价答案用 / 分隔
          cur.blanks = v.split('|').map(function (x, idx) {
            const parts = String(x).split('/').map(function (s) { return s.trim(); }).filter(Boolean);
            return {
              id: 'bl' + (idx + 1),
              answer: parts[0] || '',
              accept: parts.slice(1),
              match: 'trim', tolerance: 0, width: 10, hint: ''
            };
          });
          mode = 'answer';
          continue;
        }
      }
      // 图片 / 附件 / 音视频
      const im = /^\s*!\[([^\]]*)\]\(([^)]+)\)\s*$/.exec(line);
      if (im) {
        const src = im[2].trim();
        const name = src.split('/').pop();
        const isImg = /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(name);
        cur.blocks.push({
          id: util.id('b'), type: isImg ? 'image' : 'file',
          file: name, name: decodeURIComponent(name), caption: im[1] || ''
        });
        mode = '';
        continue;
      }
      const am = /^\s*\[(附件|音频|视频)\]\(([^)]+)\)\s*$/.exec(line);
      if (am) {
        const name = decodeURIComponent(am[2].trim().split('/').pop());
        const t = am[1] === '音频' ? 'audio' : (am[1] === '视频' ? 'video' : 'file');
        cur.blocks.push({ id: util.id('b'), type: t, file: name, name: name, caption: '' });
        mode = '';
        continue;
      }
      // 续行
      if (mode === 'explain') { cur.explain += '\n' + line; continue; }
      if (mode === 'topic') { cur.topic += ' ' + line.trim(); continue; }
      if (mode === 'answer') { continue; }
      if (mode === 'option' && cur.options.length) {
        cur.options[cur.options.length - 1].text += '\n' + line;
        continue;
      }
      if (mode === 'stem') { cur.stem += '\n' + line; continue; }
      // 题目后的说明文字，忽略
      continue;
    }

    // 卷首说明 / 大题说明
    if (sec && mode === 'sectionDesc') {
      if (line.trim()) {
        secDescLines.push(line);
        sec.desc = secDescLines.join('\n').trim();
        sec.blocks = sec.blocks.filter(function (b) { return b.type !== 'text'; });
        sec.blocks.push({ id: util.id('b'), type: 'text', text: sec.desc });
      }
      continue;
    }
    if (line.trim()) introLines.push(line);
  }
  if (fence) {
    // 未闭合的围栏按代码块处理
    const code = fence.lines.join('\n');
    if (sec) sec.blocks.push({ id: util.id('b'), type: 'code', lang: fence.lang, code: code });
  }
  closeQuestion();
  if (sec) flushBlocks(sec);

  const introText = introLines.join('\n').trim();
  if (introText) paper.intro = [{ id: util.id('b'), type: 'text', text: introText }];
  if (!paper.sections.length) paper.sections = [{ id: util.id('sec'), title: '一、单项选择题', desc: '', blocks: [], questions: [] }];
  if (!paper.title) paper.title = opts.title || '导入的试卷';
  // 题号重排
  return normalizePaper(paper);
}

/** 导出为 Markdown */
function toMarkdown(paper, opts) {
  opts = opts || {};
  const withAnswers = opts.withAnswers !== false;
  const L = [];
  L.push('# ' + paper.title);
  L.push('');
  (paper.intro || []).forEach(function (b) { blocksToMd(b, L); });

  let n = 0;
  (paper.sections || []).forEach(function (s) {
    L.push('');
    L.push('## ' + s.title);
    if (s.desc) { L.push(''); L.push(s.desc); }
    (s.blocks || []).forEach(function (b) { L.push(''); blocksToMd(b, L); });

    (s.questions || []).forEach(function (q) {
      n++;
      L.push('');
      L.push('### ' + n + '. ' + (q.stem || '').replace(/\n/g, ' '));
      (q.blocks || []).forEach(function (b) { L.push(''); blocksToMd(b, L); });
      if (q.type === 'single' || q.type === 'multiple') {
        q.options.forEach(function (o) { L.push(o.key + '. ' + o.text.replace(/\n/g, ' ')); });
      }
      if (q.type === 'file') L.push('题型: 文件');
      if (withAnswers) {
        if (q.type === 'single' || q.type === 'multiple') L.push('答案: ' + q.answer.join(''));
        if (q.type === 'fill') L.push('填空答案: ' + q.blanks.map(blankAnswerMd).join('|'));
        L.push('考点: ' + (q.topic || '未分类'));
        L.push('分值: ' + q.score);
        if (q.explain) {
          L.push('解析: ' + q.explain.split('\n')[0]);
          q.explain.split('\n').slice(1).forEach(function (x) { L.push(x); });
        }
      }
    });
  });
  L.push('');
  return L.join('\n');
}

/** 一个空的答案写成 Markdown 片段：等价答案用 / 分隔 */
function blankAnswerMd(b) {
  const alts = [];
  String(b.answer || '').split('|').forEach(function (s) {
    s = s.trim();
    if (s && alts.indexOf(s) < 0) alts.push(s);
  });
  (b.accept || []).forEach(function (s) {
    s = String(s).trim();
    if (s && alts.indexOf(s) < 0) alts.push(s);
  });
  return alts.join('/');
}

function blocksToMd(b, L) {  if (b.type === 'text') {
    L.push(b.text);
  } else if (b.type === 'code') {
    L.push('```' + (b.lang || 'text'));
    String(b.code).split('\n').forEach(function (x) { L.push(x); });
    L.push('```');
  } else if (b.type === 'mermaid') {
    L.push('```mermaid');
    String(b.code).split('\n').forEach(function (x) { L.push(x); });
    L.push('```');
  } else if (b.type === 'image') {
    L.push('![' + (b.caption || b.name || '') + '](/files/' + b.file + ')');
  } else {
    L.push('[' + (b.type === 'audio' ? '音频' : b.type === 'video' ? '视频' : '附件') + '](' + encodeURI('/files/' + b.file) + ')');
  }
}

module.exports = {
  TYPES: TYPES,
  BLOCK_TYPES: BLOCK_TYPES,
  MATCH_MODES: MATCH_MODES,
  normalizePaper: normalizePaper,
  normalizeQuestion: normalizeQuestion,
  normalizeBlock: normalizeBlock,
  normalizeBlocks: normalizeBlocks,
  flatten: flatten,
  stats: stats,
  validate: validate,
  publicPaper: publicPaper,
  collectAssets: collectAssets,
  parseMarkdown: parseMarkdown,
  toMarkdown: toMarkdown,
  countBlankMarkers: countBlankMarkers
};
