import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";

/**
 * Access to the Rust oracle (`mm pi`) — the reference implementation of the
 * compact pipeline.
 *
 * The oracle is only needed while the Rust crate exists. Everything that
 * depends on it (golden capture, differential fuzz) must run inside that
 * window; afterwards the committed goldens are the contract.
 */

/** Repository root — the directory holding `crates/` and `packages/`. */
export function repoRoot(): string {
  let dir = process.cwd();
  for (;;) {
    if (
      existsSync(resolve(dir, "crates/mm-cli")) &&
      existsSync(resolve(dir, "packages/pi-memory"))
    ) {
      return dir;
    }
    const parent = dirname(dir);
    if (parent === dir) {
      throw new Error(
        "repository root not found (expected crates/mm-cli next to packages/)",
      );
    }
    dir = parent;
  }
}

/**
 * Locate the oracle binary: `$MM_BIN`, then `target/debug/mm`, then `mm` on
 * `PATH` (where `cargo install --path crates/mm-cli` puts it).
 */
export function oracleBinary(): string | undefined {
  const explicit = process.env.MM_BIN;
  if (explicit) {
    return existsSync(explicit) ? explicit : undefined;
  }

  const local = resolve(repoRoot(), "target/debug/mm");
  if (existsSync(local)) {
    return local;
  }

  for (const dir of (process.env.PATH ?? "").split(":")) {
    if (!dir) {
      continue;
    }
    const candidate = resolve(dir, "mm");
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

/** Run one request through the Rust oracle and return its response. */
export function rustOracle(binary: string, request: unknown): unknown {
  return JSON.parse(
    execFileSync(binary, ["pi"], {
      input: JSON.stringify(request),
      encoding: "utf8",
    }),
  );
}
