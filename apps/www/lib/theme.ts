/**
 * Shiki theme shared by the docs pipeline and the marketing pages, so code
 * renders identically everywhere on the site.
 */
const LIGHT_EQUIVALENT: Record<string, string> = {
  "#A39DF0": "#5B4FD6", // keywords
  "#7DD3A8": "#0F7B55", // strings
  "#F5B25A": "#A15C00", // numbers, regexps
  "#71717A": "#71717A", // comments
  "#E4E4E7": "#27272A", // function names
  "#8CC4F5": "#1F64B8", // properties, builtins
  "#A1A1AA": "#52525B", // punctuation, constants
  "#F07178": "#C0392B", // invalid
};

export const undologTheme = {
  name: "undolog",
  type: "dark" as const,
  colors: {
    "editor.background": "#141416",
    "editor.foreground": "#E4E4E7",
  },
  tokenColors: [
    { scope: "keyword", settings: { foreground: "#A39DF0" } },
    { scope: "keyword.control", settings: { foreground: "#A39DF0" } },
    { scope: "storage.type", settings: { foreground: "#A39DF0" } },
    { scope: "storage.modifier", settings: { foreground: "#A39DF0" } },
    { scope: "string", settings: { foreground: "#7DD3A8" } },
    { scope: "string.quoted", settings: { foreground: "#7DD3A8" } },
    { scope: "string.regexp", settings: { foreground: "#F5B25A" } },
    { scope: "comment", settings: { foreground: "#71717A", fontStyle: "italic" } },
    { scope: "entity.name.function", settings: { foreground: "#E4E4E7" } },
    { scope: "support.function", settings: { foreground: "#8CC4F5" } },
    { scope: "support.type", settings: { foreground: "#A39DF0" } },
    { scope: "constant.numeric", settings: { foreground: "#F5B25A" } },
    { scope: "constant.language", settings: { foreground: "#A1A1AA" } },
    { scope: "constant.builtin", settings: { foreground: "#A1A1AA" } },
    { scope: "invalid", settings: { foreground: "#F07178" } },
    { scope: "invalid.deprecated", settings: { foreground: "#F07178" } },
    { scope: "entity.other.attribute-name", settings: { foreground: "#8CC4F5" } },
    { scope: "entity.name.tag", settings: { foreground: "#A39DF0" } },
    { scope: "support.type.property-name", settings: { foreground: "#8CC4F5" } },
    { scope: "variable.other.constant", settings: { foreground: "#A1A1AA" } },
    { scope: "punctuation", settings: { foreground: "#A1A1AA" } },
    { scope: "punctuation.definition.tag", settings: { foreground: "#A39DF0" } },
    { scope: "meta.tag", settings: { foreground: "#A39DF0" } },
  ],
};

/**
 * Light counterpart of undologTheme. Colors are darkened so every token keeps
 * at least 4.5:1 contrast on the light code background (#F7F7F9).
 */
export const undologLightTheme = {
  name: "undolog-light",
  type: "light" as const,
  colors: {
    "editor.background": "#F7F7F9",
    "editor.foreground": "#27272A",
  },
  tokenColors: undologTheme.tokenColors.map((rule) => ({
    ...rule,
    settings: {
      ...rule.settings,
      foreground: LIGHT_EQUIVALENT[rule.settings.foreground] ?? "#27272A",
    },
  })),
};
