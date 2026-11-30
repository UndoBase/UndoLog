"use client";

import { useState } from "react";

/**
 * CopyButton: copies a code sample to the clipboard and confirms briefly.
 */
export default function CopyButton({ code, className }: { code: string; className?: string }) {
  const [copied, setCopied] = useState(false);

  return (
    <button
      type="button"
      className={`${className ?? ""} ${copied ? "copied" : ""}`}
      aria-label={copied ? "Copied" : "Copy code"}
      onClick={() => {
        navigator.clipboard.writeText(code).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        });
      }}
    >
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d={copied ? "M20 6L9 17l-5-5" : "M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z"} />
      </svg>
      <span>{copied ? "Copied" : "Copy"}</span>
    </button>
  );
}
