"use client";

import { useEffect, useState, type RefObject } from "react";

export interface CameraStatus {
  ready: boolean;
  error: string | null;
}

interface CameraStageProps {
  videoRef: RefObject<HTMLVideoElement | null>;
  onStatus: (status: CameraStatus) => void;
  /** Visually hide the feed (stream stays alive) — used while replaying a cached diff. */
  hidden?: boolean;
}

/** Webcam preview. Requests ~1280x720, renders object-cover inside a 16:9 stage. */
export default function CameraStage({ videoRef, onStatus, hidden }: CameraStageProps) {
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    let stream: MediaStream | null = null;

    async function start() {
      try {
        if (!navigator.mediaDevices?.getUserMedia) {
          throw new Error("getUserMedia unsupported in this browser");
        }
        stream = await navigator.mediaDevices.getUserMedia({
          video: { width: { ideal: 1280 }, height: { ideal: 720 } },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        const video = videoRef.current;
        if (!video) throw new Error("video element not mounted");
        video.srcObject = stream;
        await video.play();
        if (!cancelled) setReady(true);
      } catch (e) {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : String(e));
        }
      }
    }

    void start();
    return () => {
      cancelled = true;
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [videoRef]);

  useEffect(() => {
    onStatus({ ready, error });
  }, [ready, error, onStatus]);

  return (
    <>
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted
        className={`absolute inset-0 h-full w-full object-cover ${hidden ? "invisible" : ""}`}
      />
      {!ready && !error && !hidden && (
        <div className="absolute inset-0 flex items-center justify-center bg-panel font-mono text-sm text-dim">
          <span className="rv-cursor">initializing camera</span>
        </div>
      )}
      {error && !hidden && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-panel px-8 text-center font-mono text-sm">
          <span className="text-git-red">fatal: camera unavailable — {error}</span>
          <span className="text-dim">
            grant camera permission and reload · shift+D replays the last diff without a camera
          </span>
        </div>
      )}
    </>
  );
}
