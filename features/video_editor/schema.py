from pydantic import BaseModel, Field
from typing import List, Optional, Literal


class Clip(BaseModel):
    """Single video clip placed on the video track."""
    id: str
    source_video_path: str
    filename: str = ""
    order: int
    trim_start: float = 0.0            # seconds from source start
    trim_end: float = 0.0              # seconds from source start (0 = use full duration)
    zoom_effect: Literal["none", "zoom_in", "zoom_out"] = "none"
    style_preset: Literal["none", "black_and_white", "warm_cinematic", "high_contrast"] = "none"
    rotation: int = 0                  # 0 | 90 | 180 | 270
    opacity: float = Field(1.0, ge=0.0, le=1.0)
    speed: float = Field(1.0, ge=0.1, le=10.0)
    volume: int = Field(100, ge=0, le=200)
    fade_in: float = 0.0               # video fade-in duration in seconds
    fade_out: float = 0.0              # video fade-out duration in seconds
    duration_seconds: float = 0.0     # source clip total duration (read by ffprobe)
    width: int = 0
    height: int = 0
    fps: float = 30.0
    codec: str = ""
    thumbnail_url: Optional[str] = None
    watermark_regions: List[dict] = []
    crop_x: float = 0.0
    crop_y: float = 0.0
    crop_w: float = 0.0
    crop_h: float = 0.0
    canvas_w: Optional[int] = None
    canvas_h: Optional[int] = None


class TimelineAudioTrack(BaseModel):
    """An audio-library entry placed on the audio track of the timeline."""
    id: str
    audio_library_id: str
    display_name: str = ""
    timeline_start: float = 0.0       # seconds from timeline zero
    trim_start: float = 0.0           # seconds into the audio file
    trim_end: float = 0.0             # seconds into the audio file (0 = full)
    volume_percent: int = Field(100, ge=0, le=200)
    fade_in: float = 0.0
    fade_out: float = 0.0


class Project(BaseModel):
    id: str
    title: str = "Untitled Project"
    canvas_width: int = 1080
    canvas_height: int = 1920
    clips: List[Clip] = []
    audio_tracks_on_timeline: List[TimelineAudioTrack] = []
    captions: List[dict] = []
    caption_style: dict = {}
    created_at: str
    updated_at: str


class AudioLibraryEntry(BaseModel):
    id: str
    filename: str
    display_name: str
    file_path: str
    duration_seconds: float = 0.0
    uploaded_at: str


class ExportJob(BaseModel):
    id: str
    project_id: str
    project_title: str = ""
    status: Literal["processing", "done", "failed"] = "processing"
    output_filename: str = ""
    resolution: str = "1080x1920"
    fps: float = 30.0
    quality_tier: Literal["high", "balanced", "small_file"] = "balanced"
    duration_seconds: float = 0.0
    file_size_bytes: int = 0
    created_at: str
    finished_at: str = ""
    error: Optional[str] = None
    progress_pct: int = 0


# ---------- request bodies ----------

class CreateProjectRequest(BaseModel):
    title: str = "Untitled Project"
    canvas_width: int = 1080
    canvas_height: int = 1920


class UpdateProjectRequest(BaseModel):
    title: Optional[str] = None
    canvas_width: Optional[int] = None
    canvas_height: Optional[int] = None
    clips: Optional[List[dict]] = None
    audio_tracks_on_timeline: Optional[List[dict]] = None
    captions: Optional[List[dict]] = None
    caption_style: Optional[dict] = None


class UpdateClipRequest(BaseModel):
    order: Optional[int] = None
    trim_start: Optional[float] = None
    trim_end: Optional[float] = None
    zoom_effect: Optional[Literal["none", "zoom_in", "zoom_out"]] = None
    style_preset: Optional[Literal["none", "black_and_white", "warm_cinematic", "high_contrast"]] = None
    rotation: Optional[int] = None
    opacity: Optional[float] = None
    speed: Optional[float] = None
    volume: Optional[int] = None
    fade_in: Optional[float] = None
    fade_out: Optional[float] = None
    watermark_regions: Optional[List[dict]] = None
    crop_x: Optional[float] = None
    crop_y: Optional[float] = None
    crop_w: Optional[float] = None
    crop_h: Optional[float] = None
    canvas_w: Optional[int] = None
    canvas_h: Optional[int] = None


class UpdateTimelineAudioRequest(BaseModel):
    timeline_start: Optional[float] = None
    trim_start: Optional[float] = None
    trim_end: Optional[float] = None
    volume_percent: Optional[int] = None
    fade_in: Optional[float] = None
    fade_out: Optional[float] = None


class AddTimelineAudioRequest(BaseModel):
    audio_library_id: str
    timeline_start: float = 0.0
    trim_start: float = 0.0
    trim_end: float = 0.0
    volume_percent: int = 100
    fade_in: float = 0.0
    fade_out: float = 0.0


class ExportRequest(BaseModel):
    resolution: str = "1080x1920"
    fps: Optional[float] = None        # None = match source
    quality_tier: Literal["high", "balanced", "small_file"] = "balanced"
    erase_first: bool = True