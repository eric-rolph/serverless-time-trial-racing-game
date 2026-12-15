@echo off
setlocal
title APEX Local Practice
where.exe node.exe >nul 2>&1
if errorlevel 1 (
    echo Install Node.js 20 or newer to run APEX practice.
    pause
    exit /b 1
)
node.exe "%~dp0tools\practice.mjs" --open
if errorlevel 1 pause
