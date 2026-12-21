"use strict";

const { randomBytes } = require("node:crypto");
const { mkdir, readFile, rename, writeFile } = require("node:fs/promises");
const path = require("node:path");
const { Service } = require("node-windows");

const SERVICE_NAME = "SmartPosLocalPrinter";
const DATA_DIRECTORY = path.join(process.env.ProgramData ?? "C:\\ProgramData", "Smart POS Printer Service");
const CONFIG_PATH = path.join(DATA_DIRECTORY, "service-config.json");

function createService() {
  const serviceDirectory = __dirname;
  const nodeExecutable = path.join(serviceDirectory, "node.exe");
  return new Service({
    name: SERVICE_NAME,
    description: "Local Windows printer discovery and ESC/POS printing for Smart POS",
    script: path.join(serviceDirectory, "src", "service.cjs"),
    execPath: require("node:fs").existsSync(nodeExecutable) ? nodeExecutable : process.execPath,
    workingDirectory: serviceDirectory,
    env: [
      { name: "SMARTPOS_PRINT_SERVICE_CONFIG", value: CONFIG_PATH },
      { name: "SMARTPOS_PRINT_SERVICE_PORT", value: "17640" },
      { name: "SMARTPOS_ALLOWED_ORIGINS", value: process.env.SMARTPOS_ALLOWED_ORIGINS ?? "" },
    ],
  });
}

async function writeAtomic(filePath, data) {
  const temporaryPath = `${filePath}.${randomBytes(8).toString("hex")}.tmp`;
  try {
    await writeFile(temporaryPath, data, { encoding: "utf8", mode: 0o600, flag: "wx" });
    await rename(temporaryPath, filePath);
  } catch (error) {
    const { rm } = require("node:fs/promises");
    await rm(temporaryPath, { force: true });
    throw error;
  }
}

async function readOrCreateConfig() {
  await mkdir(DATA_DIRECTORY, { recursive: true });
  try {
    const saved = JSON.parse(await readFile(CONFIG_PATH, "utf8"));
    if (!saved || typeof saved !== "object" || saved.version !== 1 || !saved.settings) {
      throw new Error("The existing printer service configuration is malformed; it was not overwritten.");
    }
    return saved;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const config = {
    version: 1,
    settings: {
      printerName: "",
      paperWidthMm: 80,
      automaticDetection: true,
      automaticReceiptPrinting: true,
      printerRoles: {
        receipt: { printerName: "" },
        invoice: { printerName: "" },
      },
    },
    sessions: [],
    jobs: [],
  };
  await writeAtomic(CONFIG_PATH, `${JSON.stringify(config, null, 2)}\n`);
  return config;
}

function runServiceAction(action) {
  const service = createService();
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`Windows service ${action} timed out.`)), 60_000);
    const done = (error) => {
      clearTimeout(timeout);
      if (error) reject(error);
      else resolve();
    };
    service.on("error", (error) => {
      if (action === "install" && error?.code === 2 && /already been started/i.test(error.message ?? "")) {
        done();
        return;
      }
      done(error instanceof Error ? error : new Error(String(error)));
    });
    if (action === "install") {
      service.on("invalidinstallation", () =>
        done(new Error("The existing Windows printer agent installation is incomplete.")));
      service.on("install", () => {
        service.on("start", () => done());
        service.start();
      });
      service.on("alreadyinstalled", () => {
        service.on("start", () => done());
        service.start();
      });
      service.install();
      return;
    }
    service.on("uninstall", () => done());
    service.on("alreadyuninstalled", () => done());
    service.uninstall();
  });
}

async function main() {
  if (process.platform !== "win32") throw new Error("The Windows printer agent can only be installed on Windows.");
  const action = process.argv[2] ?? "install";
  if (action === "install") await readOrCreateConfig();
  else if (action !== "uninstall") {
    throw new Error("Usage: install-service.cjs [install|uninstall]");
  }
  await runServiceAction(action);
  if (action === "install") {
    console.info(`Smart POS printer agent is installed and starts with Windows.`);
  } else {
    console.info("Smart POS printer agent was removed. Local printer settings and job logs were preserved.");
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : "Windows printer agent setup failed.");
  process.exitCode = 1;
});
