'use strict';
/**
 * 开发用：无头浏览器界面自检
 * 启动临时服务 + Edge(Chromium) 无头模式，登录教师端/学生端并截图，
 * 同时收集页面 JS 报错。仅用于开发验证，不参与正式功能。
 *
 * 运行： node scripts/uicheck.js
 * 产出： .tmp-ui/*.png
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const http = require('http');

const TMP_DATA = path.join(os.tmpdir(), 'exam-uicheck-data-' + Date.now());
const TMP_PROFILE = path.join(os.tmpdir(), 'exam-uicheck-profile-' + Date.now());
const OUT = path.join(__dirname, '..', '.tmp-ui');
const CDP_PORT = 9333;

process.env.EXAM_DATA_DIR = TMP_DATA;
fs.mkdirSync(OUT, { recursive: true });

const EDGE = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium'
].find(function (p) { return fs.existsSync(p); });

function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

function getJson(url) {
  return new Promise(function (resolve, reject) {
    http.get(url, function (res) {
      let s = '';
      res.on('data', function (c) { s += c; });
      res.on('end', function () { try { resolve(JSON.parse(s)); } catch (e) { reject(e); } });
    }).on('error', reject);
  });
}

class CDP {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.events = [];
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', () => resolve());
      this.ws.addEventListener('error', (e) => reject(e));
    });
    this.ws.addEventListener('message', (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch (e) { return; }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      } else if (msg.method) {
        this.events.push(msg);
      }
    });
  }
  send(method, params) {
    const id = ++this.id;
    const p = new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      setTimeout(() => {
        if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('CDP 超时: ' + method)); }
      }, 20000);
    });
    this.ws.send(JSON.stringify({ id, method, params: params || {} }));
    return p;
  }
  async eval(expr) {
    const r = await this.send('Runtime.evaluate', {
      expression: '(function(){' + expr + '})()',
      returnByValue: true,
      awaitPromise: true
    });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' ' + (r.exceptionDetails.exception || {}).description);
    return r.result.value;
  }
  async waitFor(expr, timeout) {
    const t0 = Date.now();
    while (Date.now() - t0 < (timeout || 8000)) {
      try { if (await this.eval('return !!(' + expr + ')')) return true; } catch (e) { }
      await sleep(200);
    }
    return false;
  }
  async shot(name) {
    const r = await this.send('Page.captureScreenshot', { format: 'png' });
    const file = path.join(OUT, name + '.png');
    fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
    console.log('  截图 ' + file);
  }
}

async function main() {
  if (!EDGE) { console.error('未找到 Edge/Chrome，跳过界面自检'); return; }
  console.log('\n=== 界面自检 ===');
  const server = require('../server');
  const info = await server.start({ port: 18081, quiet: true });
  const BASE = 'http://127.0.0.1:' + info.port;
  console.log('服务：' + BASE);

  const child = spawn(EDGE, [
    '--headless=new',
    '--remote-debugging-port=' + CDP_PORT,
    '--user-data-dir=' + TMP_PROFILE,
    '--no-first-run', '--no-default-browser-check', '--disable-gpu',
    '--window-size=1440,900',
    'about:blank'
  ], { stdio: 'ignore' });

  let browserWs = null;
  for (let i = 0; i < 60; i++) {
    try {
      const v = await getJson('http://127.0.0.1:' + CDP_PORT + '/json/version');
      browserWs = v.webSocketDebuggerUrl;
      break;
    } catch (e) { await sleep(300); }
  }
  if (!browserWs) { console.error('无法连接无头浏览器'); child.kill(); process.exit(1); }

  const target = await new Promise(function (resolve, reject) {
    const req = http.request({
      host: '127.0.0.1', port: CDP_PORT, path: '/json/new?' + encodeURIComponent('about:blank'), method: 'PUT'
    }, function (res) {
      let s = '';
      res.on('data', function (c) { s += c; });
      res.on('end', function () { try { resolve(JSON.parse(s)); } catch (e) { reject(e); } });
    });
    req.on('error', reject);
    req.end();
  });

  const cdp = new CDP(target.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

  const errors = [];
  cdp.ws.addEventListener('message', function (ev) {
    let m;
    try { m = JSON.parse(ev.data); } catch (e) { return; }
    if (m.method === 'Runtime.exceptionThrown') {
      const d = m.params.exceptionDetails;
      errors.push((d.exception && d.exception.description) || d.text);
    }
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
      errors.push(m.params.args.map(function (a) { return a.value || a.description; }).join(' '));
    }
  });

  async function go(url) {
    await cdp.send('Page.navigate', { url: url });
    await sleep(1200);
  }

  /* ---------------- 学生端 ---------------- */
  console.log('\n[学生端]');
  await go(BASE + '/');
  await cdp.waitFor("document.getElementById('loginForm')");
  await cdp.shot('01-student-login');

  await cdp.eval(
    "document.getElementById('fCode').value='EXAM2026';" +
    "document.getElementById('fName').value='张三';" +
    "document.getElementById('fSid').value='2026001';" +
    "document.getElementById('loginForm').dispatchEvent(new Event('submit',{cancelable:true}));"
  );
  const inExam = await cdp.waitFor("!document.getElementById('examView').classList.contains('hidden')", 8000);
  console.log('  进入考试：' + inExam);
  await sleep(1500);
  await cdp.shot('02-student-paged');

  // 手机尺寸
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await sleep(700);
  await cdp.shot('02b-student-mobile');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

  // 作答第一题
  const picked = await cdp.eval(
    "var o=document.querySelectorAll('#qcard .opt'); if(o.length){o[0].click(); return true;} return false;"
  );
  console.log('  选择选项：' + picked);

  // 切换滚动模式
  await cdp.eval("document.querySelector('#layoutSwitch button[data-layout=\"scroll\"]').click()");
  await sleep(2000);
  await cdp.shot('03-student-scroll');
  const chartCount = await cdp.eval("return document.querySelectorAll('.mermaid-out svg').length");
  console.log('  流程图渲染数量：' + chartCount);

  // 填空与文件题存在性
  const kinds = await cdp.eval("return JSON.stringify({blanks:document.querySelectorAll('[data-blank]').length, uploads:document.querySelectorAll('[data-upload]').length, imgs:document.querySelectorAll('.blk-image img').length})");
  console.log('  控件统计：' + kinds);

  // 填一个空，检查答题卡是否计数
  const filled = await cdp.eval(
    "var i=document.querySelector('[data-blank]'); if(!i) return 'no-input';" +
    "i.value='32'; i.dispatchEvent(new Event('input',{bubbles:true}));" +
    "return document.getElementById('statDone').textContent;"
  );
  console.log('  填空后已答数量：' + filled);

  // 交卷 → 结果页
  await cdp.eval("window.confirm=function(){return true}; document.getElementById('btnSubmit').click();");
  const gotResult = await cdp.waitFor("!document.getElementById('resultView').classList.contains('hidden')", 8000);
  console.log('  交卷并显示结果：' + gotResult);
  await sleep(1200);
  await cdp.shot('04-student-result');

  /* ---------------- 教师端 ---------------- */
  console.log('\n[教师端]');
  await go(BASE + '/teacher');
  await cdp.waitFor("document.getElementById('loginForm')");
  await cdp.eval(
    "document.getElementById('fPwd').value='admin888';" +
    "document.getElementById('loginForm').dispatchEvent(new Event('submit',{cancelable:true}));"
  );
  const inApp = await cdp.waitFor("!document.getElementById('appView').classList.contains('hidden')", 8000);
  console.log('  登录成功：' + inApp);
  await sleep(1200);
  await cdp.shot('05-teacher-students');

  await cdp.eval("var s=document.querySelector('.stu'); if(s) s.click();");
  await sleep(1800);
  await cdp.shot('06-teacher-detail');

  await cdp.eval("document.querySelector('.t-tab[data-tab=\"bank\"]').click()");
  await sleep(1000);
  await cdp.eval("var p=document.querySelector('.paper-item'); if(p) p.click();");
  await sleep(1500);
  await cdp.shot('07-teacher-editor');

  // 编辑器交互：切题型、加题、预览
  const edCheck = await cdp.eval(
    "return JSON.stringify({qcards:document.querySelectorAll('.q-ed').length, opts:document.querySelectorAll('.opt-ed').length, blanks:document.querySelectorAll('.blank-ed').length, blocks:document.querySelectorAll('.blk-ed').length})"
  );
  console.log('  编辑器元素：' + edCheck);

  await cdp.eval("var b=document.querySelector('[data-act=\"q-preview\"]'); if(b) b.click();");
  await sleep(1200);
  await cdp.shot('08-teacher-preview');
  await cdp.eval("var c=document.querySelector('[data-close]'); if(c) c.click();");

  await cdp.eval("document.querySelector('[data-act=\"export-md\"]') && document.querySelector('[data-act=\"export-md\"]').click()");
  await sleep(300);

  for (const tab of ['analysis', 'accounts', 'settings', 'transfer']) {
    await cdp.eval("document.querySelector('.t-tab[data-tab=\"" + tab + "\"]').click()");
    await sleep(1200);
    await cdp.shot('09-teacher-' + tab);
  }

  /* ---------------- 编辑器结构操作 ---------------- */
  console.log('\n[编辑器操作]');
  await cdp.eval("document.querySelector('.t-tab[data-tab=\"bank\"]').click()");
  await sleep(1600);
  const before = await cdp.eval("return document.querySelectorAll('.q-ed').length");
  await cdp.eval("document.querySelector('[data-act=\"add-sec\"]').click()");
  await sleep(600);
  await cdp.eval("var b=document.querySelectorAll('[data-act=\"add-q\"]'); if(b.length) b[b.length-1].click();");
  await sleep(800);
  // 给新题设置一个正确答案，使其通过校验
  await cdp.eval("var cards=document.querySelectorAll('.q-ed'); var last=cards[cards.length-1]; var k=last.querySelector('[data-act=\"opt-correct\"]'); if(k) k.click();");
  await sleep(900);
  const after = await cdp.eval("return document.querySelectorAll('.q-ed').length");
  console.log('  加题：' + before + ' → ' + after);

  // 填写题干，让新题通过校验
  await cdp.eval(
    "var cards=document.querySelectorAll('.q-ed'); var last=cards[cards.length-1];" +
    "var ta=last.querySelector('[data-q-stem]'); ta.value='界面自检新增的题目（　）';" +
    "ta.dispatchEvent(new Event('input',{bubbles:true})); return true;"
  );
  await sleep(300);

  await cdp.eval("document.querySelector('[data-act=\"save\"]').click()");
  await sleep(2200);
  const saved = await cdp.eval("var s=document.getElementById('edStatus'); return s ? s.textContent : 'no-status'");
  console.log('  保存状态：' + saved);
  await cdp.shot('10-teacher-saved');

  console.log('\n页面 JS 报错：' + (errors.length ? '\n - ' + errors.join('\n - ') : '无'));

  child.kill();
  try { server.server.close(); } catch (e) { }
  console.log('\n完成。截图目录：' + OUT);
  process.exit(errors.length ? 2 : 0);
}

main().catch(function (e) {
  console.error('界面自检失败：', e && e.stack ? e.stack : e);
  process.exit(1);
});
