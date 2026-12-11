'use strict';
/**
 * 路径与目录约定
 * ------------------------------------------------------------
 * 所有“会被修改的数据”都放在同一个 data 目录里，便于整体迁移：
 *
 *   data/
 *   ├─ config.json     考试配置（登录方式、模式、时长…）
 *   ├─ accounts.json   学生账号
 *   ├─ papers/         试卷（一题一份 JSON，可用 VS Code 直接改）
 *   ├─ records/        所有作答记录（一人一个 JSON）
 *   └─ uploads/        图片 / 代码 / 音视频 / 附件 / 学生上传的作业
 *
 * 通过环境变量 EXAM_DATA_DIR 可以把整个 data 目录搬到别处
 * （桌面版默认放在系统的用户数据目录，见 electron/main.js）。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

function resolveDataDir() {
  const fromEnv = process.env.EXAM_DATA_DIR;
  if (fromEnv && fromEnv.trim()) return path.resolve(fromEnv.trim());
  return path.join(ROOT, 'data');
}

const DATA_DIR = resolveDataDir();

/** 模板目录：优先数据目录，其次源码目录，最后安装包内置资源 */
function resolveTemplates() {
  const candidates = [
    path.join(DATA_DIR, 'templates'),
    path.join(ROOT, 'data', 'templates'),
    process.resourcesPath ? path.join(process.resourcesPath, 'templates') : ''
  ].filter(Boolean);
  for (let i = 0; i < candidates.length; i++) {
    try { if (fs.statSync(candidates[i]).isDirectory()) return candidates[i]; } catch (e) { }
  }
  return path.join(DATA_DIR, 'templates');
}

const dirs = {
  root: ROOT,
  data: DATA_DIR,
  papers: path.join(DATA_DIR, 'papers'),
  records: path.join(DATA_DIR, 'records'),
  uploads: path.join(DATA_DIR, 'uploads'),
  templates: resolveTemplates(),
  publicDir: path.join(ROOT, 'public'),
  assets: path.join(ROOT, 'public', 'assets')
};

/**
 * 确保必需目录存在（首次启动时自动创建）。
 */
function ensureDirs() {
  ['data', 'papers', 'records', 'uploads'].forEach(function (k) {
    fs.mkdirSync(dirs[k], { recursive: true });
  });
}

module.exports = {
  ROOT: ROOT,
  DATA_DIR: DATA_DIR,
  dirs: dirs,
  ensureDirs: ensureDirs,
  CONFIG_FILE: path.join(DATA_DIR, 'config.json'),
  ACCOUNTS_FILE: path.join(DATA_DIR, 'accounts.json')
};
