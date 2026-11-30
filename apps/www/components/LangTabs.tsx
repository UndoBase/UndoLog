"use client";

import { useId, useState, type ReactNode } from "react";

interface LangTab {
  label: string;
  content: ReactNode;
}

/**
 * LangTabs: switches between equivalent code samples. Panels are
 * server-rendered and share one grid cell, so switching keeps the layout.
 */
export default function LangTabs({ tabs }: { tabs: LangTab[] }) {
  const [active, setActive] = useState(0);
  const id = useId();

  return (
    <div className="lang-tabs">
      <div className="lang-tabs-list" role="tablist" aria-label="Language">
        {tabs.map((tab, i) => (
          <button
            key={tab.label}
            type="button"
            role="tab"
            id={`${id}-tab-${i}`}
            aria-selected={i === active}
            aria-controls={`${id}-panel-${i}`}
            tabIndex={i === active ? 0 : -1}
            className={`lang-tab ${i === active ? "active" : ""}`}
            onClick={() => setActive(i)}
            onKeyDown={(e) => {
              if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
              const next = (active + (e.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length;
              setActive(next);
              document.getElementById(`${id}-tab-${next}`)?.focus();
            }}
          >
            {tab.label}
          </button>
        ))}
      </div>
      <div className="lang-tabs-panels">
        {tabs.map((tab, i) => (
          <div
            key={tab.label}
            role="tabpanel"
            id={`${id}-panel-${i}`}
            aria-labelledby={`${id}-tab-${i}`}
            data-active={i === active}
          >
            {tab.content}
          </div>
        ))}
      </div>
    </div>
  );
}
