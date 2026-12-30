"use strict";

const path = require("node:path");

const NATIVE_BINDING_PATH = path.join(__dirname, "..", "native", "build", "Release", "windows_spooler.node");

function getNativeBinding() {
  try {
    return require(NATIVE_BINDING_PATH);
  } catch (error) {
    throw new Error(
      "The Windows spooler binding is not built. Run npm run build:native --workspace printing-service.",
      { cause: error },
    );
  }
}

function printRawReceipt(printerName, bytes, options = {}) {
  if (process.platform !== "win32") {
    return Promise.reject(new Error("RAW Windows printer-queue printing is available only on Windows."));
  }
  if (typeof printerName !== "string" || !printerName.trim()) {
    return Promise.reject(new Error("Choose an installed Windows printer queue."));
  }
  if (!Buffer.isBuffer(bytes) || bytes.length === 0 || bytes.length > 1024 * 1024) {
    return Promise.reject(new Error("Receipt print data is empty or exceeds the 1MB limit."));
  }

  try {
    const binding = getNativeBinding();
    return binding.printRawReceipt(
      printerName.trim(),
      bytes,
      String(options.documentName ?? "Smart POS receipt"),
    );
  } catch (error) {
    return Promise.reject(error instanceof Error ? error : new Error("Windows spooler submission failed."));
  }
}

module.exports = { printRawReceipt };
