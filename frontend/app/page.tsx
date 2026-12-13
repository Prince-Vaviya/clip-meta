"use client";

import { useMemo, useRef, useState } from "react";

const API_BASE = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000";

type TimeUnit = "seconds" | "minutes" | "hours";

const UNIT_MULTIPLIER: Record<TimeUnit, number> = {
  seconds: 1,
  minutes: 60,
  hours: 3600,
};

interface UploadedVideo {
  video_id: string;
  filename: string;
  duration_seconds: number;
  width: number | null;
  height: number | null;
  codec: string | null;
  video_url: string;
}

interface SegmentRow {
  id: string;
  label: string;
  start: string;
  end: string;
  unit: TimeUnit;
}

interface IngestResult {
  video_id: string;
  duration_seconds: number;
  total_metadata_duration: number;
  segments: Array<{
    label: string;
    start_sec: number;
    end_sec: number;
    duration_sec: number;
    input_unit: TimeUnit;
  }>;
  output_url: string;
  embedded_tags: Record<string, string>;
  embedded_chapters: Array<{
    id: number;
    start_time: string;
    end_time: string;
    tags?: Record<string, string>;
  }>;
}

function makeRow(id: string): SegmentRow {
  return {
    id,
    label: "",
    start: "0",
    end: "",
    unit: "seconds",
  };
}

export default function Home() {
  const nextIdRef = useRef(2);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [video, setVideo] = useState<UploadedVideo | null>(null);

  const [segments, setSegments] = useState<SegmentRow[]>([makeRow("row-1")]);
  const [ingesting, setIngesting] = useState(false);
  const [ingestError, setIngestError] = useState<string | null>(null);
  const [result, setResult] = useState<IngestResult | null>(null);

  async function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;

    setUploading(true);
    setUploadError(null);
    setResult(null);

    try {
      const formData = new FormData();
      formData.append("file", file);

      const res = await fetch(`${API_BASE}/api/upload`, {
        method: "POST",
        body: formData,
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.detail || "Upload failed");
      }

      setVideo(data);
      setSegments([makeRow(`row-${nextIdRef.current++}`)]);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : "Upload failed");
    } finally {
      setUploading(false);
    }
  }

  function updateRow(id: string, patch: Partial<SegmentRow>) {
    setSegments((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  }

  function removeRow(id: string) {
    setSegments((prev) => (prev.length > 1 ? prev.filter((r) => r.id !== id) : prev));
  }

  const validation = useMemo(() => {
    if (!video) {
      return { valid: false, totalSec: 0, error: null as string | null };
    }

    let totalSec = 0;
    for (let i = 0; i < segments.length; i++) {
      const row = segments[i];
      const mult = UNIT_MULTIPLIER[row.unit];
      const startVal = Number(row.start);
      const endVal = Number(row.end);

      if (!row.label.trim()) {
        return { valid: false, totalSec, error: `Row ${i + 1}: enter a metadata label.` };
      }
      if (row.start === "" || row.end === "" || Number.isNaN(startVal) || Number.isNaN(endVal)) {
        return { valid: false, totalSec, error: `Row ${i + 1}: enter valid start and end times.` };
      }
      const startSec = startVal * mult;
      const endSec = endVal * mult;

      if (startSec < 0 || endSec <= startSec) {
        return {
          valid: false,
          totalSec,
          error: `Row ${i + 1}: end time must be greater than start time.`,
        };
      }
      if (endSec > video.duration_seconds + 1e-3) {
        return {
          valid: false,
          totalSec,
          error: `Row ${i + 1}: end time (${endSec.toFixed(2)}s) exceeds video duration (${video.duration_seconds}s).`,
        };
      }
      totalSec += endSec - startSec;
    }

    if (totalSec > video.duration_seconds + 1e-3) {
      return {
        valid: false,
        totalSec,
        error: `Total metadata duration (${totalSec.toFixed(2)}s) cannot exceed video duration (${video.duration_seconds}s).`,
      };
    }

    return { valid: true, totalSec, error: null as string | null };
  }, [segments, video]);

  async function handleIngest(e: React.FormEvent) {
    e.preventDefault();
    if (!video || !validation.valid) return;

    setIngesting(true);
    setIngestError(null);
    setResult(null);

    try {
      const payload = {
        video_id: video.video_id,
        segments: segments.map((s) => ({
          label: s.label.trim(),
          start: Number(s.start),
          end: Number(s.end),
          unit: s.unit,
        })),
      };

      const res = await fetch(`${API_BASE}/api/ingest`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.detail || "Ingestion failed");
      }
      setResult(data);
    } catch (err) {
      setIngestError(err instanceof Error ? err.message : "Ingestion failed");
    } finally {
      setIngesting(false);
    }
  }

  return (
    <main className="min-h-screen bg-zinc-50 text-zinc-900 py-10 px-4">
      <div className="max-w-3xl mx-auto space-y-6">
        <header className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight">Video Metadata Ingester</h1>
          <p className="text-sm text-zinc-500">
            Upload a clip, attach time-ranged metadata, and embed it into the video file.
          </p>
        </header>

        {/* Upload Box */}
        <section className="bg-white border border-zinc-200 rounded-xl p-5 shadow-xs space-y-3">
          <label className="block text-sm font-medium text-zinc-700">1. Upload Video Clip</label>
          <input
            type="file"
            accept="video/*"
            onChange={handleFileChange}
            disabled={uploading}
            className="block w-full text-sm text-zinc-600 file:mr-4 file:py-2 file:px-4 file:rounded-lg file:border-0 file:text-sm file:font-medium file:bg-zinc-900 file:text-white hover:file:bg-zinc-700 cursor-pointer"
          />
          {uploading && <p className="text-sm text-zinc-500">Uploading &amp; probing duration...</p>}
          {uploadError && <p className="text-sm text-red-600">{uploadError}</p>}
        </section>

        {/* Video Preview + Metadata Form */}
        {video && (
          <>
            <section className="bg-white border border-zinc-200 rounded-xl p-5 shadow-xs space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-medium text-zinc-900">{video.filename}</h2>
                  <p className="text-xs text-zinc-500">
                    {video.codec ?? "unknown"} · {video.width ?? "?"}x{video.height ?? "?"}
                  </p>
                </div>
                <span className="text-xs font-mono bg-zinc-100 border border-zinc-200 px-2.5 py-1 rounded-md">
                  Total Duration: <strong>{video.duration_seconds}s</strong>
                </span>
              </div>

              <video
                key={video.video_id}
                src={`${API_BASE}${video.video_url}`}
                controls
                className="w-full max-h-80 rounded-lg bg-black"
              />
            </section>

            {/* Metadata Fields Below Video */}
            <form
              onSubmit={handleIngest}
              className="bg-white border border-zinc-200 rounded-xl p-5 shadow-xs space-y-4"
            >
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-sm font-medium text-zinc-900">2. Enter Metadata Segments</h2>
                  <p className="text-xs text-zinc-500">
                    Total metadata duration must be &le; {video.duration_seconds}s.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    setSegments((prev) => [...prev, makeRow(`row-${nextIdRef.current++}`)])
                  }
                  className="text-xs font-medium px-3 py-1.5 rounded-lg border border-zinc-300 hover:bg-zinc-100"
                >
                  + Add Segment
                </button>
              </div>

              <div className="space-y-3">
                {segments.map((row, idx) => {
                  const mult = UNIT_MULTIPLIER[row.unit];
                  const durSec =
                    row.start !== "" && row.end !== ""
                      ? (Number(row.end) - Number(row.start)) * mult
                      : NaN;

                  return (
                    <div
                      key={row.id}
                      className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end p-3 rounded-lg bg-zinc-50 border border-zinc-200"
                    >
                      <div className="sm:col-span-4">
                        <label className="block text-xs text-zinc-500 mb-1">
                          Label #{idx + 1}
                        </label>
                        <input
                          type="text"
                          placeholder="e.g. programming"
                          value={row.label}
                          onChange={(e) => updateRow(row.id, { label: e.target.value })}
                          className="w-full px-2.5 py-1.5 text-sm bg-white border border-zinc-300 rounded-md focus:outline-none focus:ring-2 focus:ring-zinc-900"
                        />
                      </div>

                      <div className="sm:col-span-2">
                        <label className="block text-xs text-zinc-500 mb-1">Start</label>
                        <input
                          type="number"
                          step="any"
                          min="0"
                          value={row.start}
                          onChange={(e) => updateRow(row.id, { start: e.target.value })}
                          className="w-full px-2.5 py-1.5 text-sm bg-white border border-zinc-300 rounded-md focus:outline-none focus:ring-2 focus:ring-zinc-900"
                        />
                      </div>

                      <div className="sm:col-span-2">
                        <label className="block text-xs text-zinc-500 mb-1">End</label>
                        <input
                          type="number"
                          step="any"
                          min="0"
                          placeholder="7"
                          value={row.end}
                          onChange={(e) => updateRow(row.id, { end: e.target.value })}
                          className="w-full px-2.5 py-1.5 text-sm bg-white border border-zinc-300 rounded-md focus:outline-none focus:ring-2 focus:ring-zinc-900"
                        />
                      </div>

                      <div className="sm:col-span-3">
                        <label className="block text-xs text-zinc-500 mb-1">Unit</label>
                        <select
                          value={row.unit}
                          onChange={(e) =>
                            updateRow(row.id, { unit: e.target.value as TimeUnit })
                          }
                          className="w-full px-2.5 py-1.5 text-sm bg-white border border-zinc-300 rounded-md focus:outline-none focus:ring-2 focus:ring-zinc-900"
                        >
                          <option value="seconds">seconds</option>
                          <option value="minutes">minutes</option>
                          <option value="hours">hours</option>
                        </select>
                      </div>

                      <div className="sm:col-span-1 flex sm:justify-end items-center gap-2">
                        {!Number.isNaN(durSec) && durSec > 0 && (
                          <span className="text-[11px] font-mono text-zinc-500 sm:hidden">
                            {durSec.toFixed(1)}s
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={() => removeRow(row.id)}
                          disabled={segments.length === 1}
                          title="Remove segment"
                          className="px-2 py-1.5 text-xs text-zinc-500 hover:text-red-600 disabled:opacity-30"
                        >
                          ✕
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Duration Summary & Validation */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-zinc-100">
                <div className="text-xs text-zinc-600 font-mono">
                  Metadata Duration:{" "}
                  <strong
                    className={
                      validation.totalSec > video.duration_seconds + 1e-3
                        ? "text-red-600"
                        : "text-zinc-900"
                    }
                  >
                    {validation.totalSec.toFixed(2)}s
                  </strong>{" "}
                  / {video.duration_seconds}s
                </div>

                <button
                  type="submit"
                  disabled={!validation.valid || ingesting}
                  className="px-4 py-2 text-sm font-medium rounded-lg bg-zinc-900 text-white hover:bg-zinc-700 disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  {ingesting ? "Ingesting..." : "Ingest & Store Metadata"}
                </button>
              </div>

              {validation.error && (
                <p className="text-xs text-red-600">{validation.error}</p>
              )}
              {ingestError && <p className="text-xs text-red-600">{ingestError}</p>}
            </form>
          </>
        )}

        {/* Result */}
        {result && (
          <section className="bg-emerald-50 border border-emerald-200 rounded-xl p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-emerald-900">
                  Metadata Ingested &amp; Stored
                </h2>
                <p className="text-xs text-emerald-700">
                  Embedded {result.segments.length} chapter(s) ({result.total_metadata_duration}s of{" "}
                  {result.duration_seconds}s) into the video.
                </p>
              </div>
              <a
                href={`${API_BASE}${result.output_url}`}
                download
                className="px-3 py-1.5 text-xs font-medium rounded-lg bg-emerald-700 text-white hover:bg-emerald-800"
              >
                Download Video
              </a>
            </div>

            <pre className="text-xs bg-white/80 border border-emerald-200 rounded-lg p-3 overflow-x-auto text-zinc-800">
              {JSON.stringify(
                {
                  chapters: result.embedded_chapters,
                  tags: result.embedded_tags,
                },
                null,
                2
              )}
            </pre>
          </section>
        )}
      </div>
    </main>
  );
}
