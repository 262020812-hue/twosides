"use client";

import { useState } from "react";
import { useChatStore } from "@/hooks/useChatStore";
import { createSessionAndConnect } from "@/lib/socket-client";
import type { Gender } from "@/hooks/types";
import { cn } from "@/lib/utils";

export function GenderSelection() {
  const setGender = useChatStore((s) => s.setGender);
  const setStep = useChatStore((s) => s.setStep);
  const [selected, setSelected] = useState<Gender | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const handleContinue = async () => {
    if (!selected) return;
    setLoading(true);
    setError(null);
    try {
      setGender(selected);
      await createSessionAndConnect(selected);
      setStep("terms");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to connect. Please try again.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="p-4 sm:p-6">
      <h2 className="text-xl sm:text-2xl font-semibold text-gray-900 mb-2">Who are you?</h2>
      <p className="text-gray-600 mb-5 sm:mb-6">
        You'll be matched with someone across Bangladesh. Gender is self-declared and never verified.
      </p>

      <div className="grid grid-cols-2 gap-3 sm:gap-4 mb-5 sm:mb-6" role="radiogroup" aria-label="Gender">
        {(["MALE", "FEMALE"] as Gender[]).map((g) => (
          <button
            key={g}
            type="button"
            role="radio"
            aria-checked={selected === g}
            onClick={() => setSelected(g)}
            className={cn(
              "min-h-[56px] py-4 px-4 sm:px-6 rounded-xl border-2 font-medium transition-colors touch-manipulation active:scale-[0.98]",
              selected === g
                ? "border-indigo-600 bg-indigo-50 text-indigo-700"
                : "border-gray-200 bg-white text-gray-700 hover:border-gray-300"
            )}
          >
            {g === "MALE" ? "Male" : "Female"}
          </button>
        ))}
      </div>

      {error && (
        <div role="alert" className="mb-4 p-3 bg-red-50 border border-red-200 text-red-700 rounded-lg text-sm">
          {error}
        </div>
      )}

      <button
        type="button"
        onClick={handleContinue}
        disabled={selected === null || loading}
        className="w-full min-h-[52px] bg-indigo-600 text-white py-3 px-4 rounded-xl hover:bg-indigo-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed font-medium touch-manipulation"
      >
        {loading ? "Connecting…" : "Continue"}
      </button>
    </div>
  );
}
