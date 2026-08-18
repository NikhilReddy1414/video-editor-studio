# 🎬 Video Editor Studio

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![Python: 3.10+](https://img.shields.io/badge/Python-3.10+-3776AB?logo=python&logoColor=white)](https://python.org)
[![FastAPI](https://img.shields.io/badge/Backend-FastAPI-009688?logo=fastapi&logoColor=white)](https://fastapi.tiangolo.com)
[![FFmpeg](https://img.shields.io/badge/Engine-FFmpeg-007808?logo=ffmpeg&logoColor=white)](https://ffmpeg.org)

**Video Editor Studio** is a modern, lightweight, local-first web-based video editor. It provides a full desktop-class editing suite running right in your browser with no cloud dependencies, complete privacy, and zero subscriptions.

---

## ✨ Features

- 🎞️ **Multi-Track Timeline**: Layer video clips, background music, voiceovers, and dynamic text overlays with precision trimming, splitting, and reordering.
- 🎙️ **AI Auto-Captions & Subtitles**: Transcribe audio instantly into synced word-level subtitles powered by `faster-whisper`. Customize fonts, colors, positioning, and animations.
- 🪄 **Watermark & Logo Eraser**: Select any area on your canvas to seamlessly inpaint and remove unwanted watermarks or logos using OpenCV.
- 📐 **Multiple Aspect Ratios**: Switch effortlessly between 9:16 (TikTok/Reels/Shorts), 16:9 (YouTube), 1:1 (Square), and custom resolutions.
- ⚡ **Dynamic Motion & Zoom**: Automatic alternating zooms, Ken Burns effects, and smooth fade transitions.
- 🚀 **Hardware-Accelerated FFmpeg Export**: Render high-quality MP4 exports locally with customizable CRF quality settings and real-time progress tracking.
- 🔒 **100% Local & Private**: All your media, projects, and exports stay on your machine.

---

## 📋 Prerequisites

Before running the application, make sure you have:

1. **Python 3.10 or higher** ([Download Python](https://www.python.org/downloads/))
2. **FFmpeg** installed and accessible in your system `PATH`:
   - **macOS** (Homebrew):
     ```bash
     brew install ffmpeg
     ```
   - **Ubuntu / Debian**:
     ```bash
     sudo apt update && sudo apt install -y ffmpeg
     ```
   - **Windows** (Chocolatey / Scoop):
     ```powershell
     choco install ffmpeg
     # or
     scoop install ffmpeg
     ```

---

## 🚀 Quick Start

### 🍎 macOS
Double-click **`run.command`** in Finder or run in your terminal:
```bash
./run.command
```

### 🐧 Linux / macOS Terminal
```bash
chmod +x run.sh
./run.sh
```

### 🪟 Windows
Double-click **`run.bat`** or run in PowerShell / Command Prompt:
```cmd
run.bat
```

> **The launcher scripts automatically:**
> 1. Verify that Python and FFmpeg are present.
> 2. Create a virtual environment (`venv`) and install dependencies if needed.
> 3. Launch your browser at `http://127.0.0.1:8000`.
> 4. Start the application server.

---

## 🛠️ Manual Installation

If you prefer to set up the environment manually:

```bash
# 1. Clone the repository
git clone https://github.com/YOUR_USERNAME/video-editor-studio.git
cd video-editor-studio

# 2. Create and activate a virtual environment
python3 -m venv venv

# On macOS/Linux:
source venv/bin/activate

# On Windows:
venv\Scripts\activate

# 3. Install dependencies
pip install -r requirements.txt

# 4. Start the server
python3 main.py
```

Then open your browser and navigate to: **`http://127.0.0.1:8000`**

---

## 📁 Directory Structure

```
video-editor-studio/
├── main.py                         # FastAPI server entry point
├── requirements.txt                # Python dependencies
├── run.command                     # macOS double-clickable launcher
├── run.sh                          # Linux / macOS terminal launcher
├── run.bat                         # Windows launcher
├── templates_config.py             # Jinja2 template settings
├── LICENSE                         # MIT License
├── README.md                       # Documentation
├── CONTRIBUTING.md                 # Contribution guidelines
├── features/
│   └── video_editor/
│       ├── routes.py               # REST API endpoints
│       ├── service.py              # Business logic & export orchestration
│       ├── schema.py               # Pydantic models
│       └── modules/
│           ├── captions.py         # Subtitle transcription & alignment
│           ├── export_engine.py    # Multi-track FFmpeg pipeline
│           ├── ffmpeg_builder.py   # FFmpeg command & filter graphs
│           ├── generate_srt.py     # SRT caption exporter
│           ├── inpaint.py          # OpenCV watermark removal
│           └── project_manager.py  # Local JSON project store
├── templates/
│   └── video_editor/
│       └── index.html              # Full Studio UI application
├── static/
│   └── video_editor/
│       ├── app.js                  # Frontend client logic
│       └── style.css               # Studio styling
├── resources/
│   └── fonts/                      # TTF fonts for FFmpeg subtitle burn-in
└── data/
    └── video_editor/               # Local project files and media storage
```

---

## 🔌 API Reference

The backend exposes a full REST API for automation and integrations:

| Endpoint | Method | Description |
| :--- | :--- | :--- |
| `GET /` | `GET` | Studio Web UI |
| `GET /api/video-editor/projects` | `GET` | List all saved projects |
| `POST /api/video-editor/projects` | `POST` | Create a new project |
| `GET /api/video-editor/projects/{id}` | `GET` | Get project details & timeline |
| `PATCH /api/video-editor/projects/{id}` | `PATCH` | Update project metadata or settings |
| `DELETE /api/video-editor/projects/{id}` | `DELETE` | Delete a project |
| `POST /api/video-editor/projects/{id}/clips` | `POST` | Upload and append a video clip |
| `POST /api/video-editor/projects/{id}/transcribe` | `POST` | Run AI audio transcription & generate subtitles |
| `POST /api/video-editor/projects/{id}/export` | `POST` | Queue FFmpeg multi-track export job |
| `GET /api/video-editor/jobs` | `GET` | Track export job progress |

---

## 🤝 Contributing

Contributions are welcome! Please feel free to submit a Pull Request.

1. Fork the Project
2. Create your Feature Branch (`git checkout -b feature/AmazingFeature`)
3. Commit your Changes (`git commit -m 'Add some AmazingFeature'`)
4. Push to the Branch (`git push origin feature/AmazingFeature`)
5. Open a Pull Request

See [CONTRIBUTING.md](CONTRIBUTING.md) for more details.

---

## 📄 License

Distributed under the **MIT License**. See [`LICENSE`](LICENSE) for details.
