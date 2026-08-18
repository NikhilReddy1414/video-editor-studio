#!/usr/bin/env bash

DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$DIR"

echo "=================================================="
echo "🎬 Starting Video Editor Studio..."
echo "Directory: $DIR"
echo "=================================================="

if ! command -v python3 &> /dev/null; then
    echo "❌ [ERROR] python3 could not be found."
    echo "Please install Python 3.10+ from https://www.python.org/downloads/"
    exit 1
fi

if ! command -v ffmpeg &> /dev/null; then
    echo "⚠️  [WARNING] ffmpeg could not be found in PATH."
    echo "Install on Ubuntu/Debian: sudo apt install ffmpeg"
    echo "Install on macOS: brew install ffmpeg"
    echo ""
fi

if [ -d "$DIR/venv" ]; then
    source "$DIR/venv/bin/activate"
elif [ -d "/Users/Shared/AIO APP/venv" ]; then
    echo "Using shared virtual environment..."
    source "/Users/Shared/AIO APP/venv/bin/activate"
else
    echo "📦 Setting up Python virtual environment..."
    python3 -m venv "$DIR/venv"
    source "$DIR/venv/bin/activate"
    echo "⬇️  Installing dependencies..."
    pip install --upgrade pip
    pip install -r "$DIR/requirements.txt"
fi

(
    sleep 2
    if command -v open &> /dev/null; then
        open "http://127.0.0.1:8000"
    elif command -v xdg-open &> /dev/null; then
        xdg-open "http://127.0.0.1:8000"
    fi
) &

python3 -m uvicorn main:app --host 127.0.0.1 --port 8000 --reload
