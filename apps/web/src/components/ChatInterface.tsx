"use client";

import { useEffect, useRef, useState } from "react";
import { useChatStore } from "@/hooks/useChatStore";
import { formatTime } from "@/lib/utils";
import { sendChatMessage, ackSeen } from "@/lib/socket-client";
import type { ReportCategory, UiMessage } from "@/hooks/types";
import type { ClientFrame } from "@twosides/shared";
import { cn } from "@/lib/utils";

const REPORT_CATEGORIES: { value: ReportCategory; label: string }[] = [
  { value: "HARASSMENT", label: "Harassment" },
  { value: "SEXUAL_HARASSMENT", label: "Sexual harassment" },
  { value: "THREATS", label: "Threats" },
  { value: "SCAMS", label: "Scams" },
  { value: "SPAM", label: "Spam" },
  { value: "IMPERSONATION", label: "Impersonation" },
  { value: "SUSPECTED_UNDERAGE", label: "Suspected underage user" },
  { value: "OTHER", label: "Other" },
];

function StatusTicks({ status }: { status: UiMessage["status"] }) {
  if (status === "PENDING") return <span className="text-[11px] opacity-70" title="Sending…">◷</span>;
  if (status === "SENT") return <span className="text-[11px]" title="Sent — server accepted">✓</span>;
  if (status === "DELIVERED") return <span className="text-[11px] font-bold" title="Delivered — recipient device received">✓✓</span>;
  if (status === "SEEN") return <span className="text-[11px] font-bold text-sky-300" title="Seen — recipient viewed">✓✓</span>;
  return <span className="text-[11px] text-red-300" title="Failed to deliver">✗</span>;
}

export function ChatInterface() {
  const store = useChatStore();
  const {
    socket, conversationId, partnerId, userId, messages, typing,
    partnerDisconnected, reportModalOpen, blockModalOpen,
    reportCategory, reportDescription, error,
  } = store;

  const [draft, setDraft] = useState("");
  const [reportError, setReportError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const typingTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  const ws = socket as unknown as WebSocket | null;

  const sendFrame = (frame: ClientFrame) => {
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(frame));
  };

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, [messages]);

  // Visible incoming messages -> SEEN ack.
  useEffect(() => {
    if (!conversationId || document.visibilityState !== "visible") return;
    const incoming = messages.filter((m) => m.senderId !== userId && m.status === "DELIVERED");
    for (const m of incoming) ackSeen(m.id, conversationId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages, conversationId]);

  // Re-ack anything delivered while hidden when the tab becomes visible again.
  useEffect(() => {
    const onVis = () => {
      if (document.visibilityState !== "visible" || !conversationId) return;
      const st = useChatStore.getState();
      for (const m of st.messages) {
        if (m.senderId !== st.userId && m.status === "DELIVERED") ackSeen(m.id, conversationId);
      }
    };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, [conversationId]);

  const emitTyping = (started: boolean) => {
    if (!conversationId) return;
    sendFrame({ t: "typing", conversationId, state: started });
    if (started) {
      if (typingTimeout.current) clearTimeout(typingTimeout.current);
      typingTimeout.current = setTimeout(() => sendFrame({ t: "typing", conversationId, state: false }), 2000);
    } else if (typingTimeout.current) {
      clearTimeout(typingTimeout.current);
    }
  };

  const handleSend = (e: React.FormEvent) => {
    e.preventDefault();
    const content = draft.trim();
    if (!content || !conversationId) return;
    if (content.length > 1000) {
      store.setError("Message is too long (max 1000 characters).");
      return;
    }
    sendChatMessage(content);
    setDraft("");
    emitTyping(false);
  };

  const clearConversation = () => {
    // Volatile-only: leaving/Next/End wipes the transcript from the UI immediately.
    store.resetChat();
  };

  const handleNext = () => {
    sendFrame({ t: "next" });
    clearConversation();
    store.setStep("matching");
  };

  const handleEnd = () => {
    sendFrame({ t: "end" });
    clearConversation();
    ws?.close();
    store.setStep("gender");
  };

  const submitReport = () => {
    if (!partnerId || !reportCategory) {
      setReportError("Please choose a category.");
      return;
    }
    sendFrame({
      t: "report",
      targetSessionId: partnerId,
      category: reportCategory,
      description: reportDescription || undefined,
      conversationId: conversationId ?? undefined,
    });
    store.setReportModalOpen(false);
    store.setReportCategory(null);
    store.setReportDescription("");
    setReportError(null);
    store.setError("Report submitted. Our team will review it.");
  };

  const confirmBlock = () => {
    if (!partnerId) return;
    sendFrame({ t: "block", targetSessionId: partnerId });
    store.setBlockModalOpen(false);
    clearConversation();
    store.setStep("matching");
    sendFrame({ t: "find_match" });
  };

  const btnBase =
    "min-h-[44px] min-w-[44px] px-3 sm:px-3.5 inline-flex items-center justify-center rounded-lg text-sm font-medium transition-colors touch-manipulation select-none";

  return (
    <div className="flex flex-col h-full min-h-0 bg-white rounded-2xl border border-gray-200 overflow-hidden shadow-sm">
      {/* Header: wraps on narrow screens; all targets >=44px */}
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-3 sm:px-4 py-2.5 sm:py-3 border-b border-gray-100">
        <div className="min-w-0">
          <p className="font-medium text-gray-900 truncate">{partnerDisconnected ? "Partner left" : "Connected"}</p>
          <p className="text-xs text-gray-500 truncate">
            {typing ? "Partner is typing…" : conversationId ? `Conversation ${conversationId.slice(0, 8)}…` : "—"}
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5 sm:gap-2">
          <button type="button" onClick={() => store.setReportModalOpen(true)} disabled={!partnerId || partnerDisconnected} className={cn(btnBase, "border border-gray-200 hover:bg-gray-50 disabled:opacity-40")}>Report</button>
          <button type="button" onClick={() => store.setBlockModalOpen(true)} disabled={!partnerId || partnerDisconnected} className={cn(btnBase, "border border-gray-200 hover:bg-gray-50 disabled:opacity-40")}>Block</button>
          <button type="button" onClick={handleNext} disabled={partnerDisconnected} className={cn(btnBase, "bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-40")}>Next</button>
          <button type="button" onClick={handleEnd} className={cn(btnBase, "bg-gray-100 hover:bg-gray-200")}>End</button>
        </div>
      </div>

      {error && <div className="shrink-0 px-4 py-2 bg-amber-50 border-b border-amber-100 text-amber-800 text-sm">{error}</div>}

      {/* Messages: grows/shrinks with keyboard + orientation; momentum scroll */}
      <div ref={scrollRef} className="scroll-touch flex-1 min-h-0 overflow-y-auto p-3 sm:p-4 space-y-2.5 bg-gray-50">
        {messages.length === 0 && (
          <p className="text-center text-sm text-gray-400 mt-8 px-2">
            Say hello 👋 Keep it respectful — you're chatting with a real person in Bangladesh.
          </p>
        )}
        {messages.map((msg) => {
          const mine = msg.senderId === userId;
          return (
            <div key={msg.id} className={cn("flex", mine ? "justify-end" : "justify-start")}>
              <div className={cn("max-w-[85%] sm:max-w-[75%] px-3.5 py-2.5 rounded-2xl", mine ? "bg-indigo-600 text-white rounded-br-sm" : "bg-white text-gray-900 rounded-bl-sm shadow-sm")}>
                <p className="text-[15px] leading-snug whitespace-pre-wrap break-words">{msg.content}</p>
                <p className={cn("text-[10px] mt-1 flex items-center gap-1.5", mine ? "text-indigo-200" : "text-gray-400")}>
                  <span>{formatTime(msg.createdAt)}</span>
                  {mine && <StatusTicks status={msg.status} />}
                </p>
              </div>
            </div>
          );
        })}
        {typing && <p className="text-xs text-gray-400">Partner is typing…</p>}
        {partnerDisconnected && (
          <p className="text-center text-sm text-gray-500 py-2 px-2">
            Your partner disconnected. Press <strong>Next</strong> to meet someone new.
          </p>
        )}
      </div>

      {/* Composer: 16px input prevents iOS zoom; safe-area padded; textarea grows naturally */}
      <form
        onSubmit={handleSend}
        className="shrink-0 p-2.5 sm:p-3 border-t border-gray-100 flex items-center gap-2 bg-white"
        style={{ paddingBottom: "max(0.625rem, env(safe-area-inset-bottom))" }}
      >
        <label htmlFor="chat-input" className="sr-only">Message</label>
        <input
          id="chat-input"
          autoComplete="off"
          autoCorrect="on"
          enterKeyHint="send"
          value={draft}
          onChange={(e) => { setDraft(e.target.value); if (e.target.value.trim()) emitTyping(true); }}
          onBlur={() => emitTyping(false)}
          placeholder={partnerDisconnected ? "Partner left — press Next" : "Type a message…"}
          disabled={partnerDisconnected || !conversationId}
          maxLength={1000}
          className="flex-1 min-w-0 min-h-[44px] px-3.5 text-base rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-indigo-500 disabled:bg-gray-50"
        />
        <button type="submit" disabled={!draft.trim() || partnerDisconnected || !conversationId} className="shrink-0 min-h-[44px] min-w-[64px] px-4 rounded-xl bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-40 font-medium touch-manipulation">Send</button>
      </form>

      {reportModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="bg-white rounded-t-2xl sm:rounded-2xl p-5 sm:p-6 w-full max-w-md shadow-xl max-h-[92dvh] overflow-y-auto" role="dialog" aria-modal="true" aria-label="Report this user">
            <h3 className="text-lg font-semibold text-gray-900 mb-4">Report this user</h3>
            <div className="space-y-1 mb-4">
              {REPORT_CATEGORIES.map((c) => (
                <label key={c.value} className="flex items-center gap-3 min-h-[44px] px-2 rounded-lg hover:bg-gray-50 cursor-pointer">
                  <input type="radio" name="report-category" checked={reportCategory === c.value} onChange={() => store.setReportCategory(c.value)} className="h-5 w-5 text-indigo-600 shrink-0" />
                  <span className="text-gray-700">{c.label}</span>
                </label>
              ))}
            </div>
            <textarea value={reportDescription} onChange={(e) => store.setReportDescription(e.target.value.slice(0, 1000))} rows={3} placeholder="Additional details (optional)" className="w-full px-3 py-2.5 text-base border border-gray-200 rounded-lg mb-4 focus:outline-none focus:ring-2 focus:ring-indigo-500" />
            {reportError && <p className="text-red-600 text-sm mb-3">{reportError}</p>}
            <div className="flex justify-end gap-2" style={{ paddingBottom: "env(safe-area-inset-bottom)" }}>
              <button type="button" onClick={() => store.setReportModalOpen(false)} className="min-h-[44px] px-4 rounded-lg border border-gray-200 hover:bg-gray-50">Cancel</button>
              <button type="button" onClick={submitReport} className="min-h-[44px] px-4 rounded-lg bg-indigo-600 text-white hover:bg-indigo-700">Submit report</button>
            </div>
          </div>
        </div>
      )}

      {blockModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="bg-white rounded-t-2xl sm:rounded-2xl p-5 sm:p-6 w-full max-w-sm shadow-xl" role="dialog" aria-modal="true" aria-label="Block this user">
            <h3 className="text-lg font-semibold text-gray-900 mb-2">Block this user?</h3>
            <p className="text-gray-600 text-sm mb-5">You'll never be matched with them again, and this conversation will end.</p>
            <div className="flex justify-end gap-2" style={{ paddingBottom: "env(safe-area-inset-bottom)" }}>
              <button type="button" onClick={() => store.setBlockModalOpen(false)} className="min-h-[44px] px-4 rounded-lg border border-gray-200 hover:bg-gray-50">Cancel</button>
              <button type="button" onClick={confirmBlock} className="min-h-[44px] px-4 rounded-lg bg-red-600 text-white hover:bg-red-700">Block</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
