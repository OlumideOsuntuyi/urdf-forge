/**
 * A small Markdown reader for the changelog and release notes: headings, paragraphs, bullet
 * lists (with wrapped continuation lines) and inline code, bold, italics, links and <kbd>.
 * It builds plain data, which the UI turns into elements, so no HTML from a release note is
 * ever injected into the page.
 */

export type Block =
  | { type: "heading"; level: number; text: string }
  | { type: "paragraph"; text: string }
  | { type: "list"; items: string[] }
  | { type: "code"; text: string };

export type Inline =
  | { type: "text"; text: string }
  | { type: "code"; text: string }
  | { type: "bold"; text: string }
  | { type: "em"; text: string }
  | { type: "kbd"; text: string }
  | { type: "link"; text: string; href: string };

export function parseMarkdown(src: string): Block[] {
  const lines = src.replace(/\r\n?/g, "\n").split("\n");
  // Reference-style link definitions ("[0.2.0]: https://...") are dropped from the output.
  const refs = new Set<string>();
  for (const l of lines) {
    const m = /^\[([^\]]+)\]:\s*\S+/.exec(l);
    if (m) {
      refs.add(m[1]);
    }
  }
  const blocks: Block[] = [];
  let para: string[] = [];
  let list: string[] | null = null;
  const flush = () => {
    if (para.length) {
      blocks.push({ type: "paragraph", text: para.join(" ") });
      para = [];
    }
    if (list) {
      blocks.push({ type: "list", items: list });
      list = null;
    }
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\[([^\]]+)\]:\s*\S+/.test(line)) {
      continue;
    }
    if (/^```/.test(line)) {
      flush();
      const body: string[] = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i])) {
        body.push(lines[i]);
        i++;
      }
      blocks.push({ type: "code", text: body.join("\n") });
      continue;
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      flush();
      const text = h[2].replace(/\[([^\]]+)\]/g, (all, k: string) => (refs.has(k) ? k : all));
      blocks.push({ type: "heading", level: h[1].length, text });
      continue;
    }
    const li = /^\s{0,3}[-*+]\s+(.*)$/.exec(line);
    if (li) {
      if (para.length) {
        flush();
      }
      list ??= [];
      list.push(li[1]);
      continue;
    }
    if (!line.trim()) {
      flush();
      continue;
    }
    if (list && /^\s+\S/.test(line)) {
      list[list.length - 1] += ` ${line.trim()}`;
      continue;
    }
    if (list) {
      flush();
    }
    para.push(line.trim());
  }
  flush();
  return blocks;
}

const INLINE =
  /(`[^`]+`)|(\*\*[^*]+\*\*)|(<kbd>[^<]*<\/kbd>)|(\[[^\]]+\]\([^)\s]+\))|(\*[^*\s][^*]*\*|_[^_\s][^_]*_)/g;

export function parseInline(text: string): Inline[] {
  const out: Inline[] = [];
  let last = 0;
  for (const m of text.matchAll(INLINE)) {
    const at = m.index ?? 0;
    if (at > last) {
      out.push({ type: "text", text: text.slice(last, at) });
    }
    const s = m[0];
    if (m[1]) {
      out.push({ type: "code", text: s.slice(1, -1) });
    } else if (m[2]) {
      out.push({ type: "bold", text: s.slice(2, -2) });
    } else if (m[3]) {
      out.push({ type: "kbd", text: s.slice(5, -6) });
    } else if (m[4]) {
      const lm = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(s)!;
      out.push({ type: "link", text: lm[1], href: lm[2] });
    } else {
      out.push({ type: "em", text: s.slice(1, -1) });
    }
    last = at + s.length;
  }
  if (last < text.length) {
    out.push({ type: "text", text: text.slice(last) });
  }
  return out;
}

export interface ChangelogRelease {
  /** "Unreleased" or a version such as "0.2.0". */
  version: string;
  date: string;
  blocks: Block[];
}

/** Split a Keep a Changelog file into its releases, newest first, dropping empty sections. */
export function parseChangelog(src: string): ChangelogRelease[] {
  const out: ChangelogRelease[] = [];
  let cur: ChangelogRelease | null = null;
  for (const b of parseMarkdown(src)) {
    if (b.type === "heading" && b.level === 2) {
      const m = /^\[?([^\]\s]+)\]?(?:\s*-\s*(.+))?$/.exec(b.text.trim());
      cur = { version: m?.[1] ?? b.text, date: m?.[2] ?? "", blocks: [] };
      out.push(cur);
      continue;
    }
    if (cur) {
      cur.blocks.push(b);
    }
  }
  return out.filter((r) => r.blocks.some((b) => b.type !== "heading"));
}
