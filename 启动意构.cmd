@echo off
setlocal
cd /d "%~dp0"
set "PYEXE=python"
if exist "%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\python\python.exe" if exist ".deps\fastapi" set "PYEXE=%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\python\python.exe"
if exist ".venv\Scripts\python.exe" set "PYEXE=%CD%\.venv\Scripts\python.exe"
"%PYEXE%" "%~dp0run.py" --open
if not errorlevel 1 exit /b 0
echo.
echo YigoCAD could not open. See the message above.
pause
exit /b 1
