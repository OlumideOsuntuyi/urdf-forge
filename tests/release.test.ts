import { describe, expect, it } from "vitest";
import {
  checkDue,
  compareVersions,
  isNewer,
  pickAsset,
  releaseFromGitHub,
  type ReleaseAsset,
} from "../src/core/release";

const asset = (name: string): ReleaseAsset => ({
  name,
  size: 1,
  url: `https://github.com/OlumideOsuntuyi/urdf-forge/releases/download/v0.3.0/${name}`,
});

// The names tauri-action and the Android job give release files.
const ASSETS = [
  "URDF.Forge_0.3.0_x64-setup.exe",
  "URDF.Forge_0.3.0_x64_en-US.msi",
  "URDF.Forge_0.3.0_aarch64.dmg",
  "URDF.Forge_0.3.0_x64.dmg",
  "URDF.Forge_0.3.0_amd64.AppImage",
  "URDF.Forge_0.3.0_amd64.deb",
  "URDF.Forge-0.3.0-1.x86_64.rpm",
  "urdf-forge-v0.3.0-app-universal-release.apk",
].map(asset);

describe("version comparison", () => {
  it("orders by semantic version", () => {
    expect(isNewer("0.3.0", "0.2.0")).toBe(true);
    expect(isNewer("v0.10.0", "0.9.9")).toBe(true);
    expect(isNewer("0.2.0", "0.2.0")).toBe(false);
    expect(isNewer("0.2.0", "0.3.0")).toBe(false);
    expect(compareVersions("1.0", "1.0.0")).toBe(0);
  });

  it("puts pre-releases before their release", () => {
    expect(isNewer("1.0.0", "1.0.0-beta.2")).toBe(true);
    expect(isNewer("1.0.0-beta.10", "1.0.0-beta.2")).toBe(true);
    expect(isNewer("1.0.0-alpha", "1.0.0-beta")).toBe(false);
  });

  it("never updates to a malformed tag", () => {
    expect(isNewer("nightly", "0.2.0")).toBe(false);
  });
});

describe("GitHub releases", () => {
  it("reads the latest-release response", () => {
    const r = releaseFromGitHub({
      tag_name: "v0.3.0",
      name: "URDF Forge v0.3.0",
      body: "## Added\n- Things",
      html_url: "https://github.com/OlumideOsuntuyi/urdf-forge/releases/tag/v0.3.0",
      published_at: "2026-12-01T10:00:00Z",
      assets: [
        { name: "a.exe", size: 5, browser_download_url: "https://github.com/x/a.exe" },
        { name: "evil.exe", size: 5, browser_download_url: "https://example.com/evil.exe" },
      ],
    });
    expect(r?.version).toBe("0.3.0");
    expect(r?.assets.map((a) => a.name)).toEqual(["a.exe"]);
  });

  it("ignores drafts and junk", () => {
    expect(releaseFromGitHub({ tag_name: "v1.0.0", draft: true })).toBeNull();
    expect(releaseFromGitHub({ message: "Not Found" })).toBeNull();
    expect(releaseFromGitHub(null)).toBeNull();
  });

  it("picks the installer for each platform", () => {
    expect(pickAsset(ASSETS, "windows", "x86_64")?.name).toBe("URDF.Forge_0.3.0_x64-setup.exe");
    expect(pickAsset(ASSETS, "macos", "aarch64")?.name).toBe("URDF.Forge_0.3.0_aarch64.dmg");
    expect(pickAsset(ASSETS, "macos", "x86_64")?.name).toBe("URDF.Forge_0.3.0_x64.dmg");
    expect(pickAsset(ASSETS, "linux", "x86_64")?.name).toBe("URDF.Forge_0.3.0_amd64.AppImage");
    expect(pickAsset(ASSETS, "android", "aarch64")?.name).toBe(
      "urdf-forge-v0.3.0-app-universal-release.apk",
    );
    expect(pickAsset(ASSETS, "linux", "aarch64")).toBeNull();
    expect(pickAsset(ASSETS, "ios", "aarch64")).toBeNull();
  });

  it("falls back to the MSI and to architecture-neutral files", () => {
    expect(pickAsset([asset("URDF.Forge_0.3.0_x64_en-US.msi")], "windows", "x86_64")?.name).toBe(
      "URDF.Forge_0.3.0_x64_en-US.msi",
    );
    expect(pickAsset([asset("URDF.Forge_universal.dmg")], "macos", "aarch64")?.name).toBe(
      "URDF.Forge_universal.dmg",
    );
  });

  it("checks at most once per interval", () => {
    const now = Date.now();
    expect(checkDue(0, now)).toBe(true);
    expect(checkDue(now - 3600_000, now)).toBe(false);
    expect(checkDue(now - 25 * 3600_000, now)).toBe(true);
  });
});
