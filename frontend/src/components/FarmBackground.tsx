import { useEffect, useRef, useState } from "react";
import "./FarmBackground.css";

type Connection = EventTarget & { saveData?: boolean };

export default function FarmBackground() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [enabled, setEnabled] = useState(false);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const connection = (navigator as Navigator & { connection?: Connection }).connection;
    const update = () => {
      setEnabled(!motion.matches && !connection?.saveData);
      setReady(false);
    };
    update();
    motion.addEventListener("change", update);
    connection?.addEventListener("change", update);
    return () => {
      motion.removeEventListener("change", update);
      connection?.removeEventListener("change", update);
    };
  }, []);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const syncPlayback = () => {
      if (document.hidden) video.pause();
      else void video.play().catch(() => setReady(false));
    };
    syncPlayback();
    document.addEventListener("visibilitychange", syncPlayback);
    return () => {
      document.removeEventListener("visibilitychange", syncPlayback);
      video.pause();
    };
  }, [enabled]);

  return (
    <div className="farm-background" aria-hidden="true">
      <div className="farm-background__poster" />
      {enabled && (
        <video ref={videoRef} className={`farm-background__video${ready ? " is-ready" : ""}`}
          muted loop playsInline preload="metadata"
          onCanPlay={() => setReady(true)} onError={() => setReady(false)}>
          <source src="/auth-bg-meadow.webm" type="video/webm" />
          <source src="/auth-bg-meadow.mp4" type="video/mp4" />
        </video>
      )}
      <div className="farm-background__overlay" />
    </div>
  );
}
