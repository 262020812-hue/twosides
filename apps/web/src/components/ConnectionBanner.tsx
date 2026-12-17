"use client";

import { useEffect, useState } from "react";
import { useChatStore } from "@/hooks/useChatStore";

/**
 * Online/offline + visibility banner.
 * - `offline`: browser reports no network (Wi-Fi↔data switch, airplane mode).
 * - `away`: tab hidden/backgrounded — socket may be frozen by the OS;
 *   on return we prompt a safe reconnect path (fresh matchmaking, no replay).
 * Renders nothing when online & visible.
 */
export function ConnectionBanner() {
  const [online, setOnline] = useState(true);
  const [visible, setVisible] = useState(true);
  const partnerDisconnected = useChatStore((s) => s.partnerDisconnected);
  const step = useChatStore((s) => s.step);

  useEffect(() => {
    const sync = () => {
      setOnline(navigator.onLine);
      setVisible(document.visibilityState === "visible");
    };
    sync();
    const onOnline = () => setOnline(true);
    const onOffline = () => setOnline(false);
    const onVis = () => {
      setVisible(document.visibilityState === "visible");
      // Returning: if the socket died while hidden, the client layer's
      // reconnect logic (jittered backoff) handles re-match automatically.
    };
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    document.addEventListener("visibilitychange", onVis);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, []);

  if (online && visible) return null;
  if (step !== "chat" && online) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="shrink-0 bg-amber-50 border-b border-amber-200 text-amber-900 text-sm px-4 py-2.5 text-center"
    >
      {!online ? (
        <>You're offline. We'll reconnect automatically when you're back — messages sent while offline can't be delivered.</>
      ) : partnerDisconnected ? (
        <>Welcome back. Your previous conversation ended while you were away — press <strong>Next</strong> to meet someone new.</>
      ) : (
        <>You were away. If your partner left, press <strong>Next</strong> for a fresh match.</>
      )}
    </div>
  );
}
