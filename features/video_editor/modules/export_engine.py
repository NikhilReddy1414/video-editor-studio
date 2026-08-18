import os
import shutil
import tempfile
import subprocess
import logging
from pathlib import Path
from datetime import datetime, timezone
from typing import Optional

logger = logging.getLogger(__name__)
BASE_DIR = Path(__file__).resolve().parents[3]
DATA_DIR = BASE_DIR / "data" / "video_editor"
JOBS_FILE = DATA_DIR / "export_jobs.json"
OUTPUTS_DIR = DATA_DIR / "outputs"
TEMP_DIR = DATA_DIR / "temp"

ACTIVE_EXPORT_PROCESSES = {}

def get_all_jobs() -> list:
    from features.video_editor.modules.project_manager import load_json
    return load_json(JOBS_FILE)

def save_jobs(data: list) -> None:
    from features.video_editor.modules.project_manager import save_json
    save_json(JOBS_FILE, data)

def get_job(job_id: str) -> Optional[dict]:
    for j in get_all_jobs():
        if j["id"] == job_id:
            return j
    return None

def get_output_path(job_id: str) -> Optional[str]:
    job = get_job(job_id)
    if not job or job.get("status") != "done":
        return None
    out_file = job.get("output_filename")
    if out_file:
        p = OUTPUTS_DIR / out_file
        if p.exists():
            return str(p)
    return None

def create_export_job(project_id: str, project_title: str, resolution: str, fps: Optional[float], quality_tier: str) -> dict:
    import uuid
    job_id = uuid.uuid4().hex
    job = {
        "id": job_id,
        "project_id": project_id,
        "project_title": project_title,
        "resolution": resolution,
        "fps": fps,
        "quality_tier": quality_tier,
        "status": "queued",
        "progress_pct": 0,
        "output_filename": None,
        "file_size_bytes": None,
        "duration_seconds": None,
        "error": None,
        "created_at": datetime.now(timezone.utc).isoformat(),
        "finished_at": None,
    }
    jobs = get_all_jobs()
    jobs.append(job)
    save_jobs(jobs)
    return job

def cancel_export_job(job_id: str) -> bool:
    proc = ACTIVE_EXPORT_PROCESSES.get(job_id)
    if proc:
        try:
            proc.kill()
            logger.info("Killed active FFmpeg process for job %s", job_id)
        except Exception as e:
            logger.warning("Failed to kill process for job %s: %s", job_id, e)
        ACTIVE_EXPORT_PROCESSES.pop(job_id, None)

    jobs = get_all_jobs()
    for j in jobs:
        if j["id"] == job_id:
            j["status"] = "cancelled"
            j["error"] = "Cancelled by user"
            save_jobs(jobs)
            return True
    return False

def delete_export_job(job_id: str) -> bool:
    cancel_export_job(job_id)
    out_path = get_output_path(job_id)
    if out_path and os.path.exists(out_path):
        try:
            os.remove(out_path)
        except Exception as e:
            logger.warning("Failed to delete output file %s: %s", out_path, e)
    jobs = get_all_jobs()
    orig = len(jobs)
    jobs = [j for j in jobs if j["id"] != job_id]
    if len(jobs) < orig:
        save_jobs(jobs)
        return True
    return False

def _update_job(job_id: str, **kwargs) -> None:
    jobs = get_all_jobs()
    for j in jobs:
        if j["id"] == job_id:
            for k, v in kwargs.items():
                j[k] = v
            save_jobs(jobs)
            break

def _run_ffmpeg_with_progress(cmd: list, seg_duration: float, job_id: str, start_pct: float, pct_span: float):
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, bufsize=1)
    ACTIVE_EXPORT_PROCESSES[job_id] = proc
    try:
        import re
        time_re = re.compile(r"time=(\d+):(\d+):(\d+\.\d+)")
        for line in proc.stdout:
            match = time_re.search(line)
            if match and seg_duration > 0:
                h, m, s = float(match.group(1)), float(match.group(2)), float(match.group(3))
                elapsed = h * 3600 + m * 60 + s
                ratio = min(1.0, elapsed / seg_duration)
                job_pct = int(start_pct + ratio * pct_span)
                _update_job(job_id, progress_pct=min(99, job_pct))

        proc.wait()
        if proc.returncode != 0 and proc.returncode != -9:
            raise RuntimeError(f"FFmpeg encoding error (code {proc.returncode})")
    finally:
        ACTIVE_EXPORT_PROCESSES.pop(job_id, None)

def _encode_segment(clip: dict, idx: int, job_id: str, out_w: int, out_h: int, target_fps: float, crf: str, start_pct: float, pct_span: float) -> str:
    from features.video_editor.modules.ffmpeg_builder import _needs_reencode, _build_vf, _build_af, probe_media
    from features.video_editor.modules.project_manager import SOURCE_CLIPS_DIR
    src = clip["source_video_path"]
    if not os.path.exists(src):
        fname = os.path.basename(src)
        fallback = SOURCE_CLIPS_DIR / fname
        if fallback.exists():
            src = str(fallback)

    out_path = str(TEMP_DIR / f"{job_id}_seg_{idx:04d}.mp4")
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
                job_pct = int(start_pct + ratio * (pct_span * 0.4))
                _update_job(job_id, progress_pct=min(99, job_pct))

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
        except Exception as e:
            logger.error("Inpainting failed for segment %d: %s", idx, e)

    import platform
    v_codec = ["-c:v", "h264_videotoolbox", "-b:v", "6M", "-pix_fmt", "yuv420p"] if platform.system() == "Darwin" else ["-c:v", "libx264", "-preset", "veryfast", "-crf", crf, "-pix_fmt", "yuv420p"]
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
        logger.warning("Hardware VideoToolbox encoding failed (%s). Retrying with libx264 software encoder...", err)
        fallback_cmd = [
            "ffmpeg", "-y", "-threads", "2",
            "-ss", str(trim_start), "-t", str(duration),
            "-i", src,
            "-vf", vf,
            "-af", af,
            "-r", str(target_fps),
            "-c:v", "libx264", "-preset", "veryfast", "-crf", crf, "-pix_fmt", "yuv420p",
            "-c:a", "aac", "-b:a", "192k",
            out_path,
        ]
        _run_ffmpeg_with_progress(fallback_cmd, duration, job_id, start_pct, pct_span)

    return out_path

def _concat_segments(job_id: str, segment_paths: list) -> str:
    concat_txt = str(TEMP_DIR / f"{job_id}_concat.txt")
    out_path   = str(TEMP_DIR / f"{job_id}_video_only.mp4")
    with open(concat_txt, "w", encoding="utf-8") as f:
        for p in segment_paths:
            escaped = p.replace("'", "'\''")
            f.write(f"file '{escaped}'
")

    cmd = [
        "ffmpeg", "-y", "-threads", "2",
        "-f", "concat", "-safe", "0",
        "-i", concat_txt,
        "-c", "copy",
        out_path,
    ]
    subprocess.run(cmd, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    return out_path

def _overlay_audio(job_id: str, video_path: str, audio_tracks: list) -> str:
    from features.video_editor.modules.ffmpeg_builder import _probe_has_audio
    from features.video_editor.modules.project_manager import AUDIO_LIB_FILE, load_json
    if not audio_tracks:
        return video_path

    audio_lib = load_json(AUDIO_LIB_FILE)
    audio_map = {a["id"]: a["file_path"] for a in audio_lib}

    cmd = ["ffmpeg", "-y", "-threads", "2", "-i", video_path]
    valid_tracks = []
    for tr in audio_tracks:
        lib_id = tr.get("audio_library_id")
        path = audio_map.get(lib_id)
        if path and os.path.exists(path):
            cmd.extend(["-i", path])
            valid_tracks.append((tr, path))

    if not valid_tracks:
        return video_path

    out_path = str(OUTPUTS_DIR / f"{job_id}.mp4")
    has_orig_audio = _probe_has_audio(video_path)

    filter_inputs = []
    if has_orig_audio:
        filter_inputs.append("[0:a]")

    for i, (tr, path) in enumerate(valid_tracks, start=1):
        tl_start = float(tr.get("timeline_start", 0.0))
        t_start  = float(tr.get("trim_start", 0.0))
        t_end    = float(tr.get("trim_end", 0.0))
        vol      = float(tr.get("volume_percent", 100)) / 100.0
        fi       = float(tr.get("fade_in", 0.0))
        fo       = float(tr.get("fade_out", 0.0))

        dur = max(0.1, t_end - t_start)
        delay_ms = int(tl_start * 1000)

        af_parts = [f"atrim={t_start:.3f}:{t_end:.3f}", "asetpts=PTS-STARTPTS"]
        if vol != 1.0:
            af_parts.append(f"volume={vol:.2f}")
        if fi > 0:
            af_parts.append(f"afade=t=in:st=0:d={fi:.2f}")
        if fo > 0:
            st = max(0.0, dur - fo)
            af_parts.append(f"afade=t=out:st={st:.2f}:d={fo:.2f}")
        if delay_ms > 0:
            af_parts.append(f"adelay={delay_ms}|{delay_ms}")

        cmd.extend(["-filter_complex", f"[{i}:a]{",".join(af_parts)}[a{i}]", "-map", f"[a{i}]", out_path])
        filter_inputs.append(f"[a{i}]")

    if len(filter_inputs) == 1:
        cmd = [
            "ffmpeg", "-y", "-threads", "2",
            "-i", video_path, "-i", valid_tracks[0][1],
            "-c:v", "copy", "-c:a", "aac", "-b:a", "192k",
            "-map", "0:v", "-map", "1:a",
            "-shortest", out_path
        ]
    else:
        filter_str = "".join(filter_inputs) + f"amix=inputs={len(filter_inputs)}:duration=first[aout]"
        cmd = ["ffmpeg", "-y", "-threads", "2", "-i", video_path]
        for tr, path in valid_tracks:
            cmd.extend(["-i", path])
        cmd.extend([
            "-filter_complex", filter_str,
            "-map", "0:v", "-map", "[aout]",
            "-c:v", "copy", "-c:a", "aac", "-b:a", "192k",
            out_path
        ])

    subprocess.run(cmd, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    return out_path

def _burn_captions(job_id: str, video_path: str, captions_list: list, style_opts: dict, out_w: int = 1080, out_h: int = 1920) -> str:
    from features.video_editor.modules import captions
    if not captions_list:
        return video_path
    
    ass_path = str(TEMP_DIR / f"{job_id}_subs.ass")
    out_path = str(OUTPUTS_DIR / f"{job_id}_captioned.mp4")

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
        v_codec = ["-c:v", "h264_videotoolbox", "-b:v", "6M"] if platform.system() == "Darwin" else ["-c:v", "libx264", "-preset", "fast", "-crf", "20"]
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

def run_export_job(project: dict, job: dict) -> None:
    job_id = job["id"]
    _update_job(job_id, status="processing", progress_pct=2)
    OUTPUTS_DIR.mkdir(parents=True, exist_ok=True)
    TEMP_DIR.mkdir(parents=True, exist_ok=True)

    try:
        res_str = job.get("resolution", "1080x1920")
        parts = res_str.split("x")
        out_w, out_h = int(parts[0]), int(parts[1])
        target_fps  = float(job.get("fps") or 30.0)
        tier        = job.get("quality_tier", "balanced")
        crf_map     = {"high": "18", "balanced": "23", "small_file": "28"}
        crf         = crf_map.get(tier, "23")

        clips = sorted(project.get("clips", []), key=lambda x: x.get("order", 0))
        if not clips:
            raise ValueError("Project has no clips to export.")

        all_watermark_regs = []
        for c in clips:
            if c.get("watermark_regions"):
                all_watermark_regs.extend(c["watermark_regions"])
        if all_watermark_regs:
            for c in clips:
                if not c.get("watermark_regions"):
                    c["watermark_regions"] = all_watermark_regs

        N = len(clips)
        span_per_clip = 85.0 / N
        segment_paths = []

        for idx, clip in enumerate(clips):
            start_p = 2.0 + idx * span_per_clip
            seg = _encode_segment(clip, idx, job_id, out_w, out_h, target_fps, crf, start_pct=start_p, pct_span=span_per_clip)
            segment_paths.append(seg)

        _update_job(job_id, progress_pct=88)
        if len(segment_paths) == 1:
            concat_path = segment_paths[0]
        else:
            concat_path = _concat_segments(job_id, segment_paths)

        _update_job(job_id, progress_pct=90)
        final_path = _overlay_audio(
            job_id, concat_path, project.get("audio_tracks_on_timeline", [])
        )

        proj_captions = project.get("captions", [])
        if proj_captions:
            _update_job(job_id, progress_pct=95)
            final_path = _burn_captions(
                job_id, final_path, proj_captions, project.get("caption_style", {}), out_w, out_h
            )

        from features.video_editor.modules.ffmpeg_builder import probe_media
        final_meta  = probe_media(final_path)
        file_size   = os.path.getsize(final_path)

        _update_job(
            job_id,
            status            = "done",
            output_filename   = Path(final_path).name,
            file_size_bytes   = file_size,
            duration_seconds  = final_meta.get("duration", 0.0),
            progress_pct      = 100,
            finished_at       = datetime.now(timezone.utc).isoformat(),
        )

    except Exception as e:
        logger.error("Export job %s failed: %s", job_id, e, exc_info=True)
        _update_job(job_id, status="failed", error=str(e), finished_at=datetime.now(timezone.utc).isoformat())
