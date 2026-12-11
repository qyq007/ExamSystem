'use strict';
/**
 * 桌面版主进程（Electron）
 * ------------------------------------------------------------
 * 1. 决定数据目录：优先程序同目录的 data（便携模式），
 *    macOS 的 .app 内部不可写，退回到系统用户数据目录。
 * 2. 在本机启动内置 HTTP 服务，然后用窗口打开教师端；
 *    学生仍用浏览器访问局域网地址，与网页版完全一致。
 */
const { app, BrowserWindow, Menu, shell, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');

let mainWindow = null;
let serverInfo = null;

/* ---------------------------- 数据目录 ---------------------------- */

function isWritable(dir) {
  try {
    const test = path.join(dir, '.write-test-' + Date.now());
    fs.writeFileSync(test, '1');
    fs.unlinkSync(test);
    return true;
  } catch (e) {
    return false;
  }
}

function resolveDataDir() {
  if (process.env.EXAM_DATA_DIR && process.env.EXAM_DATA_DIR.trim()) {
    return path.resolve(process.env.EXAM_DATA_DIR.trim());
  }
  if (!app.isPackaged) return path.join(__dirname, '..', 'data');
  // Windows 便携版：脚本（exe）本体所在目录
  if (process.env.PORTABLE_EXECUTABLE_DIR) {
    return path.join(process.env.PORTABLE_EXECUTABLE_DIR, 'data');
  }
  // Linux AppImage：数据放在 .AppImage 文件旁边，方便拷走
  if (process.env.APPIMAGE) {
    return path.join(path.dirname(process.env.APPIMAGE), 'data');
  }
  const exeDir = path.dirname(app.getPath('exe'));
  if (process.platform !== 'darwin' && isWritable(exeDir)) {
    return path.join(exeDir, 'data');
  }
  return path.join(app.getPath('userData'), 'data');
}

/** 首次运行时把随包附带的模板复制到数据目录 */
function seedTemplates(dataDir) {
  const target = path.join(dataDir, 'templates');
  const candidates = [
    process.resourcesPath ? path.join(process.resourcesPath, 'templates') : '',
    path.join(__dirname, '..', 'data', 'templates')
  ];
  const src = candidates.filter(Boolean).find(function (p) { return p && fs.existsSync(p); });
  if (!src) return;
  try {
    fs.mkdirSync(target, { recursive: true });
    fs.readdirSync(src).forEach(function (f) {
      const dst = path.join(target, f);
      if (!fs.existsSync(dst)) fs.copyFileSync(path.join(src, f), dst);
    });
  } catch (e) {
    console.error('[seed] 模板复制失败', e.message);
  }
}

/* ---------------------------- 窗口与菜单 ---------------------------- */

function lanList(port) {
  const out = [];
  const ifaces = os.networkInterfaces();
  Object.keys(ifaces).forEach(function (name) {
    (ifaces[name] || []).forEach(function (info) {
      if (info.family === 'IPv4' && !info.internal) {
        out.push('http://' + info.address + ':' + port + '/   (' + name + ')');
      }
    });
  });
  return out;
}

function showAddresses() {
  if (!serverInfo) return;
  const lan = lanList(serverInfo.port);
  dialog.showMessageBox({
    type: 'info',
    title: '学生访问地址',
    message: '请让学生在同一局域网内用浏览器打开下面的地址：',
    detail: (lan.length ? lan.join('\n') : '（未检测到局域网地址，请检查网络连接）') +
      '\n\n教师端：http://127.0.0.1:' + serverInfo.port + '/teacher' +
      '\n考试码在「考试设置」里查看。',
    buttons: ['知道了']
  });
}

function openDataDir(dataDir) {
  shell.openPath(dataDir);
}

function buildMenu(dataDir) {
  const template = [
    {
      label: '考试',
      submenu: [
        {
          label: '打开教师端',
          accelerator: 'CmdOrCtrl+1',
          click: function () { if (serverInfo) mainWindow.loadURL('http://127.0.0.1:' + serverInfo.port + '/teacher'); }
        },
        {
          label: '打开学生端（本机预览）',
          accelerator: 'CmdOrCtrl+2',
          click: function () { if (serverInfo) mainWindow.loadURL('http://127.0.0.1:' + serverInfo.port + '/'); }
        },
        { type: 'separator' },
        { label: '学生访问地址…', click: showAddresses },
        { label: '打开数据文件夹', click: function () { openDataDir(dataDir); } },
        { type: 'separator' },
        { role: process.platform === 'darwin' ? 'close' : 'quit', label: '退出' }
      ]
    },
    {
      label: '编辑',
      submenu: [
        { role: 'undo', label: '撤销' },
        { role: 'redo', label: '重做' },
        { type: 'separator' },
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '复制' },
        { role: 'paste', label: '粘贴' },
        { role: 'selectAll', label: '全选' }
      ]
    },
    {
      label: '视图',
      submenu: [
        { role: 'reload', label: '刷新' },
        { role: 'toggleDevTools', label: '开发者工具' },
        { type: 'separator' },
        { role: 'resetZoom', label: '实际大小' },
        { role: 'zoomIn', label: '放大' },
        { role: 'zoomOut', label: '缩小' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: '全屏' }
      ]
    },
    {
      label: '帮助',
      submenu: [
        {
          label: '使用说明',
          click: function () {
            const f = path.join(process.resourcesPath || '', '使用说明.md');
            if (fs.existsSync(f)) shell.openPath(f);
            else shell.openExternal('https://github.com/');
          }
        },
        {
          label: '关于',
          click: function () {
            dialog.showMessageBox({
              type: 'info',
              title: '关于',
              message: '考试系统 ' + app.getVersion(),
              detail: '局域网在线考试系统\n数据目录：' + dataDir,
              buttons: ['好']
            });
          }
        }
      ]
    }
  ];
  if (process.platform === 'darwin') {
    template.unshift({ label: app.name, submenu: [{ role: 'about' }, { type: 'separator' }, { role: 'quit', label: '退出' }] });
  }
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 880,
    minWidth: 960,
    minHeight: 620,
    backgroundColor: '#f4f6fa',
    show: false,
    autoHideMenuBar: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false
    }
  });
  mainWindow.once('ready-to-show', function () { mainWindow.show(); });
  mainWindow.loadURL('http://127.0.0.1:' + serverInfo.port + '/teacher');
  mainWindow.webContents.setWindowOpenHandler(function (details) {
    shell.openExternal(details.url);
    return { action: 'deny' };
  });
  mainWindow.on('closed', function () { mainWindow = null; });
}

/* ---------------------------- 生命周期 ---------------------------- */

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', function () {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async function () {
    const dataDir = resolveDataDir();
    fs.mkdirSync(dataDir, { recursive: true });
    process.env.EXAM_DATA_DIR = dataDir;
    seedTemplates(dataDir);

    try {
      // 必须在设置 EXAM_DATA_DIR 之后再加载，路径模块读取环境变量
      const server = require('../server');
      serverInfo = await server.start({ port: Number(process.env.PORT) || 8080, quiet: true });
    } catch (e) {
      dialog.showErrorBox('启动失败', '无法启动本地服务：\n' + e.message + '\n\n常见原因：端口被占用，或数据目录没有写入权限。');
      app.quit();
      return;
    }

    buildMenu(dataDir);
    createWindow();

    app.on('activate', function () {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', function () {
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('before-quit', function () {
    if (serverInfo && serverInfo.server) {
      try { serverInfo.server.close(); } catch (e) { }
    }
  });
}
