import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseChangelog, parseInline, parseMarkdown } from "../src/core/markdown";

describe("markdown", () => {
  it("reads headings, lists with wrapped lines and paragraphs", () => {
    const b = parseMarkdown("# Title\n\nSome text\non two lines.\n\n- one\n  continued\n- two\n");
    expect(b).toEqual([
      { type: "heading", level: 1, text: "Title" },
      { type: "paragraph", text: "Some text on two lines." },
      { type: "list", items: ["one continued", "two"] },
    ]);
  });

  it("parses inline code, bold, links and kbd without HTML", () => {
    const i = parseInline(
      "Press <kbd>W</kbd> to use `xacro` with **care**, see [docs](https://x.y/z).",
    );
    expect(i.map((t) => t.type)).toEqual([
      "text",
      "kbd",
      "text",
      "code",
      "text",
      "bold",
      "text",
      "link",
      "text",
    ]);
    expect(parseInline("<script>alert(1)</script>")).toEqual([
      { type: "text", text: "<script>alert(1)</script>" },
    ]);
  });

  it("splits the project changelog into releases", () => {
    const rels = parseChangelog(readFileSync("CHANGELOG.md", "utf8"));
    const versions = rels.map((r) => r.version);
    expect(versions).toContain("0.2.0");
    expect(versions).toContain("0.1.0");
    const r02 = rels.find((r) => r.version === "0.2.0")!;
    expect(r02.date).toBe("2026-11-10");
    expect(r02.blocks.some((b) => b.type === "list")).toBe(true);
    // Link reference definitions are not shown as text.
    expect(JSON.stringify(rels)).not.toContain("compare/v0.2.0");
  });
});
