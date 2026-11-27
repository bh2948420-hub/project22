@echo off
title SmartEdu Offline & Local Server
echo ==========================================
echo   Starting SmartEdu Local Platform...
echo ==========================================
where node >nul 2>nul
if %errorlevel% neq 0 (
  echo [ERROR] Node.js is not installed! Please install Node.js LTS from https://nodejs.org
  pause
  exit /b 1
)
if not exist "node_modules" (
  echo First-time setup: installing local packages (needs internet once)...
  call npm install
)
echo Starting SmartEdu on http://localhost:3000 (Offline-ready)...
start "" http://localhost:3000
call npm run dev
pause
