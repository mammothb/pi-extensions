import { accessSync, constants, readdirSync, statSync } from "node:fs";
import { delimiter, join } from "node:path";

/** Raised when the `mm` binary cannot be located. */
export class MmBinaryNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MmBinaryNotFoundError";
  }
}

export const MM_INSTALL_HINT =
  "Install with: cargo install mm-cli\nOr set MM_CLI_PATH to the mm binary location.";

/**
 * A candidate is usable when it is a regular file that we can execute.
 *
 * POSIX requires the execute bit — the same rule `which` applies, so a
 * non-executable file earlier on PATH cannot shadow a working binary later
 * on it. Windows has no execute bit; there, being a regular file is enough.
 */
const isExecutableFile = (
  candidate: string,
  platform: NodeJS.Platform,
): boolean => {
  try {
    if (!statSync(candidate).isFile()) {
      return false;
    }
    if (platform !== "win32") {
      accessSync(candidate, constants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
};

const isPathLike = (value: string): boolean =>
  value.includes("/") || value.includes("\\");

/** Extensions probed on Windows, in addition to the bare name. */
const windowsExtensions = (env: NodeJS.ProcessEnv): string[] => {
  const raw = env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD";
  return raw
    .split(";")
    .map((ext) => ext.trim())
    .filter(Boolean);
};

/** Find a file in a directory, honouring Windows' case-insensitive lookup. */
const findInDir = (
  dir: string,
  name: string,
  platform: NodeJS.Platform,
): string | null => {
  const candidate = join(dir, name);
  if (isExecutableFile(candidate, platform)) {
    return candidate;
  }
  if (platform !== "win32") {
    return null;
  }
  try {
    for (const entry of readdirSync(dir)) {
      if (entry.toLowerCase() === name.toLowerCase()) {
        const match = join(dir, entry);
        if (isExecutableFile(match, platform)) {
          return match;
        }
      }
    }
  } catch {
    // unreadable directory — skip
  }
  return null;
};

/** Look up a command name in PATH. Cross-platform, no subprocess needed. */
const lookupOnPath = (
  command: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): string | null => {
  const pathValue = env.PATH ?? env.Path ?? "";
  // POSIX: an empty PATH component means the current directory. Keep that
  // search location instead of dropping it — execvp (and the old `which`
  // based lookup) resolve it the same way.
  const dirs = pathValue
    .split(delimiter)
    .map((dir) => (dir === "" ? "." : dir));
  const names =
    platform === "win32"
      ? [command, ...windowsExtensions(env).map((ext) => `${command}${ext}`)]
      : [command];

  for (const dir of dirs) {
    for (const name of names) {
      const found = findInDir(dir, name, platform);
      if (found) {
        return found;
      }
    }
  }
  return null;
};

export interface MmBinaryLookup {
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
}

/**
 * Resolve the `mm` binary path, or `null` when it is not installed.
 *
 * Order: `MM_CLI_PATH` (explicit path or command name), then `PATH` lookup.
 * The lookup is done in-process — the previous implementation shelled out to
 * `which`, which does not exist on Windows.
 */
export const resolveMmBinary = ({
  env,
  platform,
}: MmBinaryLookup): string | null => {
  const explicit = env.MM_CLI_PATH?.trim();
  if (explicit) {
    if (!isPathLike(explicit)) {
      return lookupOnPath(explicit, env, platform);
    }
    return isExecutableFile(explicit, platform) ? explicit : null;
  }
  return lookupOnPath("mm", env, platform);
};

/**
 * Resolve the `mm` binary path or throw {@link MmBinaryNotFoundError}.
 */
export const requireMmBinary = (options?: Partial<MmBinaryLookup>): string => {
  const resolved = resolveMmBinary({
    env: options?.env ?? process.env,
    platform: options?.platform ?? process.platform,
  });
  if (!resolved) {
    throw new MmBinaryNotFoundError(`mm not found. ${MM_INSTALL_HINT}`);
  }
  return resolved;
};
