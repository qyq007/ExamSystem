'use strict';
/**
 * 数据仓库
 * ------------------------------------------------------------
 * config.json  考试配置
 * accounts.json 学生账号
 * papers/*.json 试卷
 * records/*.json 作答记录（一人一文件，便于单独迁移/备份）
 * uploads/*     上传的图片、音视频、附件
 *
 * 记录常驻内存，写盘做 1.2 秒合并，避免 200 人同时作答时疯狂写盘。
 */
const fs = require('fs');
const path = require('path');

const paths = require('./paths');
const util = require('./util');
const paperLib = require('./paper');

let inited = false;

/* ============================ 配置 ============================ */

const DEFAULT_CONFIG = {
  version: 3,
  exam: {
    title: '在线考试系统',
    code: 'EXAM2026',
    paperId: '',
    loginMode: 'code',              // code | account | open
    durationMin: 0,
    startAt: '',
    endAt: '',
    allowReview: true,
    allowLateSubmit: true,
    autoSubmitAtEnd: true,
    shuffleOptions: false,
    notice: '请按老师提供的登录信息进入答题，作答会自动保存并实时同步。',
    layoutMode: 'paged',            // paged 翻页 | scroll 滚动
    allowStudentSwitchLayout: true,
    teacherPassword: 'admin888',
    watermark: ''
  },
  upload: {
    maxMB: 50,
    studentMaxMB: 30
  }
};

let config = null;

function mergeExam(exam) {
  const out = Object.assign({}, DEFAULT_CONFIG.exam);
  exam = exam || {};
  Object.keys(out).forEach(function (k) {
    if (exam[k] !== undefined && exam[k] !== null) out[k] = exam[k];
  });
  out.durationMin = Math.max(0, Number(out.durationMin) || 0);
  out.layoutMode = out.layoutMode === 'scroll' ? 'scroll' : 'paged';
  if (['code', 'account', 'open'].indexOf(out.loginMode) < 0) out.loginMode = 'code';
  out.allowReview = !!out.allowReview;
  out.allowLateSubmit = !!out.allowLateSubmit;
  out.autoSubmitAtEnd = !!out.autoSubmitAtEnd;
  out.shuffleOptions = !!out.shuffleOptions;
  out.allowStudentSwitchLayout = !!out.allowStudentSwitchLayout;
  if (!String(out.teacherPassword || '').trim()) out.teacherPassword = DEFAULT_CONFIG.exam.teacherPassword;
  return out;
}

function loadConfig() {
  if (config) return config;
  const raw = util.readJson(paths.CONFIG_FILE, {}) || {};
  config = {
    version: DEFAULT_CONFIG.version,
    exam: mergeExam(raw.exam),
    upload: Object.assign({}, DEFAULT_CONFIG.upload, raw.upload || {})
  };
  return config;
}

function getConfig() {
  return loadConfig();
}

function saveConfig(patch) {
  const cur = loadConfig();
  if (patch && patch.exam) cur.exam = mergeExam(Object.assign({}, cur.exam, patch.exam));
  if (patch && patch.upload) cur.upload = Object.assign({}, cur.upload, patch.upload);
  cur.version = DEFAULT_CONFIG.version;
  util.writeJson(paths.CONFIG_FILE, cur);
  return cur;
}

/** 给学生端 / 未登录页面看的配置（不含密码） */
function publicConfig() {
  const e = getConfig().exam;
  return {
    title: e.title,
    code: e.loginMode === 'code' ? e.code : '',
    loginMode: e.loginMode,
    durationMin: e.durationMin,
    startAt: e.startAt,
    endAt: e.endAt,
    allowReview: e.allowReview,
    notice: e.notice,
    layoutMode: e.layoutMode,
    allowStudentSwitchLayout: e.allowStudentSwitchLayout,
    watermark: e.watermark
  };
}

/* ============================ 账号 ============================ */

function loadAccounts() {
  const raw = util.readJson(paths.ACCOUNTS_FILE, []);
  if (!Array.isArray(raw)) return [];
  return raw.map(function (a) {
    a = a || {};
    return {
      account: String(a.account || '').trim(),
      password: String(a.password == null ? '' : a.password),
      name: String(a.name || '').trim(),
      sid: String(a.sid || '').trim()
    };
  }).filter(function (a) { return a.account; });
}

function saveAccounts(list) {
  util.writeJson(paths.ACCOUNTS_FILE, list || []);
  return list || [];
}

/* ============================ 试卷 ============================ */

function paperFile(id) {
  return path.join(paths.dirs.papers, String(id).replace(/[^\w\u4e00-\u9fa5.\-]/g, '_') + '.json');
}

function listPapers() {
  let files = [];
  try {
    files = fs.readdirSync(paths.dirs.papers).filter(function (f) { return /\.json$/i.test(f); });
  } catch (e) { return []; }
  const out = [];
  files.forEach(function (f) {
    const p = util.readJson(path.join(paths.dirs.papers, f), null);
    if (!p || !p.sections) return;
    const s = paperLib.stats(p);
    out.push({
      id: p.id || f.replace(/\.json$/i, ''),
      title: p.title || f,
      file: f,
      totalQuestions: s.totalQuestions,
      fullScore: s.fullScore,
      byType: s.byType,
      updatedAt: p.updatedAt || 0
    });
  });
  out.sort(function (a, b) { return (b.updatedAt || 0) - (a.updatedAt || 0); });
  return out;
}

function loadPaper(id) {
  if (!id) return null;
  const direct = paperFile(id);
  if (fs.existsSync(direct)) {
    const p = util.readJson(direct, null);
    if (p) return paperLib.normalizePaper(p);
  }
  // 兜底：按 id 在所有文件里找
  const files = fs.existsSync(paths.dirs.papers) ? fs.readdirSync(paths.dirs.papers) : [];
  for (let i = 0; i < files.length; i++) {
    if (!/\.json$/i.test(files[i])) continue;
    const p = util.readJson(path.join(paths.dirs.papers, files[i]), null);
    if (p && p.id === id) return paperLib.normalizePaper(p);
  }
  return null;
}

function savePaper(raw) {
  const paper = paperLib.normalizePaper(raw);
  paper.updatedAt = util.now();
  if (!paper.id) paper.id = util.id('paper');
  util.writeJson(paperFile(paper.id), paper);
  return paper;
}

function deletePaper(id) {
  const f = paperFile(id);
  if (fs.existsSync(f)) { fs.unlinkSync(f); return true; }
  return false;
}

/** 当前启用的试卷（配置里没指定则取最近更新的一份） */
function activePaper() {
  const cfg = getConfig().exam;
  let p = cfg.paperId ? loadPaper(cfg.paperId) : null;
  if (p) return p;
  const list = listPapers();
  if (!list.length) return null;
  return loadPaper(list[0].id);
}

/* ============================ 作答记录 ============================ */

const records = new Map();
const dirty = new Set();
let flushTimer = null;

function recordFile(id) {
  return path.join(paths.dirs.records, String(id).replace(/[^\w\-]/g, '_') + '.json');
}

function loadRecords() {
  records.clear();
  let files = [];
  try { files = fs.readdirSync(paths.dirs.records).filter(function (f) { return /\.json$/i.test(f); }); } catch (e) { files = []; }
  files.forEach(function (f) {
    const r = util.readJson(path.join(paths.dirs.records, f), null);
    if (!r || !r.id) return;
    records.set(r.id, r);
  });
}

function flush() {
  if (!dirty.size) return;
  const ids = Array.from(dirty);
  dirty.clear();
  ids.forEach(function (id) {
    const r = records.get(id);
    if (!r) return;
    try { util.writeJson(recordFile(id), r); } catch (e) { console.error('[records] 写入失败', id, e.message); }
  });
}

function markDirty(r) {
  dirty.add(r.id);
  if (!flushTimer) {
    flushTimer = setTimeout(function () { flushTimer = null; flush(); }, 1200);
    if (flushTimer.unref) flushTimer.unref();
  }
}

function saveRecord(r, immediate) {
  records.set(r.id, r);
  if (immediate) {
    dirty.delete(r.id);
    try { util.writeJson(recordFile(r.id), r); } catch (e) { console.error('[records] 写入失败', r.id, e.message); }
  } else {
    markDirty(r);
  }
  return r;
}

function getRecord(id) {
  return records.get(id) || null;
}

function findRecordByToken(tk) {
  if (!tk) return null;
  let found = null;
  records.forEach(function (r) { if (r.token === tk) found = r; });
  return found;
}

function listRecords() {
  return Array.from(records.values());
}

function deleteRecord(id) {
  records.delete(id);
  dirty.delete(id);
  const f = recordFile(id);
  try { if (fs.existsSync(f)) fs.unlinkSync(f); } catch (e) { }
}

function clearRecords() {
  Array.from(records.keys()).forEach(deleteRecord);
}

/** 新建一条记录 */
function createRecord(data) {
  const r = Object.assign({
    id: util.id('r'),
    token: util.token(),
    paperId: '',
    name: '',
    sid: '',
    account: '',
    ip: '',
    ua: '',
    loginAt: util.now(),
    lastSeen: util.now(),
    elapsed: 0,
    status: 'answering',   // answering | submitted
    answers: {},
    marked: {},
    index: 0,
    layout: '',
    score: null,
    full: 0,
    detail: null,
    manual: {},
    pullAt: 0,
    submittedAt: 0
  }, data || {});
  return saveRecord(r, true);
}

/* ============================ 上传文件 ============================ */

function uploadsDir() {
  return paths.dirs.uploads;
}

/** 保存一个上传文件，返回 {file,name,size,mime} */
function saveUpload(buf, originalName, prefix) {
  const safe = util.safeName(originalName || 'file');
  const ext = path.extname(safe).toLowerCase().slice(0, 12);
  const base = path.basename(safe, path.extname(safe)).slice(0, 40) || 'file';
  const file = (prefix || 'u') + '_' + Date.now().toString(36) + '_' +
    require('crypto').randomBytes(3).toString('hex') + '__' + base.replace(/[^\w\u4e00-\u9fa5\-]/g, '_') + ext;
  util.writeFileAtomic(path.join(uploadsDir(), file), buf);
  return { file: file, name: safe, size: buf.length, mime: util.mimeOf(safe) };
}

function uploadPath(file) {
  const f = String(file || '');
  if (!f || f.indexOf('/') >= 0 || f.indexOf('\\') >= 0 || f.indexOf('..') >= 0) return null;
  const p = path.join(uploadsDir(), f);
  if (!fs.existsSync(p)) return null;
  return p;
}

/* ============================ 启动初始化 ============================ */

function init() {
  if (inited) return;
  paths.ensureDirs();
  loadConfig();
  loadRecords();
  // 首次运行：写入默认配置 & 示例试卷
  if (!fs.existsSync(paths.CONFIG_FILE)) util.writeJson(paths.CONFIG_FILE, getConfig());
  if (!fs.existsSync(paths.ACCOUNTS_FILE)) util.writeJson(paths.ACCOUNTS_FILE, []);
  seedSamplePaper();
  inited = true;

  process.on('exit', function () { try { flush(); } catch (e) { } });
  ['SIGINT', 'SIGTERM'].forEach(function (sig) {
    process.on(sig, function () {
      try { flush(); } catch (e) { }
      process.exit(0);
    });
  });
}

/** 题库为空时放一份可直接用的示例卷，避免“空系统”劝退 */
function seedSamplePaper() {
  try {
    const files = fs.readdirSync(paths.dirs.papers).filter(function (f) { return /\.json$/i.test(f); });
    if (files.length) return;
    const sample = path.join(paths.dirs.templates, '示例试卷.json');
    if (fs.existsSync(sample)) {
      const p = util.readJson(sample, null);
      if (p) {
        const paper = savePaper(p);
        const cfg = getConfig();
        if (!cfg.exam.paperId) saveConfig({ exam: { paperId: paper.id } });
      }
      return;
    }
    // 没有模板就造一份最简示例
    const paper = savePaper(makeBuiltinSample());
    if (!getConfig().exam.paperId) saveConfig({ exam: { paperId: paper.id } });
  } catch (e) {
    console.error('[seed] 示例试卷写入失败：', e.message);
  }
}

function makeBuiltinSample() {
  return {
    title: '示例试卷',
    intro: [{ type: 'text', text: '这是一份示例试卷，可以直接删除后在「题库」里新建自己的试卷。' }],
    sections: [
      {
        title: '一、单项选择题',
        questions: [
          {
            type: 'single', score: 2, topic: '示例',
            stem: '下列哪一项是本题的正确答案？',
            options: [{ key: 'A', text: '选项一' }, { key: 'B', text: '选项二（正确）' }, { key: 'C', text: '选项三' }, { key: 'D', text: '选项四' }],
            answer: ['B'],
            explain: '这是解析：选 B。'
          }
        ]
      }
    ]
  };
}

module.exports = {
  init: init,
  getConfig: getConfig,
  saveConfig: saveConfig,
  publicConfig: publicConfig,
  loadAccounts: loadAccounts,
  saveAccounts: saveAccounts,
  listPapers: listPapers,
  loadPaper: loadPaper,
  savePaper: savePaper,
  deletePaper: deletePaper,
  activePaper: activePaper,
  paperFile: paperFile,
  records: {
    load: loadRecords,
    list: listRecords,
    get: getRecord,
    findByToken: findRecordByToken,
    create: createRecord,
    save: saveRecord,
    remove: deleteRecord,
    clear: clearRecords,
    flush: flush
  },
  saveUpload: saveUpload,
  uploadPath: uploadPath,
  uploadsDir: uploadsDir
};
