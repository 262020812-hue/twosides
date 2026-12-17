"use client";

import { GenderSelection } from "@/components/GenderSelection";
import { TermsAcceptance } from "@/components/TermsAcceptance";
import { MatchmakingScreen } from "@/components/MatchmakingScreen";
import { ChatInterface } from "@/components/ChatInterface";
import { ConnectionBanner } from "@/components/ConnectionBanner";
import { useChatStore } from "@/hooks/useChatStore";
import { cn } from "@/lib/utils";

const STEPS = ["gender", "terms", "matching", "chat"] as const;

export default function HomePage() {
  const step = useChatStore((s) => s.step);
  const isChat = step === "chat";

  return (
    <main className="chat-viewport flex flex-col bg-gray-50 overflow-hidden">
      <header
        className="shrink-0 z-40 bg-white/85 backdrop-blur-sm border-b border-gray-100"
        style={{ paddingTop: "env(safe-area-inset-top)" }}
      >
        <div className="max-w-4xl mx-auto px-3 sm:px-4 py-3 sm:py-4 flex items-center justify-between gap-2">
          <h1 className="text-lg sm:text-xl font-semibold text-gray-900 tracking-tight">TwoSides</h1>
          <nav className="flex items-center gap-1 sm:gap-4 text-sm text-gray-600" aria-label="Legal">
            <a href="/privacy" className="px-2 py-2 sm:py-0 rounded-md hover:text-gray-900 transition-colors">Privacy</a>
            <a href="/terms" className="px-2 py-2 sm:py-0 rounded-md hover:text-gray-900 transition-colors">Terms</a>
            <a href="/guidelines" className="px-2 py-2 sm:py-0 rounded-md hover:text-gray-900 transition-colors hidden xs:inline sm:inline">Guidelines</a>
          </nav>
        </div>
      </header>

      <ConnectionBanner />

      <div className={cn("flex-1 min-h-0 w-full", !isChat && "flex flex-col items-center justify-start sm:justify-center overflow-y-auto px-3 sm:px-4 pt-2 pb-4 sm:py-4")}>
        {!isChat ? (
          <div className="w-full max-w-2xl my-auto">
            <div className="text-center mb-5 sm:mb-8">
              <h2 className="text-3xl sm:text-4xl md:text-5xl font-bold text-gray-900 tracking-tight mb-2 sm:mb-3">
                Meet Someone New.
              </h2>
              <p className="text-base sm:text-lg text-gray-600 px-1">
                Connect with strangers across Bangladesh. One conversation at a time.
              </p>
            </div>

            <div className="mb-5 sm:mb-8 flex items-center justify-center gap-2" aria-hidden="true">
              {STEPS.map((s) => (
                <span
                  key={s}
                  className={cn(
                    "w-2.5 h-2.5 rounded-full transition-all duration-300",
                    step === s ? "bg-indigo-600 scale-125" : "bg-gray-300"
                  )}
                />
              ))}
            </div>

            <div className="bg-white rounded-2xl shadow-sm border border-gray-100 overflow-hidden">
              {step === "gender" && <GenderSelection />}
              {step === "terms" && <TermsAcceptance />}
              {step === "matching" && <MatchmakingScreen />}
            </div>

            <p className="text-center text-xs text-gray-400 mt-4 sm:mt-6 px-2">
              Anonymous chat for adults 18+ in Bangladesh. Never share personal information.
            </p>
          </div>
        ) : (
          <div className="h-full w-full max-w-4xl mx-auto p-2 sm:p-4">
            <ChatInterface />
          </div>
        )}
      </div>

      {!isChat && (
        <footer
          className="shrink-0 z-40 bg-white/85 backdrop-blur-sm border-t border-gray-100 py-3"
          style={{ paddingBottom: "max(0.75rem, env(safe-area-inset-bottom))" }}
        >
          <div className="max-w-4xl mx-auto px-4 text-center text-xs text-gray-500">
            TwoSides — Anonymous chat for adults 18+ in Bangladesh.
          </div>
        </footer>
      )}
    </main>
  );
}
