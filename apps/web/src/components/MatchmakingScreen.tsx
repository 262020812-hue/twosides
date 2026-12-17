"use client";

import { useEffect, useState } from "react";
import { useChatStore } from "@/hooks/useChatStore";
import { OPPOSITE_GENDER } from "@twosides/shared";

export function MatchmakingScreen() {
  const gender = useChatStore((s) => s.gender);
  const queuedPosition = useChatStore((s) => s.queuedPosition);
  const error = useChatStore((s) => s.error);
  const socket = useChatStore((s) => s.socket);
  const setStep = useChatStore((s) => s.setStep);
  const [elapsed, setElapsed] = useState(0);

  const opposite = gender ? OPPOSITE_GENDER[gender] : "FEMALE";

  // Lightweight tick (no continuous animation: battery/network friendly).
  useEffect(() => {
    const t = setInterval(() => setElapsed((e) => e + 1), 1000);
    return () => clearInterval(t);
  }, []);

  const mm = Math.floor(elapsed / 60);
  const ss = String(elapsed % 60).padStart(2, "0");

  return (
    <div className="p-4 sm:p-6 text-center">
      <h2 className="text-xl sm:text-2xl font-semibold text-gray-900 mb-2">Finding your match</h2>
      <p className="text-gray-600 mb-6 sm:mb-8">
        Looking for a {opposite === "MALE" ? "man" : "woman"} near you in Bangladesh…
        <span className="block text-xs text-gray-400 mt-1 tabular-nums" aria-live="off">
          {mm}:{ss} waiting
        </span>
      </p>

      <div className="flex items-center justify-center gap-3 sm:gap-4 mb-6 sm:mb-8">
        <div className="w-16 h-16 sm:w-20 sm:h-20 rounded-full bg-indigo-100 flex items-center justify-center text-xl sm:text-2xl font-bold text-indigo-700 shrink-0">
          {gender === "MALE" ? "M" : "F"}
        </div>
        <div className="text-gray-400 text-xl shrink-0" aria-hidden="true">↔</div>
        <div className="w-16 h-16 sm:w-20 sm:h-20 rounded-full bg-gray-100 flex items-center justify-center text-xl sm:text-2xl font-bold text-gray-400 shrink-0">
          ?
        </div>
      </div>

      {queuedPosition !== null && (
        <p className="text-sm text-gray-500 mb-4">Queue position: {queuedPosition}</p>
      )}

      {error && (
        <div role="alert" className="mb-4 p-3 bg-red-50 border border-red-200 text-red-700 rounded-lg text-sm">
          {error}
        </div>
      )}

      <div className="flex items-center justify-center gap-2 flex-wrap">
        <button
          type="button"
          onClick={() => {
            (socket as unknown as WebSocket)?.send(JSON.stringify({ t: "find_match" }));
          }}
          className="min-h-[44px] px-4 rounded-lg text-indigo-600 hover:bg-indigo-50 text-sm font-medium touch-manipulation"
        >
          Retry search
        </button>
        <button
          type="button"
          onClick={() => setStep("gender")}
          className="min-h-[44px] px-4 rounded-lg text-gray-500 hover:bg-gray-50 text-sm touch-manipulation"
        >
          Go back
        </button>
      </div>
    </div>
  );
}
