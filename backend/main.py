import json
import subprocess
import tempfile
import uuid
from pathlib import Path
from typing import Literal

from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

BASE_DIR = Path(__file__).resolve().parent
STORAGE_DIR = BASE_DIR / "storage"
UPLOADS_DIR = STORAGE_DIR / "uploads"
OUTPUTS_DIR = STORAGE_DIR / "outputs"
METADATA_DIR = STORAGE_DIR / "metadata"

for d in (UPLOADS_DIR, OUTPUTS_DIR, METADATA_DIR):
    d.mkdir(parents=True, exist_ok=True)

UNIT_MULTIPLIERS: dict[str, float] = {
    "seconds": 1.0,
    "minutes": 60.0,
    "hours": 3600.0,
}

app = FastAPI(title="Video Metadata Ingester API")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:3000", "http://127.0.0.1:3000"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


class SegmentInput(BaseModel):
    label: str = Field(..., min_length=1, max_length=200)
    start: float = Field(..., ge=0)
    end: float = Field(..., gt=0)
    unit: Literal["seconds", "minutes", "hours"] = "seconds"


class IngestRequest(BaseModel):
    video_id: str
    segments: list[SegmentInput] = Field(..., min_length=1)


def run_ffprobe(path: Path) -> dict:
    cmd = [
        "ffprobe",
        "-v",
        "quiet",
        "-print_format",
        "json",
        "-show_format",
        "-show_streams",
        "-show_chapters",
        str(path),
    ]
    res = subprocess.run(cmd, capture_output=True, text=True)
    if res.returncode != 0:
        raise HTTPException(status_code=400, detail="Could not probe video file with ffprobe.")
    return json.loads(res.stdout)


def load_record(video_id: str) -> dict:
    meta_path = METADATA_DIR / f"{video_id}.json"
    if not meta_path.exists():
        raise HTTPException(status_code=404, detail="Video not found.")
    return json.loads(meta_path.read_text())


def save_record(video_id: str, data: dict) -> None:
    meta_path = METADATA_DIR / f"{video_id}.json"
    meta_path.write_text(json.dumps(data, indent=2))


@app.get("/api/health")
def health() -> dict:
    return {"status": "ok"}


@app.post("/api/upload")
async def upload_video(file: UploadFile = File(...)) -> dict:
    if not file.filename:
        raise HTTPException(status_code=400, detail="Missing filename.")

    ext = Path(file.filename).suffix.lower() or ".mp4"
    video_id = uuid.uuid4().hex[:12]
    upload_path = UPLOADS_DIR / f"{video_id}{ext}"

    content = await file.read()
    if not content:
        raise HTTPException(status_code=400, detail="Uploaded file is empty.")
    upload_path.write_bytes(content)

    probe = run_ffprobe(upload_path)
    fmt = probe.get("format", {})
    duration_str = fmt.get("duration")
    if duration_str is None:
        upload_path.unlink(missing_ok=True)
        raise HTTPException(status_code=400, detail="Could not determine video duration.")

    duration_seconds = round(float(duration_str), 3)
    video_stream = next(
        (s for s in probe.get("streams", []) if s.get("codec_type") == "video"),
        {},
    )

    record = {
        "video_id": video_id,
        "original_filename": file.filename,
        "ext": ext,
        "upload_file": upload_path.name,
        "duration_seconds": duration_seconds,
        "width": video_stream.get("width"),
        "height": video_stream.get("height"),
        "codec": video_stream.get("codec_name"),
        "size_bytes": len(content),
    }
    save_record(video_id, record)

    return {
        "video_id": video_id,
        "filename": file.filename,
        "duration_seconds": duration_seconds,
        "width": record["width"],
        "height": record["height"],
        "codec": record["codec"],
        "video_url": f"/api/videos/{video_id}",
    }


@app.get("/api/videos/{video_id}")
def get_uploaded_video(video_id: str) -> FileResponse:
    record = load_record(video_id)
    upload_name = Path(record.get("upload_file") or record["upload_path"]).name
    path = UPLOADS_DIR / upload_name
    if not path.exists():
        raise HTTPException(status_code=404, detail="Video file missing.")
    return FileResponse(path, filename=record["original_filename"])


@app.post("/api/ingest")
def ingest_metadata(payload: IngestRequest) -> dict:
    record = load_record(payload.video_id)
    upload_name = Path(record.get("upload_file") or record["upload_path"]).name
    src_path = UPLOADS_DIR / upload_name
    if not src_path.exists():
        raise HTTPException(status_code=404, detail="Source video missing.")

    total_video_duration = float(record["duration_seconds"])
    normalized_segments: list[dict] = []
    total_metadata_duration = 0.0

    for idx, seg in enumerate(payload.segments, start=1):
        label = seg.label.strip()
        if not label:
            raise HTTPException(status_code=400, detail=f"Segment #{idx}: label cannot be empty.")

        mult = UNIT_MULTIPLIERS[seg.unit]
        start_sec = round(seg.start * mult, 3)
        end_sec = round(seg.end * mult, 3)

        if start_sec >= end_sec:
            raise HTTPException(
                status_code=400,
                detail=f"Segment '{label}': end time must be greater than start time.",
            )
        if end_sec > total_video_duration + 1e-3:
            raise HTTPException(
                status_code=400,
                detail=(
                    f"Segment '{label}' ends at {end_sec}s, which exceeds "
                    f"video duration ({total_video_duration}s)."
                ),
            )

        seg_duration = round(end_sec - start_sec, 3)
        total_metadata_duration = round(total_metadata_duration + seg_duration, 3)
        normalized_segments.append(
            {
                "label": label,
                "start_sec": start_sec,
                "end_sec": end_sec,
                "duration_sec": seg_duration,
                "input_unit": seg.unit,
            }
        )

    if total_metadata_duration > total_video_duration + 1e-3:
        raise HTTPException(
            status_code=400,
            detail=(
                f"Total metadata duration ({total_metadata_duration}s) cannot exceed "
                f"total video duration ({total_video_duration}s)."
            ),
        )

    ext = record["ext"]
    out_path = OUTPUTS_DIR / f"{payload.video_id}_ingested{ext}"

    # Build FFMETADATA1 file with chapters for each timed segment
    ffmeta_lines = [";FFMETADATA1"]
    for seg in normalized_segments:
        start_ms = int(round(seg["start_sec"] * 1000))
        end_ms = int(round(seg["end_sec"] * 1000))
        safe_title = seg["label"].replace("=", "\\=").replace(";", "\\;").replace("#", "\\#")
        ffmeta_lines.extend(
            [
                "[CHAPTER]",
                "TIMEBASE=1/1000",
                f"START={start_ms}",
                f"END={end_ms}",
                f"title={safe_title}",
            ]
        )

    with tempfile.NamedTemporaryFile("w", suffix=".txt", delete=False) as tf:
        tf.write("\n".join(ffmeta_lines) + "\n")
        ffmeta_path = Path(tf.name)

    try:
        cmd = [
            "ffmpeg",
            "-y",
            "-i",
            str(src_path),
            "-i",
            str(ffmeta_path),
            "-map_metadata",
            "1",
            "-map_chapters",
            "1",
            "-c",
            "copy",
        ]
        if ext in {".mp4", ".mov", ".m4v", ".m4a"}:
            cmd.extend(["-movflags", "use_metadata_tags+faststart"])

        cmd.extend(
            [
                "-metadata",
                f"custom_segments={json.dumps(normalized_segments)}",
                str(out_path),
            ]
        )

        res = subprocess.run(cmd, capture_output=True, text=True)
        if res.returncode != 0:
            raise HTTPException(
                status_code=500,
                detail=f"ffmpeg ingestion failed: {res.stderr[-400:]}",
            )
    finally:
        ffmeta_path.unlink(missing_ok=True)

    out_probe = run_ffprobe(out_path)
    embedded_tags = out_probe.get("format", {}).get("tags", {})
    embedded_chapters = out_probe.get("chapters", [])

    record["output_file"] = out_path.name
    record["ingested_segments"] = normalized_segments
    record["total_metadata_duration"] = total_metadata_duration
    save_record(payload.video_id, record)

    return {
        "video_id": payload.video_id,
        "duration_seconds": total_video_duration,
        "total_metadata_duration": total_metadata_duration,
        "segments": normalized_segments,
        "output_url": f"/api/outputs/{payload.video_id}",
        "embedded_tags": embedded_tags,
        "embedded_chapters": embedded_chapters,
    }


@app.get("/api/outputs/{video_id}")
def download_output_video(video_id: str) -> FileResponse:
    record = load_record(video_id)
    out_ref = record.get("output_file") or record.get("output_path")
    out_path = (OUTPUTS_DIR / Path(out_ref).name) if out_ref else None
    if not out_path or not out_path.exists():
        raise HTTPException(status_code=404, detail="Ingested output not found.")
    out_name = f"ingested_{record['original_filename']}"
    return FileResponse(out_path, filename=out_name)

