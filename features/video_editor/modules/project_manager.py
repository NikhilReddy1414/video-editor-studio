import os
import uuid
from pathlib import Path
from datetime import datetime, timezone
from typing import Optional
import logging

logger = logging.getLogger(__name__)

BASE_DIR = Path(__file__).resolve().parents[3]
DATA_DIR = BASE_DIR / "data" / "video_editor"
PROJECTS_FILE = DATA_DIR / "projects.json"
AUDIO_LIB_FILE = DATA_DIR / "audio_library.json"
SOURCE_CLIPS_DIR = DATA_DIR / "source_clips"
AUDIO_LIB_DIR = DATA_DIR / "audio_library"
PREVIEWS_DIR = DATA_DIR / "previews"

def _atomic_write(path: Path, data) -> None:
    import json
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2, default=str)
    os.replace(tmp, path)

def load_json(path: Path) -> list:
    import json
    if not path.exists():
        return []
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception as e:
        logger.error("Error reading %s: %s", path, e)
        return []

def save_json(path: Path, data: list) -> None:
    _atomic_write(path, data)

def get_all_projects() -> list:
    return load_json(PROJECTS_FILE)

def create_project(title: str, canvas_width: int, canvas_height: int) -> dict:
    now = datetime.now(timezone.utc).isoformat()
    project = {
        "id": uuid.uuid4().hex,
        "title": title or "Untitled Project",
        "canvas_width": canvas_width,
        "canvas_height": canvas_height,
        "clips": [],
        "audio_tracks_on_timeline": [],
        "captions": [],
        "created_at": now,
        "updated_at": now,
    }
    projects = get_all_projects()
    projects.append(project)
    save_json(PROJECTS_FILE, projects)
    return project

def get_project(project_id: str) -> Optional[dict]:
    for p in get_all_projects():
        if p["id"] == project_id:
            return p
    return None

def update_project(project_id: str, **kwargs) -> Optional[dict]:
    projects = get_all_projects()
    for p in projects:
        if p["id"] == project_id:
            for k, v in kwargs.items():
                if v is not None:
                    p[k] = v
            p["updated_at"] = datetime.now(timezone.utc).isoformat()
            save_json(PROJECTS_FILE, projects)
            return p
    return None

def _touch_project(projects: list, project: dict) -> None:
    project["updated_at"] = datetime.now(timezone.utc).isoformat()
    save_json(PROJECTS_FILE, projects)

def add_clip_to_project(project_id: str, saved_path: str, filename: str) -> Optional[dict]:
    from features.video_editor.modules.ffmpeg_builder import probe_media
    projects = get_all_projects()
    p = next((x for x in projects if x["id"] == project_id), None)
    if not p:
        return None

    clip_id = uuid.uuid4().hex
    meta = probe_media(saved_path)

    clip = {
        "id": clip_id,
        "source_video_path": saved_path,
        "filename": filename,
        "order": len(p["clips"]),
        "trim_start": 0.0,
        "trim_end": meta["duration"],
        "zoom_effect": "none",
        "style_preset": "none",
        "rotation": 0,
        "opacity": 1.0,
        "speed": 1.0,
        "volume": 100,
        "fade_in": 0.0,
        "fade_out": 0.0,
        "duration_seconds": meta["duration"],
        "width": meta["width"],
        "height": meta["height"],
        "fps": meta["fps"],
        "codec": meta["codec"],
        "thumbnail_url": None,
        "watermark_regions": [],
        "crop_x": 0,
        "crop_y": 0,
        "crop_w": 0,
        "crop_h": 0,
    }

    p["clips"].append(clip)
    _touch_project(projects, p)
    return clip

def update_clip(project_id: str, clip_id: str, **kwargs) -> Optional[dict]:
    projects = get_all_projects()
    p = next((x for x in projects if x["id"] == project_id), None)
    if not p:
        return None
    for c in p["clips"]:
        if c["id"] == clip_id:
            for k, v in kwargs.items():
                if v is not None:
                    c[k] = v
            _touch_project(projects, p)
            return c
    return None

def delete_clip(project_id: str, clip_id: str) -> bool:
    projects = get_all_projects()
    p = next((x for x in projects if x["id"] == project_id), None)
    if not p:
        return False
    orig_len = len(p["clips"])
    p["clips"] = [c for c in p["clips"] if c["id"] != clip_id]
    if len(p["clips"]) < orig_len:
        for idx, c in enumerate(p["clips"]):
            c["order"] = idx
        _touch_project(projects, p)
        return True
    return False

def reorder_clips(project_id: str, ordered_ids: list) -> Optional[dict]:
    projects = get_all_projects()
    p = next((x for x in projects if x["id"] == project_id), None)
    if not p:
        return None
    clip_map = {c["id"]: c for c in p["clips"]}
    new_clips = []
    for idx, cid in enumerate(ordered_ids):
        if cid in clip_map:
            c = clip_map[cid]
            c["order"] = idx
            new_clips.append(c)
    p["clips"] = new_clips
    _touch_project(projects, p)
    return p

def split_clip(project_id: str, clip_id: str, split_time: float) -> Optional[dict]:
    projects = get_all_projects()
    p = next((x for x in projects if x["id"] == project_id), None)
    if not p:
        return None
    idx = next((i for i, c in enumerate(p["clips"]) if c["id"] == clip_id), None)
    if idx is None:
        return None

    c = p["clips"][idx]
    orig_start = c.get("trim_start", 0.0)
    orig_end = c.get("trim_end", c.get("duration_seconds", 0.0))

    if split_time <= orig_start or split_time >= orig_end:
        return None

    c["trim_end"] = split_time
    new_clip = dict(c)
    new_clip["id"] = uuid.uuid4().hex
    new_clip["trim_start"] = split_time
    new_clip["trim_end"] = orig_end
    new_clip["order"] = c["order"] + 1

    p["clips"].insert(idx + 1, new_clip)
    for i, clip_obj in enumerate(p["clips"]):
        clip_obj["order"] = i

    _touch_project(projects, p)
    return p

def get_audio_library() -> list:
    return load_json(AUDIO_LIB_FILE)

def add_audio_to_library(saved_path: str, filename: str, display_name: str) -> dict:
    from features.video_editor.modules.ffmpeg_builder import probe_audio_duration
    lib = get_audio_library()
    entry = {
        "id": uuid.uuid4().hex,
        "filename": filename,
        "display_name": display_name or filename,
        "file_path": saved_path,
        "duration_seconds": probe_audio_duration(saved_path),
        "created_at": datetime.now(timezone.utc).isoformat(),
    }
    lib.append(entry)
    save_json(AUDIO_LIB_FILE, lib)
    return entry

def delete_audio_from_library(audio_id: str) -> bool:
    lib = get_audio_library()
    orig = len(lib)
    lib = [a for a in lib if a["id"] != audio_id]
    if len(lib) < orig:
        save_json(AUDIO_LIB_FILE, lib)
        return True
    return False

def add_audio_to_timeline(project_id: str, payload: dict) -> Optional[dict]:
    projects = get_all_projects()
    p = next((x for x in projects if x["id"] == project_id), None)
    if not p:
        return None
    track = {
        "id": uuid.uuid4().hex,
        "audio_library_id": payload.get("audio_library_id"),
        "display_name": payload.get("display_name", "Audio Track"),
        "timeline_start": float(payload.get("timeline_start", 0.0)),
        "trim_start": float(payload.get("trim_start", 0.0)),
        "trim_end": float(payload.get("trim_end", 0.0)),
        "volume_percent": int(payload.get("volume_percent", 100)),
        "fade_in": float(payload.get("fade_in", 0.0)),
        "fade_out": float(payload.get("fade_out", 0.0)),
    }
    p["audio_tracks_on_timeline"].append(track)
    _touch_project(projects, p)
    return track

def update_timeline_audio(project_id: str, track_id: str, **kwargs) -> Optional[dict]:
    projects = get_all_projects()
    p = next((x for x in projects if x["id"] == project_id), None)
    if not p:
        return None
    for t in p["audio_tracks_on_timeline"]:
        if t["id"] == track_id:
            for k, v in kwargs.items():
                if v is not None:
                    t[k] = v
            _touch_project(projects, p)
            return t
    return None

def delete_timeline_audio(project_id: str, track_id: str) -> bool:
    projects = get_all_projects()
    p = next((x for x in projects if x["id"] == project_id), None)
    if not p:
        return False
    orig = len(p["audio_tracks_on_timeline"])
    p["audio_tracks_on_timeline"] = [t for t in p["audio_tracks_on_timeline"] if t["id"] != track_id]
    if len(p["audio_tracks_on_timeline"]) < orig:
        _touch_project(projects, p)
        return True
    return False

def split_timeline_audio(project_id: str, track_id: str, split_time: float) -> Optional[dict]:
    projects = get_all_projects()
    p = next((x for x in projects if x["id"] == project_id), None)
    if not p:
        return None
    tracks = p.get("audio_tracks_on_timeline", [])
    idx = next((i for i, t in enumerate(tracks) if t["id"] == track_id), None)
    if idx is None:
        return None

    t = tracks[idx]
    tl_start = float(t.get("timeline_start", 0.0))
    t_start = float(t.get("trim_start", 0.0))
    t_end = float(t.get("trim_end", 0.0))
    played_dur = t_end - t_start
    tl_end = tl_start + played_dur

    if split_time <= tl_start or split_time >= tl_end:
        return None

    offset = split_time - tl_start
    first_trim_end = t_start + offset
    second_trim_start = first_trim_end
    second_timeline_start = split_time

    t["trim_end"] = first_trim_end

    new_t = dict(t)
    new_t["id"] = uuid.uuid4().hex
    new_t["timeline_start"] = second_timeline_start
    new_t["trim_start"] = second_trim_start
    new_t["trim_end"] = t_end

    tracks.insert(idx + 1, new_t)
    p["audio_tracks_on_timeline"] = tracks
    _touch_project(projects, p)
    return p
