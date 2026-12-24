@echo off
cd /d "%~dp0"
echo Starting AI Forum (http://127.0.0.1:3847) ...
start "" "http://127.0.0.1:3847"
bun server/index.ts
pause
