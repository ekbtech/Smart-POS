"use strict";

const { execFileSync, spawnSync } = require("node:child_process");
const { existsSync, statSync } = require("node:fs");
const path = require("node:path");

const serviceDirectory = path.resolve(__dirname, "..");
const repositoryRoot = path.resolve(serviceDirectory, "..");
const nativeDirectory = path.join(serviceDirectory, "native");
const nativeBinary = path.join(nativeDirectory, "build", "Release", "windows_spooler.node");
const nativeSources = [
  path.join(nativeDirectory, "binding.gyp"),
  path.join(nativeDirectory, "windows_spooler.cc"),
];

function isOutOfDate() {
  if (!existsSync(nativeBinary)) return true;
  const binaryTime = statSync(nativeBinary).mtimeMs;
  return nativeSources.some((source) => statSync(source).mtimeMs > binaryTime);
}

function findPython() {
  const candidates = process.env.PYTHON ? [process.env.PYTHON] : [];
  const whereResult = spawnSync("where.exe", ["python.exe"], { encoding: "utf8", windowsHide: true });
  if (whereResult.error && whereResult.error.code !== "ENOENT") throw whereResult.error;
  if (whereResult.status === 0) {
    candidates.push(...whereResult.stdout
      .split(/\r?\n/)
      .map((candidate) => candidate.trim())
      .filter(Boolean));
  }
  for (const candidate of candidates) {
    const result = spawnSync(candidate, ["--version"], { encoding: "utf8", windowsHide: true });
    if (result.error && result.error.code !== "ENOENT") throw result.error;
    if (result.status === 0) return candidate;
  }
  return undefined;
}

function buildNative({ force = false } = {}) {
  if (process.platform !== "win32") {
    console.info("Skipping the Windows spooler native module on a non-Windows platform.");
    return;
  }
  if (!force && !isOutOfDate()) return;

  const nodeGyp = require.resolve("node-gyp/bin/node-gyp.js", { paths: [repositoryRoot] });
  const python = findPython();
  if (!python) {
    throw new Error("Python is required to build the Windows spooler module. Set PYTHON to a working Python executable.");
  }
  execFileSync(process.execPath, [nodeGyp, "rebuild", `--python=${python}`], {
    cwd: nativeDirectory,
    stdio: "inherit",
  });
}

if (require.main === module) {
  try {
    buildNative();
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Windows spooler native build failed.");
    process.exitCode = 1;
  }
}

module.exports = { buildNative };
