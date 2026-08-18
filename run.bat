@echo off
setlocal enabledelayedexpansion

echo ==================================================
echo   Starting Video Editor Studio...
echo ==================================================

:: Check if Python is installed
python --version >nul 2>&1
if %ERRORLEVEL% NEQ 0 (
    echo [ERROR] Python 3 is not installed or not in PATH.
    echo Please install Python 3.10+ from https://www.python.org/downloads/
    pause
    exit /b 1
)

:: Check if FFmpeg is installed
ffmpeg -version >nul 2>&1
if %ERRORLEVEL% NEQ 0 (
    echo [WARNING] FFmpeg was not found in your PATH.
    echo Video exporting and processing may not work without FFmpeg.
    echo Install via Scoop: scoop install ffmpeg  or Chocolatey: choco install ffmpeg
    echo.
)

:: Check/Create Virtual Environment
if not exist "venv\Scripts\activate.bat" (
    echo Setting up virtual environment and installing dependencies...
    python -m venv venv
    call venv\Scripts\activate.bat
    python -m pip install --upgrade pip
    pip install -r requirements.txt
) else (
    call venv\Scripts\activate.bat
)

:: Open browser after 2 seconds
start "" timeout /t 2 /nobreak >nul & start http://127.0.0.1:8000

:: Start FastAPI Server
echo Starting server at http://127.0.0.1:8000 ...
python -m uvicorn main:app --host 127.0.0.1 --port 8000 --reload

pause
