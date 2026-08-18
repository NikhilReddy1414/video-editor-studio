# Contributing to Video Editor Studio

Thank you for your interest in contributing to Video Editor Studio! We welcome contributions from developers, designers, and video creators of all experience levels.

## Code of Conduct

Please be respectful, collaborative, and constructive when interacting with other contributors and users.

## How to Contribute

### 1. Reporting Bugs
- Check existing GitHub issues to avoid duplicate reports.
- Include details: OS version, Python version, browser, steps to reproduce, and terminal logs.

### 2. Suggesting Enhancements
- Open a feature request issue with a clear summary of what you'd like to see and why.
- Mockups, screen recordings, or user workflow descriptions are always appreciated.

### 3. Submitting Code Changes
1. **Fork the repo** and create a feature branch:
   ```bash
   git checkout -b feature/my-feature-name
   ```
2. **Make your changes** cleanly with self-explanatory commit messages.
3. **Test locally**:
   - Ensure the server starts without errors (`./run.sh`).
   - Test clip trimming, text rendering, audio playback, and FFmpeg export.
4. **Push and open a PR**:
   - Open a pull request against the `main` branch.
   - Describe your changes and link any related issues.

## Development Setup

```bash
git clone https://github.com/YOUR_USERNAME/video-editor-studio.git
cd video-editor-studio
python3 -m venv venv
source venv/bin/activate
pip install -r requirements.txt
python3 -m uvicorn main:app --reload --host 127.0.0.1 --port 8000
```
