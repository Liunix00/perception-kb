@echo off
rem wmind: WMIND knowledge base CLI entry.
rem Locates the bundle next to this file, so it works from any working directory. Does not modify PATH.
rem Usage: wmind <command> --library <absolute library path> [--json]
rem This file is ASCII-only on purpose: cmd.exe parses it in the console code page.
setlocal
set "WMIND_CLI_DIR=%~dp0"
set "WMIND_CLI_ENTRY=%WMIND_CLI_DIR%..\dist\cli\wmind.cjs"
set "WMIND_NODE_EXE=%WMIND_NODE%"
if defined WMIND_NODE_EXE goto :have_node
where node >nul 2>nul
if not errorlevel 1 set "WMIND_NODE_EXE=node"
if defined WMIND_NODE_EXE goto :have_node
if exist "%ProgramFiles%\nodejs\node.exe" set "WMIND_NODE_EXE=%ProgramFiles%\nodejs\node.exe"
if defined WMIND_NODE_EXE goto :have_node
if exist "%ProgramFiles(x86)%\nodejs\node.exe" set "WMIND_NODE_EXE=%ProgramFiles(x86)%\nodejs\node.exe"
if defined WMIND_NODE_EXE goto :have_node
echo {"ok":false,"error":{"code":"IO_ERROR","message":"node.exe not found; install Node.js or set WMIND_NODE","details":{}}}
exit /b 14

:have_node
if exist "%WMIND_CLI_ENTRY%" goto :run
echo {"ok":false,"error":{"code":"IO_ERROR","message":"wmind CLI bundle missing; run: node scripts/build-cli.mjs","details":{}}}
exit /b 14

:run
"%WMIND_NODE_EXE%" "%WMIND_CLI_ENTRY%" %*
exit /b %ERRORLEVEL%
