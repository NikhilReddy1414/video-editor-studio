import os
from pathlib import Path
from contextlib import asynccontextmanager
from fastapi import FastAPI, Request
from fastapi.responses import HTMLResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles

from templates_config import templates
from features.video_editor.routes import router as video_editor_router

BASE_DIR = Path(__file__).resolve().parent

def ensure_dirs():
    for sub in ["source_clips", "audio_library", "outputs", "previews", "temp"]:
        d = BASE_DIR / "data" / "video_editor" / sub
        d.mkdir(parents=True, exist_ok=True)
    
    # Initialize json files if missing
    for jf in ["projects.json", "audio_library.json", "export_jobs.json"]:
        p = BASE_DIR / "data" / "video_editor" / jf
        if not p.exists():
            p.write_text("[]" if jf != "projects.json" else "[]", encoding="utf-8")

@asynccontextmanager
async def lifespan(app: FastAPI):
    ensure_dirs()
    yield

app = FastAPI(title="Video Editor Studio", lifespan=lifespan)

app.mount("/static", StaticFiles(directory=str(BASE_DIR / "static")), name="static")
app.mount("/data", StaticFiles(directory=str(BASE_DIR / "data")), name="data")
app.mount("/resources", StaticFiles(directory=str(BASE_DIR / "resources")), name="resources")

@app.get("/", response_class=HTMLResponse)
def home(request: Request):
    return templates.TemplateResponse(request=request, name="video_editor/index.html", context={})

@app.get("/video-editor", response_class=HTMLResponse)
def video_editor_redirect():
    return RedirectResponse(url="/")

app.include_router(video_editor_router)

if __name__ == "__main__":
    import uvicorn
    uvicorn.run("main:app", host="127.0.0.1", port=8000, reload=True)
