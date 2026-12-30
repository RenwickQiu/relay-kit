@echo off
setlocal
cd /d "%~dp0.."
echo === Client Preflight ===
node --version
if errorlevel 1 goto fail_node
node -e "process.exit(parseInt(process.versions.node.split('.')[0],10)>=22?0:1)"
if errorlevel 1 goto fail_old
if not exist "client\live_helper.generated.mjs" (
  echo [FIX] Generating live RPC helper...
  node "client\sync_helper.mjs"
  if errorlevel 1 goto fail_helper
)
node --check "client\client.mjs"
if errorlevel 1 goto fail_syntax
node --check "client\cdp_bridge.mjs"
if errorlevel 1 goto fail_syntax
node --check "client\logutil.mjs"
if errorlevel 1 goto fail_syntax
node --check "client\updater.mjs"
if errorlevel 1 goto fail_syntax
node --check "client\connect_addr.mjs"
if errorlevel 1 goto fail_syntax
echo [PASS] OPERATIONALLY READY
pause
exit /b 0
:fail_node
echo [FAIL] Node.js not found. Install Node.js 22 LTS and reopen terminal.
goto end
:fail_old
echo [FAIL] Node.js 22+ required. Please upgrade Node.js.
goto end
:fail_helper
echo [FAIL] client\live_helper.generated.mjs missing and cannot be generated.
goto end
:fail_syntax
echo [FAIL] Client syntax check failed.
goto end
:end
pause
exit /b 1
