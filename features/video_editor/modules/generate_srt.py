import sys, os
from pathlib import Path

NL = chr(10)

def fmt_srt_timestamp(seconds: float) -> str:
    millis = int(round((seconds % 1) * 1000))
    total_sec = int(seconds)
    hours = total_sec // 3600
    minutes = (total_sec % 3600) // 60
    secs = total_sec % 60
    return f"{hours:02d}:{minutes:02d}:{secs:02d},{millis:03d}"

def media_to_srt(input_path: str, output_srt_path: str = None, model_size: str = "small"):
    if not os.path.exists(input_path):
        raise FileNotFoundError(f"Input file not found: {input_path}")
    if output_srt_path is None:
        output_srt_path = str(Path(input_path).with_suffix(".srt"))
    
    _USER_SITE = "/Users/starkprojects/Library/Python/3.14/lib/python/site-packages"
    if os.path.exists(_USER_SITE) and _USER_SITE not in sys.path:
        sys.path.insert(0, _USER_SITE)

    srt_entries = []
    idx = 1

    try:
        import whisper
        print(f"Loading OpenAI Whisper model ('{model_size}')...")
        model = whisper.load_model(model_size)
        print(f"Transcribing '{input_path}'...")
        res = model.transcribe(input_path)
        for seg in res.get("segments", []):
            start_str = fmt_srt_timestamp(seg.get("start", 0.0))
            end_str = fmt_srt_timestamp(seg.get("end", 0.0))
            text = str(seg.get("text", "")).strip()
            if text:
                entry = str(idx) + NL + start_str + " --> " + end_str + NL + text + NL
                srt_entries.append(entry)
                idx += 1
    except Exception as e:
        print(f"OpenAI Whisper error ({e}), falling back to faster-whisper...")
        from faster_whisper import WhisperModel
        model = WhisperModel(model_size, device="cpu", compute_type="int8")
        segments, info = model.transcribe(input_path, beam_size=5)
        for seg in segments:
            start_str = fmt_srt_timestamp(seg.start)
            end_str = fmt_srt_timestamp(seg.end)
            text = seg.text.strip()
            if text:
                entry = str(idx) + NL + start_str + " --> " + end_str + NL + text + NL
                srt_entries.append(entry)
                idx += 1

    srt_content = NL.join(srt_entries)
    with open(output_srt_path, "w", encoding="utf-8") as f:
        f.write(srt_content)
    print(f"✓ SRT file created successfully: {output_srt_path}")
    return output_srt_path

if __name__ == "__main__":
    if len(sys.argv) < 2:
        print("Usage: python generate_srt.py <path_to_audio_or_video> [output_srt_path]")
        sys.exit(1)
    inp = sys.argv[1]
    outp = sys.argv[2] if len(sys.argv) > 2 else None
    media_to_srt(inp, outp)