/**
 * Release logic for the update checker: version comparison and picking the right installer
 * from a GitHub release. Pure functions, so they can be tested without the app runtime.
 */

export const REPO = "OlumideOsuntuyi/urdf-forge";
export const RELEASES_URL = `https://github.com/${REPO}/releases`;
export const LATEST_RELEASE_API = `https://api.github.com/repos/${REPO}/releases/latest`;

export interface ReleaseAsset {
  name: string;
  size: number;
  url: string;
}

export interface ReleaseInfo {
  version: string;
  name: string;
  notes: string;
  url: string;
  publishedAt: string;
  assets: ReleaseAsset[];
}

/** A semantic version split into numbers and an optional pre-release tag. */
interface Parsed {
  nums: [number, number, number];
  pre: string[];
}

function parse(v: string): Parsed | null {
  const m = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/.exec(v.trim());
  if (!m) {
    return null;
  }
  return {
    nums: [Number(m[1]), Number(m[2] ?? 0), Number(m[3] ?? 0)],
    pre: m[4] ? m[4].split(".") : [],
  };
}

/**
 * Compare two versions by Semantic Versioning precedence: negative when a < b, positive when
 * a > b, 0 when equal. A pre-release (1.0.0-beta) sorts before its release (1.0.0).
 * Unparseable versions compare as equal so a malformed tag never triggers an update.
 */
export function compareVersions(a: string, b: string): number {
  const pa = parse(a);
  const pb = parse(b);
  if (!pa || !pb) {
    return 0;
  }
  for (let i = 0; i < 3; i++) {
    if (pa.nums[i] !== pb.nums[i]) {
      return pa.nums[i] - pb.nums[i];
    }
  }
  if (!pa.pre.length || !pb.pre.length) {
    return pb.pre.length - pa.pre.length;
  }
  for (let i = 0; i < Math.max(pa.pre.length, pb.pre.length); i++) {
    const x = pa.pre[i];
    const y = pb.pre[i];
    if (x === undefined) {
      return -1;
    }
    if (y === undefined) {
      return 1;
    }
    const nx = /^\d+$/.test(x);
    const ny = /^\d+$/.test(y);
    if (nx && ny && Number(x) !== Number(y)) {
      return Number(x) - Number(y);
    }
    if (nx !== ny) {
      return nx ? -1 : 1;
    }
    if (x !== y) {
      return x < y ? -1 : 1;
    }
  }
  return 0;
}

export const isNewer = (latest: string, current: string): boolean =>
  compareVersions(latest, current) > 0;

/** Shape of the parts of GitHub's "get the latest release" response that are used. */
interface GitHubRelease {
  tag_name?: string;
  name?: string | null;
  body?: string | null;
  html_url?: string;
  published_at?: string | null;
  draft?: boolean;
  prerelease?: boolean;
  assets?: { name?: string; size?: number; browser_download_url?: string }[];
}

/** Turn a GitHub API release into a ReleaseInfo, or null when it is a draft or malformed. */
export function releaseFromGitHub(json: unknown): ReleaseInfo | null {
  const r = json as GitHubRelease;
  if (!r || typeof r.tag_name !== "string" || r.draft) {
    return null;
  }
  const version = r.tag_name.replace(/^v/, "");
  if (!parse(version)) {
    return null;
  }
  return {
    version,
    name: r.name || `URDF Forge ${r.tag_name}`,
    notes: r.body ?? "",
    url: r.html_url ?? `${RELEASES_URL}/tag/${r.tag_name}`,
    publishedAt: r.published_at ?? "",
    assets: (r.assets ?? [])
      .filter((a) => a.name && a.browser_download_url?.startsWith("https://github.com/"))
      .map((a) => ({ name: a.name!, size: a.size ?? 0, url: a.browser_download_url! })),
  };
}

export type Os = "windows" | "macos" | "linux" | "android" | "ios" | string;

const ARCH_WORDS: Record<string, string[]> = {
  x86_64: ["x64", "x86_64", "amd64"],
  aarch64: ["aarch64", "arm64"],
  arm: ["armv7", "arm"],
  x86: ["x86", "i686", "i386"],
};

/**
 * The installer to download for this platform, in order of preference:
 * Windows: the NSIS setup.exe, then the MSI. macOS: the .dmg for this CPU.
 * Linux: the AppImage (updates without a package manager), then .deb, then .rpm.
 * Android: the universal release APK. Returns null when nothing fits (open the release page).
 */
export function pickAsset(assets: ReleaseAsset[], os: Os, arch: string): ReleaseAsset | null {
  const words = ARCH_WORDS[arch] ?? [arch];
  const lower = (a: ReleaseAsset) => a.name.toLowerCase();
  const forArch = (list: ReleaseAsset[]) => {
    const match = list.filter((a) => words.some((w) => archToken(lower(a), w)));
    return match.length ? match : list.filter((a) => !hasAnyArch(lower(a)));
  };
  const byExt = (...exts: string[]) => {
    for (const ext of exts) {
      const hit = forArch(assets.filter((a) => lower(a).endsWith(ext)))[0];
      if (hit) {
        return hit;
      }
    }
    return null;
  };
  switch (os) {
    case "windows":
      return byExt("-setup.exe", ".msi");
    case "macos":
      return byExt(".dmg");
    case "linux":
      return byExt(".appimage", ".deb", ".rpm");
    case "android":
      return (
        assets.find((a) => /universal.*release.*\.apk$/i.test(a.name)) ??
        assets.find((a) => /release.*\.apk$/i.test(a.name) && !/unsigned/i.test(a.name)) ??
        null
      );
    default:
      return null;
  }
}

/** Whether an architecture word appears as its own token (so "x86" does not match "x86_64"). */
function archToken(name: string, word: string): boolean {
  return new RegExp(`(^|[^a-z0-9])${word}(?![a-z0-9]|_64)`).test(name);
}

function hasAnyArch(name: string): boolean {
  return Object.values(ARCH_WORDS)
    .flat()
    .some((w) => archToken(name, w));
}

export function formatBytes(n: number): string {
  if (n >= 1024 * 1024) {
    return `${(n / 1024 / 1024).toFixed(1)} MB`;
  }
  if (n >= 1024) {
    return `${Math.round(n / 1024)} KB`;
  }
  return `${n} B`;
}

/** Hours between automatic checks. */
export const CHECK_INTERVAL_HOURS = 20;

/** Whether an automatic check is due, given the time of the last one (ms since epoch). */
export function checkDue(lastCheck: number, now: number): boolean {
  return !lastCheck || now - lastCheck > CHECK_INTERVAL_HOURS * 3600 * 1000 || now < lastCheck;
}
