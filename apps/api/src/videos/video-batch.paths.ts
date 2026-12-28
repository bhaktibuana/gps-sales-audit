import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";

interface WorkspacePackageJson {
  name?: string;
  workspaces?: string[];
}

/**
 * Resolve the monorepo root even when an npm workspace script runs with
 * apps/api as process.cwd(). This keeps API uploads, batch manifests and
 * Docker bind-independent local storage in one predictable location.
 */
export function getProjectRoot(): string {
  let current = resolve(process.cwd());

  for (let depth = 0; depth < 10; depth += 1) {
    const packageJsonPath = join(current, "package.json");
    if (existsSync(packageJsonPath)) {
      try {
        const packageJson = JSON.parse(readFileSync(packageJsonPath, "utf8")) as WorkspacePackageJson;
        if (
          packageJson.name === "gps-sales-audit" &&
          Array.isArray(packageJson.workspaces) &&
          packageJson.workspaces.includes("apps/api")
        ) {
          return current;
        }
      } catch {
        // Continue walking upward if this package.json is malformed or unrelated.
      }
    }

    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }

  return resolve(process.cwd());
}

export function getAppStorageRoot(): string {
  const configured = process.env.APP_DATA_DIR?.trim();
  if (!configured) return join(getProjectRoot(), "storage");
  return isAbsolute(configured)
    ? resolve(configured)
    : resolve(getProjectRoot(), configured);
}

export function getVideoIncomingDirectory(): string {
  const directory = resolve(getAppStorageRoot(), "incoming");
  mkdirSync(directory, { recursive: true });
  return directory;
}
