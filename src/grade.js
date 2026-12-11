'use strict';
/**
 * 判分
 * ------------------------------------------------------------
 * - 单选 / 多选：全对得分，多选少选错选均不得分（可在后续版本加“少选给半分”）
 * - 填空：按空给分，允许部分得分；每空支持“格式”规则（宽松/严格/数值/正则/包含）
 * - 文件题：不自动判分，等教师在教师端打分
 */
const paperLib = require('./paper');

/** 全角转半角 + 空白折叠 */
function normalizeText(s) {
  s = String(s == null ? '' : s);
  s = s.replace(/[\uFF01-\uFF5E]/g, function (ch) {
    return String.fromCharCode(ch.charCodeAt(0) - 0xFEE0);
  }).replace(/\u3000/g, ' ');
  s = s.replace(/\s+/g, ' ').trim();
  return s;
}

function looseText(s) {
  return normalizeText(s).toLowerCase().replace(/[\s,，.。;；:：'"]/g, '');
}

function cmpBlank(blank, val) {
  const raw = String(val == null ? '' : val);
  const targets = [];
  if (blank.answer) targets.push(blank.answer);
  (blank.accept || []).forEach(function (x) { if (x) targets.push(x); });
  if (!targets.length) return false;

  const mode = blank.match || 'trim';
  if (mode === 'regex') {
    try {
      const re = new RegExp(blank.answer || '.', 'i');
      return re.test(raw.trim());
    } catch (e) { return false; }
  }
  if (mode === 'number') {
    const v = parseFloat(String(raw).replace(/[^0-9.\-+eE]/g, ''));
    if (!isFinite(v)) return false;
    return targets.some(function (t) {
      const tv = parseFloat(String(t).replace(/[^0-9.\-+eE]/g, ''));
      if (!isFinite(tv)) return false;
      const tol = Number(blank.tolerance) || 0;
      return Math.abs(v - tv) <= tol + 1e-12;
    });
  }
  if (mode === 'exact') {
    const v = raw.trim();
    return targets.some(function (t) { return v === String(t).trim(); });
  }
  if (mode === 'contains') {
    const v = looseText(raw);
    return targets.some(function (t) { return v.indexOf(looseText(t)) >= 0; });
  }
  // trim（默认，宽松）
  const v = looseText(raw);
  return targets.some(function (t) { return looseText(t) === v; });
}

function asArray(v) {
  if (v == null) return [];
  if (Array.isArray(v)) return v;
  if (typeof v === 'string' || typeof v === 'number') return [v];
  return [];
}

/** 学生答案的展示文本 */
function displayMine(q, val) {
  if (q.type === 'file') {
    const arr = asArray(val).filter(function (f) { return f && f.name; });
    return arr.length ? arr.map(function (f) { return f.name; }).join('、') : '';
  }
  if (q.type === 'fill') {
    const arr = asArray(val).map(function (x) { return String(x == null ? '' : x); });
    return arr.filter(function (x) { return x.trim(); }).join(' / ');
  }
  return asArray(val).join('');
}

/** 标准答案的展示文本 */
function displayAnswer(q) {
  if (q.type === 'single' || q.type === 'multiple') return q.answer.join('');
  if (q.type === 'fill') {
    return q.blanks.map(function (b, i) { return '(' + (i + 1) + ') ' + (b.answer || b.accept[0] || ''); }).join('  ');
  }
  return '教师评阅';
}

/**
 * 判一道题
 * @returns {{got:number, full:number, ok:boolean|null, kind:'auto'|'manual', blanks?:boolean[]}}
 */
function gradeQuestion(q, val) {
  const full = Number(q.score) || 0;
  if (q.type === 'file') {
    return { got: null, full: full, ok: null, kind: 'manual' };
  }
  if (q.type === 'single' || q.type === 'multiple') {
    const mine = asArray(val).map(function (x) { return String(x).toUpperCase(); }).sort();
    const ans = (q.answer || []).map(function (x) { return String(x).toUpperCase(); }).sort();
    const ok = mine.length === ans.length && mine.every(function (x, i) { return x === ans[i]; });
    return { got: ok ? full : 0, full: full, ok: ok, kind: 'auto' };
  }
  if (q.type === 'fill') {
    const mine = asArray(val);
    const flags = q.blanks.map(function (b, i) { return cmpBlank(b, mine[i]); });
    const hit = flags.filter(Boolean).length;
    const total = q.blanks.length || 1;
    const got = Math.round(full * hit / total * 100) / 100;
    return { got: got, full: full, ok: hit === total, kind: 'auto', blanks: flags, partial: hit > 0 && hit < total };
  }
  return { got: 0, full: full, ok: false, kind: 'auto' };
}

/**
 * 判整卷
 * @param {object} paper 试卷
 * @param {object} answers { [qid]: value }
 * @param {object} manual  { [qid]: 分数 }
 */
function gradePaper(paper, answers, manual) {
  answers = answers || {};
  manual = manual || {};
  const list = paperLib.flatten(paper);
  const detail = [];
  let got = 0, full = 0, correct = 0, wrong = 0, blank = 0, pending = 0;

  list.forEach(function (x) {
    const q = x.q;
    const val = answers[q.id];
    const r = gradeQuestion(q, val);
    full += r.full;
    let score = r.got;
    let isBlank = false;

    if (q.type === 'file') {
      const hasFile = asArray(val).some(function (f) { return f && f.file; });
      if (!hasFile) { isBlank = true; blank++; }
      const m = manual[q.id];
      if (typeof m === 'number' && isFinite(m)) {
        score = Math.max(0, Math.min(r.full, m));
        if (!isBlank) correct++;
      } else {
        score = 0;
        if (!isBlank) pending++;
      }
    } else {
      const mine = asArray(val).filter(function (v2) { return String(v2 == null ? '' : v2).trim(); });
      isBlank = mine.length === 0;
      if (isBlank) blank++;
      else if (r.ok) correct++;
      else wrong++;
      score = r.got || 0;
    }
    got += Number(score) || 0;
    detail.push({
      qid: q.id,
      no: x.no,
      type: q.type,
      topic: q.topic || '未分类',
      score: Math.round((Number(score) || 0) * 100) / 100,
      full: r.full,
      ok: r.ok,
      blank: isBlank,
      pending: q.type === 'file' && typeof manual[q.id] !== 'number',
      mine: displayMine(q, val),
      answer: displayAnswer(q),
      explain: q.explain || '',
      stem: (q.stem || '').slice(0, 120),
      blanks: r.blanks || null
    });
  });

  return {
    score: Math.round(got * 100) / 100,
    full: Math.round(full * 100) / 100,
    correct: correct,
    wrong: wrong,
    blank: blank,
    pending: pending,
    detail: detail
  };
}

/** 逐题回顾（给学生看） */
function reviewOf(paper, answers, grade) {
  const map = {};
  (grade.detail || []).forEach(function (d) { map[d.qid] = d; });
  return paperLib.flatten(paper).map(function (x) {
    const d = map[x.q.id] || {};
    return {
      no: x.no,
      qid: x.q.id,
      type: x.q.type,
      topic: x.q.topic || '未分类',
      stem: x.q.stem,
      options: x.q.options,
      mine: d.mine || '',
      answer: d.answer || '',
      explain: x.q.explain || '',
      ok: d.ok === true,
      blank: !!d.blank,
      score: d.score,
      full: d.full
    };
  });
}

module.exports = {
  gradeQuestion: gradeQuestion,
  gradePaper: gradePaper,
  reviewOf: reviewOf,
  cmpBlank: cmpBlank,
  normalizeText: normalizeText
};
