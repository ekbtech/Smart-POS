"use strict";

const { cp, mkdir, rm } = require("node:fs/promises");
const { existsSync, readFileSync } = require("node:fs");
const path = require("node:path");
const { buildNative } = require("./build-native.cjs");

const serviceDirectory = path.resolve(__dirname, "..");
const repositoryRoot = path.resolve(serviceDirectory, "..");
const outputDirectory = path.join(serviceDirectory, "build");

function findPackageDirectory(name) {
  let resolved = require.resolve(name, { paths: [repositoryRoot] });
  let current = path.dirname(resolved);
  while (current !== path.dirname(current)) {
    const metadataPath = path.join(current, "package.json");
    if (existsSync(metadataPath)) {
      const metadata = JSON.parse(readFileSync(metadataPath, "utf8"));
      if (metadata.name === name) return current;
    }
    current = path.dirname(current);
  }
  throw new Error(`Could not locate installed package "${name}".`);
}

async function main() {
  buildNative({ force: true });
  await rm(outputDirectory, { recursive: true, force: true });
  await mkdir(outputDirectory, { recursive: true });
  await cp(path.join(serviceDirectory, "src"), path.join(outputDirectory, "src"), { recursive: true });
  await cp(path.join(serviceDirectory, "install-service.cjs"), path.join(outputDirectory, "install-service.cjs"));
  await cp(path.join(repositoryRoot, "desktop", "printer-management.cjs"), path.join(outputDirectory, "desktop", "printer-management.cjs"));
  await cp(process.execPath, path.join(outputDirectory, "node.exe"));
  const packagedNativeDirectory = path.join(outputDirectory, "native", "build", "Release");
  await mkdir(packagedNativeDirectory, { recursive: true });
  await cp(
    path.join(serviceDirectory, "native", "build", "Release", "windows_spooler.node"),
    path.join(packagedNativeDirectory, "windows_spooler.node"),
  );

  const queue = ["node-windows"];
  const copied = new Set();
  while (queue.length) {
    const name = queue.shift();
    if (copied.has(name)) continue;
    copied.add(name);
    const source = findPackageDirectory(name);
    const metadata = JSON.parse(readFileSync(path.join(source, "package.json"), "utf8"));
    const destination = path.join(outputDirectory, "node_modules", ...name.split("/"));
    await cp(source, destination, { recursive: true });
    for (const dependency of Object.keys(metadata.dependencies ?? {})) {
      if (!copied.has(dependency)) queue.push(dependency);
    }
  }
  console.info(`Prepared the Windows printer agent in ${outputDirectory}.`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
