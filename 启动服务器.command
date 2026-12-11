#!/usr/bin/env bash
# 考试系统 · Linux / macOS 启动脚本
#   ./start.sh            默认 8080 端口
#   ./start.sh 9000       指定端口
#   ./start.sh --desktop  以桌面程序方式启动（需先 npm install）
set -e
cd "$(dirname "$0")"

if [ "$1" = "--desktop" ]; then
  if [ ! -d node_modules/electron ]; then
    echo "桌面模式需要先安装依赖：npm install"
    exit 1
  fi
  exec npx electron .
fi

if ! command -v node >/dev/null 2>&1; then
  echo "未检测到 Node.js。"
  echo "  Debian/Ubuntu/UOS/麒麟：sudo apt install nodejs"
  echo "  或到 https://nodejs.org/zh-cn/download 下载 LTS 版本"
  exit 1
fi

NODE_MAJOR=$(node -p "process.versions.node.split('.')[0]")
if [ "$NODE_MAJOR" -lt 14 ]; then
  echo "Node.js 版本过低（当前 $(node -v)），请升级到 16 或更高版本。"
  exit 1
fi

exec node server.js "$@"
