import os
import subprocess
import logging
from typing import Optional

logger = logging.getLogger(__name__)

def probe_media(file_path: str) -> dict:
    cmd = [
        "ffprobe", "-v", "quiet",
        "-print_format", "json",
        "-show_format", "-show_streams",
        file_path
    ]
    try:
        import json
        res = subprocess.run(cmd, capture_output=True, text=True, check=True)
        data = json.loads(res.stdout)
        dur = float(data.get("format", {}).get("duration", 0))
        video_stream = next((s for s in data.get("streams", []) if s.get("codec_type") == "video"), {})
        w = int(video_stream.get("width", 1920))
        h = int(video_stream.get("height", 1080))
        fps_str = video_stream.get("r_frame_rate", "30/1")
        if "/" in fps_str:
            num, den = fps_str.split("/")
            fps = float(num) / float(den) if float(den) > 0 else 30.0
        else:
            fps = float(fps_str) or 30.0
        codec = video_stream.get("codec_name", "h264")
        return {"duration": dur, "width": w, "height": h, "fps": fps, "codec": codec}
    except Exception as e:
        logger.warning("ffprobe failed for %s: %s", file_path, e)
        return {"duration": 0.0, "width": 1920, "height": 1080, "fps": 30.0, "codec": "h264"}

def probe_audio_duration(file_path: str) -> float:
    cmd = [
        "ffprobe", "-v", "quiet",
        "-print_format", "json",
        "-show_entries", "format=duration",
        file_path
    ]
    try:
        import json
        res = subprocess.run(cmd, capture_output=True, text=True, check=True)
        data = json.loads(res.stdout)
        return float(data.get("format", {}).get("duration", 0.0))
    except Exception as e:
        logger.warning("ffprobe audio failed for %s: %s", file_path, e)
        return 0.0

def _probe_has_audio(file_path: str) -> bool:
    cmd = [
        "ffprobe", "-v", "quiet",
        "-print_format", "json",
        "-show_streams",
        file_path
    ]
    try:
        import json
        res = subprocess.run(cmd, capture_output=True, text=True, check=True)
        data = json.loads(res.stdout)
        return any(s.get("codec_type") == "audio" for s in data.get("streams", []))
    except Exception:
        return False

def _needs_reencode(clip: dict, out_w: int, out_h: int, target_fps: float) -> bool:
    crop_w, crop_h = clip.get("crop_w", 0), clip.get("crop_h", 0)
    if crop_w > 0 and crop_h > 0:
        return True
    if (clip.get("watermark_regions") or []) and len(clip.get("watermark_regions")) > 0:
        return True
    if clip.get("width") != out_w or clip.get("height") != out_h:
        return True
    if abs((clip.get("fps") or 30.0) - target_fps) > 0.5:
        return True
    if clip.get("zoom_effect") and clip.get("zoom_effect") != "none":
        return True
    if clip.get("style_preset") and clip.get("style_preset") != "none":
        return True
    if clip.get("speed", 1.0) != 1.0 or clip.get("rotation", 0) != 0 or clip.get("opacity", 1.0) != 1.0:
        return True
    return False

def _build_vf(clip: dict, out_w: int, out_h: int, target_fps: float) -> str:
    filters = []
    crop_x, crop_y = clip.get("crop_x", 0), clip.get("crop_y", 0)
    crop_w, crop_h = clip.get("crop_w", 0), clip.get("crop_h", 0)
    if crop_w > 0 and crop_h > 0:
        filters.append(f"crop={crop_w}:{crop_h}:{crop_x}:{crop_y}")
    
    rot = clip.get("rotation", 0) % 360
    if rot == 90:
        filters.append("transpose=1")
    elif rot == 180:
        filters.append("transpose=1,transpose=1")
    elif rot == 270:
        filters.append("transpose=2")

    zoom = clip.get("zoom_effect", "none")
    trim_start = clip.get("trim_start", 0.0)
    trim_end = clip.get("trim_end", 0.0)
    duration = trim_end - trim_start if trim_end > trim_start else clip.get("duration_seconds", 5.0)
    n_frames = max(1, int(duration * target_fps))

    if zoom == "zoom_in":
        filters.append(f"scale=w='iw*(1+0.25*n/{n_frames})':h='ih*(1+0.25*n/{n_frames})':eval=frame,crop={out_w}:{out_h}")
    elif zoom == "zoom_out":
        filters.append(f"scale=w='iw*(1.25-0.25*n/{n_frames})':h='ih*(1.25-0.25*n/{n_frames})':eval=frame,crop={out_w}:{out_h}")
    elif zoom == "pan_left":
        filters.append(f"scale=w='iw*1.2':h='ih*1.2',crop={out_w}:{out_h}:x='(in_w-{out_w})*(1-n/{n_frames})':y='(in_h-{out_h})/2'")
    elif zoom == "pan_right":
        filters.append(f"scale=w='iw*1.2':h='ih*1.2',crop={out_w}:{out_h}:x='(in_w-{out_w})*(n/{n_frames})':y='(in_h-{out_h})/2'")
    else:
        filters.append(f"scale={out_w}:{out_h}:force_original_aspect_ratio=decrease,pad={out_w}:{out_h}:(ow-iw)/2:(oh-ih)/2:black")

    preset = clip.get("style_preset", "none")
    if preset == "black_and_white":
        filters.append("hue=s=0")
    elif preset == "sepia":
        filters.append("colorchannelmixer=.393:.769:.189:0:.349:.686:.168:0:.272:.534:.131")
    elif preset == "vibrant":
        filters.append("eq=saturation=1.5:contrast=1.1")
    elif preset == "vintage":
        filters.append("curves=vintage")

    speed = clip.get("speed", 1.0)
    if speed != 1.0 and speed > 0:
        filters.append(f"setpts={1.0/speed}*PTS")

    return ",".join(filters) if filters else "null"

def _build_af(clip: dict) -> str:
    filters = []
    vol = clip.get("volume", 100) / 100.0
    if vol != 1.0:
        filters.append(f"volume={vol:.2f}")

    fi = clip.get("fade_in", 0.0)
    if fi > 0:
        filters.append(f"afade=t=in:st=0:d={fi}")

    fo = clip.get("fade_out", 0.0)
    if fo > 0:
        dur = clip.get("duration_seconds", 5.0)
        st = max(0.0, dur - fo)
        filters.append(f"afade=t=out:st={st:.2f}:d={fo}")

    speed = clip.get("speed", 1.0)
    if speed != 1.0 and speed > 0:
        filters.append(f"atempo={speed:.2f}")

    return ",".join(filters) if filters else "anull"
