import fs from "fs";
import path from "path";
import matter from "gray-matter";
import yaml from "js-yaml";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import remarkRehype from "remark-rehype";
import rehypeStringify from "rehype-stringify";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import rehypeSlug from "rehype-slug";
import rehypeAutolinkHeadings from "rehype-autolink-headings";
import rehypePrettyCode, { type Options } from "rehype-pretty-code";
import { undologLightTheme, undologTheme } from "./theme";

const DOCS_ROOT = path.resolve(process.cwd(), "../../docs");

export interface DocHeading {
  id: string;
  text: string;
  level: number;
}

export interface DocPage {
  slug: string;
  title: string;
  description: string;
  contentHtml: string;
  headings: DocHeading[];
  section: string;
  sectionTitle: string;
  next: { slug: string; title: string } | null;
  prev: { slug: string; title: string } | null;
}

export interface SidebarSection {
  dir: string;
  label: string;
  pages: { slug: string; title: string }[];
}

interface SidebarConfig {
  sections: SidebarSection[];
}

let cachedSidebar: SidebarConfig | null = null;
let cachedSlugs: { slug: string; title: string }[] | null = null;

const prettyCodeOptions = {
  theme: { dark: undologTheme as any, light: undologLightTheme as any },
  keepBackground: false,
} satisfies Options;

function readSidebarConfig(): SidebarConfig {
  if (cachedSidebar) return cachedSidebar;

  const rootSidebarPath = path.join(DOCS_ROOT, "_sidebar.json");
  const result: SidebarConfig = fs.existsSync(rootSidebarPath)
    ? JSON.parse(fs.readFileSync(rootSidebarPath, "utf-8"))
    : { sections: [] };

  cachedSidebar = result;
  return result;
}

function readSectionSidebar(sectionDir: string): { slug: string; title: string }[] {
  const sidebarPath = path.join(DOCS_ROOT, sectionDir, "_sidebar.json");
  if (!fs.existsSync(sidebarPath)) return [];
  const config = JSON.parse(fs.readFileSync(sidebarPath, "utf-8"));
  return (config.pages || []).map((p: { slug: string; title: string }) => ({
    slug: sectionDir + (p.slug === "index" ? "" : `/${p.slug}`),
    title: p.title,
  }));
}

function getAllPagesFlat(): { slug: string; title: string }[] {
  if (cachedSlugs) return cachedSlugs;

  const sidebar = readSidebarConfig();
  const pages: { slug: string; title: string }[] = [];
  for (const section of sidebar.sections) {
    const sectionPages = readSectionSidebar(section.dir);
    pages.push(...sectionPages);
  }
  cachedSlugs = pages;
  return pages;
}

export function getSidebar(): SidebarSection[] {
  return readSidebarConfig().sections.map((section) => ({
    ...section,
    pages: readSectionSidebar(section.dir),
  }));
}

function findAndParseDoc(
  slug: string,
): { content: string; data: Record<string, unknown>; dir: string } | null {
  const possiblePaths = [
    path.join(DOCS_ROOT, `${slug}.md`),
    path.join(DOCS_ROOT, `${slug}/README.md`),
    path.join(DOCS_ROOT, `${slug}/index.md`),
  ];

  for (const p of possiblePaths) {
    if (fs.existsSync(p)) {
      const raw = fs.readFileSync(p, "utf-8");
      const parsed = matter(raw, {
        engines: {
          yaml: (str: string) =>
            (yaml.load(str, { schema: yaml.DEFAULT_SCHEMA }) as Record<string, unknown>) || {},
        },
      });
      // Directory of the file relative to the repository root, e.g. "docs/reference/api".
      const dir = path.posix.join("docs", path.relative(DOCS_ROOT, path.dirname(p)).split(path.sep).join("/"));
      return { content: parsed.content, data: parsed.data, dir };
    }
  }
  return null;
}

export async function getDocPage(slug: string): Promise<DocPage | null> {
  const parsed = findAndParseDoc(slug);
  if (!parsed) return null;

  const allPages = getAllPagesFlat();
  const currentIndex = allPages.findIndex((p) => p.slug === slug);

  const section = slug.split("/")[0];
  const sidebar = getSidebar();
  const sectionInfo = sidebar.find((s) => s.dir === section);

  const title = (parsed.data.title as string) || "";
  const description = (parsed.data.description as string) || "";

  const processor = unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkRehype)
    // Sanitize before the plugins below: afterwards it would prefix heading
    // ids with "user-content-" and strip the styles that carry code colors.
    .use(rehypeSanitize, defaultSchema)
    .use(rehypeSlug)
    .use(rehypeAutolinkHeadings, { behavior: "wrap" })
    .use(rehypePrettyCode, prettyCodeOptions)
    .use(rehypeStringify);

  const file = await processor.process(parsed.content);
  let contentHtml = String(file);

  contentHtml = contentHtml.replace(/href="([^"]+)"/g, (match, href: string) => {
    const resolved = resolveDocHref(href, parsed.dir);
    return resolved === href ? match : `href="${resolved}"`;
  });

  const headingRegex = /<h([2-3])\s+id="([^"]+)"[^>]*>(.*?)<\/h[2-3]>/g;
  const headings: DocHeading[] = [];
  let match;
  while ((match = headingRegex.exec(contentHtml)) !== null) {
    let headingText = match[3];
    while (headingText !== (headingText = headingText.replace(/<[^>]*>/g, "")));
    headings.push({
      level: parseInt(match[1]),
      id: match[2],
      text: headingText,
    });
  }

  return {
    slug,
    title,
    description,
    contentHtml,
    headings,
    section,
    sectionTitle: sectionInfo?.label || section,
    next: currentIndex < allPages.length - 1 ? allPages[currentIndex + 1] : null,
    prev: currentIndex > 0 ? allPages[currentIndex - 1] : null,
  };
}

const REPO_URL = "https://github.com/UndoBase/UndoLog";

/**
 * Resolve a relative link written for GitHub. Markdown pages and folders in
 * docs/ become site pages; any other file links to GitHub.
 */
function resolveDocHref(href: string, docDir: string): string {
  if (/^(?:[a-z]+:|\/\/|#|\/)/i.test(href)) return href;

  const hashIndex = href.indexOf("#");
  const target = hashIndex === -1 ? href : href.slice(0, hashIndex);
  const hash = hashIndex === -1 ? "" : href.slice(hashIndex);

  const repoPath = path.posix.normalize(`${docDir}/${target}`);
  const lastSegment = repoPath.replace(/\/$/, "").split("/").pop() ?? "";
  const isSitePage =
    repoPath.startsWith("docs/") && (lastSegment.endsWith(".md") || !lastSegment.includes("."));

  if (!isSitePage) {
    const kind = target.endsWith("/") ? "tree" : "blob";
    return `${REPO_URL}/${kind}/main/${repoPath.replace(/\/$/, "")}${hash}`;
  }

  const page = repoPath
    .replace(/\.md$/, "")
    .replace(/\/(README|index)$/, "")
    .replace(/\/$/, "");
  return `/${page}${hash}`;
}

export async function getAllDocSlugs(): Promise<string[]> {
  return getAllPagesFlat().map((p) => p.slug);
}
