'use strict';
/**
 * 通用小工具：ID、时间、原子写文件、字符串清洗
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

/** 生成短 ID，如 q_l8x2k9a1 */
function id(prefix) {
  return (prefix || 'x') + '_' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex');
}

/** 生成登录令牌 */
function token() {
  return crypto.randomBytes(18).toString('hex');
}

function now() {
  return Date.now();
}

/** 读取 JSON；文件不存在或损坏时返回 fallback */
function readJson(file, fallback) {
  try {
    const txt = fs.readFileSync(file, 'utf8');
    if (!txt.trim()) return fallback;
    return JSON.parse(txt);
  } catch (e) {
    return fallback;
  }
}

/** 原子写：先写临时文件再改名，避免断电/崩溃留下半个文件 */
function writeJson(file, data) {
  const tmp = file + '.' + process.pid + '.tmp';
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

function writeFileAtomic(file, buf) {
  const tmp = file + '.' + process.pid + '.tmp';
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(tmp, buf);
  fs.renameSync(tmp, file);
}

/** 删除文件名里的危险字符，保留中文 */
function safeName(name, fallback) {
  let s = String(name || '').replace(/[\\/:*?"<>|\r\n\t]/g, '_').trim();
  s = s.replace(/^\.+/, '');
  if (s.length > 80) {
    const ext = path.extname(s).slice(0, 12);
    s = s.slice(0, 80 - ext.length) + ext;
  }
  return s || (fallback || 'file');
}

function formatBytes(n) {
  n = Number(n) || 0;
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  if (n < 1024 * 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' MB';
  return (n / 1024 / 1024 / 1024).toFixed(2) + ' GB';
}

/** 取客户端的真实 IP（局域网用 x-forwarded-for 亦可） */
function clientIp(req) {
  const h = req.headers['x-forwarded-for'];
  if (h) return String(h).split(',')[0].trim();
  return (req.socket && req.socket.remoteAddress ? req.socket.remoteAddress : '').replace(/^::ffff:/, '');
}

/** 深拷贝（只处理 JSON 结构） */
function clone(o) {
  return o === undefined ? undefined : JSON.parse(JSON.stringify(o));
}

/** 限制数值范围 */
function clamp(v, min, max) {
  v = Number(v);
  if (!isFinite(v)) v = min;
  return Math.max(min, Math.min(max, v));
}

/** 按扩展名猜 MIME */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.ogv': 'video/ogg',
  '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.flac': 'audio/flac',
  '.pdf': 'application/pdf',
  '.zip': 'application/zip',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf'
};

function mimeOf(file) {
  return MIME[path.extname(String(file)).toLowerCase()] || 'application/octet-stream';
}

module.exports = {
  id: id,
  token: token,
  now: now,
  readJson: readJson,
  writeJson: writeJson,
  writeFileAtomic: writeFileAtomic,
  safeName: safeName,
  formatBytes: formatBytes,
  clientIp: clientIp,
  clone: clone,
  clamp: clamp,
  mimeOf: mimeOf
};
