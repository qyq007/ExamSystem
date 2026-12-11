'use strict';
/**
 * 学生端接口
 */
const http = require('../http');
const store = require('../store');
const util = require('../util');
const paperLib = require('../paper');
const grade = require('../grade');

function ts(v) {
  if (!v) return 0;
  const t = new Date(v).getTime();
  return isFinite(t) ? t : 0;
}

/** 考试时间状态 */
function examState(cfg) {
  const e = cfg.exam;
  const now = Date.now();
  const start = ts(e.startAt);
  const end = ts(e.endAt);
  return {
    serverTime: now,
    durationMin: Number(e.durationMin) || 0,
    startAt: e.startAt || '',
    endAt: e.endAt || '',
    notStarted: start ? now < start : false,
    ended: end ? now > end : false,
    layoutMode: e.layoutMode || 'paged',
    allowStudentSwitchLayout: !!e.allowStudentSwitchLayout
  };
}

function publicSession(r) {
  return {
    id: r.id,
    name: r.name,
    sid: r.sid,
    account: r.account || '',
    status: r.status,
    loginAt: r.loginAt,
    elapsed: r.elapsed,
    index: r.index,
    layout: r.layout || '',
    answers: r.answers || {},
    marked: r.marked || {},
    optOrder: r.optOrder || null
  };
}

function findByIdentity(paperId, key, value) {
  let found = null;
  store.records.list().forEach(function (r) {
    if (!found && r.paperId === paperId && r[key] && r[key] === value) found = r;
  });
  return found;
}

function makeOptOrder(paper) {
  const map = {};
  paperLib.flatten(paper).forEach(function (x) {
    const q = x.q;
    if (q.type !== 'single' && q.type !== 'multiple') return;
    const keys = q.options.map(function (o) { return o.key; });
    const arr = keys.slice();
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const t = arr[i]; arr[i] = arr[j]; arr[j] = t;
    }
    map[q.id] = arr;
  });
  return map;
}

function gradeNow(record, paper, cfg) {
  const g = grade.gradePaper(paper, record.answers, record.manual);
  record.status = 'submitted';
  record.submittedAt = util.now();
  record.score = g.score;
  record.full = g.full;
  record.detail = g.detail;
  record.correct = g.correct;
  record.wrong = g.wrong;
  record.blank = g.blank;
  record.pending = g.pending;
  store.records.save(record, true);
  return g;
}

/* ---------------------------- meta ---------------------------- */

function meta(ctx) {
  const cfg = store.getConfig();
  const paper = store.activePaper();
  const st = paper ? paperLib.stats(paper) : { totalQuestions: 0, fullScore: 0 };
  http.sendJson(ctx.res, 200, {
    app: 'ExamSystem',
    version: 3,
    exam: store.publicConfig(),
    paperReady: !!(paper && st.totalQuestions),
    paperTitle: paper ? paper.title : '',
    totalQuestions: st.totalQuestions,
    fullScore: st.fullScore,
    state: examState(cfg)
  });
}

/* ---------------------------- 登录 ---------------------------- */

async function login(ctx) {
  const body = await http.readJsonBody(ctx.req);
  const cfg = store.getConfig();
  const e = cfg.exam;
  const paper = store.activePaper();
  if (!paper) return http.sendError(ctx.res, 400, '老师还没有准备试卷，请稍后再试');

  const state = examState(cfg);
  if (state.notStarted) return http.sendError(ctx.res, 403, '考试还没有开始，请在 ' + e.startAt.replace('T', ' ') + ' 后再进入');

  let name = '', sid = '', account = '';
  if (e.loginMode === 'account') {
    account = String(body.account || '').trim();
    const pwd = String(body.password == null ? '' : body.password);
    const list = store.loadAccounts();
    const acc = list.filter(function (a) { return a.account === account; })[0];
    if (!acc || acc.password !== pwd) return http.sendError(ctx.res, 401, '账号或密码不正确');
    name = acc.name || acc.account;
    sid = acc.sid || acc.account;
  } else {
    name = String(body.name || '').trim();
    sid = String(body.sid || '').trim();
    if (e.loginMode === 'code') {
      if (String(body.code || '').trim() !== String(e.code || '').trim()) {
        return http.sendError(ctx.res, 401, '考试码不正确，请向老师确认');
      }
    }
    if (!name || !sid) return http.sendError(ctx.res, 400, '请完整填写姓名和学号');
  }

  const key = account ? 'account' : 'sid';
  const val = account || sid;
  let rec = findByIdentity(paper.id, key, val);

  if (rec) {
    // 换设备续答：换新令牌，把旧令牌作废
    rec.token = util.token();
    rec.lastSeen = util.now();
    rec.ip = util.clientIp(ctx.req);
    if (!rec.name && name) rec.name = name;
    store.records.save(rec, true);
  } else {
    rec = store.records.create({
      paperId: paper.id,
      name: name,
      sid: sid,
      account: account,
      ip: util.clientIp(ctx.req),
      ua: String(ctx.req.headers['user-agent'] || '').slice(0, 200),
      loginAt: util.now(),
      layout: '',
      optOrder: e.shuffleOptions ? makeOptOrder(paper) : null
    });
  }

  const withAnswers = rec.status === 'submitted' && e.allowReview;
  http.sendJson(ctx.res, 200, {
    token: rec.token,
    session: publicSession(rec),
    paper: paperLib.publicPaper(paper, withAnswers),
    submitted: rec.status === 'submitted',
    score: rec.score,
    full: rec.full,
    review: withAnswers ? grade.reviewOf(paper, rec.answers, { detail: rec.detail || [] }) : null,
    examState: state,
    allowReview: e.allowReview
  });
}

/* ---------------------------- 续答 ---------------------------- */

function restore(ctx) {
  const q = ctx.query;
  const rec = store.records.findByToken(q.token);
  if (!rec) return http.sendError(ctx.res, 401, '登录状态已失效，请重新登录');
  const paper = store.loadPaper(rec.paperId) || store.activePaper();
  if (!paper) return http.sendError(ctx.res, 400, '试卷不存在');
  const cfg = store.getConfig();
  rec.lastSeen = util.now();
  store.records.save(rec);
  const withAnswers = rec.status === 'submitted' && cfg.exam.allowReview;
  http.sendJson(ctx.res, 200, {
    token: rec.token,
    session: publicSession(rec),
    paper: paperLib.publicPaper(paper, withAnswers),
    submitted: rec.status === 'submitted',
    score: rec.score,
    full: rec.full,
    review: withAnswers ? grade.reviewOf(paper, rec.answers, { detail: rec.detail || [] }) : null,
    examState: examState(cfg),
    allowReview: cfg.exam.allowReview
  });
}

/* ---------------------------- 同步 ---------------------------- */

async function sync(ctx) {
  const body = await http.readJsonBody(ctx.req);
  const rec = store.records.findByToken(body.token);
  if (!rec) return http.sendError(ctx.res, 401, '登录状态已失效');
  const cfg = store.getConfig();
  const state = examState(cfg);

  if (rec.status === 'submitted') {
    return http.sendJson(ctx.res, 200, { ok: true, submitted: true, score: rec.score, full: rec.full, examState: state });
  }

  if (body.answers && typeof body.answers === 'object') rec.answers = body.answers;
  if (body.marked && typeof body.marked === 'object') rec.marked = body.marked;
  if (typeof body.index === 'number') rec.index = body.index;
  if (body.layout === 'paged' || body.layout === 'scroll') rec.layout = body.layout;
  if (typeof body.elapsed === 'number' && isFinite(body.elapsed)) rec.elapsed = Math.max(0, Math.floor(body.elapsed));
  rec.lastSeen = util.now();
  const needPull = !!rec.needPull;
  rec.needPull = false;
  store.records.save(rec);

  // 到点强制交卷
  const paper = store.loadPaper(rec.paperId);
  if (paper && state.ended && cfg.exam.autoSubmitAtEnd) {
    const g = gradeNow(rec, paper, cfg);
    return http.sendJson(ctx.res, 200, {
      ok: true,
      forceSubmit: true,
      submitted: true,
      examState: state,
      result: {
        score: g.score, full: g.full, correct: g.correct, wrong: g.wrong, blank: g.blank, pending: g.pending,
        review: cfg.exam.allowReview ? grade.reviewOf(paper, rec.answers, { detail: g.detail }) : null
      }
    });
  }
  http.sendJson(ctx.res, 200, { ok: true, pull: needPull, examState: state });
}

/* ---------------------------- 上传 ---------------------------- */

async function upload(ctx) {
  const cfg = store.getConfig();
  const maxMB = Number(cfg.upload.studentMaxMB) || 30;
  let form;
  try {
    // 一次请求可能带多个文件，整体上限按单文件上限的 6 倍放行
    form = await http.readMultipart(ctx.req, (maxMB * 6 + 5) * 1024 * 1024);
  } catch (e) {
    return http.sendError(ctx.res, e.code || 400, e.message);
  }
  const rec = store.records.findByToken(form.fields.token);
  if (!rec) return http.sendError(ctx.res, 401, '登录状态已失效');
  if (rec.status === 'submitted') return http.sendError(ctx.res, 400, '已交卷，不能再上传文件');
  const files = form.files || [];
  if (!files.length) return http.sendError(ctx.res, 400, '没有收到文件');
  const out = [];
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    if (f.data.length > maxMB * 1024 * 1024) {
      return http.sendError(ctx.res, 413, '文件「' + f.filename + '」超过 ' + maxMB + ' MB 限制');
    }
    const saved = store.saveUpload(f.data, f.filename, 'stu');
    saved.url = '/files/' + saved.file;
    out.push(saved);
  }
  rec.lastSeen = util.now();
  store.records.save(rec);
  http.sendJson(ctx.res, 200, { ok: true, files: out });
}

/* ---------------------------- 交卷 ---------------------------- */

async function submit(ctx) {
  const body = await http.readJsonBody(ctx.req);
  const rec = store.records.findByToken(body.token);
  if (!rec) return http.sendError(ctx.res, 401, '登录状态已失效');
  const paper = store.loadPaper(rec.paperId) || store.activePaper();
  if (!paper) return http.sendError(ctx.res, 400, '试卷不存在');
  const cfg = store.getConfig();

  if (body.answers && typeof body.answers === 'object') rec.answers = body.answers;
  if (typeof body.elapsed === 'number') rec.elapsed = Math.max(0, Math.floor(body.elapsed));

  if (rec.status === 'submitted') {
    return http.sendJson(ctx.res, 200, {
      ok: true,
      already: true,
      score: rec.score,
      full: rec.full,
      correct: rec.correct || 0,
      wrong: rec.wrong || 0,
      blank: rec.blank || 0,
      pending: rec.pending || 0,
      review: cfg.exam.allowReview ? grade.reviewOf(paper, rec.answers, { detail: rec.detail || [] }) : null
    });
  }

  const g = gradeNow(rec, paper, cfg);
  http.sendJson(ctx.res, 200, {
    ok: true,
    score: g.score,
    full: g.full,
    correct: g.correct,
    wrong: g.wrong,
    blank: g.blank,
    pending: g.pending,
    review: cfg.exam.allowReview ? grade.reviewOf(paper, rec.answers, { detail: g.detail }) : null
  });
}

/* ---------------------------- 回顾 ---------------------------- */

function review(ctx) {
  const rec = store.records.findByToken(ctx.query.token);
  if (!rec) return http.sendError(ctx.res, 401, '登录状态已失效');
  const cfg = store.getConfig();
  const paper = store.loadPaper(rec.paperId) || store.activePaper();
  if (!paper) return http.sendError(ctx.res, 400, '试卷不存在');
  http.sendJson(ctx.res, 200, {
    submitted: rec.status === 'submitted',
    score: rec.score,
    full: rec.full,
    review: cfg.exam.allowReview ? grade.reviewOf(paper, rec.answers, { detail: rec.detail || [] }) : null
  });
}

/* ---------------------------- 分发 ---------------------------- */

async function handle(ctx) {
  const p = ctx.path;
  if (p === '/api/meta') return meta(ctx);
  if (p === '/api/student/login') return login(ctx);
  if (p === '/api/student/restore') return restore(ctx);
  if (p === '/api/student/sync') return sync(ctx);
  if (p === '/api/student/upload') return upload(ctx);
  if (p === '/api/student/submit') return submit(ctx);
  if (p === '/api/student/review') return review(ctx);
  return http.sendError(ctx.res, 404, '接口不存在');
}

module.exports = { handle: handle, examState: examState, gradeNow: gradeNow };
