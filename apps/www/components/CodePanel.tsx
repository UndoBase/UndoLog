import CopyButton from "./CopyButton";
import { highlight, type CodeLang } from "@/lib/highlight";

interface CodePanelProps {
  /** Source from this repository; the highlighted HTML is not sanitized. */
  code: string;
  lang: CodeLang;
  /** Panel header, usually a file name or a command. */
  label: string;
  copyable?: boolean;
}

/** CodePanel: a code sample highlighted on the server at build time. */
export default async function CodePanel({ code, lang, label, copyable = false }: CodePanelProps) {
  const html = await highlight(code, lang);
  return (
    <div className="mk-code">
      <div className="mk-code-head">
        <span>{label}</span>
        {copyable && <CopyButton code={code.trim()} className="mk-copy" />}
      </div>
      <div dangerouslySetInnerHTML={{ __html: html }} />
    </div>
  );
}
