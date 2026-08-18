"""
Video Editor — Business Logic & FFmpeg Export Engine
All heavy imports (subprocess, json, shutil) stay inside functions to avoid
slowing down server startup. Only stdlib/pathlib are imported at module level.
"""
import os
import json
import uuid
import logging
import shutil
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional
import subprocess

logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# Paths
# ---------------------------------------------------------------------------
BASE_DIR      = Path(__file__).resolve().parents[2]   # project root
FEATURE_DIR   = BASE_DIR / "data" / "video_editor"
PROJECTS_FILE = FEATURE_DIR / "projects.json"
LIBRARY_FILE  = FEATURE_DIR / "audio_library.json"
JOBS_FILE     = FEATURE_DIR / "export_jobs.json"

SOURCE_CLIPS_DIR = FEATURE_DIR / "source_clips"
AUDIO_DIR        = FEATURE_DIR / "audio_library"
OUTPUTS_DIR      = FEATURE_DIR / "outputs"
TEMP_DIR         = FEATURE_DIR / "temp"
PREVIEWS_DIR     = FEATURE_DIR / "previews"

ALLOWED_VIDEO_EXT = {".mp4", ".mov", ".avi", ".mkv", ".webm", ".m4v"}
ALLOWED_AUDIO_EXT = {".mp3", ".aac", ".wav", ".m4a", ".ogg", ".flac"}

# FFmpeg style filter lookup
STYLE_FILTERS = {
    "black_and_white": "format=gray,format=yuv420p",
    "warm_cinematic":  "colorbalance=rs=.3:gs=.1:bs=-.2:rm=.2:gm=.1:bm=-.2:rh=.1:gh=-.1:bh=-.3",
    "high_contrast":   "eq=contrast=1.25:saturation=1.35:brightness=0.02",
}

# Rotation → FFmpeg transpose filter
ROTATION_FILTERS = {
    90:  "transpose=1",
    180: "transpose=1,transpose=1",
    270: "transpose=2",
}

# Quality tier → CRF value
CRF_MAP = {"high": "18", "balanced": "23", "small_file": "28"}

DEFAULT_CAPTION_STYLE = {
    "preset":        "minimal",
    "mode":          "single_word",
    "text_case":     "upper",
    "font_name":     "Playfair Display",
    "font_size":     27,
    "position_pct":  66,
    "text_color":    "#ffffff",
    "outline_color": "#000000",
    "outline_width": 0,
}


def _apply_timeline_rules(project: dict) -> None:
    """
    Enforce CapCut timeline automation rules:
    - Alternating zoom effects: 0 -> zoom_in, 1 -> zoom_out, 2 -> zoom_in, 3 -> zoom_out, etc.
    - Final clip fade out: set fade_out = 0.8s on last clip.
    - Watermark Eraser: auto-apply Gemini logo Region 2 coordinates [855, 1695, 90, 90] across ALL clips.
    """
    clips = project.get("clips", [])
    n_clips = len(clips)
    cw = project.get("canvas_width", 1080)
    ch = project.get("canvas_height", 1920)

    scaled_region = {
        "x": int(855 * (cw / 1080.0)),
        "y": int(1695 * (ch / 1920.0)),
        "w": int(90 * (cw / 1080.0)),
        "h": int(90 * (ch / 1920.0)),
        "canvas_w": cw,
        "canvas_h": ch
    }

    for i, c in enumerate(clips):
        c["order"] = i
        c["zoom_effect"] = "zoom_in" if (i % 2 == 0) else "zoom_out"
        if i == n_clips - 1 and n_clips > 0:
            c["fade_out"] = 0.8
        else:
            if c.get("fade_out") == 0.8:
                c["fade_out"] = 0.0

        if not c.get("watermark_regions"):
            c["watermark_regions"] = [scaled_region]
        else:
            if not any(r.get("x") == scaled_region["x"] and r.get("y") == scaled_region["y"] for r in c["watermark_regions"]):
                c["watermark_regions"].append(scaled_region)


# ---------------------------------------------------------------------------
# Initialisation & Export Naming
# ---------------------------------------------------------------------------
def generate_export_filename_for_today() -> str:
    """Generate dd_mm_yy[n].mp4 filename for today's date."""
    today_str = datetime.now().strftime("%d_%m_%y")  # e.g., 04_08_26
    prefix = f"{today_str}["
    suffix = "].mp4"
    
    existing_nums = []
    if OUTPUTS_DIR.exists():
        for item in OUTPUTS_DIR.iterdir():
            if item.is_file() and item.name.startswith(prefix) and item.name.endswith(suffix):
                middle = item.name[len(prefix):-len(suffix)]
                if middle.isdigit():
                    existing_nums.append(int(middle))
    
    next_num = max(existing_nums, default=0) + 1
    return f"{today_str}[{next_num}].mp4"


def rename_old_export_files() -> list:
    """
    Rename legacy video export files in data/video_editor/outputs to dd_mm_yy[n].mp4 based on file modification timestamp.
    Returns list of renamed file dictionaries.
    """
    if not OUTPUTS_DIR.exists():
        return []
    
    import re
    date_pattern = re.compile(r"^\d{2}_\d{2}_\d{2}\[\d+\]\.mp4$")
    files = [f for f in OUTPUTS_DIR.iterdir() if f.is_file() and f.suffix.lower() == ".mp4"]
    
    renamed = []
    by_date = {}
    for f in sorted(files, key=lambda x: x.stat().st_mtime):
        if date_pattern.match(f.name):
            continue
        mtime = datetime.fromtimestamp(f.stat().st_mtime)
        date_str = mtime.strftime("%d_%m_%y")
        by_date.setdefault(date_str, []).append(f)
        
    for date_str, f_list in by_date.items():
        prefix = f"{date_str}["
        suffix = "].mp4"
        existing_nums = []
        for item in OUTPUTS_DIR.iterdir():
            if item.is_file() and item.name.startswith(prefix) and item.name.endswith(suffix):
                middle = item.name[len(prefix):-len(suffix)]
                if middle.isdigit():
                    existing_nums.append(int(middle))
        
        curr_num = max(existing_nums, default=0) + 1
        for old_file in f_list:
            new_name = f"{date_str}[{curr_num}].mp4"
            new_path = OUTPUTS_DIR / new_name
            try:
                old_file.rename(new_path)
                renamed.append({"old": old_file.name, "new": new_name})
                curr_num += 1
            except Exception as e:
                logger.error("Failed to rename %s: %s", old_file.name, e)
                
    if renamed:
        old_to_new = {r["old"]: r["new"] for r in renamed}
        jobs = load_json(JOBS_FILE)
        changed = False
        for j in jobs:
            if j.get("output_filename") in old_to_new:
                j["output_filename"] = old_to_new[j["output_filename"]]
                changed = True
        if changed:
            save_json(JOBS_FILE, jobs)

    return renamed


def ensure_dirs() -> None:
    """Create all required directories and seed empty JSON files on first run."""
    for d in [FEATURE_DIR, SOURCE_CLIPS_DIR, AUDIO_DIR, OUTPUTS_DIR, TEMP_DIR, PREVIEWS_DIR]:
        d.mkdir(parents=True, exist_ok=True)
    for fp in [PROJECTS_FILE, LIBRARY_FILE, JOBS_FILE]:
        if not fp.exists():
            _atomic_write(fp, [])
    try:
        rename_old_export_files()
    except Exception as e:
        logger.warning("Failed to auto-rename old export files: %s", e)


# ---------------------------------------------------------------------------
# JSON helpers — atomic writes prevent corruption if server crashes mid-write
# ---------------------------------------------------------------------------
import uuid

def _atomic_write(path: Path, data) -> None:
    tmp = path.with_name(f"{path.name}.{uuid.uuid4().hex}.tmp")
    tmp.write_text(json.dumps(data, indent=2, default=str), encoding="utf-8")
    try:
        tmp.replace(path)
    except Exception:
        if tmp.exists():
            try:
                tmp.unlink()
            except Exception:
                pass


def load_json(path: Path) -> list:
    ensure_dirs()
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (json.JSONDecodeError, FileNotFoundError):
        return []


def save_json(path: Path, data: list) -> None:
    ensure_dirs()
    _atomic_write(path, data)


# ---------------------------------------------------------------------------
# Secure filename
# ---------------------------------------------------------------------------
def secure_unique_filename(original: str, allowed_ext: set) -> str:
    ext = Path(original).suffix.lower()
    if ext not in allowed_ext:
        raise ValueError(f"Extension {ext!r} not allowed.")
    return f"{uuid.uuid4().hex}{ext}"


# ---------------------------------------------------------------------------
# FFprobe — read video/audio metadata
# ---------------------------------------------------------------------------
def probe_media(file_path: str) -> dict:
    """Return width, height, fps, duration, codec via ffprobe. Never raises."""
    import subprocess
    cmd = [
        "ffprobe", "-v", "error",
        "-select_streams", "v:0",
        "-show_entries", "stream=width,height,r_frame_rate,codec_name,duration",
        "-show_entries", "format=duration",
        "-of", "json", file_path,
    ]
    try:
        result = subprocess.run(
            cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, timeout=30
        )
        raw = json.loads(result.stdout)
    except Exception as e:
        logger.warning("ffprobe failed for %s: %s", file_path, e)
        return {"width": 0, "height": 0, "fps": 30.0, "duration": 0.0, "codec": ""}

    stream = raw.get("streams", [{}])[0]
    fmt    = raw.get("format", {})

    fps_raw = stream.get("r_frame_rate", "30/1")
    try:
        num, den = map(int, fps_raw.split("/"))
        fps = num / den if den else 30.0
    except Exception:
        fps = 30.0

    raw_dur = stream.get("duration") or fmt.get("duration") or "0"
    try:
        duration = float(raw_dur)
    except Exception:
        duration = 0.0

    return {
        "width":    stream.get("width", 0),
        "height":   stream.get("height", 0),
        "fps":      round(fps, 3),
        "duration": round(duration, 3),
        "codec":    stream.get("codec_name", ""),
    }


def probe_audio_duration(file_path: str) -> float:
    """Return audio duration in seconds. Never raises."""
    import subprocess
    cmd = [
        "ffprobe", "-v", "error",
        "-show_entries", "format=duration",
        "-of", "json", file_path,
    ]
    try:
        result = subprocess.run(
            cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, timeout=15
        )
        raw = json.loads(result.stdout)
        return float(raw.get("format", {}).get("duration", 0))
    except Exception:
        return 0.0


# ---------------------------------------------------------------------------
# Thumbnail generation
# ---------------------------------------------------------------------------
def generate_thumbnail(source_path: str, clip_id: str, at_second: float = 1.0) -> Optional[str]:
    """Generate JPEG thumbnail; return URL path relative to /data mount."""
    import subprocess
    out_path = PREVIEWS_DIR / f"{clip_id}.jpg"
    cmd = [
        "ffmpeg", "-y",
        "-ss", str(min(at_second, 0.5)),
        "-i", source_path,
        "-vframes", "1",
        "-vf", "scale=320:-1",
        str(out_path),
    ]
    try:
        subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=20)
        if out_path.exists():
            return f"/data/video_editor/previews/{clip_id}.jpg"
    except Exception as e:
        logger.warning("Thumbnail failed for %s: %s", clip_id, e)
    return None


# ---------------------------------------------------------------------------
# Project CRUD
# ---------------------------------------------------------------------------
def get_all_projects() -> list:
    return load_json(PROJECTS_FILE)


def create_project(title: str, canvas_width: int, canvas_height: int) -> dict:
    now = datetime.now(timezone.utc).isoformat()
    project = {
        "id":                       uuid.uuid4().hex,
        "title":                    title,
        "canvas_width":             canvas_width,
        "canvas_height":            canvas_height,
        "clips":                    [],
        "audio_tracks_on_timeline": [],
        "caption_style":            DEFAULT_CAPTION_STYLE.copy(),
        "created_at":               now,
        "updated_at":               now,
    }
    projects = load_json(PROJECTS_FILE)
    projects.append(project)
    save_json(PROJECTS_FILE, projects)
    return project


def get_project(project_id: str) -> Optional[dict]:
    return next((p for p in load_json(PROJECTS_FILE) if p["id"] == project_id), None)


def update_project(project_id: str, **kwargs) -> Optional[dict]:
    projects = load_json(PROJECTS_FILE)
    for p in projects:
        if p["id"] == project_id:
            for k, v in kwargs.items():
                if v is not None:
                    p[k] = v
            p["updated_at"] = datetime.now(timezone.utc).isoformat()
            save_json(PROJECTS_FILE, projects)
            return p
    return None


def delete_project(project_id: str) -> bool:
    projects = load_json(PROJECTS_FILE)
    before = len(projects)
    projects = [p for p in projects if p["id"] != project_id]
    if len(projects) < before:
        save_json(PROJECTS_FILE, projects)
        return True
    return False


def duplicate_project(project_id: str) -> Optional[dict]:
    projects = load_json(PROJECTS_FILE)
    target = next((p for p in projects if p["id"] == project_id), None)
    if not target:
        return None
    new_proj = json.loads(json.dumps(target))
    new_proj["id"] = uuid.uuid4().hex
    new_proj["title"] = f"{target.get('title', 'Project')} (Copy)"
    now = datetime.now(timezone.utc).isoformat()
    new_proj["created_at"] = now
    new_proj["updated_at"] = now
    projects.append(new_proj)
    save_json(PROJECTS_FILE, projects)
    return new_proj


def _touch_project(projects: list, project: dict) -> None:
    """Stamp updated_at and persist."""
    project["updated_at"] = datetime.now(timezone.utc).isoformat()
    save_json(PROJECTS_FILE, projects)


# ---------------------------------------------------------------------------
# Clip CRUD
# ---------------------------------------------------------------------------
def add_clip_to_project(project_id: str, saved_path: str, filename: str) -> Optional[dict]:
    projects = load_json(PROJECTS_FILE)
    for p in projects:
        if p["id"] == project_id:
            meta    = probe_media(saved_path)
            clip_id = Path(saved_path).stem

            clip = {
                "id":                clip_id,
                "source_video_path": saved_path,
                "filename":          filename,
                "order":             len(p["clips"]),
                "trim_start":        0.0,
                "trim_end":          meta["duration"],
                "zoom_effect":       "none",
                "style_preset":      "none",
                "rotation":          0,
                "opacity":           1.0,
                "speed":             1.0,
                "volume":            100,
                "fade_in":           0.0,
                "fade_out":          0.0,
                "duration_seconds":  meta["duration"],
                "width":             meta["width"],
                "height":            meta["height"],
                "fps":               meta["fps"],
                "codec":             meta["codec"],
                "thumbnail_url":     None,
                "watermark_regions": [],
                "crop_x":            0.0,
                "crop_y":            0.0,
                "crop_w":            0.0,
                "crop_h":            0.0,
            }
            p["clips"].append(clip)
            _apply_timeline_rules(p)
            _touch_project(projects, p)

            # Best-effort thumbnail (won't fail the request if ffmpeg not ready)
            try:
                clip["thumbnail_url"] = generate_thumbnail(saved_path, clip_id)
            except Exception:
                pass

            return clip
    return None


def update_clip(project_id: str, clip_id: str, **kwargs) -> Optional[dict]:
    projects = load_json(PROJECTS_FILE)
    for p in projects:
        if p["id"] == project_id:
            for clip in p["clips"]:
                if clip["id"] == clip_id:
                    for k, v in kwargs.items():
                        if v is not None:
                            clip[k] = v
                    _touch_project(projects, p)
                    return clip
    return None


def delete_clip(project_id: str, clip_id: str) -> bool:
    projects = load_json(PROJECTS_FILE)
    for p in projects:
        if p["id"] == project_id:
            before = len(p["clips"])
            p["clips"] = [c for c in p["clips"] if c["id"] != clip_id]
            if len(p["clips"]) == before:
                return False
            _apply_timeline_rules(p)
            _touch_project(projects, p)
            return True
    return False


def reorder_clips(project_id: str, ordered_ids: list) -> Optional[dict]:
    projects = load_json(PROJECTS_FILE)
    for p in projects:
        if p["id"] == project_id:
            id_to_clip = {c["id"]: c for c in p["clips"]}
            p["clips"] = []
            for i, cid in enumerate(ordered_ids):
                if cid in id_to_clip:
                    id_to_clip[cid]["order"] = i
                    p["clips"].append(id_to_clip[cid])
            _apply_timeline_rules(p)
            _touch_project(projects, p)
            return p


def apply_preset_to_project(project_id: str, scope: str = "whole_project", clip_id: Optional[str] = None) -> Optional[dict]:
    projects = load_json(PROJECTS_FILE)
    for p in projects:
        if p["id"] == project_id:
            cw = p.get("canvas_width", 1080)
            ch = p.get("canvas_height", 1920)
            scaled_region = {
                "x": int(855 * (cw / 1080.0)),
                "y": int(1695 * (ch / 1920.0)),
                "w": int(90 * (cw / 1080.0)),
                "h": int(90 * (ch / 1920.0)),
                "canvas_w": cw,
                "canvas_h": ch
            }
            if scope == "single_clip" and clip_id:
                clips = p.get("clips", [])
                for i, c in enumerate(clips):
                    if c["id"] == clip_id:
                        c["zoom_effect"] = "zoom_in" if (i % 2 == 0) else "zoom_out"
                        c["watermark_regions"] = [scaled_region]
                        if i == len(clips) - 1 and len(clips) > 0:
                            c["fade_out"] = 0.8
                        break
            else:
                p["caption_style"] = DEFAULT_CAPTION_STYLE.copy()
                _apply_timeline_rules(p)
                for c in p.get("clips", []):
                    c["watermark_regions"] = [scaled_region]
                for track in p.get("audio_tracks_on_timeline", []):
                    track["volume_percent"] = 15

            _touch_project(projects, p)
            return p
    return None
def split_clip(project_id: str, clip_id: str, split_time: float) -> Optional[dict]:
    projects = load_json(PROJECTS_FILE)
    proj = None
    for p in projects:
        if p["id"] == project_id:
            proj = p
            break
    if not proj:
        return None

    clips = proj.get("clips", [])
    idx = next((i for i, c in enumerate(clips) if c["id"] == clip_id), -1)
    if idx == -1:
        return None

    orig_clip = clips[idx]
    orig_end = orig_clip.get("trim_end") or orig_clip.get("duration_seconds", 0.0)
    orig_start = orig_clip.get("trim_start", 0.0)

    if split_time <= orig_start or split_time >= orig_end:
        return orig_clip

    orig_clip["trim_end"] = split_time

    new_clip = orig_clip.copy()
    new_clip["id"] = uuid.uuid4().hex
    new_clip["trim_start"] = split_time
    new_clip["trim_end"] = orig_end

    clips.insert(idx + 1, new_clip)
    for i, c in enumerate(clips):
        c["order"] = i

    proj["updated_at"] = datetime.now(timezone.utc).isoformat()
    _atomic_write(PROJECTS_FILE, projects)
    return new_clip


# ---------------------------------------------------------------------------
# Audio Library CRUD
# ---------------------------------------------------------------------------
def get_audio_library() -> list:
    return load_json(LIBRARY_FILE)


def add_audio_to_library(saved_path: str, filename: str, display_name: str) -> dict:
    duration = probe_audio_duration(saved_path)
    entry = {
        "id":               uuid.uuid4().hex,
        "filename":         filename,
        "display_name":     display_name,
        "file_path":        saved_path,
        "duration_seconds": round(duration, 3),
        "uploaded_at":      datetime.now(timezone.utc).isoformat(),
    }
    lib = load_json(LIBRARY_FILE)
    lib.append(entry)
    save_json(LIBRARY_FILE, lib)
    return entry


def delete_audio_from_library(audio_id: str) -> bool:
    lib   = load_json(LIBRARY_FILE)
    entry = next((e for e in lib if e["id"] == audio_id), None)
    if not entry:
        return False
    try:
        os.remove(entry["file_path"])
    except FileNotFoundError:
        pass
    save_json(LIBRARY_FILE, [e for e in lib if e["id"] != audio_id])
    return True


# ---------------------------------------------------------------------------
# Timeline Audio CRUD
# ---------------------------------------------------------------------------
def add_audio_to_timeline(project_id: str, payload: dict) -> Optional[dict]:
    projects  = load_json(PROJECTS_FILE)
    lib_index = {e["id"]: e for e in load_json(LIBRARY_FILE)}

    for p in projects:
        if p["id"] == project_id:
            audio_id  = payload["audio_library_id"]
            lib_entry = lib_index.get(audio_id, {})
            track = {
                "id":               uuid.uuid4().hex,
                "audio_library_id": audio_id,
                "display_name":     lib_entry.get("display_name", ""),
                "timeline_start":   payload.get("timeline_start", 0.0),
                "trim_start":       payload.get("trim_start", 0.0),
                "trim_end":         payload.get("trim_end", 0.0),
                "volume_percent":   payload.get("volume_percent", 100),
                "fade_in":          payload.get("fade_in", 0.0),
                "fade_out":         payload.get("fade_out", 0.0),
            }
            p.setdefault("audio_tracks_on_timeline", []).append(track)
            _touch_project(projects, p)
            return track
    return None


def update_timeline_audio(project_id: str, track_id: str, **kwargs) -> Optional[dict]:
    projects = load_json(PROJECTS_FILE)
    for p in projects:
        if p["id"] == project_id:
            for t in p.get("audio_tracks_on_timeline", []):
                if t["id"] == track_id:
                    for k, v in kwargs.items():
                        if v is not None:
                            t[k] = v
                    _touch_project(projects, p)
                    return t
    return None


def delete_timeline_audio(project_id: str, track_id: str) -> bool:
    projects = load_json(PROJECTS_FILE)
    for p in projects:
        if p["id"] == project_id:
            before = len(p.get("audio_tracks_on_timeline", []))
            p["audio_tracks_on_timeline"] = [
                t for t in p.get("audio_tracks_on_timeline", []) if t["id"] != track_id
            ]
            if len(p["audio_tracks_on_timeline"]) == before:
                return False
            _touch_project(projects, p)
            return True
    return False



# ---------------------------------------------------------------------------
# Export helpers
# ---------------------------------------------------------------------------
def _update_job(job_id: str, **kwargs) -> None:
    jobs = load_json(JOBS_FILE)
    for j in jobs:
        if j["id"] == job_id:
            j.update(kwargs)
            break
    save_json(JOBS_FILE, jobs)


def _needs_reencode(clip: dict, out_w: int, out_h: int, target_fps: float) -> bool:
    return any([
        clip.get("width", 0)  != out_w,
        clip.get("height", 0) != out_h,
        abs(clip.get("fps", 30.0) - target_fps) > 0.5,
        clip.get("zoom_effect", "none")   != "none",
        clip.get("style_preset", "none")  != "none",
        clip.get("rotation", 0) % 360     != 0,
        clip.get("opacity", 1.0)          < 0.999,
        abs(clip.get("speed", 1.0) - 1.0) > 0.01,
        clip.get("volume", 100)            != 100,
        bool(clip.get("watermark_regions")),
        bool(clip.get("crop_w", 0) > 0 and clip.get("crop_h", 0) > 0),
    ])


def _build_vf(clip: dict, out_w: int, out_h: int, target_fps: float) -> str:
    """Build ordered FFmpeg video filter chain for one clip."""
    f = []

    # 0. User Custom Crop (applied first on raw frames)
    cw = clip.get("crop_w", 0)
    ch = clip.get("crop_h", 0)
    if cw > 0 and ch > 0:
        cx = clip.get("crop_x", 0)
        cy = clip.get("crop_y", 0)
        if cw <= 1.0 and ch <= 1.0:
            f.append(f"crop=iw*{cw:.4f}:ih*{ch:.4f}:iw*{cx:.4f}:ih*{cy:.4f}")
        else:
            f.append(f"crop={int(cw)}:{int(ch)}:{int(cx)}:{int(cy)}")

    # 1. Speed (video pts)
    speed = clip.get("speed", 1.0)
    if abs(speed - 1.0) > 0.01:
        f.append(f"setpts={1.0/speed:.6f}*PTS")

    # 2. Rotation
    rot = clip.get("rotation", 0) % 360
    if rot in ROTATION_FILTERS:
        f.append(ROTATION_FILTERS[rot])

    # 3. Scale → cover crop (never letterbox)
    f.append(
        f"scale={out_w}:{out_h}:force_original_aspect_ratio=increase,"
        f"crop={out_w}:{out_h}"
    )

    # 4. Zoom / Ken-Burns (ultra-fast eval=frame scale+crop)
    zoom = clip.get("zoom_effect", "none")
    if zoom in ("zoom_in", "zoom_out"):
        trim_start = clip.get("trim_start", 0.0)
        trim_end   = clip.get("trim_end", 0.0) or clip.get("duration_seconds", 0.0)
        eff_dur    = max(0.1, (trim_end - trim_start) / max(clip.get("speed", 1.0), 0.01))
        n_frames   = max(1, int(eff_dur * target_fps))
        if zoom == "zoom_in":
            f.append(
                f"scale=w='iw*(1+0.25*n/{n_frames})':h='ih*(1+0.25*n/{n_frames})':eval=frame,"
                f"crop={out_w}:{out_h}"
            )
        else:
            f.append(
                f"scale=w='iw*(1.25-0.25*n/{n_frames})':h='ih*(1.25-0.25*n/{n_frames})':eval=frame,"
                f"crop={out_w}:{out_h}"
            )

    # 5. Style preset
    style = clip.get("style_preset", "none")
    if style in STYLE_FILTERS:
        f.append(STYLE_FILTERS[style])

    # 6. Opacity (blend with black frame)
    opacity = clip.get("opacity", 1.0)
    if opacity < 0.999:
        f.append(f"colorchannelmixer=aa={opacity:.4f}")

    # 7. Fade in / fade out (applied after fps lock so frame count is stable)
    fade_in  = clip.get("fade_in",  0.0)
    fade_out = clip.get("fade_out", 0.0)
    trim_start = clip.get("trim_start", 0.0)
    trim_end   = clip.get("trim_end", 0.0) or clip.get("duration_seconds", 0.0)
    eff_dur    = (trim_end - trim_start) / max(speed, 0.01)   # effective output duration
    if fade_in > 0:
        f.append(f"fade=t=in:st=0:d={min(fade_in, eff_dur):.3f}")
    if fade_out > 0:
        fo_start = max(0.0, eff_dur - fade_out)
        f.append(f"fade=t=out:st={fo_start:.3f}:d={min(fade_out, eff_dur):.3f}")

    # 8. Lock output FPS
    f.append(f"fps={target_fps}")

    return ",".join(f)


def _build_af(clip: dict) -> str:
    """Build FFmpeg audio filter chain for one clip."""
    af = []
    speed = clip.get("speed", 1.0)
    if abs(speed - 1.0) > 0.01:
        # atempo only supports 0.5–2.0; chain for extremes
        remaining = speed
        while remaining > 2.0:
            af.append("atempo=2.0")
            remaining /= 2.0
        while remaining < 0.5:
            af.append("atempo=0.5")
            remaining *= 2.0
        af.append(f"atempo={remaining:.6f}")

    vol = clip.get("volume", 100) / 100.0
    if abs(vol - 1.0) > 0.01:
        af.append(f"volume={vol:.4f}")

    return ",".join(af) if af else "anull"


ACTIVE_EXPORT_PROCS = {}
CANCELLED_JOB_IDS = set()


def _run_ffmpeg_with_progress(cmd: list, seg_duration: float, job_id: str,
                              start_pct: int, pct_span: int) -> None:
    """
    Execute FFmpeg command with real-time frame progress monitoring via `-progress pipe:1`.
    Calculates exact percentage and updates job_id progress in JOBS_FILE.
    """
    import subprocess, time

    clean_args = []
    for arg in cmd:
        if arg in ("ffmpeg", "-y"):
            continue
        clean_args.append(arg)

    prog_cmd = ["ffmpeg", "-y", "-progress", "pipe:1"] + clean_args
    proc = subprocess.Popen(
        prog_cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        bufsize=1,
    )
    ACTIVE_EXPORT_PROCS[job_id] = proc

    try:
        last_update = 0.0
        if proc.stdout:
            for line in proc.stdout:
                if job_id in CANCELLED_JOB_IDS:
                    try:
                        proc.kill()
                    except Exception:
                        pass
                    raise RuntimeError("Export cancelled by user")
                line = line.strip()
                if line.startswith("out_time_ms="):
                    try:
                        val = int(line.split("=")[1])
                        out_sec = val / 1_000_000.0
                        now = time.time()
                        if now - last_update >= 0.3:
                            last_update = now
                            if seg_duration > 0:
                                ratio = min(1.0, max(0.0, out_sec / seg_duration))
                                pct = start_pct + int(ratio * pct_span)
                                _update_job(job_id, progress_pct=min(99, max(1, pct)))
                    except Exception:
                        pass
        stdout, stderr = proc.communicate()
    finally:
        ACTIVE_EXPORT_PROCS.pop(job_id, None)

    if job_id in CANCELLED_JOB_IDS:
        raise RuntimeError("Export cancelled by user")

    if proc.returncode != 0:
        logger.error("FFmpeg execution error: %s", stderr)
        raise RuntimeError(f"FFmpeg encoding error (code {proc.returncode})")


def _encode_segment(clip: dict, idx: int, job_id: str,
                    out_w: int, out_h: int, target_fps: float, crf: str,
                    start_pct: int = 10, pct_span: int = 70) -> str:
    """Encode / copy one clip segment; return path to output file."""
    import subprocess

    src = clip.get("source_video_path", "")
    fname = Path(src).name
    if (SOURCE_CLIPS_DIR / fname).exists():
        src = str(SOURCE_CLIPS_DIR / fname)
    out_path = str(TEMP_DIR / f"{job_id}_seg_{idx:04d}.mp4")

    # Inpaint watermark regions if specified
    watermark_regs = clip.get("watermark_regions") or []
    if watermark_regs:
        try:
            from features.video_editor.modules.inpaint import inpaint_video, WatermarkRegion
            regs = [WatermarkRegion(x=float(r["x"]), y=float(r["y"]), w=float(r["w"]), h=float(r["h"])) for r in watermark_regs]
            first_reg = watermark_regs[0] if watermark_regs else {}
            cw_saved = clip.get("canvas_w") or first_reg.get("canvas_w")
            ch_saved = clip.get("canvas_h") or first_reg.get("canvas_h")
            canvas_w = int(cw_saved) if cw_saved else out_w
            canvas_h = int(ch_saved) if ch_saved else out_h
            inpainted_src = str(TEMP_DIR / f"{job_id}_inpainted_{idx:04d}.mp4")

            def inpaint_prog(ratio: float):
                p = start_pct + int(ratio * (pct_span * 0.3))
                _update_job(job_id, progress_pct=min(99, max(1, p)))

            inpaint_video(
                input_path     = src,
                output_path    = inpainted_src,
                regions        = regs,
                canvas_w       = canvas_w,
                canvas_h       = canvas_h,
                inpaint_radius = 3,
                progress_cb    = inpaint_prog,
            )
            src = inpainted_src
        except Exception as exc:
            logger.exception("Inpainting failed for segment %d, using original source", idx)

    trim_start = clip.get("trim_start", 0.0)
    trim_end   = clip.get("trim_end",   0.0)
    duration   = trim_end - trim_start
    if duration <= 0:
        duration = clip.get("duration_seconds", 0.0) - trim_start
    if duration <= 0:
        meta = probe_media(src)
        duration = (meta.get("duration", 0.0) or 5.0) - trim_start
    if duration <= 0:
        duration = 5.0

    if not _needs_reencode(clip, out_w, out_h, target_fps) and not watermark_regs:
        # ── Fast path: stream copy ──────────────────────────────────────
        cmd = [
            "ffmpeg", "-y",
            "-ss", str(trim_start), "-t", str(duration),
            "-i", src,
            "-c", "copy",
            out_path,
        ]
        subprocess.run(cmd, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    else:
        # ── Re-encode path (High quality 25M bitrate / CRF 16) ──────────
        import platform
        v_codec = ["-c:v", "h264_videotoolbox", "-b:v", "25M", "-pix_fmt", "yuv420p"] if platform.system() == "Darwin" else ["-c:v", "libx264", "-preset", "medium", "-crf", "16", "-pix_fmt", "yuv420p"]
        vf = _build_vf(clip, out_w, out_h, target_fps)
        af = _build_af(clip)
        cmd = [
            "ffmpeg", "-y", "-threads", "2",
            "-ss", str(trim_start), "-t", str(duration),
            "-i", src,
            "-vf", vf,
            "-af", af,
            "-r", str(target_fps),
            *v_codec,
            "-c:a", "aac", "-b:a", "192k",
            out_path,
        ]
        try:
            _run_ffmpeg_with_progress(cmd, duration, job_id, start_pct, pct_span)
        except Exception as err:
            logger.warning("Hardware VideoToolbox encoding encountered issue (%s). Retrying with libx264 software encoder...", err)
            fallback_cmd = [
                "ffmpeg", "-y", "-threads", "2",
                "-ss", str(trim_start), "-t", str(duration),
                "-i", src,
                "-vf", vf,
                "-af", af,
                "-r", str(target_fps),
                "-c:v", "libx264", "-preset", "medium", "-crf", "16", "-pix_fmt", "yuv420p",
                "-c:a", "aac", "-b:a", "192k",
                out_path,
            ]
            _run_ffmpeg_with_progress(fallback_cmd, duration, job_id, start_pct, pct_span)

    return out_path

    return out_path


def _concat_segments(job_id: str, segment_paths: list) -> str:
    """Concatenate processed segments via concat demuxer; return output path."""
    import subprocess

    list_file = TEMP_DIR / f"{job_id}_list.txt"
    list_file.write_text(
        "\n".join(f"file '{p}'" for p in segment_paths) + "\n",
        encoding="utf-8",
    )
    out = str(TEMP_DIR / f"{job_id}_concat.mp4")
    subprocess.run(
        ["ffmpeg", "-y", "-f", "concat", "-safe", "0", "-i", str(list_file), "-c", "copy", out],
        check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
    )
    return out


def _probe_has_audio(file_path: str) -> bool:
    """Return True if the file contains at least one audio stream."""
    import subprocess
    cmd = [
        "ffprobe", "-v", "error",
        "-select_streams", "a:0",
        "-show_entries", "stream=codec_type",
        "-of", "json", file_path,
    ]
    try:
        result = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, timeout=15)
        raw = json.loads(result.stdout)
        return len(raw.get("streams", [])) > 0
    except Exception:
        return False


def _overlay_audio(job_id: str, video_path: str, audio_tracks: list) -> str:
    """Mix timeline audio tracks onto concatenated video; return final path."""
    import subprocess

    final_out = str(TEMP_DIR / f"{job_id}_audio.mp4")

    # Get exact video duration — this is the HARD CAP for the output
    video_meta     = probe_media(video_path)
    video_duration = video_meta.get("duration", 0.0)

    if not audio_tracks:
        shutil.copy(video_path, final_out)
        return final_out

    lib_index    = {e["id"]: e for e in load_json(LIBRARY_FILE)}
    cmd          = ["ffmpeg", "-y", "-i", video_path]
    filter_segs  = []
    valid_tracks = []

    for track in audio_tracks:
        entry = lib_index.get(track["audio_library_id"])
        if not entry or not Path(entry["file_path"]).exists():
            continue
        trim_start = track.get("trim_start", 0.0)
        trim_end   = track.get("trim_end", 0.0)
        src_dur    = entry.get("duration_seconds", 0.0)
        raw_dur    = (trim_end - trim_start) if trim_end > trim_start else (src_dur - trim_start)
        # Clamp so no audio input exceeds the video length
        actual_dur = min(raw_dur, video_duration) if video_duration > 0 else raw_dur
        cmd += ["-ss", str(trim_start), "-t", str(actual_dur), "-i", entry["file_path"]]
        valid_tracks.append(track)

    if not valid_tracks:
        shutil.copy(video_path, final_out)
        return final_out

    for i, track in enumerate(valid_tracks):
        inp_idx  = i + 1
        delay_ms = int(track.get("timeline_start", 0.0) * 1000)
        vol      = track.get("volume_percent", 100) / 100.0
        fade_in  = track.get("fade_in", 0.0)
        fade_out = track.get("fade_out", 0.0)
        trim_s   = track.get("trim_start", 0.0)
        trim_e   = track.get("trim_end", 0.0)
        track_dur= max(0.1, trim_e - trim_s) if trim_e > trim_s else 60.0
        chain    = f"[{inp_idx}:a]adelay={delay_ms}|{delay_ms},volume={vol:.4f}"
        if fade_in > 0:
            chain += f",afade=t=in:st=0:d={fade_in:.3f}"
        if fade_out > 0:
            fo_st = max(0.0, track_dur - fade_out)
            chain += f",afade=t=out:st={fo_st:.3f}:d={fade_out:.3f}"
        chain += f"[at{i}]"
        filter_segs.append(chain)

    # Only include [0:a] if the video actually has an audio stream
    video_has_audio = _probe_has_audio(video_path)
    if video_has_audio:
        mix_inputs = "[0:a]" + "".join(f"[at{i}]" for i in range(len(valid_tracks)))
        n_inputs   = len(valid_tracks) + 1
    else:
        mix_inputs = "".join(f"[at{i}]" for i in range(len(valid_tracks)))
        n_inputs   = len(valid_tracks)

    filter_segs.append(
        f"{mix_inputs}amix=inputs={n_inputs}:duration=shortest:dropout_transition=0[aout]"
    )

    cmd += [
        "-filter_complex", ";".join(filter_segs),
        "-map", "0:v", "-map", "[aout]",
        "-t", str(video_duration),   # HARD CAP: output never exceeds video length
        "-c:v", "copy", "-c:a", "aac", "-b:a", "192k",
        final_out,
    ]
    subprocess.run(cmd, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    return final_out


def _cleanup_temp(job_id: str) -> None:
    for p in TEMP_DIR.glob(f"{job_id}_*"):
        try:
            p.unlink()
        except Exception:
            pass


def _burn_captions(job_id: str, video_path: str, captions_list: list, style_opts: dict, out_w: int = 1080, out_h: int = 1920) -> str:
    from features.video_editor.modules import captions
    if not captions_list:
        return video_path
    
    ass_path = str(TEMP_DIR / f"{job_id}_subs.ass")
    out_path = str(TEMP_DIR / f"{job_id}_captioned.mp4")

    try:
        FONTS_DIR = str(BASE_DIR / "resources" / "fonts")
        captions.generate_ass_subtitle_file(
            captions=captions_list,
            output_ass_path=ass_path,
            style_opts=style_opts,
            out_w=out_w,
            out_h=out_h,
        )
        
        import platform
        v_codec = ["-c:v", "h264_videotoolbox", "-b:v", "25M"] if platform.system() == "Darwin" else ["-c:v", "libx264", "-preset", "slow", "-crf", "16"]
        cmd = [
            "ffmpeg", "-y", "-threads", "2",
            "-i", video_path,
            "-vf", f"ass='{ass_path}':fontsdir='{FONTS_DIR}'",
            *v_codec,
            "-c:a", "copy",
            out_path
        ]
        res = subprocess.run(cmd, capture_output=True, text=True, check=False)
        if res.returncode == 0 and os.path.exists(out_path):
            return out_path
    except Exception as e:
        logger.error("Failed to burn captions: %s", e)
    return video_path


# ---------------------------------------------------------------------------
# Main export worker — called by FastAPI BackgroundTasks
# ---------------------------------------------------------------------------
def run_export_job(project: dict, job: dict) -> None:
    """
    Full FFmpeg export pipeline:
    split → trim → zoom → filters → scale → encode/copy → concat → audio mix → final MP4
    """
    job_id = job["id"]

    try:
        out_w, out_h = map(int, job["resolution"].split("x"))
        crf          = CRF_MAP.get(job.get("quality_tier", "balanced"), "23")
        target_fps   = float(job.get("fps") or 0)

        clips = sorted(project.get("clips", []), key=lambda c: c["order"])
        if not clips:
            raise ValueError("Project has no clips.")

        # Use first clip's FPS when caller doesn't specify
        if not target_fps:
            target_fps = clips[0].get("fps") or 30.0

        _update_job(job_id, status="processing", progress_pct=5)

        # Propagate watermark regions across ALL clips so watermark removal applies to full timeline
        all_regions = []
        for c in clips:
            for r in (c.get("watermark_regions") or []):
                if r not in all_regions:
                    all_regions.append(r)

        if all_regions:
            for c in clips:
                c["watermark_regions"] = list(all_regions)

        # ── 1. Encode / copy each segment ──────────────────────────────
        segments = []
        n_clips = len(clips)
        span_per_clip = max(1, int(70 / n_clips))
        for idx, clip in enumerate(clips):
            start_p = 10 + (idx * span_per_clip)
            seg = _encode_segment(clip, idx, job_id, out_w, out_h, target_fps, crf, start_pct=start_p, pct_span=span_per_clip)
            segments.append(seg)
            _update_job(job_id, progress_pct=min(80, start_p + span_per_clip))

        # ── 2. Concatenate ─────────────────────────────────────────────
        _update_job(job_id, progress_pct=82)
        concat_path = _concat_segments(job_id, segments)

        # ── 3. Overlay audio tracks ────────────────────────────────────
        _update_job(job_id, progress_pct=90)
        final_path = _overlay_audio(
            job_id, concat_path, project.get("audio_tracks_on_timeline", [])
        )

        # ── 3.5 Burn Captions if present ──────────────────────────────
        proj_captions = project.get("captions", [])
        if proj_captions:
            _update_job(job_id, progress_pct=95)
            final_path = _burn_captions(
                job_id, final_path, proj_captions, project.get("caption_style", {}), out_w, out_h
            )

        # ── 4. Finalise & move output file to OUTPUTS_DIR / dd_mm_yy[n].mp4 ──────
        date_filename = generate_export_filename_for_today()
        dated_path = OUTPUTS_DIR / date_filename
        OUTPUTS_DIR.mkdir(parents=True, exist_ok=True)

        if not os.path.exists(final_path):
            raise FileNotFoundError(f"Export processing failed: missing file {final_path}")

        shutil.move(final_path, dated_path)
        final_path = str(dated_path)

        final_meta  = probe_media(final_path)
        file_size   = os.path.getsize(final_path)

        _update_job(
            job_id,
            status            = "done",
            output_filename   = date_filename,
            file_size_bytes   = file_size,
            duration_seconds  = final_meta.get("duration", 0.0),
            progress_pct      = 100,
            finished_at       = datetime.now(timezone.utc).isoformat(),
        )
        logger.info("Export %s done → %s (%d bytes)", job_id, date_filename, file_size)

    except Exception as exc:
        logger.exception("Export %s failed", job_id)
        _update_job(
            job_id,
            status      = "failed",
            error       = str(exc),
            progress_pct= 0,
            finished_at = datetime.now(timezone.utc).isoformat(),
        )
    finally:
        _cleanup_temp(job_id)



def split_timeline_audio(project_id: str, track_id: str, split_time: float) -> Optional[dict]:
    projects = load_json(PROJECTS_FILE)
    proj = None
    for p in projects:
        if p["id"] == project_id:
            proj = p
            break
    if not proj: return None
    
    tracks = proj.get("audio_tracks_on_timeline", [])
    idx = next((i for i, t in enumerate(tracks) if t["id"] == track_id), -1)
    if idx == -1: return None
    
    orig_track = tracks[idx]
    orig_end = orig_track.get("trim_end") or load_json(LIBRARY_FILE)[0].get("duration_seconds", 60.0) # approx
    orig_start = orig_track.get("trim_start", 0.0)
    
    if split_time <= orig_start or split_time >= orig_end:
        return orig_track # Invalid split
        
    orig_track["trim_end"] = split_time
    
    import uuid
    new_track = orig_track.copy()
    new_track["id"] = uuid.uuid4().hex
    new_track["trim_start"] = split_time
    new_track["trim_end"] = orig_end
    
    # Calculate the new track's timeline start based on the original's
    dur1 = split_time - orig_start
    new_track["timeline_start"] = orig_track.get("timeline_start", 0.0) + dur1
    
    tracks.insert(idx + 1, new_track)
    
    proj["updated_at"] = datetime.now(timezone.utc).isoformat()
    _atomic_write(PROJECTS_FILE, projects)
    return new_track

# ---------------------------------------------------------------------------
# Export job CRUD
# ---------------------------------------------------------------------------
def create_export_job(project_id: str, project_title: str,
                      resolution: str, fps, quality_tier: str) -> dict:
    job = {
        "id":               uuid.uuid4().hex,
        "project_id":       project_id,
        "project_title":    project_title,
        "status":           "processing",
        "output_filename":  "",
        "resolution":       resolution,
        "fps":              fps,
        "quality_tier":     quality_tier,
        "duration_seconds": 0.0,
        "file_size_bytes":  0,
        "created_at":       datetime.now(timezone.utc).isoformat(),
        "finished_at":      "",
        "error":            None,
        "progress_pct":     0,
    }
    jobs = load_json(JOBS_FILE)
    jobs.append(job)
    save_json(JOBS_FILE, jobs)
    return job


def get_all_jobs() -> list:
    return load_json(JOBS_FILE)


def get_job(job_id: str) -> Optional[dict]:
    return next((j for j in load_json(JOBS_FILE) if j["id"] == job_id), None)


def get_output_path(job_id: str) -> Optional[str]:
    job = get_job(job_id)
    if not job or not job.get("output_filename"):
        return None
    p = OUTPUTS_DIR / job["output_filename"]
    return str(p) if p.exists() else None


def cancel_export_job(job_id: str) -> bool:
    job = get_job(job_id)
    if not job:
        return False
    CANCELLED_JOB_IDS.add(job_id)
    proc = ACTIVE_EXPORT_PROCS.pop(job_id, None)
    if proc:
        try:
            proc.kill()
        except Exception:
            pass
    _update_job(job_id, status="cancelled", error="Export stopped by user", progress_pct=0)
    _cleanup_temp(job_id)
    return True


def delete_export_job(job_id: str) -> bool:
    cancel_export_job(job_id)
    jobs = load_json(JOBS_FILE)
    before = len(jobs)
    job = next((j for j in jobs if j["id"] == job_id), None)
    if job and job.get("output_filename"):
        out_file = OUTPUTS_DIR / job["output_filename"]
        if out_file.exists():
            try:
                out_file.unlink()
            except Exception:
                pass
    jobs = [j for j in jobs if j["id"] != job_id]
    if len(jobs) < before:
        _atomic_write(JOBS_FILE, jobs)
        return True
    return False