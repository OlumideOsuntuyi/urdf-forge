import { useMemo, useState } from "react";
import { ScrollText } from "lucide-react";
import changelogSource from "../../../CHANGELOG.md?raw";
import { parseChangelog } from "@/core/markdown";
import { CURRENT_VERSION } from "@/app/updates";
import { runCommand } from "@/commands/registry";
import { app } from "@/store/app";
import { MarkdownBlocks } from "../Markdown";
import { Dialog } from "./Dialog";

/** The project's CHANGELOG.md, one release at a time. `whatsNew` opens on this version. */
export function ChangelogDialog({ whatsNew }: { whatsNew?: boolean }) {
  const releases = useMemo(() => parseChangelog(changelogSource), []);
  const initial = Math.max(
    0,
    releases.findIndex((r) => r.version === CURRENT_VERSION),
  );
  const [index, setIndex] = useState(whatsNew ? initial : 0);
  const rel = releases[index];
  return (
    <Dialog
      title={whatsNew ? `What's new in URDF Forge ${CURRENT_VERSION}` : "Changelog"}
      icon={<ScrollText size={18} />}
      wide
      bodyless
      footer={
        <>
          <button className="btn ghost" onClick={() => runCommand("app.checkUpdates")}>
            Check for updates
          </button>
          <span className="grow" />
          <button className="btn primary" onClick={() => app().closeDialog()}>
            Done
          </button>
        </>
      }
    >
      <div className="dialog-nav">
        <nav role="tablist" aria-orientation="vertical">
          {releases.map((r, i) => (
            <button
              key={r.version}
              role="tab"
              aria-selected={i === index}
              onClick={() => setIndex(i)}
            >
              <span className="col" style={{ gap: 0, alignItems: "flex-start" }}>
                <span>
                  {r.version === "Unreleased" ? "In development" : r.version}
                  {r.version === CURRENT_VERSION && (
                    <span className="badge" style={{ marginLeft: 6 }}>
                      installed
                    </span>
                  )}
                </span>
                {r.date && (
                  <span className="muted" style={{ fontSize: "var(--fs-xs)" }}>
                    {r.date}
                  </span>
                )}
              </span>
            </button>
          ))}
        </nav>
        <div className="pane">
          {rel ? <MarkdownBlocks blocks={rel.blocks} /> : <p className="dim">No entries.</p>}
        </div>
      </div>
    </Dialog>
  );
}
