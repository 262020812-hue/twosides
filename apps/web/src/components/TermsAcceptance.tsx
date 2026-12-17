"use client";

import { useState } from "react";
import { useChatStore } from "@/hooks/useChatStore";
import { cn } from "@/lib/utils";

export function TermsAcceptance() {
  const setStep = useChatStore((s) => s.setStep);
  const socket = useChatStore((s) => s.socket);
  const [agreed18, setAgreed18] = useState(false);
  const [agreedTerms, setAgreedTerms] = useState(false);

  const canContinue = agreed18 && agreedTerms;

  return (
    <div className="p-4 sm:p-6">
      <h2 className="text-xl sm:text-2xl font-semibold text-gray-900 mb-2">Almost there</h2>
      <p className="text-gray-600 mb-5 sm:mb-6">
        TwoSides is for adults in Bangladesh. Please confirm below before we find your match.
      </p>

      <label className="flex items-start gap-3 mb-2 min-h-[48px] py-2 px-1 rounded-lg cursor-pointer touch-manipulation active:bg-gray-50">
        <input
          type="checkbox"
          checked={agreed18}
          onChange={(e) => setAgreed18(e.target.checked)}
          className="mt-0.5 h-5 w-5 shrink-0 text-indigo-600 accent-indigo-600"
        />
        <span className="text-gray-700 leading-snug">
          I confirm that I am 18 years of age or older.
        </span>
      </label>

      <label className="flex items-start gap-3 mb-5 sm:mb-6 min-h-[48px] py-2 px-1 rounded-lg cursor-pointer touch-manipulation active:bg-gray-50">
        <input
          type="checkbox"
          checked={agreedTerms}
          onChange={(e) => setAgreedTerms(e.target.checked)}
          className="mt-0.5 h-5 w-5 shrink-0 text-indigo-600 accent-indigo-600"
        />
        <span className="text-gray-700 leading-snug">
          I agree to the{" "}
          <a href="/terms" className="text-indigo-600 hover:underline" target="_blank" rel="noreferrer">
            Terms of Service
          </a>
          ,{" "}
          <a href="/privacy" className="text-indigo-600 hover:underline" target="_blank" rel="noreferrer">
            Privacy Policy
          </a>
          , and{" "}
          <a href="/guidelines" className="text-indigo-600 hover:underline" target="_blank" rel="noreferrer">
            Community Guidelines
          </a>
          .
        </span>
      </label>

      <button
        type="button"
        disabled={!canContinue}
        onClick={() => {
          (socket as unknown as WebSocket)?.send(JSON.stringify({ t: "find_match" }));
          setStep("matching");
        }}
        className={cn(
          "w-full min-h-[52px] py-3 px-4 rounded-xl font-medium transition-colors touch-manipulation",
          canContinue
            ? "bg-indigo-600 text-white hover:bg-indigo-700"
            : "bg-gray-200 text-gray-400 cursor-not-allowed"
        )}
      >
        Start Chatting
      </button>
    </div>
  );
}
