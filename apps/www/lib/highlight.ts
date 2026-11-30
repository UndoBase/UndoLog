import { codeToHtml } from "shiki";
import { undologLightTheme, undologTheme } from "./theme";

export type CodeLang = "python" | "typescript" | "json" | "bash" | "text";

/**
 * Highlight a code sample at build time in both site themes. Pass only
 * source from this repository: the result is inserted as HTML.
 */
export async function highlight(code: string, lang: CodeLang): Promise<string> {
  return codeToHtml(code.trim(), {
    lang,
    themes: { dark: undologTheme, light: undologLightTheme },
    defaultColor: false,
  });
}
