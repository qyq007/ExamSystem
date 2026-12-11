'use strict';
/**
 * 教师端接口：学生监控 / 分析 / 题库 / 设置 / 账号 / 迁移
 */
const fs = require('fs');
const path = require('path');

const http = require('../http');
const paths = require('../paths');
const store = require('../store');
const util = require('../util');
const paperLib = require('../paper');
const grade = require('../grade');
const studentRoutes = require('./student');

const SESSION_TTL = 12 * 3600 * 1000;
const adminTokens = new Map();   // token -> expireAt

function issueToken() {
  const t = util.token();
  adminTokens.set(t, Date.now() + SESSION_TTL);
  return t;
}

function checkToken(req, query) {
  const t = (query && query.token) || req.headers['x-admin-token'] || '';
  if (!t) return false;
  const exp = adminTokens.get(t);
  if (!exp) return false;
  if (exp < Date.now()) { adminTokens.delete(t); return false; }
  return true;
}

function sendDownload(res, filename, buf, mime) {
  res.writeHead(200, {
    'Content-Type': mime || 'application/octet-stream',
    'Content-Length': buf.length,
    'Content-Disposition': 'attachment; filename*=UTF-8\'\'' + encodeURIComponent(filename),
    'Cache-Control': 'no-store'
  });
  res.end(buf);
}

function round2(n) { return Math.round((Number(n) || 0) * 100) / 100; }

/* ============================ 登录 ============================ */

async function login(ctx) {
  const body = await http.readJsonBody(ctx.req);
  const cfg = store.getConfig();
  const pwd = String(body.password == null ? '' : body.password);
  if (pwd !== String(cfg.exam.teacherPassword)) {
    return http.sendError(ctx.res, 401, '教师密码不正确');
  }
  http.sendJson(ctx.res, 200, { token: issueToken() });
}

/* ============================ 概览 ============================ */

function overview(ctx) {
  const cfg = store.getConfig();
  const paper = store.activePaper();
  const st = paper ? paperLib.stats(paper) : { totalQuestions: 0, fullScore: 0 };
  const list = store.records.list().filter(function (r) { return !paper || r.paperId === paper.id; });
  const now = Date.now();
  let online = 0, submitted = 0, sum = 0, graded = 0;
  const students = list.map(function (r) {
    const isOnline = r.status !== 'submitted' && (now - (r.lastSeen || 0) < 12000);
    if (isOnline) online++;
    if (r.status === 'submitted') {
      submitted++;
      if (typeof r.score === 'number') { sum += r.score; graded++; }
    }
    const ans = r.answers || {};
    const answered = Object.keys(ans).filter(function (k) {
      const v = ans[k];
      if (Array.isArray(v)) {
        return v.some(function (x) {
          if (x && typeof x === 'object') return !!(x.file || x.name);
          return String(x == null ? '' : x).trim() !== '';
        });
      }
      return v !== '' && v !== null && v !== undefined;
    }).length;
    return {
      id: r.id,
      name: r.name || '（未填姓名）',
      sid: r.sid || '',
      account: r.account || '',
      status: r.status === 'submitted' ? 'submitted' : (isOnline ? 'online' : 'offline'),
      answered: answered,
      total: st.totalQuestions,
      score: r.status === 'submitted' ? round2(r.score) : null,
      pending: r.pending || 0,
      elapsed: r.elapsed || 0,
      lastSeen: r.lastSeen || 0,
      ip: r.ip || ''
    };
  });
  students.sort(function (a, b) {
    if (a.status === 'online' && b.status !== 'online') return -1;
    if (b.status === 'online' && a.status !== 'online') return 1;
    return (b.lastSeen || 0) - (a.lastSeen || 0);
  });

  const paperList = store.listPapers();
  http.sendJson(ctx.res, 200, {
    exam: Object.assign({}, cfg.exam, { teacherPassword: undefined }),
    stats: {
      total: list.length,
      online: online,
      submitted: submitted,
      avg: graded ? round2(sum / graded) : 0
    },
    students: students,
    papers: paperList,
    paperId: paper ? paper.id : '',
    paperTitle: paper ? paper.title : '',
    totalQuestions: st.totalQuestions,
    fullScore: st.fullScore,
    byType: st.byType,
    accountTotal: store.loadAccounts().length,
    dataDir: paths.DATA_DIR,
    state: studentRoutes.examState(cfg)
  });
}

/* ============================ 学生详情 ============================ */

function studentDetail(ctx) {
  const id = ctx.query.id;
  const rec = store.records.get(id);
  if (!rec) return http.sendError(ctx.res, 404, '该学生记录不存在');
  if (ctx.query.pull === '1') {
    rec.needPull = true;
    store.records.save(rec);
  }
  const paper = store.loadPaper(rec.paperId) || store.activePaper();
  if (!paper) return http.sendError(ctx.res, 400, '试卷不存在');
  const g = grade.gradePaper(paper, rec.answers, rec.manual);
  http.sendJson(ctx.res, 200, {
    session: {
      id: rec.id,
      name: rec.name,
      sid: rec.sid,
      account: rec.account || '',
      status: rec.status,
      loginAt: rec.loginAt,
      lastSeen: rec.lastSeen,
      elapsed: rec.elapsed,
      ip: rec.ip || '',
      submittedAt: rec.submittedAt || 0,
      layout: rec.layout || ''
    },
    status: rec.status,
    answers: rec.answers || {},
    manual: rec.manual || {},
    grade: { score: g.score, full: g.full, correct: g.correct, wrong: g.wrong, blank: g.blank, pending: g.pending, detail: g.detail },
    paper: paperLib.publicPaper(paper, true),
    stats: paperLib.stats(paper)
  });
}

/* 手动打分（文件题等） */
async function manualGrade(ctx) {
  const body = await http.readJsonBody(ctx.req);
  const rec = store.records.get(body.id);
  if (!rec) return http.sendError(ctx.res, 404, '学生记录不存在');
  const paper = store.loadPaper(rec.paperId) || store.activePaper();
  if (!paper) return http.sendError(ctx.res, 400, '试卷不存在');
  const qid = String(body.qid || '');
  let target = null;
  paperLib.flatten(paper).forEach(function (x) { if (x.q.id === qid) target = x.q; });
  if (!target) return http.sendError(ctx.res, 404, '题目不存在');
  let score = Number(body.score);
  if (!isFinite(score)) score = 0;
  score = Math.max(0, Math.min(Number(target.score) || 0, round2(score)));
  rec.manual = rec.manual || {};
  rec.manual[qid] = score;
  const g = grade.gradePaper(paper, rec.answers, rec.manual);
  rec.score = g.score;
  rec.full = g.full;
  rec.detail = g.detail;
  rec.correct = g.correct;
  rec.wrong = g.wrong;
  rec.blank = g.blank;
  rec.pending = g.pending;
  store.records.save(rec, true);
  http.sendJson(ctx.res, 200, { ok: true, score: g.score, full: g.full, pending: g.pending, detail: g.detail });
}

/* ============================ 清除 ============================ */

async function reset(ctx) {
  const body = await http.readJsonBody(ctx.req);
  if (body.scope === 'all') {
    store.records.clear();
    return http.sendJson(ctx.res, 200, { ok: true });
  }
  if (body.id) {
    store.records.remove(body.id);
    return http.sendJson(ctx.res, 200, { ok: true });
  }
  http.sendError(ctx.res, 400, '缺少参数');
}

/* ============================ 分析 ============================ */

function analysis(ctx) {
  const paper = store.activePaper();
  if (!paper) return http.sendError(ctx.res, 400, '还没有试卷');
  const list = store.records.list().filter(function (r) { return r.paperId === paper.id && r.status === 'submitted'; });
  const flat = paperLib.flatten(paper);
  const st = paperLib.stats(paper);

  const qStat = {};
  flat.forEach(function (x) {
    qStat[x.q.id] = {
      no: x.no, qid: x.q.id, type: x.q.type, answer: gradeAnswerText(x.q),
      topic: x.q.topic || '未分类', section: x.sectionTitle,
      right: 0, wrong: 0, blank: 0, manual: 0, dist: {}, pending: 0
    };
  });

  let sum = 0;
  list.forEach(function (r) {
    sum += Number(r.score) || 0;
    const g = grade.gradePaper(paper, r.answers, r.manual);
    g.detail.forEach(function (d) {
      const s = qStat[d.qid];
      if (!s) return;
      if (d.type === 'file') {
        if (d.blank) s.blank++;
        else if (d.pending) s.pending++;
        else s.right++;
        return;
      }
      if (d.blank) s.blank++;
      else if (d.ok) s.right++;
      else s.wrong++;
      const v = (r.answers || {})[d.qid];
      const key = Array.isArray(v) ? v.join('') : String(v == null ? '' : v);
      if (key) s.dist[key] = (s.dist[key] || 0) + 1;
    });
  });

  const questions = flat.map(function (x) {
    const s = qStat[x.q.id];
    const autoTotal = s.right + s.wrong + s.blank;
    const rate = (s.type === 'file') ? (s.blank ? 0 : 100) : (autoTotal ? Math.round(s.right / autoTotal * 1000) / 10 : 0);
    return {
      no: s.no, qid: s.qid, type: s.type, answer: s.answer, topic: s.topic, section: s.section,
      rate: rate, wrong: s.wrong, blank: s.blank, right: s.right, pending: s.pending, dist: s.dist
    };
  });

  // 章节
  const secMap = {};
  questions.forEach(function (q) {
    const k = q.section;
    if (!secMap[k]) secMap[k] = { section: k, total: 0, right: 0, full: 0, score: 0 };
    const s = secMap[k];
    s.total++; s.right += q.right;
    const totalStu = q.right + q.wrong + q.blank;
    s.full += totalStu;
  });
  const sections = Object.keys(secMap).map(function (k) {
    const s = secMap[k];
    return { section: s.section, rate: s.full ? Math.round(s.right / s.full * 1000) / 10 : 0 };
  });

  // 考点
  const topicMap = {};
  questions.forEach(function (q) {
    const k = q.topic;
    if (!topicMap[k]) topicMap[k] = { topic: k, right: 0, total: 0, wrong: 0, blank: 0 };
    const t = topicMap[k];
    t.right += q.right; t.wrong += q.wrong; t.blank += q.blank;
    t.total += q.right + q.wrong + q.blank;
  });
  const topics = Object.keys(topicMap).map(function (k) {
    const t = topicMap[k];
    return { topic: t.topic, rate: t.total ? Math.round(t.right / t.total * 1000) / 10 : 0, wrong: t.wrong, blank: t.blank, total: t.total };
  }).sort(function (a, b) { return a.rate - b.rate; });

  http.sendJson(ctx.res, 200, {
    paperTitle: paper.title,
    submitted: list.length,
    avg: list.length ? round2(sum / list.length) : 0,
    fullScore: st.fullScore,
    totalQuestions: st.totalQuestions,
    sections: sections,
    topics: topics,
    questions: questions
  });
}

function gradeAnswerText(q) {
  if (q.type === 'single' || q.type === 'multiple') return q.answer.join('');
  if (q.type === 'fill') return q.blanks.map(function (b) { return b.answer; }).join(' | ');
  return '评阅';
}

/* ============================ 导出成绩 ============================ */

function exportCsv(ctx) {
  const paper = store.activePaper();
  if (!paper) return http.sendError(ctx.res, 400, '还没有试卷');
  const cfg = store.getConfig();
  const flat = paperLib.flatten(paper);
  const list = store.records.list().filter(function (r) { return r.paperId === paper.id; });

  const head = ['姓名', '学号', '账号', '状态', '得分', '满分', '正确', '错误', '未答', '待评', '用时', '提交时间', 'IP'];
  flat.forEach(function (x) { head.push('第' + x.no + '题'); });

  const rows = [head];
  list.sort(function (a, b) { return String(a.sid || a.name).localeCompare(String(b.sid || b.name), 'zh'); });
  list.forEach(function (r) {
    const g = grade.gradePaper(paper, r.answers, r.manual);
    const row = [
      r.name || '', r.sid || '', r.account || '',
      r.status === 'submitted' ? '已交卷' : '作答中',
      r.status === 'submitted' ? round2(g.score) : '',
      r.full || g.full,
      g.correct, g.wrong, g.blank, g.pending,
      hms(r.elapsed),
      r.submittedAt ? new Date(r.submittedAt).toLocaleString('zh-CN') : '',
      r.ip || ''
    ];
    flat.forEach(function (x) {
      row.push(textAnswer(x.q, (r.answers || {})[x.q.id]));
    });
    rows.push(row);
  });

  const csv = rows.map(function (r) {
    return r.map(csvCell).join(',');
  }).join('\r\n');
  const buf = Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from(csv, 'utf8')]);
  const name = safeFile(cfg.exam.title + '-' + paper.title + '-成绩.csv');
  sendDownload(ctx.res, name, buf, 'text/csv; charset=utf-8');
}

function textAnswer(q, v) {
  if (v == null) return '';
  if (q.type === 'file') {
    return (Array.isArray(v) ? v : []).map(function (f) { return f && f.name; }).filter(Boolean).join(' / ');
  }
  if (q.type === 'fill') return (Array.isArray(v) ? v : []).join(' | ');
  return Array.isArray(v) ? v.join('') : String(v);
}

function csvCell(v) {
  const s = String(v == null ? '' : v);
  if (/[",\r\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}

function hms(sec) {
  sec = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60), s = sec % 60;
  const p = function (n) { return n < 10 ? '0' + n : '' + n; };
  return (h ? p(h) + ':' : '') + p(m) + ':' + p(s);
}

function safeFile(s) {
  return String(s).replace(/[\\/:*?"<>|]/g, '_');
}

/* ============================ 配置 ============================ */

function getConfigApi(ctx) {
  const cfg = store.getConfig();
  http.sendJson(ctx.res, 200, {
    exam: cfg.exam,
    upload: cfg.upload,
    papers: store.listPapers(),
    dataDir: paths.DATA_DIR,
    state: studentRoutes.examState(cfg)
  });
}

async function saveConfigApi(ctx) {
  const body = await http.readJsonBody(ctx.req);
  const patch = {};
  if (body.exam) {
    patch.exam = Object.assign({}, body.exam);
    if (patch.exam.paperId) {
      const p = store.loadPaper(patch.exam.paperId);
      if (!p) return http.sendError(ctx.res, 400, '选择的试卷不存在');
    }
    if (patch.exam.code !== undefined) patch.exam.code = String(patch.exam.code).trim();
    if (patch.exam.startAt === '' || patch.exam.startAt === null) patch.exam.startAt = '';
    if (patch.exam.endAt === '' || patch.exam.endAt === null) patch.exam.endAt = '';
  }
  if (body.upload) patch.upload = body.upload;
  const cfg = store.saveConfig(patch);
  http.sendJson(ctx.res, 200, { ok: true, exam: cfg.exam, upload: cfg.upload });
}

/* ============================ 题库 ============================ */

function listPapers(ctx) {
  http.sendJson(ctx.res, 200, { papers: store.listPapers() });
}

function getPaper(ctx) {
  const p = store.loadPaper(ctx.query.id);
  if (!p) return http.sendError(ctx.res, 404, '试卷不存在');
  const s = paperLib.stats(p);
  http.sendJson(ctx.res, 200, { paper: p, stats: s });
}

async function savePaper(ctx) {
  const body = await http.readJsonBody(ctx.req);
  if (!body.paper) return http.sendError(ctx.res, 400, '缺少试卷内容');
  const v = paperLib.validate(paperLib.normalizePaper(body.paper));
  if (!v.ok && !body.force) {
    return http.sendJson(ctx.res, 400, { error: '试卷还有问题：' + v.errors[0], errors: v.errors, warnings: v.warnings });
  }
  const paper = store.savePaper(body.paper);
  const cfg = store.getConfig();
  if (!cfg.exam.paperId) store.saveConfig({ exam: { paperId: paper.id } });
  http.sendJson(ctx.res, 200, { ok: true, paper: paper, stats: paperLib.stats(paper), warnings: v.warnings });
}

async function deletePaperApi(ctx) {
  const body = await http.readJsonBody(ctx.req);
  const id = body.id || ctx.query.id;
  if (!id) return http.sendError(ctx.res, 400, '缺少试卷 ID');
  const cfg = store.getConfig();
  store.deletePaper(id);
  if (cfg.exam.paperId === id) {
    const rest = store.listPapers();
    store.saveConfig({ exam: { paperId: rest.length ? rest[0].id : '' } });
  }
  http.sendJson(ctx.res, 200, { ok: true, papers: store.listPapers() });
}

function newPaper(ctx) {
  const p = paperLib.normalizePaper({
    title: '新试卷',
    sections: [{ title: '一、单项选择题', questions: [] }]
  });
  http.sendJson(ctx.res, 200, { paper: p });
}

/** 导出试卷：JSON（可带附件）或 Markdown */
function exportPaper(ctx) {
  const p = store.loadPaper(ctx.query.id);
  if (!p) return http.sendError(ctx.res, 404, '试卷不存在');
  const format = (ctx.query.format || 'json').toLowerCase();
  if (format === 'md' || format === 'markdown') {
    const withAnswers = ctx.query.withAnswers !== '0';
    const md = paperLib.toMarkdown(p, { withAnswers: withAnswers });
    sendDownload(ctx.res, safeFile(p.title + (withAnswers ? '-含答案' : '-学生版') + '.md'),
      Buffer.from(md, 'utf8'), 'text/markdown; charset=utf-8');
    return;
  }
  const embed = ctx.query.embed !== '0';
  const assets = {};
  if (embed) {
    paperLib.collectAssets(p).forEach(function (f) {
      const fp = store.uploadPath(f);
      if (fp) {
        try { assets[f] = fs.readFileSync(fp).toString('base64'); } catch (e) { }
      }
    });
  }
  const bundle = {
    format: 'examsystem-paper',
    version: 3,
    exportedAt: new Date().toISOString(),
    paper: p,
    assets: assets
  };
  const body = Buffer.from(JSON.stringify(bundle, null, 2), 'utf8');
  sendDownload(ctx.res, safeFile(p.title + '.paper.json'), body, 'application/json; charset=utf-8');
}

/** 导入试卷：JSON（题目包）或 Markdown 文本 */
async function importPaper(ctx) {
  const body = await http.readJsonBody(ctx.req, 200 * 1024 * 1024);
  let paper = null;
  const assets = body.assets || {};

  if (body.format === 'md' || body.markdown || body.format === 'markdown') {
    const text = body.text || body.markdown || '';
    if (!text.trim()) return http.sendError(ctx.res, 400, '没有拿到 Markdown 内容');
    paper = paperLib.parseMarkdown(text, { title: body.title || '' });
  } else if (body.paper || body.sections) {
    paper = paperLib.normalizePaper(body.paper || body);
  } else if (typeof body.text === 'string' && body.text.trim()) {
    try {
      const obj = JSON.parse(body.text);
      paper = paperLib.normalizePaper(obj.paper || obj);
      Object.assign(assets, obj.assets || {});
    } catch (e) {
      paper = paperLib.parseMarkdown(body.text, {});
    }
  }
  if (!paper) return http.sendError(ctx.res, 400, '无法识别导入内容');

  // 写入附件
  Object.keys(assets).forEach(function (name) {
    const base64 = String(assets[name] || '').replace(/^data:[^,]*,/, '');
    if (!base64) return;
    const fp = store.uploadPath(name);
    if (fp) return; // 已存在，跳过
    try {
      util.writeFileAtomic(path.join(store.uploadsDir(), util.safeName(name)), Buffer.from(base64, 'base64'));
    } catch (e) { }
  });

  if (body.keepId !== true) {
    const exists = store.loadPaper(paper.id);
    if (exists) {
      paper.id = util.id('paper');
      if (!/导入/.test(paper.title)) paper.title = paper.title + '（导入）';
    }
  }
  const saved = store.savePaper(paper);
  http.sendJson(ctx.res, 200, { ok: true, paper: saved, stats: paperLib.stats(saved) });
}

/* ============================ 上传（教师素材） ============================ */

async function upload(ctx) {
  const cfg = store.getConfig();
  const maxMB = Number(cfg.upload.maxMB) || 50;
  let form;
  try {
    // 教师一次可能上传多个素材，整体上限放宽
    form = await http.readMultipart(ctx.req, (maxMB * 6 + 5) * 1024 * 1024);
  } catch (e) {
    return http.sendError(ctx.res, e.code || 400, e.message);
  }
  const files = form.files || [];
  if (!files.length) return http.sendError(ctx.res, 400, '没有收到文件');
  const out = [];
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    if (f.data.length > maxMB * 1024 * 1024) {
      return http.sendError(ctx.res, 413, '文件「' + f.filename + '」超过 ' + maxMB + ' MB 限制');
    }
    const saved = store.saveUpload(f.data, f.filename, 'm');
    saved.url = '/files/' + saved.file;
    out.push(saved);
  }
  http.sendJson(ctx.res, 200, { ok: true, files: out });
}

/* ============================ 账号 ============================ */

function getAccounts(ctx) {
  const cfg = store.getConfig();
  http.sendJson(ctx.res, 200, {
    accounts: store.loadAccounts(),
    loginMode: cfg.exam.loginMode
  });
}

async function postAccounts(ctx) {
  const body = await http.readJsonBody(ctx.req);
  let list = store.loadAccounts();
  const action = body.action;

  if (action === 'add' || action === 'update') {
    const a = body.account || {};
    const account = String(a.account || '').trim();
    if (!account) return http.sendError(ctx.res, 400, '账号不能为空');
    const idx = list.findIndex(function (x) { return x.account === account; });
    const item = {
      account: account,
      password: String(a.password == null ? '' : a.password),
      name: String(a.name || '').trim() || account,
      sid: String(a.sid || '').trim() || account
    };
    if (!item.password) return http.sendError(ctx.res, 400, '密码不能为空');
    if (idx >= 0) list[idx] = item; else list.push(item);
  } else if (action === 'remove') {
    list = list.filter(function (x) { return x.account !== String(body.account || ''); });
  } else if (action === 'clear') {
    list = [];
  } else if (action === 'import') {
    const text = String(body.text || '');
    let added = 0, updated = 0, bad = 0;
    text.split(/\r?\n/).forEach(function (line) {
      line = line.trim();
      if (!line) return;
      const cols = line.split(/[,\t|;]/).map(function (s) { return s.trim(); });
      if (cols.length < 2 || !cols[0] || !cols[1]) { bad++; return; }
      const account = cols[0];
      const item = {
        account: account,
        password: cols[1],
        name: cols[2] || account,
        sid: cols[3] || cols[2] || account
      };
      const idx = list.findIndex(function (x) { return x.account === account; });
      if (idx >= 0) { list[idx] = item; updated++; } else { list.push(item); added++; }
    });
    store.saveAccounts(list);
    return http.sendJson(ctx.res, 200, { ok: true, added: added, updated: updated, bad: bad, accounts: list });
  } else {
    return http.sendError(ctx.res, 400, '未知操作');
  }

  store.saveAccounts(list);
  http.sendJson(ctx.res, 200, { ok: true, accounts: list });
}

/* ============================ 迁移：整机备份/恢复 ============================ */

function collectRecordFiles(rec) {
  const out = {};
  Object.keys(rec.answers || {}).forEach(function (qid) {
    const v = rec.answers[qid];
    if (Array.isArray(v)) {
      v.forEach(function (f) { if (f && f.file) out[f.file] = 1; });
    }
  });
  return out;
}

function backup(ctx) {
  const cfg = store.getConfig();
  const papers = [];
  const assets = {};
  store.listPapers().forEach(function (meta) {
    const p = store.loadPaper(meta.id);
    if (!p) return;
    papers.push(p);
    paperLib.collectAssets(p).forEach(function (f) { assets[f] = 1; });
  });
  const records = store.records.list();
  records.forEach(function (r) {
    const fs2 = collectRecordFiles(r);
    Object.keys(fs2).forEach(function (f) { assets[f] = 1; });
  });

  const files = {};
  Object.keys(assets).forEach(function (f) {
    const fp = store.uploadPath(f);
    if (!fp) return;
    try { files[f] = fs.readFileSync(fp).toString('base64'); } catch (e) { }
  });

  const bundle = {
    format: 'examsystem-backup',
    version: 3,
    createdAt: new Date().toISOString(),
    config: cfg,
    accounts: store.loadAccounts(),
    papers: papers,
    records: records,
    files: files
  };
  const buf = Buffer.from(JSON.stringify(bundle), 'utf8');
  const name = '考试系统备份-' + new Date().toISOString().slice(0, 19).replace(/[:T]/g, '') + '.exambak';
  sendDownload(ctx.res, name, buf, 'application/json; charset=utf-8');
}

async function restore(ctx) {
  const body = await http.readJsonBody(ctx.req, 600 * 1024 * 1024);
  const bundle = body.bundle || body;
  if (!bundle || bundle.format !== 'examsystem-backup') {
    return http.sendError(ctx.res, 400, '不是有效的备份文件（.exambak）');
  }
  const mode = body.mode === 'merge' ? 'merge' : 'replace';
  let stat = { papers: 0, records: 0, accounts: 0, files: 0 };

  // 附件
  const files = bundle.files || {};
  Object.keys(files).forEach(function (name) {
    try {
      util.writeFileAtomic(path.join(store.uploadsDir(), util.safeName(name)), Buffer.from(String(files[name]), 'base64'));
      stat.files++;
    } catch (e) { }
  });

  if (mode === 'replace') {
    store.records.clear();
    store.listPapers().forEach(function (p) { store.deletePaper(p.id); });
    store.saveAccounts([]);
  }

  (bundle.papers || []).forEach(function (p) {
    try { store.savePaper(p); stat.papers++; } catch (e) { }
  });

  (bundle.records || []).forEach(function (r) {
    if (!r || !r.id) return;
    store.records.save(Object.assign({}, r), true);
    stat.records++;
  });

  if (bundle.accounts) {
    const cur = mode === 'merge' ? store.loadAccounts() : [];
    (bundle.accounts || []).forEach(function (a) {
      const i = cur.findIndex(function (x) { return x.account === a.account; });
      if (i >= 0) cur[i] = a; else cur.push(a);
      stat.accounts++;
    });
    store.saveAccounts(cur);
  }

  if (bundle.config) {
    const cur = store.getConfig();
    if (mode === 'replace' || !cur.exam.paperId) {
      store.saveConfig({ exam: bundle.config.exam || {}, upload: bundle.config.upload || {} });
    }
  }

  http.sendJson(ctx.res, 200, { ok: true, mode: mode, stat: stat });
}

/* ============================ 分发 ============================ */

async function handle(ctx) {
  const p = ctx.path;
  if (p === '/api/admin/login') return login(ctx);

  if (!checkToken(ctx.req, ctx.query)) {
    return http.sendError(ctx.res, 401, '未登录或登录已过期');
  }

  if (p === '/api/admin/overview') return overview(ctx);
  if (p === '/api/admin/student') return studentDetail(ctx);
  if (p === '/api/admin/grade') return manualGrade(ctx);
  if (p === '/api/admin/reset') return reset(ctx);
  if (p === '/api/admin/analysis') return analysis(ctx);
  if (p === '/api/admin/export') return exportCsv(ctx);
  if (p === '/api/admin/config') {
    if (ctx.req.method === 'POST') return saveConfigApi(ctx);
    return getConfigApi(ctx);
  }
  if (p === '/api/admin/papers') return listPapers(ctx);
  if (p === '/api/admin/paper') {
    if (ctx.req.method === 'POST') return savePaper(ctx);
    if (ctx.req.method === 'DELETE') return deletePaperApi(ctx);
    return getPaper(ctx);
  }
  if (p === '/api/admin/paper/new') return newPaper(ctx);
  if (p === '/api/admin/paper/export') return exportPaper(ctx);
  if (p === '/api/admin/paper/import') return importPaper(ctx);
  if (p === '/api/admin/paper/delete') return deletePaperApi(ctx);
  if (p === '/api/admin/upload') return upload(ctx);
  if (p === '/api/admin/accounts') {
    if (ctx.req.method === 'POST') return postAccounts(ctx);
    return getAccounts(ctx);
  }
  if (p === '/api/admin/backup') return backup(ctx);
  if (p === '/api/admin/restore') return restore(ctx);

  http.sendError(ctx.res, 404, '接口不存在');
}

module.exports = { handle: handle };
