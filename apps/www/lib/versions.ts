import fs from "fs";
import path from "path";

const REPO_ROOT = path.resolve(process.cwd(), "../..");

export interface SdkVersions {
  python: string;
  typescript: string;
}

/** Read the SDK versions from their package manifests at build time. */
export function getSdkVersions(): SdkVersions {
  const pyproject = fs.readFileSync(path.join(REPO_ROOT, "sdks/undolog-py/pyproject.toml"), "utf-8");
  const pyMatch = pyproject.match(/^version\s*=\s*"([^"]+)"/m);
  if (!pyMatch) {
    throw new Error("sdks/undolog-py/pyproject.toml has no project version");
  }

  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "sdks/undolog-ts/package.json"), "utf-8"));
  if (typeof pkg.version !== "string") {
    throw new Error("sdks/undolog-ts/package.json has no version");
  }

  return { python: pyMatch[1], typescript: pkg.version };
}
