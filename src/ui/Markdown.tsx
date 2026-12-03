import { Fragment } from "react";
import { parseInline, type Block } from "@/core/markdown";
import { openExternal } from "@/platform";

export function InlineText({ text }: { text: string }) {
  return (
    <>
      {parseInline(text).map((t, i) => {
        switch (t.type) {
          case "code":
            return <code key={i}>{t.text}</code>;
          case "bold":
            return <b key={i}>{t.text}</b>;
          case "em":
            return <i key={i}>{t.text}</i>;
          case "kbd":
            return <kbd key={i}>{t.text}</kbd>;
          case "link":
            return (
              <a
                key={i}
                href={t.href}
                onClick={(e) => {
                  e.preventDefault();
                  if (/^https:\/\//.test(t.href)) {
                    void openExternal(t.href);
                  }
                }}
              >
                {t.text}
              </a>
            );
          default:
            return <Fragment key={i}>{t.text}</Fragment>;
        }
      })}
    </>
  );
}

/** Render parsed Markdown blocks. Headings are shifted down so they sit under a dialog title. */
export function MarkdownBlocks({ blocks, shift = 1 }: { blocks: Block[]; shift?: number }) {
  return (
    <div className="markdown">
      {blocks.map((b, i) => {
        if (b.type === "heading") {
          const level = Math.min(6, b.level + shift);
          const H = `h${level}` as "h3";
          return (
            <H key={i}>
              <InlineText text={b.text} />
            </H>
          );
        }
        if (b.type === "list") {
          return (
            <ul key={i}>
              {b.items.map((it, k) => (
                <li key={k}>
                  <InlineText text={it} />
                </li>
              ))}
            </ul>
          );
        }
        if (b.type === "code") {
          return <pre key={i}>{b.text}</pre>;
        }
        return (
          <p key={i}>
            <InlineText text={b.text} />
          </p>
        );
      })}
    </div>
  );
}
