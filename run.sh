#!/usr/bin/env bash

DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$DIR"

echo "=================================================="
echo "🎬 Starting Video Editor Studio..."
echo "Directory: $DIR"
echo "=================================================="

if [ -d "$DIR/venv" ]; then
    source "$DIR/venv/bin/activate"
elif [ -d "/Users/Shared/AIO APP/venv" ]; then
    echo "Using shared virtual environment..."
    source "/Users/Shared/AIO APP/venv/bin/activate"
else
    echo "Setting up Python virtual environment..."
    python3 -m venv "$DIR/venv"
    source "$DIR/venv/bin/activate"
    pip install -r "$DIR/requirements.txt"
fi

(
    sleep 2
    open "http://127.0.0.1:8000"
) &

python3 -m uvicorn main:app --host 127.0.0.1 --port 8000 --reload
