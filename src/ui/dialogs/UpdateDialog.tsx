import { useMemo } from "react";
import { Download, ExternalLink, RefreshCw } from "lucide-react";
import { app } from "@/store/app";
import { parseMarkdown } from "@/core/markdown";
import { formatBytes, RELEASES_URL } from "@/core/release";
import {
  CURRENT_VERSION,
  checkForUpdates,
  downloadUpdate,
  installUpdate,
  skipVersion,
  useUpdates,
} from "@/app/updates";
import { currentOs, openExternal } from "@/platform";
import { MarkdownBlocks } from "../Markdown";
import { Dialog } from "./Dialog";

export function UpdateDialog() {
  const { status, release, asset, progress, error } = useUpdates();
  const notes = useMemo(() => parseMarkdown(release?.notes ?? ""), [release?.notes]);
  const os = currentOs();
  const close = () => app().closeDialog();

  if (!release || status === "checking" || status === "current" || status === "idle") {
    return (
      <Dialog
        title="Updates"
        icon={<RefreshCw size={18} />}
        footer={
          <>
            <button className="btn ghost" onClick={() => openExternal(RELEASES_URL)}>
              <ExternalLink size={14} /> All releases
            </button>
            <span className="grow" />
            <button
              className="btn"
              disabled={status === "checking"}
              onClick={() => checkForUpdates(true)}
            >
              Check again
            </button>
          </>
        }
      >
        <p className="dim" style={{ margin: 0 }}>
          {status === "checking"
            ? "Checking GitHub for a newer release…"
            : status === "error"
              ? `Could not reach GitHub: ${error ?? "unknown error"}.`
              : status === "current" && !release
                ? `No published release on GitHub yet. You have ${CURRENT_VERSION}.`
                : `URDF Forge ${CURRENT_VERSION} is the latest version.`}
        </p>
      </Dialog>
    );
  }

  const installLabel =
    os === "windows"
      ? "Install and restart"
      : os === "macos"
        ? "Open the disk image"
        : "Open the installer";

  return (
    <Dialog
      title={`URDF Forge ${release.version} is available`}
      icon={<Download size={18} />}
      wide
      footer={
        <>
          <button
            className="btn ghost"
            onClick={() => {
              skipVersion(release.version);
              close();
            }}
            disabled={status === "downloading"}
          >
            Skip this version
          </button>
          <span className="grow" />
          <button className="btn ghost" onClick={() => openExternal(release.url || RELEASES_URL)}>
            <ExternalLink size={14} /> Release page
          </button>
          {status === "downloaded" ? (
            <button className="btn primary" onClick={() => installUpdate()}>
              {installLabel}
            </button>
          ) : (
            <button
              className="btn primary"
              disabled={status === "downloading"}
              onClick={() => downloadUpdate()}
            >
              <Download size={14} />
              {asset
                ? os === "android"
                  ? "Download APK"
                  : `Download (${formatBytes(asset.size)})`
                : "Get it from GitHub"}
            </button>
          )}
        </>
      }
    >
      <div className="muted" style={{ fontSize: "var(--fs-sm)" }}>
        You have {CURRENT_VERSION}.
        {release.publishedAt && ` Released ${new Date(release.publishedAt).toLocaleDateString()}.`}
        {asset ? ` Installer: ${asset.name}` : " No installer for this platform in the release."}
      </div>
      {(status === "downloading" || status === "downloaded") && (
        <div className="progress" aria-label="Download progress">
          <div className="bar">
            <span style={{ width: `${progress < 0 ? 100 : Math.round(progress * 100)}%` }} />
          </div>
          <div className="muted" style={{ fontSize: "var(--fs-xs)", marginTop: 4 }}>
            {status === "downloaded"
              ? "Downloaded. Save your work, then install."
              : progress < 0
                ? "Downloading…"
                : `Downloading… ${Math.round(progress * 100)}%`}
          </div>
        </div>
      )}
      {status === "error" && error && (
        <div className="callout warn">
          {error}{" "}
          <button className="link-btn" onClick={() => checkForUpdates(true)}>
            Try again
          </button>
        </div>
      )}
      <div style={{ maxHeight: 380, overflow: "auto" }}>
        {notes.length ? (
          <MarkdownBlocks blocks={notes} />
        ) : (
          <p className="dim">This release has no notes.</p>
        )}
      </div>
    </Dialog>
  );
}
