"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { existsSync } = require("node:fs");
const path = require("node:path");
const { printRawReceipt } = require("../src/windows-spooler.cjs");

const nativeBinding = path.join(__dirname, "..", "native", "build", "Release", "windows_spooler.node");

test("rejects invalid receipt data before loading the native binding", async () => {
  await assert.rejects(
    printRawReceipt("Thermal Receipt", Buffer.alloc(0)),
    /Receipt print data is empty or exceeds the 1MB limit/,
  );
});

test("native spooler rejects a nonexistent Windows queue without submitting a job", {
  skip: process.platform !== "win32" || !existsSync(nativeBinding),
}, async () => {
  await assert.rejects(
    printRawReceipt("__SMARTPOS_NONEXISTENT_TEST_QUEUE__", Buffer.from("test"), {
      documentName: "Non-printing spooler integration test",
    }),
    /error 1801/i,
  );
});
