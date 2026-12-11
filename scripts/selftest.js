'use strict';
/**
 * 端到端自测：在临时数据目录里跑一遍完整流程
 * 运行： node scripts/selftest.js
 * 不会影响正式 data 目录。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const TMP = path.join(os.tmpdir(), 'exam-selftest-' + Date.now());
process.env.EXAM_DATA_DIR = TMP;

let pass = 0, fail = 0;
const failures = [];

function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; failures.push(name + (extra ? ' -> ' + extra : '')); console.log('  ✗ ' + name + (extra ? ' -> ' + extra : '')); }
}

let BASE = '';

function request(method, url, body, headers) {
  return new Promise(function (resolve, reject) {
    const data = body === undefined ? null : (Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body)));
    const u = new URL(BASE + url);
    const opt = {
      method: method,
      hostname: u.hostname,
      port: u.port,
      path: u.pathname + u.search,
      headers: Object.assign({}, headers || {})
    };
    if (data) {
      opt.headers['Content-Type'] = opt.headers['Content-Type'] || 'application/json';
      opt.headers['Content-Length'] = data.length;
    }
    const req = http.request(opt, function (res) {
      const chunks = [];
      res.on('data', function (c) { chunks.push(c); });
      res.on('end', function () {
        const buf = Buffer.concat(chunks);
        const ct = String(res.headers['content-type'] || '');
        let parsed = buf;
        if (ct.indexOf('application/json') >= 0) {
          try { parsed = JSON.parse(buf.toString('utf8')); } catch (e) { parsed = buf.toString('utf8'); }
        } else {
          parsed = buf.toString('utf8');
        }
        resolve({ status: res.statusCode, body: parsed, headers: res.headers, raw: buf });
      });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

function multipart(fields, files) {
  const boundary = '----ExamTest' + Date.now();
  const parts = [];
  Object.keys(fields || {}).forEach(function (k) {
    parts.push(Buffer.from('--' + boundary + '\r\nContent-Disposition: form-data; name="' + k + '"\r\n\r\n' + fields[k] + '\r\n'));
  });
  (files || []).forEach(function (f) {
    parts.push(Buffer.from('--' + boundary + '\r\nContent-Disposition: form-data; name="' + (f.field || 'files') +
      '"; filename="' + f.name + '"\r\nContent-Type: ' + (f.mime || 'application/octet-stream') + '\r\n\r\n'));
    parts.push(Buffer.from(f.content));
    parts.push(Buffer.from('\r\n'));
  });
  parts.push(Buffer.from('--' + boundary + '--\r\n'));
  return { body: Buffer.concat(parts), headers: { 'Content-Type': 'multipart/form-data; boundary=' + boundary } };
}

async function main() {
  console.log('\n=== 考试系统自测 ===');
  const server = require('../server');
  const info = await server.start({ port: 18080, quiet: true });
  BASE = 'http://127.0.0.1:' + info.port;
  console.log('临时数据目录：' + TMP + '\n服务端口：' + info.port + '\n');

  /* ---------- 基础 ---------- */
  let r = await request('GET', '/api/meta');
  ok('GET /api/meta 返回 200', r.status === 200, r.status);
  ok('示例试卷已自动就位', r.body.paperReady === true);
  ok('首页可访问', (await request('GET', '/')).status === 200);
  ok('教师端页面可访问', (await request('GET', '/teacher')).status === 200);
  ok('静态样式可访问', (await request('GET', '/assets/app.css')).status === 200);

  /* ---------- 教师登录 ---------- */
  r = await request('POST', '/api/admin/login', { password: 'wrong' });
  ok('错误密码被拒绝', r.status === 401, r.status);
  r = await request('POST', '/api/admin/login', { password: 'admin888' });
  ok('教师登录成功', r.status === 200 && !!r.body.token);
  const tk = r.body.token;
  const q = function (u) { return u + (u.indexOf('?') >= 0 ? '&' : '?') + 'token=' + encodeURIComponent(tk); };

  r = await request('GET', q('/api/admin/overview'));
  ok('概览接口正常', r.status === 200 && r.body.papers.length >= 1, JSON.stringify(r.body).slice(0, 80));

  /* ---------- 新建试卷（四种题型） ---------- */
  const paper = {
    title: '自测卷',
    intro: [{ type: 'text', text: '自测用，**不会**留在正式数据里。' }],
    sections: [
      {
        title: '一、客观题',
        desc: '这一行是大题说明',
        blocks: [{ type: 'code', lang: 'js', code: 'console.log(1)' }],
        questions: [
          {
            type: 'single', score: 4, topic: '单选考点', stem: '1+1=?（　）',
            options: [{ key: 'A', text: '1' }, { key: 'B', text: '2' }, { key: 'C', text: '3' }],
            answer: ['B'], explain: '显然'
          },
          {
            type: 'multiple', score: 6, topic: '多选考点', stem: '哪些是偶数（　）',
            options: [{ key: 'A', text: '2' }, { key: 'B', text: '3' }, { key: 'C', text: '4' }],
            answer: ['A', 'C']
          },
          {
            type: 'fill', score: 6, topic: '填空考点', stem: 'IPv4 为 {{}} 位，IPv6 为 {{}} 位。',
            blanks: [
              { answer: '32', accept: ['三十二'], match: 'number', width: 6 },
              { answer: '128', accept: [], match: 'number', width: 6 }
            ]
          }
        ]
      },
      {
        title: '二、文件题',
        blocks: [],
        questions: [
          { type: 'file', score: 10, topic: '文件考点', stem: '请上传作业', fileCfg: { maxFiles: 3, maxMB: 10 } }
        ]
      }
    ]
  };
  r = await request('POST', q('/api/admin/paper'), { paper: paper });
  ok('保存试卷成功', r.status === 200 && r.body.paper && r.body.paper.id, JSON.stringify(r.body).slice(0, 120));
  const pid = r.body.paper.id;
  const savedPaper = r.body.paper;
  ok('题号自动编号 / 总分 26', r.body.stats.totalQuestions === 4 && r.body.stats.fullScore === 26,
    JSON.stringify(r.body.stats));
  ok('代码块被保留', (savedPaper.sections[0].blocks || [])[0].type === 'code');

  const flat = [];
  savedPaper.sections.forEach(function (s) { s.questions.forEach(function (qq) { flat.push(qq); }); });
  ok('题目 ID 唯一', new Set(flat.map(function (x) { return x.id; })).size === flat.length);

  // 设为当前试卷
  r = await request('POST', q('/api/admin/config'), { exam: { paperId: pid, code: 'T2026', layoutMode: 'scroll' } });
  ok('切换试卷 / 题面模式', r.status === 200 && r.body.exam.paperId === pid && r.body.exam.layoutMode === 'scroll');

  /* ---------- 学生登录 ---------- */
  r = await request('POST', '/api/student/login', { code: 'BAD', name: '张三', sid: '001' });
  ok('错误考试码被拒绝', r.status === 401, r.status);

  r = await request('POST', '/api/student/login', { code: 'T2026', name: '张三', sid: '001' });
  ok('学生登录成功', r.status === 200 && !!r.body.token);
  const st = r.body.token;
  const studentPaper = r.body.paper;
  ok('学生端试卷不泄露答案', JSON.stringify(studentPaper).indexOf('"answer":["B"]') < 0);
  ok('学生端拿到滚动模式', r.body.examState.layoutMode === 'scroll');
  ok('填空只暴露输入框宽度', studentPaper.sections[0].questions[2].blanks[0].width === 6 &&
    studentPaper.sections[0].questions[2].blanks[0].answer === undefined);

  /* ---------- 作答 ---------- */
  const ans = {};
  ans[flat[0].id] = 'B';
  ans[flat[1].id] = ['A'];         // 多选少选，应 0 分
  ans[flat[2].id] = ['32', ''];    // 填空对一半，应 3 分

  r = await request('POST', '/api/student/sync', { token: st, answers: ans, index: 2, layout: 'scroll', elapsed: 30 });
  ok('作答同步成功', r.status === 200 && r.body.ok === true);

  // 上传文件
  const mp = multipart({ token: st }, [{ field: 'files', name: '作业.txt', mime: 'text/plain', content: 'hello exam' }]);
  r = await request('POST', '/api/student/upload', mp.body, mp.headers);
  ok('学生上传文件成功', r.status === 200 && r.body.files && r.body.files.length === 1, JSON.stringify(r.body).slice(0, 100));
  const uploaded = r.body.files[0];
  ans[flat[3].id] = [uploaded];

  r = await request('GET', '/files/' + encodeURIComponent(uploaded.file));
  ok('上传的文件可下载', r.status === 200 && String(r.raw).indexOf('hello exam') >= 0);

  /* ---------- 交卷与判分 ---------- */
  r = await request('POST', '/api/student/submit', { token: st, answers: ans });
  ok('交卷成功', r.status === 200 && r.body.ok, JSON.stringify(r.body).slice(0, 100));
  ok('得分 = 4 + 0 + 3 + 0 = 7', r.body.score === 7, '实际 ' + r.body.score);
  ok('满分 26', r.body.full === 26, '实际 ' + r.body.full);
  ok('待评阅 1 题', r.body.pending === 1, '实际 ' + r.body.pending);
  ok('交卷后返回逐题回顾', Array.isArray(r.body.review) && r.body.review.length === 4);

  r = await request('POST', '/api/student/submit', { token: st, answers: ans });
  ok('重复交卷被识别', r.body.already === true);

  /* ---------- 教师查看 ---------- */
  r = await request('GET', q('/api/admin/overview'));
  const stu = (r.body.students || [])[0];
  ok('教师端看到学生记录', !!stu && stu.status === 'submitted' && stu.score === 7, JSON.stringify(stu).slice(0, 120));

  r = await request('GET', q('/api/admin/student?id=' + stu.id));
  ok('学生详情含答题卡明细', r.status === 200 && r.body.grade.detail.length === 4);
  ok('详情里能看到学生上传的文件', JSON.stringify(r.body.answers).indexOf(uploaded.file) >= 0);

  /* ---------- 人工打分 ---------- */
  r = await request('POST', q('/api/admin/grade'), { id: stu.id, qid: flat[3].id, score: 8 });
  ok('文件题人工打分生效', r.status === 200 && r.body.score === 15, '实际 ' + (r.body && r.body.score));
  ok('打分后不再待评阅', r.body.pending === 0);

  /* ---------- 分析 ---------- */
  r = await request('GET', q('/api/admin/analysis'));
  ok('分析接口正常', r.status === 200 && r.body.submitted === 1 && r.body.questions.length === 4);
  const q1 = r.body.questions.filter(function (x) { return x.no === 1; })[0];
  ok('逐题正确率计算正确', q1 && q1.rate === 100, JSON.stringify(q1));

  /* ---------- 导出 ---------- */
  r = await request('GET', q('/api/admin/export'));
  ok('CSV 导出成功', r.status === 200 && String(r.raw).indexOf('张三') >= 0, r.status);

  r = await request('GET', q('/api/admin/paper/export?id=' + pid + '&format=json&embed=1'));
  ok('试卷 JSON 导出成功', r.status === 200 && String(r.raw).indexOf('examsystem-paper') >= 0);
  const exported = JSON.parse(String(r.raw));

  r = await request('GET', q('/api/admin/paper/export?id=' + pid + '&format=md&withAnswers=1'));
  ok('试卷 Markdown 导出成功', r.status === 200 && String(r.raw).indexOf('## 一、客观题') >= 0);

  /* ---------- 导入 ---------- */
  r = await request('POST', q('/api/admin/paper/import'), { format: 'md', text: '# 导入测试卷\n\n## 一、单选题\n\n### 1. 导入的题（　）\nA. 甲\nB. 乙\n答案: A\n考点: 导入\n' });
  ok('Markdown 导入成功', r.status === 200 && r.body.paper.sections[0].questions.length === 1, JSON.stringify(r.body).slice(0, 120));
  const importedId = r.body.paper.id;
  ok('导入的题答案解析正确', r.body.paper.sections[0].questions[0].answer[0] === 'A');

  r = await request('POST', q('/api/admin/paper/import'), { paper: exported.paper, assets: exported.assets });
  ok('JSON 试卷包导入成功', r.status === 200 && r.body.paper.id !== pid, '应生成新 ID 避免覆盖');

  /* ---------- 备份 / 恢复 ---------- */
  r = await request('GET', q('/api/admin/backup'));
  const bundle = JSON.parse(String(r.raw));
  ok('整机备份导出成功', bundle.format === 'examsystem-backup' && bundle.records.length === 1 &&
    bundle.papers.length >= 3, '试卷 ' + (bundle.papers || []).length);

  r = await request('POST', q('/api/admin/reset'), { scope: 'all' });
  r = await request('GET', q('/api/admin/overview'));
  ok('清空记录后学生数归零', r.body.stats.total === 0);

  r = await request('POST', q('/api/admin/restore'), { bundle: bundle, mode: 'replace' });
  ok('恢复备份成功', r.status === 200 && r.body.stat.records === 1, JSON.stringify(r.body.stat));
  r = await request('GET', q('/api/admin/overview'));
  ok('恢复后学生记录回来了', r.body.stats.total === 1 && r.body.stats.submitted === 1);

  /* ---------- 账号 ---------- */
  r = await request('POST', q('/api/admin/accounts'), { action: 'import', text: 's001,123456,李四,2026001\ns002,123456,王五,2026002' });
  ok('账号批量导入', r.status === 200 && r.body.added === 2);

  await request('POST', q('/api/admin/config'), { exam: { loginMode: 'account', paperId: pid } });
  r = await request('POST', '/api/student/login', { account: 's001', password: 'bad' });
  ok('账号密码错误被拒绝', r.status === 401);
  r = await request('POST', '/api/student/login', { account: 's001', password: '123456' });
  ok('账号密码登录成功', r.status === 200 && r.body.session.name === '李四', JSON.stringify(r.body.session || {}).slice(0, 80));

  await request('POST', q('/api/admin/config'), { exam: { loginMode: 'code' } });

  /* ---------- 删除试卷 ---------- */
  r = await request('POST', q('/api/admin/paper/delete'), { id: importedId });
  ok('删除试卷成功', r.status === 200 && !r.body.papers.some(function (p) { return p.id === importedId; }));

  /* ---------- 收尾 ---------- */
  info.server.close();
  console.log('\n=== 结果：' + pass + ' 通过，' + fail + ' 失败 ===');
  if (fail) {
    console.log('\n失败项：');
    failures.forEach(function (f) { console.log(' - ' + f); });
  }
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) { }
  process.exit(fail ? 1 : 0);
}

main().catch(function (e) {
  console.error('\n自测异常：', e && e.stack ? e.stack : e);
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e2) { }
  process.exit(1);
});
