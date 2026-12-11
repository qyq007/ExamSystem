'use strict';
/**
 * Linux 包构建器（不依赖 Linux 工具链）
 * ------------------------------------------------------------
 * 为什么需要它：electron-builder 在 Windows 上出 Linux 安装包时，
 * deb/rpm 依赖 Ruby 写的 fpm、AppImage 依赖 mksquashfs，都是 Linux
 * 专属二进制，跑不起来；而 Windows 文件系统也存不住 POSIX 权限位
 * （chmod 755 无效，系统 tar 会把所有文件打成 0644），解压后应用
 * 无法执行。
 *
 * 因此这里直接用 Node 写 ustar 归档 + ar 封装：
 *   - 权限位由 EXEC_FILES 精确指定，不依赖宿主文件系统
 *   - 产出 .deb（UOS / Deepin / Ubuntu 系，双击安装）
 *   - 产出 .tar.gz（通用免安装，解压即用）
 *
 * 用法：
 *   node scripts/build-linux-pkg.js            # 两种都出
 *   node scripts/build-linux-pkg.js --deb      # 只出 deb
 *   node scripts/build-linux-pkg.js --tar      # 只出 tar.gz
 * 前置：先跑 npx electron-builder --linux --dir 得到 dist/linux-unpacked
 */

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const SRC = path.join(DIST, 'linux-unpacked');
const TMP = path.join(ROOT, '.tmp-pkg');
const pkg = require(path.join(ROOT, 'package.json'));

const VERSION = pkg.version;
const APP_NAME = pkg.build.productName || '考试系统';
// electron-builder 在 linux 下用 package.json 的 name 作为可执行文件名
const BIN = pkg.name;
const INSTALL_DIR = '/opt/' + APP_NAME;

/** 需要可执行位的文件（依据官方 electron linux zip 的实际权限） */
const EXEC_FILES = new Set([
  BIN,
  'electron',
  'chrome-sandbox',
  'chrome_crashpad_handler',
  'libffmpeg.so',
  'libEGL.so',
  'libGLESv2.so',
  'libvk_swiftshader.so',
  'libvulkan.so.1'
]);

const DEB_ARCH = 'amd64';
const DEB_DEPS = [
  'libgtk-3-0', 'libnotify4', 'libnss3', 'libxss1', 'libxtst6',
  'xdg-utils', 'libatspi2.0-0', 'libuuid1', 'libsecret-1-0'
];

/* ============================ tar 写入 ============================ */

const BLOCK = 512;

function writeAscii(buf, off, len, str) {
  buf.write(str, off, len, 'ascii');
}

function writeOctal(buf, off, len, value) {
  const s = Math.floor(value).toString(8);
  if (s.length > len - 1) throw new Error('八进制字段溢出: ' + value);
  buf.write(s.padStart(len - 1, '0'), off, len - 1, 'ascii');
  buf[off + len - 1] = 0;
}

/** 构造一个 ustar 头；name 超过 100 字节时交给调用方走 GNU 长名 */
function makeHeader(entry, nameOverride) {
  const name = nameOverride || entry.name;
  const nameBytes = Buffer.byteLength(name, 'utf8');
  if (nameBytes > 100) return null; // 需要 GNU LongLink

  const buf = Buffer.alloc(BLOCK, 0);
  buf.write(name, 0, Math.min(nameBytes, 100), 'utf8');
  writeOctal(buf, 100, 8, entry.mode || 0o644);
  writeOctal(buf, 108, 8, 0);            // uid = root
  writeOctal(buf, 116, 8, 0);            // gid = root
  writeOctal(buf, 124, 12, entry.size || 0);
  writeOctal(buf, 136, 12, Math.floor(entry.mtime / 1000));
  buf.fill(0x20, 148, 156);              // 校验和先填空格
  buf.write(entry.type || '0', 156, 1, 'ascii');
  if (entry.linkname) buf.write(entry.linkname, 157, 100, 'utf8');
  buf.write('ustar', 257, 5, 'ascii');
  buf[262] = 0;
  buf.write('00', 263, 2, 'ascii');
  buf.write('root', 265, 4, 'ascii');
  buf.write('root', 297, 4, 'ascii');
  writeOctal(buf, 329, 8, 0);
  writeOctal(buf, 337, 8, 0);

  let sum = 0;
  for (let i = 0; i < BLOCK; i++) sum += buf[i];
  const chk = sum.toString(8).padStart(6, '0');
  buf.write(chk, 148, 6, 'ascii');
  buf[154] = 0;
  buf[155] = 0x20;
  return buf;
}

function padLength(size) {
  const rem = size % BLOCK;
  return rem === 0 ? 0 : BLOCK - rem;
}

class TarWriter {
  constructor(file) {
    this.file = file;
    this.fd = fs.openSync(file, 'w');
    this.mtime = Date.now();
  }

  async _write(buf) {
    let off = 0;
    while (off < buf.length) {
      off += fs.writeSync(this.fd, buf, off, buf.length - off);
    }
  }

  async addDir(archiveName) {
    const name = archiveName.endsWith('/') ? archiveName : archiveName + '/';
    let header = makeHeader({ name, mode: 0o755, size: 0, mtime: this.mtime, type: '5' });
    if (!header) {
      await this._longName(name);
      header = makeHeader({ name, mode: 0o755, size: 0, mtime: this.mtime, type: '5' },
        Buffer.from(name, 'utf8').slice(0, 100).toString('utf8'));
    }
    await this._write(header);
  }

  async _longName(fullName) {
    const data = Buffer.from(fullName, 'utf8');
    const h = makeHeader(
      { name: '././@LongLink', mode: 0o644, size: data.length + 1, mtime: this.mtime, type: 'L' },
      '././@LongLink'
    );
    await this._write(h);
    const payload = Buffer.concat([data, Buffer.from([0])]);
    await this._write(payload);
    const pad = padLength(payload.length);
    if (pad) await this._write(Buffer.alloc(pad, 0));
  }

  /** 写入一个普通文件，返回 [size, md5] */
  async addFile(archiveName, srcPath, mode, md5) {
    const st = await fsp.stat(srcPath);
    const size = st.size;
    let header = makeHeader({ name: archiveName, mode, size, mtime: this.mtime, type: '0' });
    if (!header) {
      await this._longName(archiveName);
      header = makeHeader({ name: archiveName, mode, size, mtime: this.mtime, type: '0' },
        Buffer.from(archiveName, 'utf8').slice(0, 100).toString('utf8'));
    }
    await this._write(header);

    const fh = await fsp.open(srcPath, 'r');
    const chunk = Buffer.alloc(4 * 1024 * 1024);
    let left = size;
    let pos = 0;
    try {
      while (left > 0) {
        const { bytesRead } = await fh.read(chunk, 0, Math.min(chunk.length, left), pos);
        if (bytesRead === 0) break;
        const slice = chunk.subarray(0, bytesRead);
        if (md5) md5.update(slice);
        await this._write(slice);
        pos += bytesRead;
        left -= bytesRead;
      }
    } finally {
      await fh.close();
    }
    const pad = padLength(size);
    if (pad) await this._write(Buffer.alloc(pad, 0));
    return size;
  }

  close() {
    fs.writeSync(this.fd, Buffer.alloc(BLOCK * 2, 0));
    fs.closeSync(this.fd);
  }
}

/** 递归收集一棵目录树，返回 [{rel, abs, isDir, size}]，目录在前、名称排序 */
async function walk(root) {
  const out = [];
  async function visit(dir, rel) {
    const items = (await fsp.readdir(dir, { withFileTypes: true })).sort(function (a, b) {
      return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
    });
    for (const it of items) {
      const abs = path.join(dir, it.name);
      const relChild = rel ? rel + '/' + it.name : it.name;
      if (it.isDirectory()) {
        out.push({ rel: relChild, abs, isDir: true });
        await visit(abs, relChild);
      } else if (it.isFile()) {
        const st = await fsp.stat(abs);
        out.push({ rel: relChild, abs, isDir: false, size: st.size });
      }
    }
  }
  await visit(root, '');
  return out;
}

/* ============================ ar 封装（deb） ============================ */

const AR_MAGIC = Buffer.from('!<arch>\n', 'ascii');

function arHeader(name, size, mtime) {
  const buf = Buffer.alloc(60, 0x20);
  writeAscii(buf, 0, 16, name.slice(0, 15));
  writeAscii(buf, 16, 12, String(Math.floor(mtime / 1000)));
  writeAscii(buf, 28, 6, '0');
  writeAscii(buf, 34, 6, '0');
  writeAscii(buf, 40, 8, '100644');
  writeAscii(buf, 48, 10, String(size));
  buf.write('`\n', 58, 2, 'ascii');
  return buf;
}

async function writeAr(dest, members) {
  const out = fs.createWriteStream(dest);
  const ready = new Promise((res, rej) => { out.on('ready', res); out.on('error', rej); });
  await ready;
  const write = (b) => new Promise((res) => { if (out.write(b)) res(); else out.once('drain', res); });
  await write(AR_MAGIC);
  for (const m of members) {
    await write(arHeader(m.name, m.size, Date.now()));
    const fh = await fsp.open(m.path, 'r');
    const chunk = Buffer.alloc(4 * 1024 * 1024);
    let pos = 0;
    try {
      while (pos < m.size) {
        const { bytesRead } = await fh.read(chunk, 0, Math.min(chunk.length, m.size - pos), pos);
        if (bytesRead === 0) break;
        await write(Buffer.from(chunk.subarray(0, bytesRead)));
        pos += bytesRead;
      }
    } finally {
      await fh.close();
    }
    if (m.size % 2 === 1) await write(Buffer.from('\n', 'ascii'));
  }
  await new Promise((res) => out.end(res));
}

/* ============================ gzip ============================ */

function gzipFile(src, dest) {
  return new Promise((res, rej) => {
    const pipe = fs.createReadStream(src)
      .pipe(zlib.createGzip({ level: 6 }))
      .pipe(fs.createWriteStream(dest));
    pipe.on('finish', res);
    pipe.on('error', rej);
  });
}

function tarFileInMemory(entries) {
  // entries: [{name, mode, data(Buffer) 或 dir:true}]
  const parts = [];
  const now = Date.now();
  for (const e of entries) {
    const isDir = !!e.dir;
    const size = isDir ? 0 : e.data.length;
    const header = makeHeader({
      name: e.name, mode: e.mode || (isDir ? 0o755 : 0o644), size, mtime: now,
      type: isDir ? '5' : '0'
    });
    if (!header) throw new Error('control 成员名过长: ' + e.name);
    parts.push(header);
    if (!isDir) {
      parts.push(e.data);
      const pad = padLength(size);
      if (pad) parts.push(Buffer.alloc(pad, 0));
    }
  }
  parts.push(Buffer.alloc(BLOCK * 2, 0));
  return zlib.gzipSync(Buffer.concat(parts), { level: 9 });
}

/* ============================ 组装 deb ============================ */

function pngSize(file) {
  try {
    const b = fs.readFileSync(file);
    if (b.slice(1, 4).toString('ascii') !== 'PNG') return null;
    return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
  } catch (e) {
    return null;
  }
}

function desktopEntry() {
  return [
    '[Desktop Entry]',
    'Name=' + APP_NAME,
    'Exec="' + INSTALL_DIR + '/' + BIN + '" %U',
    'Terminal=false',
    'Type=Application',
    'Icon=' + pkg.name,
    'StartupWMClass=' + APP_NAME,
    'Comment=局域网在线考试系统，支持网页出题、作答、判分与错因分析。',
    'Categories=Education;',
    ''
  ].join('\n');
}

function debControl(installedKB) {
  const lines = [
    'Package: ' + pkg.name,
    'Version: ' + VERSION,
    'Architecture: ' + DEB_ARCH,
    'Maintainer: ' + pkg.author.name + ' <' + pkg.author.email + '>',
    'Installed-Size: ' + installedKB,
    'Depends: ' + DEB_DEPS.join(', '),
    'Recommends: libappindicator3-1',
    'Section: utils',
    'Priority: optional',
    'Homepage: ' + (pkg.homepage || 'https://github.com/qyq007/ExamSystem'),
    'Description: 局域网在线考试系统',
    ' 支持网页出题、作答、判分与错因分析。教师机运行后，学生在同一',
    ' 局域网用浏览器答题，数据保存在程序同目录的 data 文件夹。',
    ''
  ];
  return lines.join('\n');
}

async function buildDeb() {
  const entries = await walk(SRC);
  const dataTar = path.join(TMP, 'data.tar');
  const dataGz = path.join(TMP, 'data.tar.gz');

  console.log('  · 写入 data.tar（' + entries.length + ' 个条目）…');
  const tw = new TarWriter(dataTar);
  const md5map = [];
  let installedBytes = 0;

  await tw.addDir('./');
  await tw.addDir('./opt');
  await tw.addDir('./opt/' + APP_NAME);
  for (const e of entries) {
    const archiveName = './opt/' + APP_NAME + '/' + e.rel;
    if (e.isDir) {
      await tw.addDir(archiveName);
      continue;
    }
    const base = path.posix.basename(e.rel);
    let mode = 0o644;
    if (EXEC_FILES.has(base)) mode = 0o755;
    const md5 = crypto.createHash('md5');
    await tw.addFile(archiveName, e.abs, mode, md5);
    md5map.push(md5.digest('hex') + '  ' + 'opt/' + APP_NAME + '/' + e.rel);
    installedBytes += e.size;
  }

  // chrome-sandbox 需要 setuid，否则 Chromium 沙箱起不来
  // 已在 EXEC_FILES 里给 0755，这里靠 postinst 提升到 4755（与 electron-builder 一致）

  // 图标
  const icon = path.join(ROOT, 'build', 'icon.png');
  let iconDir = '512x512';
  const dim = pngSize(icon);
  if (dim) iconDir = dim.w + 'x' + dim.h;
  await tw.addDir('./usr');
  await tw.addDir('./usr/share');
  await tw.addDir('./usr/share/icons');
  await tw.addDir('./usr/share/icons/hicolor');
  await tw.addDir('./usr/share/icons/hicolor/' + iconDir);
  await tw.addDir('./usr/share/icons/hicolor/' + iconDir + '/apps');
  if (fs.existsSync(icon)) {
    const md5 = crypto.createHash('md5');
    await tw.addFile('./usr/share/icons/hicolor/' + iconDir + '/apps/' + pkg.name + '.png', icon, 0o644, md5);
    md5map.push(md5.digest('hex') + '  ' + 'usr/share/icons/hicolor/' + iconDir + '/apps/' + pkg.name + '.png');
    installedBytes += fs.statSync(icon).size;
  }

  // 桌面快捷方式
  await tw.addDir('./usr/share/applications');
  const desk = Buffer.from(desktopEntry(), 'utf8');
  const deskMd5 = crypto.createHash('md5').update(desk).digest('hex');
  const deskTmp = path.join(TMP, pkg.name + '.desktop');
  fs.writeFileSync(deskTmp, desk);
  const dmd5 = crypto.createHash('md5');
  await tw.addFile('./usr/share/applications/' + pkg.name + '.desktop', deskTmp, 0o644, dmd5);
  md5map.push(dmd5.digest('hex') + '  ' + 'usr/share/applications/' + pkg.name + '.desktop');

  tw.close();
  console.log('  · 压缩 data.tar.gz …');
  await gzipFile(dataTar, dataGz);

  const installedKB = Math.ceil(installedBytes / 1024);
  const postinst = [
    '#!/bin/bash',
    'set -e',
    '# Chromium 沙箱需要 setuid，否则非 root 用户启动会报 SUID sandbox 错误',
    "chmod 4755 '" + INSTALL_DIR + "/chrome-sandbox' || true",
    'exit 0',
    ''
  ].join('\n');

  const control = tarFileInMemory([
    { name: './', dir: true },
    { name: './control', data: Buffer.from(debControl(installedKB), 'utf8'), mode: 0o644 },
    { name: './md5sums', data: Buffer.from(md5map.join('\n') + '\n', 'utf8'), mode: 0o644 },
    { name: './postinst', data: Buffer.from(postinst, 'utf8'), mode: 0o755 }
  ]);

  const controlGz = path.join(TMP, 'control.tar.gz');
  fs.writeFileSync(controlGz, control);

  const debianBinary = path.join(TMP, 'debian-binary');
  fs.writeFileSync(debianBinary, '2.0\n');

  const out = path.join(DIST, 'ExamSystem-' + VERSION + '-linux-' + DEB_ARCH + '.deb');
  console.log('  · 封装 .deb …');
  await writeAr(out, [
    { name: 'debian-binary', path: debianBinary, size: fs.statSync(debianBinary).size },
    { name: 'control.tar.gz', path: controlGz, size: control.length },
    { name: 'data.tar.gz', path: dataGz, size: fs.statSync(dataGz).size }
  ]);

  await fsp.unlink(dataTar).catch(function () { });
  return out;
}

/* ============================ 组装 tar.gz（免安装） ============================ */

async function buildTarGz() {
  const entries = await walk(SRC);
  const rootName = 'ExamSystem-' + VERSION;
  const tarPath = path.join(TMP, 'portable.tar');
  const tw = new TarWriter(tarPath);
  await tw.addDir(rootName);
  for (const e of entries) {
    const archiveName = rootName + '/' + e.rel;
    if (e.isDir) {
      await tw.addDir(archiveName);
      continue;
    }
    const mode = EXEC_FILES.has(path.posix.basename(e.rel)) ? 0o755 : 0o644;
    await tw.addFile(archiveName, e.abs, mode, null);
  }
  tw.close();
  const out = path.join(DIST, 'ExamSystem-' + VERSION + '-linux-x64.tar.gz');
  console.log('  · 压缩 tar.gz …');
  await gzipFile(tarPath, out);
  await fsp.unlink(tarPath).catch(function () { });
  return out;
}

/* ============================ 主流程 ============================ */

function humanSize(n) {
  return (n / 1024 / 1024).toFixed(1) + ' MB';
}

(async function main() {
  const args = process.argv.slice(2);
  const onlyDeb = args.includes('--deb');
  const onlyTar = args.includes('--tar');

  if (!fs.existsSync(SRC)) {
    console.error('找不到 ' + SRC);
    console.error('请先运行：npx electron-builder --linux --dir');
    process.exit(1);
  }
  fs.mkdirSync(TMP, { recursive: true });

  console.log('构建 Linux 包（app ' + VERSION + '，源 ' + path.relative(ROOT, SRC) + '）');

  if (!onlyTar) {
    const deb = await buildDeb();
    console.log('  ✓ ' + path.basename(deb) + '  ' + humanSize(fs.statSync(deb).size));
  }
  if (!onlyDeb) {
    const tgz = await buildTarGz();
    console.log('  ✓ ' + path.basename(tgz) + '  ' + humanSize(fs.statSync(tgz).size));
  }

  fs.rmSync(TMP, { recursive: true, force: true });
  console.log('完成，产物在 dist/');
})().catch(function (e) {
  console.error('构建失败：', e.message);
  process.exit(1);
});
