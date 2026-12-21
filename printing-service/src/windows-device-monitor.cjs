"use strict";

const { spawn } = require("node:child_process");
const { StringDecoder } = require("node:string_decoder");

const DEVICE_CHANGE_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$source = 'SmartPosUsbDeviceChanges'
$query = "SELECT * FROM Win32_DeviceChangeEvent WHERE EventType = 2 OR EventType = 3"
Register-WmiEvent -Query $query -SourceIdentifier $source | Out-Null
try {
  while ($true) {
    $event = Wait-Event -SourceIdentifier $source -Timeout 30
    if ($null -ne $event) {
      Remove-Event -EventIdentifier $event.EventIdentifier
      [Console]::Out.WriteLine('device-change')
      [Console]::Out.Flush()
    }
  }
} finally {
  Unregister-Event -SourceIdentifier $source -ErrorAction SilentlyContinue
  Get-Event -SourceIdentifier $source -ErrorAction SilentlyContinue | Remove-Event -ErrorAction SilentlyContinue
}
`;

function createWindowsDeviceMonitor(options = {}) {
  const executable = options.executable ?? "powershell.exe";
  const onChange = options.onChange ?? (() => {});
  const logger = options.logger ?? console;
  const spawnProcess = options.spawn ?? spawn;
  let child;
  let retryTimer;
  let stopped = false;
  let restartDelay = 1_000;
  let stdoutDecoder;

  function start() {
    if (stopped || child) return;
    const encodedScript = Buffer.from(DEVICE_CHANGE_SCRIPT, "utf16le").toString("base64");
    try {
      child = spawnProcess(executable, [
        "-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", encodedScript,
      ], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) {
      scheduleRestart(error);
      return;
    }
    stdoutDecoder = new StringDecoder("utf8");
    let pending = "";
    child.stdout.on("data", (chunk) => {
      pending += stdoutDecoder.write(chunk);
      const lines = pending.split(/\r?\n/);
      pending = lines.pop() ?? "";
      for (const line of lines) {
        if (line.trim() === "device-change") onChange();
      }
    });
    child.stderr.on("data", (chunk) => {
      const message = chunk.toString("utf8").trim();
      if (message) logger.warn?.("Windows USB device monitor:", message);
    });
    child.once("error", (error) => scheduleRestart(error));
    child.once("close", (code) => {
      if (!stopped) scheduleRestart(new Error(`Windows USB device monitor exited with code ${code}.`));
    });
    restartDelay = 1_000;
  }

  function scheduleRestart(error) {
    if (child) {
      child.removeAllListeners();
      child = undefined;
    }
    if (stopped || retryTimer) return;
    logger.warn?.("Windows USB change notifications are unavailable; printer polling remains active.", error);
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      start();
    }, restartDelay);
    retryTimer.unref?.();
    restartDelay = Math.min(restartDelay * 2, 30_000);
  }

  function stop() {
    stopped = true;
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = undefined;
    if (child) child.kill();
    child = undefined;
  }

  return { start, stop };
}

module.exports = { createWindowsDeviceMonitor, DEVICE_CHANGE_SCRIPT };
