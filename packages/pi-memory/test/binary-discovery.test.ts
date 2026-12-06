import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  MmBinaryNotFoundError,
  requireMmBinary,
  resolveMmBinary,
} from "../src/lib/compact/binary";

const makeExecutable = (dir: string, name: string): string => {
  const path = join(dir, name);
  writeFileSync(path, "#!/bin/sh\nexit 0\n");
  chmodSync(path, 0o755);
  return path;
};

describe("resolveMmBinary", () => {
  it("honors an explicit MM_CLI_PATH", () => {
    const dir = mkdtempSync(join(tmpdir(), "mm-bin-"));
    const binary = makeExecutable(dir, "mm");
    expect(
      resolveMmBinary({
        env: { MM_CLI_PATH: binary },
        platform: "linux",
      }),
    ).toBe(binary);
  });

  it("returns null when MM_CLI_PATH points at a missing file", () => {
    expect(
      resolveMmBinary({
        env: { MM_CLI_PATH: "/definitely/not/here/mm" },
        platform: "linux",
      }),
    ).toBeNull();
  });

  it("finds the binary on PATH", () => {
    const dir = mkdtempSync(join(tmpdir(), "mm-path-"));
    const binary = makeExecutable(dir, "mm");
    expect(
      resolveMmBinary({
        env: { PATH: dir },
        platform: "linux",
      }),
    ).toBe(binary);
  });

  it("resolves a bare MM_CLI_PATH command name through PATH", () => {
    const dir = mkdtempSync(join(tmpdir(), "mm-path-"));
    const binary = makeExecutable(dir, "mm");
    expect(
      resolveMmBinary({
        env: { MM_CLI_PATH: "mm", PATH: dir },
        platform: "linux",
      }),
    ).toBe(binary);
  });

  it("probes Windows executable extensions", () => {
    const dir = mkdtempSync(join(tmpdir(), "mm-win-"));
    const binary = makeExecutable(dir, "mm.exe");
    expect(
      resolveMmBinary({
        env: { PATH: dir, PATHEXT: ".COM;.EXE;.BAT;.CMD" },
        platform: "win32",
      }),
    ).toBe(binary);
  });

  it("returns null when the binary is nowhere to be found", () => {
    expect(
      resolveMmBinary({
        env: { PATH: "/definitely/not/a/real/path" },
        platform: "linux",
      }),
    ).toBeNull();
  });
});

describe("requireMmBinary", () => {
  it("throws a typed error when the binary is missing", () => {
    expect(() =>
      requireMmBinary({
        env: { MM_CLI_PATH: "/definitely/not/here/mm" },
        platform: "linux",
      }),
    ).toThrow(MmBinaryNotFoundError);
  });

  it("includes install instructions in the error", () => {
    expect(() =>
      requireMmBinary({
        env: { MM_CLI_PATH: "/definitely/not/here/mm" },
        platform: "linux",
      }),
    ).toThrow(/cargo install mm-cli/);
  });
});
