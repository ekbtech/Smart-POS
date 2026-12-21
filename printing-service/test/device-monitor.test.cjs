"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { DEVICE_CHANGE_SCRIPT } = require("../src/windows-device-monitor.cjs");

test("Windows monitor subscribes to device arrival and removal events", () => {
  assert.match(DEVICE_CHANGE_SCRIPT, /Win32_DeviceChangeEvent/);
  assert.match(DEVICE_CHANGE_SCRIPT, /EventType = 2/);
  assert.match(DEVICE_CHANGE_SCRIPT, /EventType = 3/);
  assert.match(DEVICE_CHANGE_SCRIPT, /Register-WmiEvent/);
});
