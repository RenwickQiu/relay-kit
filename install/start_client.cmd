@echo off
setlocal
cd /d "%~dp0.."

rem Zero-input launch: if identity exists, reuse it; otherwise auto-generate one.
if exist "runtime\identity.json" goto run_client
if exist "runtime\*.json" goto run_client

if not defined CLIENT_ID set "CLIENT_ID=player-%RANDOM%-%RANDOM%"
if not defined DISPLAY_NAME set "DISPLAY_NAME=%CLIENT_ID%"
if not defined UXL_SERVER set "UXL_SERVER=auto"
if not defined UXL_MODE set "UXL_MODE=live"
if not defined UI_PORT set "UI_PORT=8780"

:run_client
echo [START] Client starting (auto update + auto connect). Dashboard opens in browser.
node "%~dp0..\client\client.mjs"
echo [STOP] Client exited.
pause
