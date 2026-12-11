@echo off
setlocal enableextensions enabledelayedexpansion
chcp 65001 >nul
title C++ 在线作答系统 - 服务端
cd /d "%~dp0"

echo ============================================================
echo   C++ 在线作答系统  启动中...
echo ============================================================
echo.

set "NODE_EXE="
where node >nul 2>nul
if not errorlevel 1 set "NODE_EXE=node"
if defined NODE_EXE goto :run

if exist "D:\nodejs\node.exe" set "NODE_EXE=D:\nodejs\node.exe"
if defined NODE_EXE goto :run

if exist "C:\Program Files\nodejs\node.exe" set "NODE_EXE=C:\Program Files\nodejs\node.exe"
if defined NODE_EXE goto :run

if exist "%LOCALAPPDATA%\Programs\nodejs\node.exe" set "NODE_EXE=%LOCALAPPDATA%\Programs\nodejs\node.exe"
if defined NODE_EXE goto :run

echo [错误] 未检测到 Node.js 运行环境。
echo.
echo 请先安装 Node.js（建议 18 或更高版本）：
echo     https://nodejs.org/zh-cn/download
echo 安装时保持默认选项，安装完成后重新双击本文件。
echo.
pause
exit /b 1

:run
echo 使用 Node 路径: %NODE_EXE%
echo.
"%NODE_EXE%" "%~dp0server.js"
set "CODE=%errorlevel%"
echo.
if not "%CODE%"=="0" echo [提示] 服务异常退出（代码 %CODE%），错误原因见上面的红字。
echo.
echo 服务已停止，按任意键关闭窗口。
pause >nul
exit /b
