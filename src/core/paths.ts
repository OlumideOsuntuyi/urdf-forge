/**
 * Rules for names that become paths or code in an exported package. Project files and plugins
 * can carry any string, so these are checked when a project loads and again before export.
 */

/** ROS package names (REP 144). The validator reports names that break it. */
export const PACKAGE_NAME = /^[a-z][a-z0-9_]*$/;

/**
 * What export insists on: the name becomes the top folder and is pasted into the launch files,
 * so only letters, digits and underscores. Capitals break REP 144 but are harmless here.
 */
export const EXPORTABLE_PACKAGE_NAME = /^[A-Za-z][A-Za-z0-9_]*$/;

/** One folder name inside the package, as the inspector allows. */
const DIR_NAME = /^[A-Za-z0-9_-]+$/;

/** One file name: no separators, and it cannot start with a dot. */
const FILE_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;

export const isSafeDirName = (s: unknown): s is string => typeof s === "string" && DIR_NAME.test(s);

export const isSafeFileName = (s: unknown): s is string =>
  typeof s === "string" && FILE_NAME.test(s) && !s.includes("..");

/** The mesh folder, cleaned the same way the inspector cleans it. */
export function cleanDirName(s: unknown, fallback = "meshes"): string {
  const t = String(s ?? "")
    .trim()
    .replace(/[^A-Za-z0-9_-]/g, "_");
  return t && DIR_NAME.test(t) ? t : fallback;
}

/** A file name from its last path segment, with unsafe characters replaced. */
export function cleanFileName(s: unknown, fallback: string): string {
  const last =
    String(s ?? "")
      .split(/[\\/]/)
      .pop() ?? "";
  const t = last
    .replace(/[^A-Za-z0-9_.-]/g, "_")
    .replace(/\.{2,}/g, ".")
    .replace(/^[.-]+/, "");
  return isSafeFileName(t) ? t : fallback;
}

/** A relative path inside the package: segments that are safe names, joined by "/". */
export function isSafeRelativePath(p: string): boolean {
  const parts = p.split("/");
  return (
    parts.length > 0 &&
    parts.slice(0, -1).every(isSafeDirName) &&
    isSafeFileName(parts[parts.length - 1])
  );
}
