import type { Metadata } from "next";
import "./globals.css";

const description =
  "UndoLog journals every AI agent tool call before it runs, rolls back completed steps when a later one fails, and holds irreversible actions for human approval. Open source, Apache-2.0.";

export const metadata: Metadata = {
  metadataBase: new URL("https://undolog.undobase.com"),
  title: {
    default: "UndoLog: rollback and approval gates for AI agent tool calls",
    template: "%s | UndoLog",
  },
  description,
  openGraph: {
    title: "UndoLog: rollback and approval gates for AI agent tool calls",
    description,
    url: "https://undolog.undobase.com",
    siteName: "UndoLog",
    type: "website",
  },
};

// Sets the theme before first paint: ?theme=, then the saved choice, then the OS.
const THEME_SCRIPT = `(function(){try{var q=new URLSearchParams(location.search).get("theme");var t=q==="light"||q==="dark"?q:localStorage.getItem("undolog-theme");if(t!=="light"&&t!=="dark"){t=matchMedia("(prefers-color-scheme: light)").matches?"light":"dark"}document.documentElement.dataset.theme=t}catch(e){}})();`;

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" data-theme="dark" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
        <link
          href="https://fonts.googleapis.com/css2?family=Geist:wght@400;500;600&family=Geist+Mono:wght@400;500&display=swap"
          rel="stylesheet"
        />
        <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
      </head>
      <body>{children}</body>
    </html>
  );
}
