'use strict';
/**
 * 极简 HTTP 工具层（无第三方依赖）
 * - JSON 请求体解析
 * - multipart/form-data 上传解析
 * - 静态文件服务（支持 Range，音视频可拖动进度条）
 */
const fs = require('fs');
const path = require('path');
const util = require('./util');

const MAX_JSON = 40 * 1024 * 1024;      // 单次 JSON 请求上限（题库导入可能较大）
const DEFAULT_UPLOAD = 200 * 1024 * 1024;

function sendJson(res, code, obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function sendText(res, code, text, type) {
  const body = Buffer.from(String(text), 'utf8');
  res.writeHead(code, {
    'Content-Type': type || 'text/plain; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function sendError(res, code, message) {
  sendJson(res, code, { error: message });
}

/** 读取请求体 */
function readBody(req, limit) {
  return new Promise(function (resolve, reject) {
    const chunks = [];
    let size = 0;
    let done = false;
    req.on('data', function (c) {
      if (done) return;
      size += c.length;
      if (size > (limit || MAX_JSON)) {
        done = true;
        reject(Object.assign(new Error('请求内容过大'), { code: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', function () { if (!done) { done = true; resolve(Buffer.concat(chunks)); } });
    req.on('error', function (e) { if (!done) { done = true; reject(e); } });
  });
}

async function readJsonBody(req, limit) {
  const buf = await readBody(req, limit);
  if (!buf.length) return {};
  try {
    return JSON.parse(buf.toString('utf8'));
  } catch (e) {
    throw Object.assign(new Error('请求数据不是合法的 JSON'), { code: 400 });
  }
}

/**
 * 解析 multipart/form-data
 * @returns {{fields:Object, files:Array<{field,filename,mime,data}>}}
 */
async function readMultipart(req, limit) {
  const ct = String(req.headers['content-type'] || '');
  const m = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(ct);
  if (!m) throw Object.assign(new Error('不是 multipart 请求'), { code: 400 });
  const boundary = (m[1] || m[2]).trim();
  const buf = await readBody(req, limit || DEFAULT_UPLOAD);
  const raw = buf.toString('latin1');
  const delim = '--' + boundary;
  const parts = raw.split(delim);
  const fields = {};
  const files = [];
  for (let i = 0; i < parts.length; i++) {
    let p = parts[i];
    if (!p || p === '--\r\n' || p === '--') continue;
    p = p.replace(/^\r\n/, '');
    const headEnd = p.indexOf('\r\n\r\n');
    if (headEnd < 0) continue;
    const head = p.slice(0, headEnd);
    let data = p.slice(headEnd + 4);
    if (data.slice(-2) === '\r\n') data = data.slice(0, -2);
    const nameM = /name="([^"]*)"/i.exec(head);
    const fileM = /filename="([^"]*)"/i.exec(head);
    const typeM = /Content-Type:\s*([^\r\n]+)/i.exec(head);
    const field = nameM ? nameM[1] : '';
    if (fileM) {
      if (!fileM[1]) continue; // 空文件
      files.push({
        field: field,
        filename: Buffer.from(fileM[1], 'latin1').toString('utf8'),
        mime: typeM ? typeM[1].trim() : 'application/octet-stream',
        data: Buffer.from(data, 'latin1')
      });
    } else {
      fields[field] = Buffer.from(data, 'latin1').toString('utf8');
    }
  }
  return { fields: fields, files: files };
}

/** 静态文件（支持 Range） */
function serveFile(req, res, filePath, opts) {
  opts = opts || {};
  let st;
  try { st = fs.statSync(filePath); } catch (e) { sendError(res, 404, '文件不存在'); return; }
  if (!st.isFile()) { sendError(res, 404, '文件不存在'); return; }

  const mime = util.mimeOf(filePath);
  const headers = {
    'Content-Type': mime,
    'Last-Modified': st.mtime.toUTCString(),
    'Accept-Ranges': 'bytes'
  };
  if (opts.download) {
    headers['Content-Disposition'] = 'attachment; filename*=UTF-8\'\'' + encodeURIComponent(opts.download);
  } else {
    headers['Content-Disposition'] = 'inline';
  }
  // 图片/字体可缓存，HTML/JS 不缓存，避免改完看不到效果
  if (/^(image|font|video|audio)\//.test(mime)) headers['Cache-Control'] = 'public, max-age=86400';
  else headers['Cache-Control'] = 'no-cache';

  const range = req.headers.range;
  if (range && /^bytes=/.test(range)) {
    const parts = range.replace(/bytes=/, '').split('-');
    const start = parts[0] ? parseInt(parts[0], 10) : 0;
    const end = parts[1] ? parseInt(parts[1], 10) : st.size - 1;
    if (isNaN(start) || isNaN(end) || start > end || start >= st.size) {
      res.writeHead(416, { 'Content-Range': 'bytes */' + st.size });
      res.end();
      return;
    }
    headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + st.size;
    headers['Content-Length'] = end - start + 1;
    res.writeHead(206, headers);
    fs.createReadStream(filePath, { start: start, end: end }).pipe(res);
    return;
  }
  headers['Content-Length'] = st.size;
  res.writeHead(200, headers);
  if (req.method === 'HEAD') { res.end(); return; }
  fs.createReadStream(filePath).pipe(res);
}

/** 解析 URL 查询参数 */
function query(req) {
  const out = {};
  const qs = String(req.url || '').split('?')[1] || '';
  qs.split('&').forEach(function (kv) {
    if (!kv) return;
    const i = kv.indexOf('=');
    const k = decodeURIComponent((i < 0 ? kv : kv.slice(0, i)).replace(/\+/g, ' '));
    const v = i < 0 ? '' : decodeURIComponent(kv.slice(i + 1).replace(/\+/g, ' '));
    out[k] = v;
  });
  return out;
}

function pathname(req) {
  const u = String(req.url || '/');
  const i = u.indexOf('?');
  return i < 0 ? u : u.slice(0, i);
}

module.exports = {
  sendJson: sendJson,
  sendText: sendText,
  sendError: sendError,
  readBody: readBody,
  readJsonBody: readJsonBody,
  readMultipart: readMultipart,
  serveFile: serveFile,
  query: query,
  pathname: pathname,
  MAX_JSON: MAX_JSON
};
