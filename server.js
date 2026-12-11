'use strict';
/**
 * 在线考试系统 · 零依赖 Node.js 服务端
 * 仅使用 Node 内置模块，无需 npm install。
 * 教师端：/teacher    学生端：/
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { URL } = require('url');

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const PAPER_DIR = path.join(ROOT, 'papers');
const DATA_DIR = path.join(ROOT, 'data');
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
const SESSION_FILE = path.join(DATA_DIR, 'sessions.json');
const STUDENT_FILE = path.join(DATA_DIR, 'students.json');

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(PAPER_DIR, { recursive: true });

/* ------------------------------------------------------------------ 配置 */

const DEFAULT_CONFIG = {
  exam: {
    title: '在线考试系统',
    code: 'EXAM2026',
    paperId: '',
    // 学生登录方式：code = 凭本场考试码进入；account = 凭教师发放的账号密码进入
    loginMode: 'code',
    durationMin: 0,
    startAt: '',
    endAt: '',
    allowReview: true,
    allowLateSubmit: true,
    teacherPassword: 'admin888',
    notice: '请按老师提供的登录信息进入答题，作答会自动保存并实时同步。'
  }
};

function deepMerge(base, extra) {
  const out = Array.isArray(base) ? base.slice() : Object.assign({}, base);
  if (!extra || typeof extra !== 'object') return out;
  for (const k of Object.keys(extra)) {
    const v = extra[k];
    if (v && typeof v === 'object' && !Array.isArray(v) && base && typeof base[k] === 'object') {
      out[k] = deepMerge(base[k], v);
    } else if (v !== undefined) {
      out[k] = v;
    }
  }
  return out;
}

let config = deepMerge(DEFAULT_CONFIG, {});
function loadConfig() {
  try {
    config = deepMerge(DEFAULT_CONFIG, JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')));
  } catch (e) {
    config = deepMerge(DEFAULT_CONFIG, {});
  }
  return config;
}
function saveConfig() {
  atomicWrite(CONFIG_FILE, JSON.stringify(config, null, 2));
}
function atomicWrite(file, text) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, file);
}

/* ------------------------------------------------------------------ 学生账号 */

let studentAccounts = [];   // [{ account, password, name, sid, createdAt }]

function normalizeAccount(o) {
  return {
    account: String(o && o.account != null ? o.account : '').trim(),
    password: String(o && o.password != null ? o.password : ''),
    name: String(o && o.name != null ? o.name : '').trim(),
    sid: String(o && o.sid != null ? o.sid : '').trim(),
    createdAt: Date.now()
  };
}

function loadStudents() {
  let raw = null;
  try {
    raw = JSON.parse(fs.readFileSync(STUDENT_FILE, 'utf8'));
  } catch (e) {
    raw = null;
  }
  if (Array.isArray(raw)) studentAccounts = raw.map(normalizeAccount);
  else if (raw && Array.isArray(raw.accounts)) studentAccounts = raw.accounts.map(normalizeAccount);
  else studentAccounts = [];
  // 账号去重（保留首次出现），并补全姓名/学号
  const seen = new Set();
  studentAccounts = studentAccounts.filter(a => {
    if (!a.account) return false;
    const k = a.account.toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    if (!a.name) a.name = a.account;
    if (!a.sid) a.sid = a.account;
    return true;
  });
  return studentAccounts;
}

function saveStudents() {
  atomicWrite(STUDENT_FILE, JSON.stringify(studentAccounts, null, 2));
}

function findAccount(account) {
  const key = String(account || '').trim().toLowerCase();
  if (!key) return null;
  return studentAccounts.find(a => a.account.toLowerCase() === key) || null;
}

function indexOfAccount(account) {
  const key = String(account || '').trim().toLowerCase();
  return studentAccounts.findIndex(a => a.account.toLowerCase() === key);
}

/* ------------------------------------------------------------------ 试卷解析 */

const OPT_RE = /^([A-H])\s*[.、．:：]\s*(.+)$/;
const QNO_RE = /^#{3,4}\s*(?:第\s*)?(\d{1,3})\s*[.、．]\s*(.*)$/;
const FIELD_RE = /^(答案|考点|解析|难度|分值)\s*[：:]\s*(.*)$/;

function classifySection(title) {
  if (/阅读/.test(title)) return 'reading';
  if (/完善|程序填空|补全/.test(title)) return 'complete';
  return 'choice';
}

function parsePaper(text, id) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const paper = { id, title: '', desc: '', sections: [], total: 0, fullScore: 0, warnings: [] };
  let sec = null;
  let grp = null;
  let item = null;
  let mode = null;          // stem | options | explain | desc
  let inCode = false;
  let codeBuf = null;
  let codeTarget = null;    // 'item' | 'group'

  const newGroup = (title) => {
    const g = { title: title || '', desc: [], code: '', items: [] };
    if (!sec) {
      sec = { title: '试题', type: 'choice', groups: [] };
      paper.sections.push(sec);
    }
    sec.groups.push(g);
    grp = g;
    return g;
  };

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const line = raw.replace(/\s+$/, '');

    // 代码围栏
    if (/^\s*```/.test(line)) {
      if (!inCode) {
        inCode = true;
        codeBuf = [];
        // 题目内的代码归该题；否则归当前小程序组
        codeTarget = item ? 'item' : 'group';
        if (!item && !grp) newGroup('');
      } else {
        inCode = false;
        const code = (codeBuf || []).join('\n');
        if (codeTarget === 'item' && item) {
          item.code = item.code ? item.code + '\n' + code : code;
        } else if (grp) {
          grp.code = grp.code ? grp.code + '\n' + code : code;
        }
        codeBuf = null;
        codeTarget = null;
      }
      continue;
    }
    if (inCode) {
      codeBuf.push(raw);
      continue;
    }

    // 题目
    let m = line.match(QNO_RE);
    if (m) {
      const no = parseInt(m[1], 10);
      const stem = m[2].trim();
      if (!sec) {
        sec = { title: '试题', type: 'choice', groups: [] };
        paper.sections.push(sec);
      }
      // 组：无组则新建；组内已有题则沿用
      if (!grp) newGroup('');
      item = { no, stem, options: [], answer: '', topic: '', explain: '', score: 2, level: '', code: '' };
      grp.items.push(item);
      mode = 'stem';
      continue;
    }

    // 小程序组标题
    if (/^###\s*[【\[]\s*程序/.test(line) || /^###\s*程序\s*[（(]/.test(line)) {
      const title = line.replace(/^###\s*/, '').trim();
      const reusable = grp && grp.items.length === 0 && !grp.code && !grp.title;
      if (reusable) {
        grp.title = title;
      } else {
        newGroup(title);
      }
      item = null;
      mode = 'desc';
      continue;
    }

    // 二级标题
    if (/^##\s+/.test(line)) {
      const title = line.replace(/^##\s+/, '').trim();
      sec = { title, type: classifySection(title), groups: [] };
      paper.sections.push(sec);
      grp = null;
      item = null;
      mode = null;
      continue;
    }

    // 一级标题
    if (/^#\s+/.test(line)) {
      paper.title = line.replace(/^#\s+/, '').trim();
      continue;
    }

    // 字段
    const fm = line.match(FIELD_RE);
    if (fm && item) {
      const k = fm[1];
      const v = fm[2].trim();
      if (k === '答案') {
        item.answer = (v.toUpperCase().match(/[A-H]/) || [''])[0];
        mode = 'answer';
      } else if (k === '考点') {
        item.topic = v;
        mode = 'topic';
      } else if (k === '解析') {
        item.explain = v;
        mode = 'explain';
      } else if (k === '难度') {
        item.level = v;
        mode = 'field';
      } else if (k === '分值') {
        item.score = parseInt(v, 10) || 2;
        mode = 'field';
      }
      continue;
    }

    let trimmed = line.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith('>')) trimmed = trimmed.replace(/^>\s?/, '');

    // 选项
    const om = trimmed.match(OPT_RE);
    if (om && item && mode !== 'explain') {
      const idx = om[1].charCodeAt(0) - 64;
      if (idx === item.options.length + 1) {
        item.options.push([om[1], om[2].trim()]);
        mode = 'options';
        continue;
      }
    }

    // 普通文本
    if (item) {
      if (mode === 'explain') {
        item.explain += (item.explain ? '\n' : '') + trimmed;
      } else if (mode === 'stem') {
        item.stem += (item.stem ? ' ' : '') + trimmed;
      } else if (mode === 'options' && item.options.length) {
        item.options[item.options.length - 1][1] += trimmed;
      } else if (mode === 'answer' || mode === 'topic' || mode === 'field') {
        item.explain += (item.explain ? '\n' : '') + trimmed;
      }
    } else if (grp) {
      grp.desc.push(trimmed);
    } else {
      paper.desc += (paper.desc ? '\n' : '') + trimmed;
    }
  }

  // 统计与校验
  for (const s of paper.sections) {
    s.scorePer = 2;
    for (const g of s.groups) {
      for (const it of g.items) {
        paper.total++;
        paper.fullScore += it.score;
        if (!it.answer) paper.warnings.push(`第 ${it.no} 题缺少答案`);
        if (!it.options.length) paper.warnings.push(`第 ${it.no} 题缺少选项`);
        if (!it.topic) it.topic = s.title.replace(/^[一二三四五六七八九十]+、\s*/, '') || '未分类';
        // 只压缩半角空白，保留中文全角空格
        it.options = it.options.map(([k, v]) => [k, v.replace(/[ \t]+/g, ' ').trim()]);
        it.stem = it.stem.replace(/[ \t]+/g, ' ').trim();
        if (!it.explain) it.explain = '（暂无解析）';
      }
    }
    if (!s.groups.length) paper.warnings.push(`章节「${s.title}」没有题目`);
  }
  return paper;
}

/* ------------------------------------------------------------------ 试卷加载 */

let papers = new Map();

function loadPapers() {
  papers = new Map();
  const list = [];
  let files = [];
  try {
    files = fs.readdirSync(PAPER_DIR).filter(f => /\.md$/i.test(f) && !/^_/.test(f)).sort();
  } catch (e) {
    files = [];
  }
  for (const f of files) {
    const full = path.join(PAPER_DIR, f);
    try {
      const text = fs.readFileSync(full, 'utf8');
      const id = f.replace(/\.md$/i, '');
      const p = parsePaper(text, id);
      if (!p.title) p.title = id;
      if (!p.total) {
        console.warn(`[试卷] ${f} 未解析到题目，已跳过`);
        continue;
      }
      papers.set(id, p);
      list.push({ id, title: p.title, total: p.total, fullScore: p.fullScore });
      if (p.warnings.length) {
        console.warn(`[试卷] ${f} 解析提示：` + p.warnings.slice(0, 6).join('；'));
      }
    } catch (e) {
      console.error(`[试卷] ${f} 解析失败：${e.message}`);
    }
  }
  // 若配置里的 paperId 失效，自动选第一套
  if (!papers.has(config.exam.paperId)) {
    config.exam.paperId = list.length ? list[0].id : '';
  }
  return list;
}

function getPaper(id) {
  return papers.get(id) || papers.get(config.exam.paperId) || null;
}

function flattenPaper(p) {
  const out = [];
  if (!p) return out;
  for (const s of p.sections) {
    for (const g of s.groups) {
      for (const it of g.items) {
        out.push({ ...it, section: s.title, sectionType: s.type, groupTitle: g.title });
      }
    }
  }
  return out;
}

/** 学生视角的试卷（剔除答案与解析） */
function publicPaper(p) {
  if (!p) return null;
  return {
    id: p.id,
    title: p.title,
    desc: p.desc,
    total: p.total,
    fullScore: p.fullScore,
    sections: p.sections.map(s => ({
      title: s.title,
      type: s.type,
      groups: s.groups.map(g => ({
        title: g.title,
        desc: g.desc,
        code: g.code,
        items: g.items.map(it => ({
          no: it.no, stem: it.stem, options: it.options, score: it.score, code: it.code
        }))
      }))
    }))
  };
}

/** 教师视角（含答案、考点、解析） */
function teacherPaper(p) {
  if (!p) return null;
  return {
    id: p.id, title: p.title, desc: p.desc, total: p.total, fullScore: p.fullScore,
    sections: p.sections.map(s => ({
      title: s.title, type: s.type, scorePer: s.scorePer,
      groups: s.groups.map(g => ({
        title: g.title, desc: g.desc, code: g.code,
        items: g.items.map(it => ({
          no: it.no, stem: it.stem, options: it.options, answer: it.answer,
          topic: it.topic, explain: it.explain, score: it.score, level: it.level,
          code: it.code, section: s.title, sectionType: s.type
        }))
      }))
    }))
  };
}

/* ------------------------------------------------------------------ 会话数据 */

let sessions = {};   // id -> session
let saveTimer = null;

function loadSessions() {
  try {
    sessions = JSON.parse(fs.readFileSync(SESSION_FILE, 'utf8')) || {};
  } catch (e) {
    sessions = {};
  }
}
function saveSessions(now) {
  if (now) {
    atomicWrite(SESSION_FILE, JSON.stringify(sessions, null, 1));
    return;
  }
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try { atomicWrite(SESSION_FILE, JSON.stringify(sessions, null, 1)); }
    catch (e) { console.error('保存会话失败', e.message); }
  }, 500);
}

function nowMs() { return Date.now(); }

function examWindow() {
  const cfg = config.exam;
  let start = cfg.startAt ? new Date(cfg.startAt).getTime() : 0;
  let end = 0;
  if (start && cfg.durationMin) end = start + cfg.durationMin * 60000;
  if (cfg.endAt) {
    const e = new Date(cfg.endAt).getTime();
    if (e > 0) end = end ? Math.min(end, e) : e;
  }
  return { start, end };
}

function statusOf(s) {
  if (s.status === 'submitted') return 'submitted';
  if (nowMs() - s.lastSeen < 12000) return 'online';
  return 'offline';
}

function gradeSession(s, p) {
  const items = flattenPaper(p);
  let correct = 0, wrong = 0, blank = 0, score = 0, full = 0;
  const detail = [];
  for (const it of items) {
    full += it.score;
    const mine = s.answers[it.no] || '';
    const ok = !!mine && mine === it.answer;
    if (!mine) blank++;
    else if (ok) { correct++; score += it.score; }
    else wrong++;
    detail.push({
      no: it.no, mine, answer: it.answer, ok, blank: !mine,
      topic: it.topic, section: it.section, score: ok ? it.score : 0
    });
  }
  return { correct, wrong, blank, score, full, detail };
}

/* ------------------------------------------------------------------ HTTP 工具 */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8'
};

function sendJSON(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body)
  });
  res.end(body);
}

function sendText(res, code, text, type) {
  res.writeHead(code, {
    'Content-Type': type || 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(text);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > (limit || 2097152)) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); }
      catch (e) { reject(new Error('JSON 格式错误')); }
    });
    req.on('error', reject);
  });
}

function serveStatic(res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  if (rel === '/teacher' || rel === '/teacher/') rel = '/teacher.html';
  const safe = path.normalize(rel).replace(/^(\.\.[/\\])+/, '');
  const full = path.join(PUBLIC_DIR, safe);
  if (!full.startsWith(PUBLIC_DIR)) return sendText(res, 403, '禁止访问');
  fs.stat(full, (err, st) => {
    if (err || !st.isFile()) {
      return sendText(res, 404, '页面不存在');
    }
    const ext = path.extname(full).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
      'Content-Length': st.size
    });
    fs.createReadStream(full).pipe(res);
  });
}

function newToken() {
  return crypto.randomBytes(16).toString('hex');
}

/* ------------------------------------------------------------------ 业务处理 */

const adminTokens = new Set();

function requireAdmin(u, res) {
  const t = u.searchParams.get('token') || '';
  if (!adminTokens.has(t)) {
    sendJSON(res, 401, { error: '未登录或登录已过期' });
    return false;
  }
  return true;
}

function findSessionByToken(token) {
  if (!token) return null;
  return sessions[token] || null;
}

function clientIP(req) {
  let ip = req.socket.remoteAddress || '';
  ip = ip.replace(/^::ffff:/, '');
  if (ip === '::1') ip = '127.0.0.1';
  return ip;
}

function examStateFor(p) {
  const w = examWindow();
  return {
    startAt: w.start || 0,
    endAt: w.end || 0,
    serverTime: nowMs(),
    durationMin: config.exam.durationMin
  };
}

async function handleApi(req, res, u) {
  const p = u.pathname;
  const method = req.method;

  /* ---------- 公共 ---------- */
  if (p === '/api/meta' && method === 'GET') {
    return sendJSON(res, 200, {
      ok: true,
      serverTime: nowMs(),
      exam: {
        title: config.exam.title,
        loginMode: config.exam.loginMode === 'account' ? 'account' : 'code',
        paperId: config.exam.paperId,
        durationMin: config.exam.durationMin,
        allowReview: config.exam.allowReview,
        allowLateSubmit: config.exam.allowLateSubmit,
        notice: config.exam.notice
      },
      paperReady: !!getPaper(config.exam.paperId),
      papers: [...papers.values()].map(x => ({ id: x.id, title: x.title, total: x.total })),
      examState: examStateFor(),
      ip: clientIP(req)
    });
  }

  /* ---------- 学生 ---------- */
  if (p === '/api/student/login' && method === 'POST') {
    const body = await readBody(req);
    const mode = config.exam.loginMode === 'account' ? 'account' : 'code';
    let name = '';
    let sid = '';
    let account = '';

    if (mode === 'account') {
      account = String(body.account || '').trim();
      const password = String(body.password == null ? '' : body.password);
      if (!account || !password) return sendJSON(res, 400, { error: '请填写账号和密码' });
      const rec = findAccount(account);
      if (!rec || rec.password !== password) {
        return sendJSON(res, 400, { error: '账号或密码不正确，请向老师确认' });
      }
      name = rec.name || rec.account;
      sid = rec.sid || rec.account;
    } else {
      name = String(body.name || '').trim();
      sid = String(body.sid || '').trim();
      const code = String(body.code || '').trim();
      if (!name || !sid) return sendJSON(res, 400, { error: '请填写姓名和学号' });
      if (code !== String(config.exam.code)) return sendJSON(res, 400, { error: '考试码不正确，请向老师确认' });
    }

    const paper = getPaper(config.exam.paperId);
    if (!paper) return sendJSON(res, 500, { error: '教师端尚未配置试卷，请联系老师导入题库' });

    // 同一学号复用记录（换设备续答）
    let s = Object.values(sessions).find(x => x.sid === sid && x.paperId === paper.id);
    if (!s) {
      s = {
        id: newToken(),
        sid, name, account,
        paperId: paper.id,
        loginAt: nowMs(),
        lastSeen: nowMs(),
        status: 'answering',
        answers: {},
        index: 0,
        elapsed: 0,
        submittedAt: 0,
        score: null,
        pullAt: 0,
        ip: clientIP(req)
      };
      sessions[s.id] = s;
    } else {
      s.name = name;
      if (account) s.account = account;
      s.lastSeen = nowMs();
      s.ip = clientIP(req);
    }
    saveSessions();

    const result = { ok: true, token: s.id, session: publicSession(s), paper: publicPaper(paper), examState: examStateFor(paper) };
    if (s.status === 'submitted') {
      const g = gradeSession(s, paper);
      result.submitted = true;
      result.score = g.score;
      result.full = g.full;
      result.correct = g.correct;
      result.wrong = g.wrong;
      result.blank = g.blank;
      if (config.exam.allowReview) result.review = buildReview(paper, s.answers);
    }
    return sendJSON(res, 200, result);
  }

  if (p === '/api/student/restore' && method === 'GET') {
    const token = u.searchParams.get('token') || '';
    const s = findSessionByToken(token);
    if (!s) return sendJSON(res, 404, { error: '会话不存在，请重新登录' });
    const paper = getPaper(s.paperId);
    s.lastSeen = nowMs();
    saveSessions();
    const out = { ok: true, session: publicSession(s), paper: publicPaper(paper), examState: examStateFor(paper) };
    if (s.status === 'submitted') {
      const g = gradeSession(s, paper);
      out.submitted = true; out.score = g.score; out.full = g.full;
      out.correct = g.correct; out.wrong = g.wrong; out.blank = g.blank;
      if (config.exam.allowReview) out.review = buildReview(paper, s.answers);
    }
    return sendJSON(res, 200, out);
  }

  if (p === '/api/student/sync' && method === 'POST') {
    const body = await readBody(req);
    const s = findSessionByToken(body.token);
    if (!s) return sendJSON(res, 404, { error: '会话不存在' });
    const paper = getPaper(s.paperId);
    if (!paper) return sendJSON(res, 500, { error: '试卷缺失' });

    s.lastSeen = nowMs();
    s.ip = clientIP(req);
    if (typeof body.elapsed === 'number') s.elapsed = Math.max(0, Math.floor(body.elapsed));
    if (typeof body.index === 'number') s.index = body.index;

    if (s.status !== 'submitted' && body.answers && typeof body.answers === 'object') {
      // 只接受合法题号与选项，防止脏数据撑爆文件
      const valid = new Set(flattenPaper(paper).map(x => String(x.no)));
      const clean = {};
      for (const k of Object.keys(body.answers)) {
        if (valid.has(k)) {
          const v = String(body.answers[k] || '').toUpperCase().slice(0, 1);
          if (/^[A-H]$/.test(v)) clean[k] = v;
        }
      }
      s.answers = clean;
    }
    const pull = s.pullAt > 0;
    s.pullAt = 0;
    saveSessions();
    return sendJSON(res, 200, {
      ok: true,
      serverTime: nowMs(),
      examState: examStateFor(paper),
      pull,
      status: s.status
    });
  }

  if (p === '/api/student/submit' && method === 'POST') {
    const body = await readBody(req);
    const s = findSessionByToken(body.token);
    if (!s) return sendJSON(res, 404, { error: '会话不存在' });
    const paper = getPaper(s.paperId);
    if (!paper) return sendJSON(res, 500, { error: '试卷缺失' });

    if (body.answers && typeof body.answers === 'object') {
      const valid = new Set(flattenPaper(paper).map(x => String(x.no)));
      const clean = {};
      for (const k of Object.keys(body.answers)) {
        if (valid.has(k)) {
          const v = String(body.answers[k] || '').toUpperCase().slice(0, 1);
          if (/^[A-H]$/.test(v)) clean[k] = v;
        }
      }
      s.answers = clean;
    }
    if (s.status !== 'submitted') {
      s.status = 'submitted';
      s.submittedAt = nowMs();
      const g = gradeSession(s, paper);
      s.score = g.score;
    }
    s.lastSeen = nowMs();
    saveSessions(true);

    const g = gradeSession(s, paper);
    const out = { ok: true, score: g.score, full: g.full, correct: g.correct, wrong: g.wrong, blank: g.blank };
    if (config.exam.allowReview) out.review = buildReview(paper, s.answers);
    return sendJSON(res, 200, out);
  }

  /* ---------- 教师 ---------- */
  if (p === '/api/admin/login' && method === 'POST') {
    const body = await readBody(req);
    if (String(body.password || '') !== String(config.exam.teacherPassword)) {
      return sendJSON(res, 401, { error: '教师密码不正确' });
    }
    const t = newToken();
    adminTokens.add(t);
    return sendJSON(res, 200, { ok: true, token: t });
  }

  if (p === '/api/admin/overview' && method === 'GET') {
    if (!requireAdmin(u, res)) return;
    const paper = getPaper(config.exam.paperId);
    const list = Object.values(sessions)
      .filter(s => !paper || s.paperId === paper.id)
      .map(s => {
        const st = statusOf(s);
        const g = s.status === 'submitted' ? gradeSession(s, paper) : null;
        const answered = Object.keys(s.answers || {}).length;
        return {
          id: s.id, sid: s.sid, name: s.name, account: s.account || '', status: st,
          answered, total: paper ? paper.total : 0,
          elapsed: s.elapsed || 0,
          score: g ? g.score : null,
          correct: g ? g.correct : null,
          wrong: g ? g.wrong : null,
          submittedAt: s.submittedAt || 0,
          lastSeen: s.lastSeen || 0,
          ip: s.ip || ''
        };
      })
      .sort((a, b) => (a.sid || '').localeCompare(b.sid || '', 'zh'));

    const submitted = list.filter(x => x.status === 'submitted');
    const online = list.filter(x => x.status === 'online');
    const avg = submitted.length
      ? Math.round(submitted.reduce((a, b) => a + (b.score || 0), 0) / submitted.length * 10) / 10
      : 0;

    return sendJSON(res, 200, {
      ok: true,
      exam: config.exam,
      examState: examStateFor(paper),
      papers: [...papers.values()].map(x => ({ id: x.id, title: x.title, total: x.total, fullScore: x.fullScore })),
      accountTotal: studentAccounts.length,
      paperTitle: paper ? paper.title : '',
      totalQuestions: paper ? paper.total : 0,
      fullScore: paper ? paper.fullScore : 0,
      students: list,
      stats: { total: list.length, online: online.length, submitted: submitted.length, avg }
    });
  }

  if (p === '/api/admin/config' && method === 'POST') {
    if (!requireAdmin(u, res)) return;
    const body = await readBody(req);
    const e = body.exam || {};
    const oldPaper = config.exam.paperId;
    if (typeof e.title === 'string') config.exam.title = e.title.trim() || DEFAULT_CONFIG.exam.title;
    if (typeof e.code === 'string' && e.code.trim()) config.exam.code = e.code.trim();
    if (typeof e.paperId === 'string' && (papers.has(e.paperId) || e.paperId === '')) config.exam.paperId = e.paperId;
    if (typeof e.loginMode === 'string') {
      config.exam.loginMode = e.loginMode === 'account' ? 'account' : 'code';
    }
    if (e.durationMin !== undefined) config.exam.durationMin = Math.max(0, parseInt(e.durationMin, 10) || 0);
    if (typeof e.startAt === 'string') config.exam.startAt = e.startAt;
    if (typeof e.endAt === 'string') config.exam.endAt = e.endAt;
    if (e.allowReview !== undefined) config.exam.allowReview = !!e.allowReview;
    if (e.allowLateSubmit !== undefined) config.exam.allowLateSubmit = !!e.allowLateSubmit;
    if (typeof e.notice === 'string') config.exam.notice = e.notice;
    if (typeof e.teacherPassword === 'string' && e.teacherPassword.trim()) config.exam.teacherPassword = e.teacherPassword.trim();
    saveConfig();
    if (oldPaper !== config.exam.paperId) loadPapers();
    return sendJSON(res, 200, { ok: true, exam: config.exam });
  }

  if (p === '/api/admin/accounts' && method === 'GET') {
    if (!requireAdmin(u, res)) return;
    return sendJSON(res, 200, {
      ok: true,
      loginMode: config.exam.loginMode,
      accounts: studentAccounts.map(a => ({ account: a.account, password: a.password, name: a.name, sid: a.sid }))
    });
  }

  if (p === '/api/admin/accounts' && method === 'POST') {
    if (!requireAdmin(u, res)) return;
    const body = await readBody(req);
    const action = String(body.action || '');

    if (action === 'add' || action === 'update') {
      const src = body.account && typeof body.account === 'object' ? body.account : body;
      const acc = normalizeAccount(src);
      if (!acc.account) return sendJSON(res, 400, { error: '账号不能为空' });
      if (!acc.password) return sendJSON(res, 400, { error: '密码不能为空' });
      if (!acc.name) acc.name = acc.account;
      if (!acc.sid) acc.sid = acc.account;
      const idx = indexOfAccount(acc.account);
      if (idx >= 0) {
        acc.createdAt = studentAccounts[idx].createdAt || Date.now();
        studentAccounts[idx] = acc;
      } else {
        studentAccounts.push(acc);
      }
      saveStudents();
      return sendJSON(res, 200, { ok: true, total: studentAccounts.length, replaced: idx >= 0 });
    }

    if (action === 'remove') {
      const idx = indexOfAccount(body.account);
      if (idx < 0) return sendJSON(res, 404, { error: '账号不存在' });
      studentAccounts.splice(idx, 1);
      saveStudents();
      return sendJSON(res, 200, { ok: true, total: studentAccounts.length });
    }

    if (action === 'clear') {
      studentAccounts = [];
      saveStudents();
      return sendJSON(res, 200, { ok: true, total: 0 });
    }

    if (action === 'import') {
      const text = String(body.text || '');
      let added = 0, updated = 0, bad = 0;
      const lines = text.replace(/\r\n?/g, '\n').split('\n');
      for (const line of lines) {
        const t = line.trim();
        if (!t || t.startsWith('#')) continue;
        // 支持：账号,密码[,姓名][,学号]；分隔符可为半角/全角逗号、制表符、竖线
        const cols = t.split(/[,，\t|]+/).map(x => x.trim());
        const acc = normalizeAccount({
          account: cols[0],
          password: cols[1],
          name: cols[2] || cols[0],
          sid: cols[3] || cols[0]
        });
        if (!acc.account || !acc.password) { bad++; continue; }
        const idx = indexOfAccount(acc.account);
        if (idx >= 0) {
          acc.createdAt = studentAccounts[idx].createdAt || Date.now();
          studentAccounts[idx] = acc;
          updated++;
        } else {
          studentAccounts.push(acc);
          added++;
        }
      }
      saveStudents();
      return sendJSON(res, 200, { ok: true, added, updated, bad, total: studentAccounts.length });
    }

    return sendJSON(res, 400, { error: '未知操作' });
  }

  if (p === '/api/admin/student' && method === 'GET') {
    if (!requireAdmin(u, res)) return;
    const id = u.searchParams.get('id') || '';
    const s = sessions[id];
    if (!s) return sendJSON(res, 404, { error: '学生不存在' });
    const paper = getPaper(s.paperId);
    const withPull = u.searchParams.get('pull') !== '0';
    if (withPull) {
      s.pullAt = nowMs();       // 学生下次心跳立即回传最新数据
      saveSessions();
    }
    const g = gradeSession(s, paper);
    const byTopic = {};
    for (const d of g.detail) {
      const t = byTopic[d.topic] || (byTopic[d.topic] = { topic: d.topic, total: 0, wrong: 0, blank: 0, score: 0, full: 0 });
      t.total++;
      t.full += 2;
      if (d.blank) t.blank++;
      else if (!d.ok) t.wrong++;
      else t.score += 2;
    }
    return sendJSON(res, 200, {
      ok: true,
      session: publicSession(s),
      status: statusOf(s),
      paper: teacherPaper(paper),
      grade: {
        score: g.score, full: g.full, correct: g.correct, wrong: g.wrong, blank: g.blank,
        detail: g.detail,
        topics: Object.values(byTopic).sort((a, b) => (b.wrong + b.blank) - (a.wrong + a.blank))
      }
    });
  }

  if (p === '/api/admin/analysis' && method === 'GET') {
    if (!requireAdmin(u, res)) return;
    const paper = getPaper(config.exam.paperId);
    if (!paper) {
      return sendJSON(res, 200, {
        ok: true, paperTitle: '', submitted: 0, questions: [], topics: [], sections: []
      });
    }
    const items = flattenPaper(paper);
    const all = Object.values(sessions).filter(s => s.status === 'submitted' && s.paperId === paper.id);

    const perQ = items.map(it => {
      const dist = {}; let right = 0, blankCnt = 0;
      for (const s of all) {
        const v = s.answers[it.no] || '';
        if (!v) { blankCnt++; dist['-'] = (dist['-'] || 0) + 1; }
        else {
          dist[v] = (dist[v] || 0) + 1;
          if (v === it.answer) right++;
        }
      }
      const n = all.length || 0;
      return {
        no: it.no, topic: it.topic, section: it.section, answer: it.answer,
        right, wrong: n - right - blankCnt, blank: blankCnt,
        rate: n ? Math.round(right / n * 100) : 0,
        dist
      };
    });

    const byTopic = {};
    for (const q of perQ) {
      const t = byTopic[q.topic] || (byTopic[q.topic] = { topic: q.topic, count: 0, right: 0, wrong: 0, rate: 0 });
      t.count++; t.right += q.right; t.wrong += q.wrong + q.blank;
    }
    const topics = Object.values(byTopic).map(t => ({ ...t, rate: t.count && all.length ? Math.round(t.right / (t.count * all.length) * 100) : 0 }))
      .sort((a, b) => a.rate - b.rate);

    const bySection = {};
    for (const q of perQ) {
      const k = q.section;
      const t = bySection[k] || (bySection[k] = { section: k, count: 0, right: 0 });
      t.count++; t.right += q.right;
    }

    return sendJSON(res, 200, {
      ok: true,
      paperTitle: paper.title,
      submitted: all.length,
      questions: perQ,
      topics,
      sections: Object.values(bySection).map(x => ({ ...x, rate: x.count && all.length ? Math.round(x.right / (x.count * all.length) * 100) : 0 }))
    });
  }

  if (p === '/api/admin/export' && method === 'GET') {
    if (!requireAdmin(u, res)) return;
    const paper = getPaper(config.exam.paperId);
    const items = flattenPaper(paper);
    const rows = [];
    const head = ['学号', '姓名', '状态', '已答题数', '得分', '正确', '错误', '未答', '用时(秒)', '提交时间', 'IP'];
    for (const it of items) head.push(`第${it.no}题`);
    rows.push(head.join(','));
    for (const s of Object.values(sessions).filter(x => x.paperId === paper.id)) {
      const g = gradeSession(s, paper);
      const line = [
        s.sid, s.name, s.status === 'submitted' ? '已提交' : (statusOf(s) === 'online' ? '作答中' : '离线'),
        Object.keys(s.answers || {}).length,
        s.status === 'submitted' ? g.score : '',
        s.status === 'submitted' ? g.correct : '',
        s.status === 'submitted' ? g.wrong : '',
        s.status === 'submitted' ? g.blank : '',
        s.elapsed || 0,
        s.submittedAt ? new Date(s.submittedAt).toLocaleString('zh-CN') : '',
        s.ip
      ];
      for (const it of items) line.push(s.answers[it.no] || '');
      rows.push(line.map(csvCell).join(','));
    }
    const body = '\ufeff' + rows.join('\r\n');
    res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="exam-result.csv"',
      'Cache-Control': 'no-store'
    });
    return res.end(body);
  }

  if (p === '/api/admin/reset' && method === 'POST') {
    if (!requireAdmin(u, res)) return;
    const body = await readBody(req);
    if (body.scope === 'all') {
      sessions = {};
    } else if (body.id && sessions[body.id]) {
      delete sessions[body.id];
    }
    saveSessions(true);
    return sendJSON(res, 200, { ok: true });
  }

  if (p === '/api/admin/reload' && method === 'POST') {
    if (!requireAdmin(u, res)) return;
    const list = loadPapers();
    saveConfig();
    return sendJSON(res, 200, {
      ok: true,
      papers: list,
      warnings: [...papers.values()].map(x => ({ id: x.id, warnings: x.warnings }))
    });
  }

  return sendJSON(res, 404, { error: '接口不存在' });
}

function csvCell(v) {
  const s = String(v == null ? '' : v);
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function publicSession(s) {
  return {
    id: s.id, sid: s.sid, name: s.name, account: s.account || '', paperId: s.paperId,
    status: s.status, answers: s.answers || {}, index: s.index || 0,
    elapsed: s.elapsed || 0, loginAt: s.loginAt, submittedAt: s.submittedAt || 0,
    lastSeen: s.lastSeen || 0, ip: s.ip || '', score: s.score
  };
}

function buildReview(paper, answers) {
  const out = [];
  for (const s of paper.sections) {
    for (const g of s.groups) {
      for (const it of g.items) {
        const mine = answers[it.no] || '';
        out.push({
          no: it.no, mine, answer: it.answer, ok: mine === it.answer,
          topic: it.topic, explain: it.explain, section: s.title
        });
      }
    }
  }
  return out;
}

/* ------------------------------------------------------------------ 启动 */

function localIPs() {
  const out = [];
  const nets = os.networkInterfaces();
  for (const k of Object.keys(nets)) {
    for (const n of nets[k] || []) {
      if (n.family === 'IPv4' && !n.internal) out.push(n.address);
    }
  }
  return out;
}

function createServer() {
  return http.createServer((req, res) => {
    const u = new URL(req.url, 'http://' + (req.headers.host || 'localhost'));
    if (u.pathname.startsWith('/api/')) {
      handleApi(req, res, u).catch(err => {
        console.error('[API]', u.pathname, err.message);
        if (!res.headersSent) sendJSON(res, 500, { error: err.message || '服务器内部错误' });
      });
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return sendText(res, 405, '方法不允许');
    }
    serveStatic(res, u.pathname);
  });
}

function start(port, retry) {
  loadConfig();
  loadSessions();
  loadStudents();
  const list = loadPapers();
  saveConfig();

  const server = createServer();
  server.on('error', err => {
    if (err.code === 'EADDRINUSE' && retry > 0) {
      console.warn(`端口 ${port} 已被占用，尝试 ${port + 1} ...`);
      start(port + 1, retry - 1);
    } else {
      console.error('启动失败：', err.message);
      process.exit(1);
    }
  });
  server.listen(port, '0.0.0.0', () => {
    const ips = localIPs();
    const ip = ips[0] || '127.0.0.1';
    console.log('');
    console.log('============================================================');
    console.log('  在线考试系统  已启动');
    console.log('------------------------------------------------------------');
    console.log(`  试卷数量 : ${list.length} 套  (${list.map(x => x.id).join(', ') || '暂无试卷'})`);
    console.log(`  当前试卷 : ${config.exam.paperId || '未配置'}  共 ${list.find(x => x.id === config.exam.paperId)?.total || 0} 题`);
    console.log(`  登录方式 : ${config.exam.loginMode === 'account' ? '账号 + 密码' : '考试码 + 姓名 + 学号'}`);
    if (config.exam.loginMode === 'account') {
      console.log(`  学生账号 : ${studentAccounts.length} 个`);
    } else {
      console.log(`  考试码   : ${config.exam.code}`);
    }
    console.log('------------------------------------------------------------');
    console.log(`  教师端   : http://${ip}:${port}/teacher`);
    console.log(`  学生端   : http://${ip}:${port}/`);
    if (ips.length > 1) {
      console.log('  其他网卡 :');
      ips.slice(1).forEach(x => console.log(`             http://${x}:${port}/`));
    }
    console.log('------------------------------------------------------------');
    console.log('  提示：学生与教师需在同一局域网；关闭本窗口即停止服务。');
    console.log('============================================================');
    console.log('');
  });
}

const argPort = parseInt(process.argv[2], 10);
start(Number.isFinite(argPort) && argPort > 0 ? argPort : 8080, 12);

process.on('SIGINT', () => {
  if (saveTimer) { clearTimeout(saveTimer); }
  try { atomicWrite(SESSION_FILE, JSON.stringify(sessions, null, 1)); } catch (e) {}
  console.log('\n服务已停止。');
  process.exit(0);
});
