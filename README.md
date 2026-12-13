# Video Metadata Ingester

A minimalistic system for uploading video clips, attaching time-ranged custom metadata, and embedding that metadata directly into the video container (`moov` chapters + custom tags).

- **Frontend:** Next.js (App Router, TypeScript, Tailwind CSS)
- **Backend:** Python (FastAPI, Uvicorn)
- **Media Engine:** `ffmpeg` & `ffprobe`

---

## Project Structure

```text
metadata_ingester/
├── backend/
│   ├── main.py              # FastAPI server (/api/upload, /api/ingest, etc.)
│   ├── requirements.txt     # Python dependencies
│   └── storage/
│       ├── uploads/         # Original uploaded video clips
│       ├── outputs/         # Ingested videos with embedded metadata
│       └── metadata/        # JSON metadata sidecar records
└── frontend/
    └── app/
        ├── page.tsx         # Upload, video preview, segment form & validation
        └── layout.tsx
```

---

## Prerequisites

Make sure the following tools are installed on your machine:

- **Python 3.10+**
- **Node.js 18+** & `npm`
- **FFmpeg & FFprobe** (e.g. `brew install ffmpeg` on macOS)

---

## Getting Started

### 1. Start the Backend (FastAPI)

```bash
cd backend
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
.venv/bin/uvicorn main:app --reload --port 8000
```

The API will be available at `http://localhost:8000`.

### 2. Start the Frontend (Next.js)

In a separate terminal:

```bash
cd frontend
npm install
npm run dev
```

Open `http://localhost:3000` in your browser.

*(Optional: set `NEXT_PUBLIC_API_URL` in `frontend/.env.local` if your backend runs on a different host/port.)*

---

## How It Works

1. **Upload & Probe (`POST /api/upload`):**
   - The backend saves the uploaded video and runs `ffprobe` to extract its total duration (in seconds), resolution, and codec.
2. **Time-Ranged Metadata Input & Validation:**
   - Below the uploaded video preview, you can add one or more metadata segments (`label`, `start`, `end`, and unit dropdown: `seconds`, `minutes`, or `hours`).
   - Both the frontend and backend enforce that `0 <= start < end <= video_duration` and that the **total** duration of all metadata segments does not exceed the video's total duration.
3. **Ingestion & Storage (`POST /api/ingest`):**
   - `ffmpeg` embeds the segments as native `FFMETADATA1` **chapters** and writes a `custom_segments` tag into the container using `-c copy -movflags use_metadata_tags+faststart` (placing the `moov` atom at the front for fast browser playback and `ffprobe` reads without re-encoding).
   - The output video is saved to `backend/storage/outputs/` and the normalized JSON record is saved to `backend/storage/metadata/`.

---

## API Endpoints

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/api/health` | Health check |
| `POST` | `/api/upload` | Upload a video clip and probe duration/streams |
| `GET` | `/api/videos/{video_id}` | Stream/fetch the original uploaded video |
| `POST` | `/api/ingest` | Validate segments and embed metadata into the video |
| `GET` | `/api/outputs/{video_id}` | Download the ingested video with embedded metadata |