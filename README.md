# 考试系统 ExamSystem

局域网在线考试系统：**网页出题 → 学生作答 → 自动判分 → 错因分析 → 成绩导出**，可打包成 Windows / macOS / UOS / 麒麟 桌面程序。

- 服务端零依赖（只用 Node.js 内置模块），不需要数据库，不需要 `npm install` 就能跑
- 前端零构建、零框架、零 CDN（流程图渲染用的 mermaid 已内置到 `public/assets/vendor/`）
- 所有数据都在 `data/` 一个目录里，拷走即换机

面向老师的使用手册见 **[使用说明.md](使用说明.md)**；打包细节见 **[docs/打包说明.md](docs/打包说明.md)**。

---

## 功能

**出题**
- 单选、多选、填空（每空可设宽松 / 严格 / 数值 / 正则 / 包含关键词 五种判分格式，支持部分给分）、文件题（学生上传，老师打分）
- 题干支持富内容块：文字（轻量 Markdown）、图片（可粘贴截图）、代码（等宽+一键复制）、流程图（mermaid 实时渲染）、音频、视频、可下载附件
- 试卷 / 题目可导入导出（`.paper.json` 含附件、Markdown 便于手写和存档）
- 试卷就是 `data/papers/*.json`，可用 VS Code 直接编辑

**考试**
- 三种登录方式：考试码 + 姓名 + 学号 / 账号密码 / 免登录
- 题面两种模式：翻页（一次一题）或滚动（整卷连续），老师设默认，可允许学生自行切换
- 限时、起止时间、到点自动收卷；选项可选打乱
- 作答实时同步（3 秒心跳）+ 本机缓存，断网不丢、换设备可续答

**管理**
- 实时在线列表、答题卡、薄弱考点、错题清单、高频错选
- 文件题人工评阅；成绩导出 CSV
- 整机备份 `.exambak`（配置 + 账号 + 试卷 + 记录 + 附件），一键恢复换机

---

## 快速开始

```bash
node server.js            # 或 npm start
```

- 教师端 <http://127.0.0.1:8080/teacher>（默认密码 `admin888`）
- 学生端 <http://本机IP:8080/>

8080 被占用会自动顺延端口。首次运行会在 `data/papers/` 放一份示例试卷，可直接删。

桌面版 / 安装包：

```bash
npm install           # 装 Electron + electron-builder（.npmrc 已配国内镜像）
npm run desktop       # 直接以桌面窗口运行
npm run build:win     # 出 dist/ExamSystem-3.0.0-win-x64-setup.exe 与 -portable.exe
npm run build:linux:portable   # Windows 上也能出 Linux 的 .deb + .tar.gz
```

`build:mac` 必须在 macOS 上执行；Linux 的 AppImage / rpm 也需要 Linux 环境。三平台一次出包用仓库自带的 `.github/workflows/build-desktop.yml`（GitHub Actions），详见 [docs/打包说明.md](docs/打包说明.md)。

---

## 目录

```
server.js              入口：静态资源 + 路由分发 + 端口顺延 + 启动横幅
src/
  paths.js             data 目录约定（EXAM_DATA_DIR 可覆盖）
  util.js              ID / 原子写 / MIME / 网络工具
  store.js             配置、账号、试卷、作答记录、上传文件
  paper.js             试卷模型、规范化、校验、公开视图、Markdown 互转
  grade.js             判分与逐题回顾
  http.js              JSON / multipart 解析、静态文件（Range）
  routes/student.js    学生端接口
  routes/admin.js      教师端接口
public/
  index.html           学生端
  teacher.html         教师端
  assets/common.js     公共工具 + 富内容渲染（图片/代码/流程图/音视频/附件）
  assets/student.js    作答、翻页/滚动、上传、同步
  assets/teacher.js    教师端各页签
  assets/editor.js     可视化题目编辑器
electron/main.js       桌面程序：决定数据目录、起服务、开窗口
build/make-icon.js     纯 Node 手写 PNG 生成图标
scripts/selftest.js    端到端 API 自测（临时数据目录）
scripts/uicheck.js     无头浏览器界面自检 + 截图（开发用）
```

---

## 数据模型

`data/config.json`

```json
{
  "exam": {
    "title": "在线考试系统", "code": "EXAM2026", "paperId": "paper_demo",
    "loginMode": "code",            // code | account | open
    "durationMin": 0, "startAt": "", "endAt": "",
    "layoutMode": "paged",          // paged | scroll
    "allowStudentSwitchLayout": true,
    "allowReview": true, "autoSubmitAtEnd": true, "shuffleOptions": false,
    "teacherPassword": "admin888", "notice": "…"
  },
  "upload": { "maxMB": 50, "studentMaxMB": 30 }
}
```

`data/papers/<id>.json`

```json
{
  "id": "paper_demo", "title": "示例试卷", "intro": [ { "type": "text", "text": "…" } ],
  "sections": [{
    "id": "sec_1", "title": "一、单项选择题", "desc": "", "blocks": [],
    "questions": [{
      "id": "q_1", "type": "single", "score": 4, "topic": "计算机网络",
      "stem": "题干，填空用 {{}} 标空位",
      "blocks": [ { "type": "code", "lang": "js", "code": "…" } ],
      "options": [ { "key": "A", "text": "…" } ],
      "answer": ["C"],
      "blanks": [ { "answer": "32", "accept": ["三十二"], "match": "number", "tolerance": 0, "width": 8, "hint": "填数字" } ],
      "explain": "解析",
      "fileCfg": { "maxFiles": 3, "maxMB": 20, "types": "" }
    }]
  }]
}
```

- `type`：`single` | `multiple` | `fill` | `file`
- `answer`：单选题为 `["C"]`，多选为 `["A","C"]`
- `match`：`trim`（宽松，默认）| `exact` | `number` | `regex` | `contains`
- 富内容块 `type`：`text` | `image` | `code` | `mermaid` | `audio` | `video` | `file`
- 题号不存字段，按出现顺序自动编号

`data/records/<recordId>.json`：`id / token / paperId / name / sid / account / answers / marked / index / layout / status / score / manual / detail / submittedAt`

---

## 接口

学生端（无需登录态，令牌在 body/query 里）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/meta` | 考试配置（不含答案与密码）、试卷是否就绪 |
| POST | `/api/student/login` | 三种登录方式；返回试卷（已去掉答案） |
| GET | `/api/student/restore?token=` | 断线续答 |
| POST | `/api/student/sync` | 同步答案/进度/用时；可触发到点强制交卷 |
| POST | `/api/student/upload` | multipart 上传作答文件 |
| POST | `/api/student/submit` | 交卷判分 |
| GET | `/api/student/review?token=` | 交卷后回顾 |

教师端（`?token=` 或 `x-admin-token`）

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/admin/login` | 教师密码换令牌（内存态，12 小时） |
| GET | `/api/admin/overview` | 概览 + 学生列表 + 试卷列表 |
| GET | `/api/admin/student?id=` | 学生详情（`pull=1` 请求学生立即回传） |
| POST | `/api/admin/grade` | 文件题人工打分 |
| GET | `/api/admin/analysis` | 章节/考点/逐题统计 |
| GET | `/api/admin/export` | 成绩 CSV |
| GET/POST | `/api/admin/config` | 读/写考试设置 |
| GET | `/api/admin/papers`、`/paper?id=` | 试卷列表 / 单份试卷 |
| POST/DELETE | `/api/admin/paper`、`/paper/delete` | 保存 / 删除试卷 |
| GET | `/api/admin/paper/new` | 新建空白试卷结构 |
| GET | `/api/admin/paper/export?id=&format=json\|md` | 导出（JSON 内嵌附件） |
| POST | `/api/admin/paper/import` | 导入 JSON / Markdown |
| POST | `/api/admin/upload` | 教师素材上传 |
| GET/POST | `/api/admin/accounts` | 账号查询 / 增删改 / 批量导入 |
| GET | `/api/admin/backup` | 整机备份 `.exambak` |
| POST | `/api/admin/restore` | 恢复（`mode: replace \| merge`） |

静态：`/` 学生端、`/teacher` 教师端、`/assets/*`、`/files/<name>[?download=1]`（带 Range，支持音视频拖动）。

---

## 开发

```bash
npm start          # 起服务
npm run dev        # Node watch 模式
npm run selftest   # 端到端自测（临时目录，不动正式数据）
npm run desktop    # Electron 桌面模式（需 npm install）
```

VS Code：打开文件夹，F5 直接调试服务端（`.vscode/launch.json` 已配好）。

代码风格：CommonJS + 原生 DOM，无构建步骤。前端为兼容 UOS/麒麟 自带浏览器，刻意不用框架与打包器。

---

## 安全说明

教学用途，未做防作弊设计（学生能看到全部题目、可反复修改）。账号密码模式只保证身份由老师发放、姓名学号不可自填。教师密码以明文存于 `data/config.json`，便于老师自助重置——请勿把本系统直接暴露到公网。

## License

MIT
