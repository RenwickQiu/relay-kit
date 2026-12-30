@echo off
setlocal
cd /d "%~dp0.."
node "client\browser_launcher.mjs"
if errorlevel 1 pause
