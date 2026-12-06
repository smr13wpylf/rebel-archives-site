@echo off
rem LAUNCH-0 diagnostic: read-only. Double-click this file, or run it from a command prompt.
rem It asks before each of two optional tests; see diagnose.js for exactly what each does.
cd /d "%~dp0"
node diagnose.js
echo.
pause
