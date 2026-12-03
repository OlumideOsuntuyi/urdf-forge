/**
 * Update checker. Asks GitHub for the latest published release, compares it with this build and
 * downloads the installer for this platform. Requests go through the Tauri HTTP plugin; the
 * hosts are allow-listed in src-tauri/capabilities/default.json.
 */
import { create } from "zustand";
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import { appCacheDir, join } from "@tauri-apps/api/path";
import { mkdir, writeFile } from "@tauri-apps/plugin-fs";
import { arch as osArch } from "@tauri-apps/plugin-os";
import { invoke } from "@tauri-apps/api/core";
import { openPath } from "@tauri-apps/plugin-opener";
import {
  LATEST_RELEASE_API,
  RELEASES_URL,
  checkDue,
  isNewer,
  pickAsset,
  releaseFromGitHub,
  type ReleaseAsset,
  type ReleaseInfo,
} from "@/core/release";
import { currentOs, isTauri, openExternal, openFolder } from "@/platform";
import { useSettings } from "@/store/settings";
import { app } from "@/store/app";

export const CURRENT_VERSION = __APP_VERSION__;

export type UpdateStatus =
  "idle" | "checking" | "current" | "available" | "downloading" | "downloaded" | "error";

interface UpdateState {
  status: UpdateStatus;
  release: ReleaseInfo | null;
  asset: ReleaseAsset | null;
  /** Download progress, 0..1, or -1 when the size is unknown. */
  progress: number;
  /** Where the installer was saved. */
  file: string | null;
  error: string | null;
}

export const useUpdates = create<UpdateState>()(() => ({
  status: "idle",
  release: null,
  asset: null,
  progress: 0,
  file: null,
  error: null,
}));

const setState = (p: Partial<UpdateState>) => useUpdates.setState(p);

function platformArch(): string {
  try {
    return osArch();
  } catch {
    return "x86_64";
  }
}

/**
 * Ask GitHub for the latest release. `manual` checks always run and always report the result;
 * automatic checks respect the interval and the "skip this version" choice and stay silent
 * unless there is something new.
 */
export async function checkForUpdates(manual = false): Promise<ReleaseInfo | null> {
  if (!isTauri()) {
    return null;
  }
  const settings = useSettings.getState();
  if (!manual && (!settings.autoCheckUpdates || !checkDue(settings.lastUpdateCheck, Date.now()))) {
    return null;
  }
  const status = useUpdates.getState().status;
  if (status === "checking" || status === "downloading") {
    return useUpdates.getState().release;
  }
  setState({ status: "checking", error: null });
  try {
    const r = await tauriFetch(LATEST_RELEASE_API, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "URDF-Forge-Updater" },
    });
    if (r.status === 404) {
      // No published release yet (drafts are not visible to the API).
      settings.update({ lastUpdateCheck: Date.now() });
      setState({ status: "current", release: null });
      if (manual) {
        notify("No published release found on GitHub yet.");
      }
      return null;
    }
    if (!r.ok) {
      throw new Error(
        r.status === 403 ? "GitHub rate limit reached; try again later" : `HTTP ${r.status}`,
      );
    }
    const release = releaseFromGitHub(await r.json());
    settings.update({ lastUpdateCheck: Date.now() });
    if (!release || !isNewer(release.version, CURRENT_VERSION)) {
      setState({ status: "current", release });
      if (manual) {
        notify(`URDF Forge ${CURRENT_VERSION} is the latest version.`, "success");
      }
      return null;
    }
    const asset = pickAsset(release.assets, currentOs(), platformArch());
    setState({ status: "available", release, asset });
    if (manual || settings.skippedVersion !== release.version) {
      app().openDialog("update");
    }
    return release;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    setState({ status: "error", error: msg });
    if (manual) {
      notify(`Could not check for updates: ${msg}`, "error");
    }
    return null;
  }
}

/** A toast, unless the update dialog is open and already says it. */
function notify(text: string, tone: "info" | "success" | "error" = "info") {
  if (app().dialog?.id !== "update") {
    app().toast(text, tone);
  }
}

/** Download the installer with progress. Returns the saved path. */
export async function downloadUpdate(): Promise<string | null> {
  const { asset, release } = useUpdates.getState();
  if (!release) {
    return null;
  }
  if (!asset) {
    // Nothing built for this platform: the release page lists what there is.
    await openExternal(release.url || RELEASES_URL);
    return null;
  }
  if (currentOs() === "android") {
    // Android installs APKs through the browser's download and the package installer.
    await openExternal(asset.url);
    return null;
  }
  setState({ status: "downloading", progress: asset.size ? 0 : -1, error: null });
  try {
    const r = await tauriFetch(asset.url, { headers: { "User-Agent": "URDF-Forge-Updater" } });
    if (!r.ok) {
      throw new Error(`HTTP ${r.status}`);
    }
    const total = Number(r.headers.get("content-length")) || asset.size;
    const bytes = await readWithProgress(r, total, (p) => setState({ progress: p }));
    if (asset.size && bytes.length !== asset.size) {
      throw new Error(`the download is incomplete (${bytes.length} of ${asset.size} bytes)`);
    }
    const dir = await join(await appCacheDir(), "updates");
    await mkdir(dir, { recursive: true });
    const file = await join(dir, asset.name.replace(/[^A-Za-z0-9_.-]/g, "_"));
    await writeFile(file, bytes);
    setState({ status: "downloaded", file, progress: 1 });
    return file;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    setState({ status: "error", error: `Download failed: ${msg}` });
    return null;
  }
}

async function readWithProgress(
  r: Response,
  total: number,
  onProgress: (p: number) => void,
): Promise<Uint8Array> {
  if (!r.body) {
    return new Uint8Array(await r.arrayBuffer());
  }
  const reader = r.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  let lastReport = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    chunks.push(value);
    received += value.length;
    // Report at most every 1% so the dialog does not re-render for every chunk.
    if (total > 0 && received - lastReport > total / 100) {
      lastReport = received;
      onProgress(Math.min(1, received / total));
    }
  }
  const out = new Uint8Array(received);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out;
}

/**
 * Start the installer. On Windows the setup program replaces this app, so the app quits after
 * starting it. On macOS the disk image opens for dragging into Applications; on Linux the
 * package opens in the system's installer, and an AppImage is shown in its folder.
 */
export async function installUpdate(): Promise<void> {
  const { file } = useUpdates.getState();
  if (!file) {
    return;
  }
  if (app().dirty && !confirm("Install the update now? Unsaved changes will be lost.")) {
    return;
  }
  const os = currentOs();
  if (/\.appimage$/i.test(file)) {
    await openFolder(file.replace(/[\\/][^\\/]+$/, ""));
    app().toast("Replace your AppImage with the downloaded one and make it executable.");
    return;
  }
  await openPath(file);
  if (os === "windows") {
    await invoke("quit_app");
  }
}

export function skipVersion(version: string) {
  useSettings.getState().update({ skippedVersion: version });
}
