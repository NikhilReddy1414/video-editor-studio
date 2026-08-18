"""
Video Editor — FastAPI Routes
Zero business logic. All logic delegated to service.py.
"""
import os
import logging
from fastapi import (
    APIRouter, HTTPException, Request, UploadFile,
    File, BackgroundTasks, Body,
)
from fastapi.responses import HTMLResponse, FileResponse
from templates_config import templates
from features.video_editor import service
from features.video_editor.schema import (
    CreateProjectRequest,
    UpdateProjectRequest,
    UpdateClipRequest,
    AddTimelineAudioRequest,
    UpdateTimelineAudioRequest,
    ExportRequest,
)

logger = logging.getLogger(__name__)
router = APIRouter(tags=["Video Editor"])


# ---------------------------------------------------------------------------
# HTML page
# ---------------------------------------------------------------------------
@router.get("/video-editor", response_class=HTMLResponse)
def serve_page(request: Request):
    return templates.TemplateResponse(
        request=request, name="video_editor/index.html", context={}
    )


# ---------------------------------------------------------------------------
# Projects
# ---------------------------------------------------------------------------
@router.get("/api/video-editor/fonts")
def list_video_editor_fonts():
    fonts = [
        {"name": "Playfair Display", "filename": "PlayfairDisplay-Bold.ttf"},
        {"name": "Poppins", "filename": "Poppins-Bold.ttf"},
        {"name": "Inter", "filename": "Inter-Bold.ttf"},
        {"name": "Montserrat", "filename": "Montserrat-Bold.ttf"},
        {"name": "Bebas Neue", "filename": "BebasNeue-Regular.ttf"},
        {"name": "Outfit", "filename": "Outfit-Bold.ttf"},
        {"name": "Impact", "filename": "Impact.ttf"},
        {"name": "Arial", "filename": "Arial.ttf"},
        {"name": "Roboto", "filename": "Roboto-Bold.ttf"},
    ]
    return {"fonts": fonts}


@router.get("/api/video-editor/projects")
def list_projects():
    return service.get_all_projects()


@router.post("/api/video-editor/projects", status_code=201)
def create_project(body: CreateProjectRequest):
    return service.create_project(body.title, body.canvas_width, body.canvas_height)


@router.get("/api/video-editor/projects/{project_id}")
def get_project(project_id: str):
    p = service.get_project(project_id)
    if not p:
        raise HTTPException(404, "Project not found")
    return p


@router.patch("/api/video-editor/projects/{project_id}")
def patch_project(project_id: str, body: UpdateProjectRequest):
    p = service.update_project(project_id, **body.dict(exclude_none=True))
    if not p:
        raise HTTPException(404, "Project not found")
    return p


@router.delete("/api/video-editor/projects/{project_id}", status_code=204)
def delete_project(project_id: str):
    if not service.delete_project(project_id):
        raise HTTPException(404, "Project not found")


@router.post("/api/video-editor/projects/{project_id}/duplicate", status_code=201)
def duplicate_project(project_id: str):
    p = service.duplicate_project(project_id)
    if not p:
        raise HTTPException(404, "Project not found")
    return p


@router.post("/api/video-editor/projects/{project_id}/transcribe")
def transcribe_project_audio(project_id: str):
    from features.video_editor.modules import captions
    p = service.get_project(project_id)
    if not p:
        raise HTTPException(404, "Project not found")
    
    clips = p.get("clips", [])
    if not clips:
        raise HTTPException(400, "Project has no video clips to transcribe")
    
    try:
        all_captions = []
        curr_offset = 0.0
        global_idx = 0
        for clip in clips:
            vid_path = clip.get("source_video_path")
            trim_start = float(clip.get("trim_start") or 0.0)
            trim_end = float(clip.get("trim_end") or clip.get("duration_seconds") or 9999.0)
            if trim_end <= trim_start:
                trim_end = 9999.0

            if vid_path and os.path.exists(vid_path):
                seg_captions = captions.transcribe_video_audio(vid_path, model_size="small")
                for cap in seg_captions:
                    c_start = float(cap["start_sec"])
                    c_end = float(cap["end_sec"])

                    if c_end <= trim_start or c_start >= trim_end:
                        continue

                    adj_start = max(0.0, c_start - trim_start) + curr_offset
                    adj_end = max(0.0, c_end - trim_start) + curr_offset
                    adj_end = max(adj_start + 0.1, adj_end)

                    words_list = []
                    if cap.get("words"):
                        for w in cap["words"]:
                            w_start = float(w["start"])
                            w_end = float(w["end"])
                            if w_end > trim_start and w_start < trim_end:
                                words_list.append({
                                    "word": w["word"],
                                    "start": round(max(0.0, w_start - trim_start) + curr_offset, 2),
                                    "end": round(max(0.0, w_end - trim_start) + curr_offset, 2)
                                })

                    all_captions.append({
                        "id": f"cap_{global_idx}",
                        "start_sec": round(adj_start, 2),
                        "end_sec": round(adj_end, 2),
                        "text": cap["text"],
                        "words": words_list
                    })
                    global_idx += 1

            clip_dur = (clip.get("trim_end") or clip.get("duration_seconds") or 0) - (clip.get("trim_start") or 0)
            curr_offset += max(0, clip_dur)

        service.update_project(project_id, captions=all_captions)
        return {"captions": all_captions}
    except Exception as e:
        logger.error("Transcription error: %s", e)
        fallback = captions._generate_fallback_captions(clips[0].get("source_video_path", ""))
        service.update_project(project_id, captions=fallback)
        return {"captions": fallback}


# ---------------------------------------------------------------------------
# Clips
# ---------------------------------------------------------------------------
@router.post("/api/video-editor/projects/{project_id}/clips", status_code=201)
async def add_clip(project_id: str, file: UploadFile = File(...)):
    service.ensure_dirs()

    ext = os.path.splitext(file.filename or "")[1].lower()
    if ext not in service.ALLOWED_VIDEO_EXT:
        raise HTTPException(400, f"Unsupported video format: {ext!r}")

    safe_name  = service.secure_unique_filename(file.filename, service.ALLOWED_VIDEO_EXT)
    saved_path = str(service.SOURCE_CLIPS_DIR / safe_name)

    content = await file.read()
    with open(saved_path, "wb") as f:
        f.write(content)

    clip = service.add_clip_to_project(project_id, saved_path, file.filename or safe_name)
    if clip is None:
        os.remove(saved_path)
        raise HTTPException(404, "Project not found")
    return clip


@router.patch("/api/video-editor/projects/{project_id}/clips/{clip_id}")
def update_clip(project_id: str, clip_id: str, body: UpdateClipRequest):
    clip = service.update_clip(project_id, clip_id, **body.dict(exclude_none=True))
    if clip is None:
        raise HTTPException(404, "Clip or project not found")
    return clip


@router.delete("/api/video-editor/projects/{project_id}/clips/{clip_id}", status_code=204)
def delete_clip(project_id: str, clip_id: str):
    if not service.delete_clip(project_id, clip_id):
        raise HTTPException(404, "Clip or project not found")


@router.put("/api/video-editor/projects/{project_id}/clips/reorder")
def reorder_clips(project_id: str, ordered_ids: list = Body(...)):
    p = service.reorder_clips(project_id, ordered_ids)
    if not p:
        raise HTTPException(404, "Project not found")
    return p


@router.post("/api/video-editor/projects/{project_id}/clips/{clip_id}/split")
def split_clip(project_id: str, clip_id: str, body: dict = Body(...)):
    split_time = body.get("split_time")
    new_clip = service.split_clip(project_id, clip_id, split_time)
    if not new_clip:
        raise HTTPException(404, "Clip not found or invalid split time")
    return new_clip



# ---------------------------------------------------------------------------
# Audio Library
# ---------------------------------------------------------------------------
@router.get("/api/video-editor/audio-library")
def get_audio_library():
    return service.get_audio_library()


@router.post("/api/video-editor/audio-library", status_code=201)
async def upload_audio(file: UploadFile = File(...)):
    service.ensure_dirs()

    ext = os.path.splitext(file.filename or "")[1].lower()
    if ext not in service.ALLOWED_AUDIO_EXT:
        raise HTTPException(400, f"Unsupported audio format: {ext!r}")

    safe_name    = service.secure_unique_filename(file.filename, service.ALLOWED_AUDIO_EXT)
    saved_path   = str(service.AUDIO_DIR / safe_name)
    display_name = os.path.splitext(file.filename or safe_name)[0]

    content = await file.read()
    with open(saved_path, "wb") as f:
        f.write(content)

    return service.add_audio_to_library(saved_path, file.filename or safe_name, display_name)


@router.delete("/api/video-editor/audio-library/{audio_id}", status_code=204)
def delete_audio(audio_id: str):
    if not service.delete_audio_from_library(audio_id):
        raise HTTPException(404, "Audio entry not found")


# ---------------------------------------------------------------------------
# Timeline Audio
# ---------------------------------------------------------------------------
@router.post("/api/video-editor/projects/{project_id}/timeline-audio", status_code=201)
def add_timeline_audio(project_id: str, body: AddTimelineAudioRequest):
    track = service.add_audio_to_timeline(project_id, body.dict())
    if track is None:
        raise HTTPException(404, "Project not found")
    return track


@router.patch("/api/video-editor/projects/{project_id}/timeline-audio/{track_id}")
def update_timeline_audio(project_id: str, track_id: str, body: UpdateTimelineAudioRequest):
    track = service.update_timeline_audio(project_id, track_id, **body.dict(exclude_none=True))
    if track is None:
        raise HTTPException(404, "Track or project not found")
    return track


@router.delete("/api/video-editor/projects/{project_id}/timeline-audio/{track_id}", status_code=204)
def delete_timeline_audio(project_id: str, track_id: str):
    if not service.delete_timeline_audio(project_id, track_id):
        raise HTTPException(404, "Track or project not found")


@router.post("/api/video-editor/projects/{project_id}/timeline-audio/{track_id}/split")
def split_timeline_audio(project_id: str, track_id: str, body: dict = Body(...)):
    split_time = body.get("split_time")
    new_track = service.split_timeline_audio(project_id, track_id, split_time)
    if not new_track:
        raise HTTPException(404, "Track not found or invalid split time")
    return new_track



# ---------------------------------------------------------------------------
# Presets & Batch Utilities
# ---------------------------------------------------------------------------
@router.post("/api/video-editor/projects/{project_id}/apply-preset")
def apply_preset(project_id: str, body: dict = Body(...)):
    scope = body.get("scope", "whole_project")
    clip_id = body.get("clip_id")
    p = service.apply_preset_to_project(project_id, scope=scope, clip_id=clip_id)
    if not p:
        raise HTTPException(404, "Project not found")
    return p


@router.post("/api/video-editor/rename-old-exports")
def rename_old_exports():
    renamed = service.rename_old_export_files()
    return {"renamed": renamed, "count": len(renamed)}


# ---------------------------------------------------------------------------
# Export
# ---------------------------------------------------------------------------
@router.get("/api/video-editor/projects/{project_id}/export-filename")
def get_export_filename(project_id: str):
    filename = service.generate_export_filename_for_today()
    return {"filename": filename}


@router.post("/api/video-editor/projects/{project_id}/export", status_code=202)
def trigger_export(project_id: str, body: ExportRequest, background_tasks: BackgroundTasks):
    project = service.get_project(project_id)
    if not project:
        raise HTTPException(404, "Project not found")
    if not project.get("clips"):
        raise HTTPException(400, "Project has no clips to export")

    job = service.create_export_job(
        project_id    = project_id,
        project_title = project.get("title", ""),
        resolution    = body.resolution,
        fps           = body.fps,
        quality_tier  = body.quality_tier,
    )
    # Pass fps into job dict so worker can read it
    job["fps"] = body.fps
    job["erase_first"] = body.erase_first
    background_tasks.add_task(service.run_export_job, project, job)
    return job


@router.get("/api/video-editor/jobs")
def list_jobs():
    return service.get_all_jobs()


@router.get("/api/video-editor/jobs/{job_id}")
def get_job(job_id: str):
    job = service.get_job(job_id)
    if not job:
        raise HTTPException(404, "Job not found")
    return job


@router.get("/api/video-editor/download/{job_id}")
def download_export(job_id: str):
    path = service.get_output_path(job_id)
    if not path:
        raise HTTPException(404, "Export not ready or file missing")
    job      = service.get_job(job_id)
    filename = job.get("output_filename", f"{job_id}.mp4") if job else f"{job_id}.mp4"
    return FileResponse(path, media_type="video/mp4", filename=filename)


@router.post("/api/video-editor/jobs/{job_id}/cancel")
def cancel_job(job_id: str):
    if not service.cancel_export_job(job_id):
        raise HTTPException(404, "Job not found")
    return {"status": "cancelled", "job_id": job_id}


@router.delete("/api/video-editor/jobs/{job_id}", status_code=204)
def delete_job(job_id: str):
    if not service.delete_export_job(job_id):
        raise HTTPException(404, "Job not found")