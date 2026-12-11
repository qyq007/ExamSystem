'use strict';
/**
 * 考试系统 · 服务入口
 * ------------------------------------------------------------
 * 直接运行：  node server.js [端口]
 * 也可以被 electron/main.js 以 require('./server').start() 的方式复用。
 *
 * 只依赖 Node.js 内置模块，Windows / macOS / UOS / 麒麟 都能直接跑。
 */
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

const paths = require('./src/paths');
const store = require('./src/store');
const util = require('./src/util');
const httpLib = require('./src/http');
const studentRoutes = require('./src/routes/student');
const adminRoutes = require('./src/routes/admin');

const DEFAULT_PORT = Number(process.env.PORT) || 8080;

/* ---------------------------- 局域网地址 ---------------------------- */

function lanAddresses() {
  const out = [];
  const ifaces = os.networkInterfaces();
  Object.keys(ifaces).forEach(function (name) {
    (ifaces[name] || []).forEach(function (info) {
      if (info.family === 'IPv4' && !info.internal) {
        out.push({ name: name, address: info.address });
      }
    });
  });
  return out;
}

/* ---------------------------- 静态路由 ---------------------------- */

function safeJoin(root, urlPath) {
  const decoded = decodeURIComponent(urlPath.split('?')[0]);
  const p = path.normalize(path.join(root, decoded));
  if (p !== root && p.indexOf(root + path.sep) !== 0) return null;
  return p;
}

function serveStatic(req, res, urlPath) {
  // /assets/...  /favicon.ico
  let file = null;
  if (urlPath.indexOf('/assets/') === 0) {
    file = safeJoin(paths.dirs.assets, urlPath.slice('/assets/'.length));
  } else if (urlPath === '/favicon.ico') {
    file = path.join(paths.dirs.assets, 'favicon.ico');
    if (!fs.existsSync(file)) file = path.join(paths.dirs.assets, 'favicon.png');
    if (!fs.existsSync(file)) {
      res.writeHead(204);
      res.end();
      return true;
    }
  }
  if (!file) return false;
  if (!fs.existsSync(file)) { httpLib.sendError(res, 404, '资源不存在'); return true; }
  httpLib.serveFile(req, res, file);
  return true;
}

/* ---------------------------- 请求分发 ---------------------------- */

function createServer() {
  store.init();

  return http.createServer(async function (req, res) {
    const urlPath = httpLib.pathname(req);
    const method = req.method || 'GET';
    const ctx = { req: req, res: res, path: urlPath, query: httpLib.query(req), method: method };

    // 跨域（桌面版用 file:// 或另一个端口时会用到）
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');

    try {
      if (method === 'OPTIONS') {
        res.writeHead(204, {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Headers': 'content-type,x-admin-token',
          'Access-Control-Allow-Methods': 'GET,POST,DELETE,OPTIONS'
        });
        res.end();
        return;
      }

      // ---------- API ----------
      if (urlPath.indexOf('/api/student') === 0 || urlPath === '/api/meta') {
        await studentRoutes.handle(ctx);
        return;
      }
      if (urlPath.indexOf('/api/admin') === 0) {
        await adminRoutes.handle(ctx);
        return;
      }

      // ---------- 上传的文件 ----------
      if (urlPath.indexOf('/files/') === 0) {
        const name = decodeURIComponent(urlPath.slice('/files/'.length));
        const fp = store.uploadPath(name);
        if (!fp) { httpLib.sendError(res, 404, '文件不存在'); return; }
        const download = ctx.query.download ? (ctx.query.filename || name) : '';
        httpLib.serveFile(req, res, fp, { download: download });
        return;
      }

      // ---------- 静态资源 ----------
      if (serveStatic(req, res, urlPath)) return;

      // ---------- 页面 ----------
      if (method !== 'GET' && method !== 'HEAD') {
        httpLib.sendError(res, 405, '不支持的请求方法');
        return;
      }
      if (urlPath === '/' || urlPath === '/index.html' || urlPath === '/student') {
        httpLib.serveFile(req, res, path.join(paths.dirs.publicDir, 'index.html'));
        return;
      }
      if (urlPath === '/teacher' || urlPath === '/teacher/' || urlPath === '/teacher.html' || urlPath === '/admin') {
        httpLib.serveFile(req, res, path.join(paths.dirs.publicDir, 'teacher.html'));
        return;
      }
      httpLib.sendError(res, 404, '页面不存在：' + urlPath);
    } catch (e) {
      const code = e && e.code ? (typeof e.code === 'number' ? e.code : 500) : 500;
      if (code >= 500) console.error('[server]', e && e.stack ? e.stack : e);
      try { httpLib.sendError(res, code >= 400 && code < 600 ? code : 500, e && e.message ? e.message : '服务器内部错误'); } catch (e2) { }
    }
  });
}

/* ---------------------------- 启动 ---------------------------- */

function listen(server, port, tries) {
  return new Promise(function (resolve, reject) {
    function attempt(p, left) {
      const onError = function (err) {
        server.removeListener('listening', onListening);
        if (err.code === 'EADDRINUSE' && left > 0) {
          attempt(p + 1, left - 1);
        } else {
          reject(err);
        }
      };
      const onListening = function () {
        server.removeListener('error', onError);
        resolve(server.address().port);
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(p, '0.0.0.0');
    }
    attempt(port, tries === undefined ? 20 : tries);
  });
}

function banner(port) {
  const cfg = store.getConfig();
  const paper = store.activePaper();
  const st = paper ? require('./src/paper').stats(paper) : { totalQuestions: 0, fullScore: 0 };
  const lines = [];
  lines.push('');
  lines.push('  ============================================');
  lines.push('   考试系统 已启动');
  lines.push('  ============================================');
  lines.push('   试卷     : ' + (paper ? paper.title + '  共 ' + st.totalQuestions + ' 题 / ' + st.fullScore + ' 分' : '（题库为空，请到教师端新建试卷）'));
  lines.push('   登录方式 : ' + ({ code: '考试码 + 姓名 + 学号', account: '账号 + 密码', open: '姓名 + 学号' }[cfg.exam.loginMode] || cfg.exam.loginMode));
  lines.push('   考试码   : ' + (cfg.exam.loginMode === 'code' ? cfg.exam.code : '（未启用）'));
  lines.push('   教师密码 : ' + cfg.exam.teacherPassword);
  lines.push('');
  lines.push('   教师端   : http://127.0.0.1:' + port + '/teacher');
  lines.push('   学生端   : http://127.0.0.1:' + port + '/');
  const lan = lanAddresses();
  if (lan.length) {
    lan.forEach(function (a) {
      lines.push('   局域网   : http://' + a.address + ':' + port + '/   (' + a.name + ')');
    });
  }
  lines.push('');
  lines.push('   数据目录 : ' + paths.DATA_DIR);
  lines.push('   关闭窗口即停止服务。');
  lines.push('');
  console.log(lines.join('\n'));
}

async function start(opts) {
  opts = opts || {};
  const server = createServer();
  const port = await listen(server, opts.port || DEFAULT_PORT);
  if (opts.quiet !== true) banner(port);
  return { server: server, port: port };
}

if (require.main === module) {
  const argPort = parseInt(process.argv[2], 10);
  start({ port: isFinite(argPort) && argPort > 0 ? argPort : DEFAULT_PORT }).catch(function (e) {
    console.error('启动失败：', e.message);
    process.exit(1);
  });
}

module.exports = { createServer: createServer, start: start, lanAddresses: lanAddresses };
