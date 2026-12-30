const { execFile } = require("node:child_process");
const { createHash, randomUUID } = require("node:crypto");
const { unlink, writeFile } = require("node:fs/promises");
const path = require("node:path");

const DEFAULT_PRINTER_SETTINGS = Object.freeze({
  printerName: "",
  paperWidthMm: 80,
  automaticDetection: true,
  automaticReceiptPrinting: true,
});
const PRINTER_IDENTITY_KEYS = new Set(["pnpdeviceid", "hardwareid", "deviceid", "serialnumber", "queue"]);

const XP_A160H_DRIVER_URL = "https://v4.cecdn.yun300.cn/100001_2103235147/%E8%8A%AF%E7%83%A880%E7%B3%BB%E5%88%97%E9%A9%B1%E5%8A%A8%E7%B2%BE%E7%AE%80%E7%89%88V2.1R.exe";
const XP_A160H_DRIVER_SHA256 = "14172A96C50F908BF337AD14D7A4F4B3C5B2760354B0DBCBBC8E77658D807C7D";
const XP_A160H_DRIVER_SIGNER = "F71AB104E46AC2FC41592EE9B944587057BD2F3C";
const MAX_DRIVER_PACKAGE_BYTES = 10 * 1024 * 1024;
const DRIVER_DOWNLOAD_REFERER = "https://www.xprinter.net/companyfile/11/";

const WINDOWS_INVENTORY_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$warnings = @()
try {
  $spoolerPrinters = @(Get-Printer -ErrorAction Stop | Where-Object { $_.Name })
  $extendedQueues = @()
  try {
    $extendedQueues = @(Get-CimInstance -ClassName Win32_Printer -Property Name,PrinterStatus,ExtendedPrinterStatus,DetectedErrorState,WorkOffline,Default,PNPDeviceID -ErrorAction Stop)
  } catch {
    $warnings += "Extended Windows printer status is unavailable: $($_.Exception.Message)"
  }
  $jobs = @()
  try {
    $jobs = @(
      Get-CimInstance -ClassName Win32_PrintJob -Property Name,Status,StatusMask -ErrorAction Stop |
        ForEach-Object {
          $separator = $_.Name.LastIndexOf(',')
          [pscustomobject]@{
            printerName = if ($separator -gt 0) { $_.Name.Substring(0, $separator).Trim() } else { [string]$_.Name }
            status = [string]$_.Status
            statusMask = [int]$_.StatusMask
          }
        }
    )
  } catch {
    $warnings += "Windows print-job status is unavailable: $($_.Exception.Message)"
  }
  $devices = @()
  try {
    $devices = @(
      Get-CimInstance -ClassName Win32_PnPEntity -Filter "PNPDeviceID LIKE 'USB%' OR PNPDeviceID LIKE 'USBPRINT%'" -Property Name,Manufacturer,PNPDeviceID,HardwareID,CompatibleID,PNPClass,Service,Status,ConfigManagerErrorCode -ErrorAction Stop |
        Where-Object {
          $_.PNPDeviceID -match '^(USB|USBPRINT)\\' -and
          ($_.PNPClass -match '(?i)printer' -or $_.Service -match '(?i)usbprint' -or $_.Name -match '(?i)printer|thermal|esc.?pos|xprinter') -and
          $_.Name -notmatch '(?i)^No Printer Attached$'
        } |
        ForEach-Object {
          [pscustomobject]@{
            name = [string]$_.Name
            deviceId = [string]$_.PNPDeviceID
            class = 'USB'
            status = [string]$_.Status
            manufacturer = [string]$_.Manufacturer
            hardwareIds = @($_.HardwareID | Where-Object { $_ })
            compatibleIds = @($_.CompatibleID | Where-Object { $_ })
            pnpClass = [string]$_.PNPClass
            service = [string]$_.Service
            problemCode = if ($null -ne $_.ConfigManagerErrorCode) {
              [int]$_.ConfigManagerErrorCode
            } else { $null }
          }
        }
    )
  } catch {
    $warnings += "Windows Plug and Play details are unavailable: $($_.Exception.Message)"
  }
  $ports = @()
  try {
    $ports = @(Get-PrinterPort -ErrorAction Stop | Select-Object Name,PrinterHostAddress)
  } catch {
    $warnings += "Windows printer port details are unavailable: $($_.Exception.Message)"
  }
  $drivers = @()
  try {
    $drivers = @(
      Get-PrinterDriver -ErrorAction Stop |
        ForEach-Object {
          [pscustomobject]@{
            name = [string]$_.Name
            manufacturer = [string]$_.Manufacturer
            driverPath = [string]$_.DriverPath
            platform = [string]$_.PrinterEnvironment
            version = if ($null -ne $_.MajorVersion) { [int]$_.MajorVersion } else { $null }
          }
        }
    )
  } catch {
    $warnings += "Windows printer driver details are unavailable: $($_.Exception.Message)"
  }
  $queues = @(
    $spoolerPrinters | ForEach-Object {
      $printerName = [string]$_.Name
      $driverName = [string]$_.DriverName
      $portName = [string]$_.PortName
      $extendedQueue = $extendedQueues | Where-Object { $_.Name -eq $printerName } | Select-Object -First 1
      $configuredPort = $ports | Where-Object { $_.Name -eq $portName } | Select-Object -First 1
      $driver = $drivers | Where-Object { $_.Name -eq $driverName } | Select-Object -First 1
      $ipAddress = [string]$configuredPort.PrinterHostAddress
      if (-not $ipAddress -and $portName -match '^IP_(?<address>(?:\d{1,3}\.){3}\d{1,3})$') {
        $ipAddress = $Matches.address
      }
      $parsedAddress = $null
      if (-not [System.Net.IPAddress]::TryParse($ipAddress, [ref]$parsedAddress) -or
        $parsedAddress.AddressFamily -ne [System.Net.Sockets.AddressFamily]::InterNetwork) {
        $ipAddress = ''
      }
      [pscustomobject]@{
        name = $printerName
        driverName = $driverName
        spoolerStatus = [string]$_.PrinterStatus
        jobCount = if ($null -ne $_.JobCount) { [int]$_.JobCount } else { $null }
        manufacturer = [string]$driver.Manufacturer
        portName = $portName
        ipAddress = $ipAddress
        printerStatus = if ($null -ne $extendedQueue.PrinterStatus) { [int]$extendedQueue.PrinterStatus } else { $null }
        extendedPrinterStatus = if ($null -ne $extendedQueue.ExtendedPrinterStatus) { [int]$extendedQueue.ExtendedPrinterStatus } else { $null }
        detectedErrorState = if ($null -ne $extendedQueue.DetectedErrorState) { [int]$extendedQueue.DetectedErrorState } else { $null }
        workOffline = if ($null -ne $extendedQueue) { [bool]$extendedQueue.WorkOffline } else { $null }
        isDefault = if ($null -ne $extendedQueue) { [bool]$extendedQueue.Default } else { $null }
        pnpDeviceId = [string]$extendedQueue.PNPDeviceID
        shared = [bool]$_.Shared
        shareName = [string]$_.ShareName
        computerName = [string]$_.ComputerName
        spoolerType = [string]$_.Type
        jobs = @($jobs | Where-Object { $_.printerName -eq $printerName } | ForEach-Object {
          [pscustomobject]@{ status = $_.status; statusMask = $_.statusMask }
        })
      }
    }
  )
  [pscustomobject]@{ devices = $devices; queues = $queues; drivers = $drivers; warnings = $warnings } | ConvertTo-Json -Compress -Depth 5
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 1
}
`;

function normalizePrinterSettings(value = {}) {
  const settings = value && typeof value === "object" ? value : {};
  const result = {
    printerName: typeof settings.printerName === "string" ? settings.printerName.trim() : "",
    paperWidthMm: settings.paperWidthMm === 58 ? 58 : 80,
    automaticDetection: settings.automaticDetection !== false,
    automaticReceiptPrinting: settings.automaticReceiptPrinting !== false,
  };
  if (settings.printerIdentity !== undefined) {
    const identity = settings.printerIdentity;
    if (!identity || typeof identity !== "object" || Array.isArray(identity)
      || !PRINTER_IDENTITY_KEYS.has(identity.key)
      || typeof identity.value !== "string" || !identity.value.trim() || identity.value.length > 512) {
      throw new Error("Printer settings contain an invalid printer identity.");
    }
    result.printerIdentity = { key: identity.key, value: identity.value.trim().toLowerCase() };
  }
  return result;
}

function normalizeInventoryRecord(value, fields) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Windows returned an invalid printer inventory record.");
  }
  const result = {};
  for (const [field, type] of Object.entries(fields)) {
    const item = value[field];
    if (type === "string") {
      if (item !== undefined && item !== null && typeof item !== "string") {
        throw new Error(`Windows returned an invalid printer inventory field: ${field}.`);
      }
      result[field] = item ?? "";
    } else if (type === "strings") {
      if (item !== undefined && item !== null && !Array.isArray(item)) {
        throw new Error(`Windows returned an invalid printer inventory field: ${field}.`);
      }
      result[field] = (item ?? []).filter((entry) => typeof entry === "string");
    } else if (type === "number-or-null") {
      if (item !== undefined && item !== null && !Number.isInteger(item)) {
        throw new Error(`Windows returned an invalid printer inventory field: ${field}.`);
      }
      result[field] = item ?? null;
    } else if (type === "boolean") {
      result[field] = item === true;
    } else if (type === "boolean-or-null") {
      if (item !== undefined && item !== null && typeof item !== "boolean") {
        throw new Error(`Windows returned an invalid printer inventory field: ${field}.`);
      }
      result[field] = item ?? null;
    } else if (type === "jobs") {
      if (item !== undefined && item !== null && !Array.isArray(item)) {
        throw new Error(`Windows returned an invalid printer inventory field: ${field}.`);
      }
      result[field] = (item ?? []).map((job) => normalizeInventoryRecord(job, {
        status: "string",
        statusMask: "number-or-null",
      }));
    }
  }
  return result;
}

function parseWindowsPrinterInventory(output) {
  let parsed;
  try {
    parsed = JSON.parse(output);
  } catch {
    throw new Error("Windows returned unreadable printer inventory data.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Windows returned an invalid printer inventory.");
  }
  const devices = Array.isArray(parsed.devices) ? parsed.devices.map((device) => normalizeInventoryRecord(device, {
    name: "string",
    deviceId: "string",
    class: "string",
    status: "string",
    manufacturer: "string",
    hardwareIds: "strings",
    compatibleIds: "strings",
    pnpClass: "string",
    service: "string",
    problemCode: "number-or-null",
  })) : [];
  const queues = Array.isArray(parsed.queues) ? parsed.queues.map((queue) => normalizeInventoryRecord(queue, {
    name: "string",
    driverName: "string",
    spoolerStatus: "string",
    jobCount: "number-or-null",
    manufacturer: "string",
    portName: "string",
    ipAddress: "string",
    printerStatus: "number-or-null",
    extendedPrinterStatus: "number-or-null",
    detectedErrorState: "number-or-null",
    workOffline: "boolean-or-null",
    isDefault: "boolean-or-null",
    pnpDeviceId: "string",
    shared: "boolean",
    shareName: "string",
    computerName: "string",
    spoolerType: "string",
    jobs: "jobs",
  })) : [];
  const drivers = Array.isArray(parsed.drivers) ? parsed.drivers.map((driver) => normalizeInventoryRecord(driver, {
    name: "string",
    manufacturer: "string",
    driverPath: "string",
    platform: "string",
    version: "number-or-null",
  })) : [];
  const warnings = Array.isArray(parsed.warnings) ? parsed.warnings.filter((warning) => typeof warning === "string") : [];
  return { devices, queues, drivers, warnings };
}

function getPrinterLiveStatus(queue) {
  const jobs = Array.isArray(queue?.jobs) ? queue.jobs : [];
  const jobHas = (flag) => jobs.some((job) => Number.isInteger(job.statusMask) && (job.statusMask & flag) !== 0);
  const jobHasText = (pattern) => jobs.some((job) => pattern.test(job.status));
  const spoolerStatus = typeof queue?.spoolerStatus === "string" ? queue.spoolerStatus.trim().toLowerCase() : "";
  const printerStatus = queue?.printerStatus;
  const extendedStatus = queue?.extendedPrinterStatus;
  const errorState = queue?.detectedErrorState;
  const spoolerReportsOnline = ["normal", "ready", "idle"].includes(spoolerStatus);
  const spoolerReportsOffline = /\boffline\b/.test(spoolerStatus);

  if (queue?.workOffline === true || spoolerReportsOffline
    || (!spoolerReportsOnline && (printerStatus === 7 || extendedStatus === 7 || errorState === 9 || jobHas(32)))) {
    return { label: "Offline", isConnected: false, canPrint: false };
  }
  if (spoolerStatus.includes("paused") || extendedStatus === 8) {
    return { label: "Paused", isConnected: true, canPrint: false };
  }
  if (extendedStatus === 11 || jobHas(0x8000) || jobHasText(/paper.?jam/i)) {
    return { label: "Paper Jam", isConnected: true, canPrint: false };
  }
  if (extendedStatus === 12 || errorState === 4 || jobHas(64) || jobHasText(/paper.?out/i)) {
    return { label: "Paper Out", isConnected: true, canPrint: false };
  }
  if (spoolerStatus.includes("error") || (errorState >= 5 && errorState !== 9)
    || printerStatus === 6 || extendedStatus === 6 || jobHas(2) || jobHasText(/error|intervention/i)) {
    return { label: "Error", isConnected: true, canPrint: false };
  }
  if (spoolerStatus.includes("printing") || printerStatus === 4 || extendedStatus === 4
    || jobHas(16) || jobHasText(/printing/i)) {
    return { label: "Printing", isConnected: true, canPrint: true };
  }
  if (jobs.length > 0 || queue?.jobCount > 0 || printerStatus === 5 || extendedStatus === 5
    || jobHas(8) || jobHasText(/spooling/i)) {
    return { label: "Busy", isConnected: true, canPrint: true };
  }
  if (spoolerStatus === "ready") {
    return { label: "Ready", isConnected: true, canPrint: true };
  }
  if (spoolerReportsOnline || printerStatus === 3 || extendedStatus === 3) {
    return { label: "Idle", isConnected: true, canPrint: true };
  }
  return { label: "Installed", isConnected: false, canPrint: false };
}

function getPrinterConnectionType(portName, queue = {}) {
  const port = typeof portName === "string" ? portName.trim() : "";
  const connectionType = /^USB/i.test(port) ? "USB"
    : /^COM\d+:/i.test(port) ? "Serial / COM"
      : /^(WSD-|IP_|TCP|Standard TCP)/i.test(port) ? "Network"
        : /^(FILE:|NUL:|PORTPROMPT:)/i.test(port) ? "Virtual"
          : port ? "Other" : "Unknown";
  if (queue.spoolerType?.toLowerCase() === "connection"
    || Number(queue.spoolerType) === 2
    || queue.computerName
    || /^\\\\/.test(queue.name ?? "")) return "Shared";
  return queue.shared === true && connectionType !== "Unknown"
    ? `${connectionType} / Shared`
    : connectionType;
}

function getPrinterIpAddress(queue) {
  const configuredAddress = typeof queue?.ipAddress === "string" ? queue.ipAddress.trim() : "";
  const portName = typeof queue?.portName === "string" ? queue.portName.trim() : "";
  const addressFromPort = /^IP_((?:\d{1,3}\.){3}\d{1,3})$/i.exec(portName)?.[1] ?? "";
  const address = configuredAddress || addressFromPort;
  const octets = address.split(".").map(Number);
  return octets.length === 4 && octets.every((octet) => Number.isInteger(octet) && octet >= 0 && octet <= 255)
    ? address
    : "";
}

function getPrinterDevice(queue, devices = []) {
  const queueDeviceId = String(queue?.pnpDeviceId ?? "").trim().toLowerCase();
  if (!queueDeviceId) return undefined;
  const matches = devices.filter((device) =>
    String(device.deviceId ?? "").trim().toLowerCase() === queueDeviceId);
  return matches.length === 1 ? matches[0] : undefined;
}

function getPrinterIdentity(queue, devices = []) {
  const device = getPrinterDevice(queue, devices);
  if (device) {
    const pnpSegments = String(device.deviceId).split("\\");
    const instanceId = pnpSegments[pnpSegments.length - 1] ?? "";
    if (instanceId && !instanceId.includes("&")) {
      return { key: "serialnumber", value: instanceId.toLowerCase(), pnpDeviceId: device.deviceId.toLowerCase(), hardwareIds: device.hardwareIds };
    }
    return {
      key: "pnpdeviceid",
      value: device.deviceId.toLowerCase(),
      hardwareIds: device.hardwareIds,
    };
  }
  if (queue?.pnpDeviceId) {
    return { key: "pnpdeviceid", value: String(queue.pnpDeviceId).trim().toLowerCase() };
  }
  return queue?.name
    ? { key: "queue", value: String(queue.name).trim().toLowerCase() }
    : undefined;
}

function queryWindowsPrinterInventory(platform = process.platform) {
  if (platform !== "win32") {
    return Promise.resolve({ devices: [], queues: [], drivers: [], warnings: [], sampledAt: new Date().toISOString() });
  }
  const encodedScript = Buffer.from(WINDOWS_INVENTORY_SCRIPT, "utf16le").toString("base64");
  return new Promise((resolve, reject) => {
    execFile("powershell.exe", [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-EncodedCommand",
      encodedScript,
    ], {
      encoding: "utf8",
      maxBuffer: 1024 * 1024,
      timeout: 30_000,
      windowsHide: true,
    }, (error, stdout, stderr) => {
      if (error) {
        const detail = [stdout.trim(), stderr.trim()].filter(Boolean).join(" ");
        reject(new Error(`Windows printer detection failed${detail ? `: ${detail}` : "."}`));
        return;
      }
      try {
        resolve({ ...parseWindowsPrinterInventory(stdout), sampledAt: new Date().toISOString() });
      } catch (parseError) {
        reject(parseError);
      }
    });
  });
}

function runPowerShellExecutable(executable, script, timeout) {
  const encodedScript = Buffer.from(script, "utf16le").toString("base64");
  return new Promise((resolve, reject) => {
    execFile(executable, [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-EncodedCommand",
      encodedScript,
    ], {
      encoding: "utf8",
      maxBuffer: 1024 * 1024,
      timeout,
      windowsHide: true,
    }, (error, stdout, stderr) => {
      if (error) {
        const code = error.code;
        if (error.killed) {
          const failure = new Error("Windows did not finish verifying or launching the Xprinter driver. No installation was confirmed.");
          failure.code = code;
          reject(failure);
        } else {
          const detail = stderr.trim();
          const failure = new Error(`Windows could not verify or start the Xprinter driver${detail ? `: ${detail}` : "."}`);
          failure.code = code;
          reject(failure);
        }
        return;
      }
      resolve(stdout.trim());
    });
  });
}

function runPowerShell(script, timeout) {
  return runPowerShellExecutable("pwsh.exe", script, timeout).catch((error) => {
    if (error.code !== "ENOENT") throw error;
    return runPowerShellExecutable("powershell.exe", script, timeout);
  });
}

async function storeAndVerifyXpA160hDriver(tempDirectory, packageBytes) {
  if (process.platform !== "win32") throw new Error("The XP-A160H driver installer is only available on Windows.");
  if (!Buffer.isBuffer(packageBytes) || packageBytes.length === 0 || packageBytes.length > MAX_DRIVER_PACKAGE_BYTES) {
    throw new Error("The downloaded Xprinter driver package is empty or exceeds the allowed size.");
  }
  const digest = createHash("sha256").update(packageBytes).digest("hex").toUpperCase();
  if (digest !== XP_A160H_DRIVER_SHA256) {
    throw new Error("The downloaded Xprinter driver does not match the verified official package. It was not opened.");
  }
  const filePath = path.join(tempDirectory, `smartpos-xprinter-xp-a160h-${randomUUID()}.exe`);
  try {
    await writeFile(filePath, packageBytes, { flag: "wx", mode: 0o600 });
    const escapedPath = filePath.replace(/'/g, "''");
    const signerThumbprint = await runPowerShell(
      `$ErrorActionPreference = 'Stop'; $signature = Get-AuthenticodeSignature -LiteralPath '${escapedPath}'; if ($signature.Status.ToString() -ne 'Valid') { throw 'Authenticode signature is not valid.' }; $thumbprint = $signature.SignerCertificate.Thumbprint.ToUpperInvariant(); if ($thumbprint -ne '${XP_A160H_DRIVER_SIGNER}') { throw 'Unexpected Authenticode publisher.' }; [Console]::Out.Write($thumbprint)`,
      60_000,
    );
    if (signerThumbprint.toUpperCase() !== XP_A160H_DRIVER_SIGNER) {
      throw new Error("Windows did not confirm the expected Xprinter driver publisher. The package was not opened.");
    }
    return filePath;
  } catch (error) {
    try {
      await unlink(filePath);
    } catch (cleanupError) {
      if (cleanupError.code !== "ENOENT") {
        throw new AggregateError([error, cleanupError], "Xprinter driver verification failed and its temporary package could not be removed.");
      }
    }
    throw error;
  }
}

async function runVerifiedXpA160hInstaller(filePath) {
  if (process.platform !== "win32") throw new Error("The XP-A160H driver installer is only available on Windows.");
  const escapedPath = filePath.replace(/'/g, "''");
  const exitCode = await runPowerShell(
    `$ErrorActionPreference = 'Stop'; try { $installer = Start-Process -FilePath '${escapedPath}' -Verb RunAs -Wait -PassThru; [Console]::Out.Write([string]$installer.ExitCode) } catch { [Console]::Out.Write('CANCELLED') }`,
    15 * 60_000,
  );
  if (exitCode === "CANCELLED") {
    throw new Error("Windows canceled or blocked administrator approval. No driver installation was confirmed.");
  }
  if (!/^-?\d+$/.test(exitCode)) {
    throw new Error("Windows did not return an installer exit code. Verify the driver in Windows printer settings.");
  }
  const numericExitCode = Number(exitCode);
  if (numericExitCode !== 0) {
    throw new Error(`The Xprinter installer exited with code ${numericExitCode}. Verify the driver in Windows printer settings.`);
  }
}

module.exports = {
  DEFAULT_PRINTER_SETTINGS,
  normalizePrinterSettings,
  parseWindowsPrinterInventory,
  getPrinterLiveStatus,
  getPrinterConnectionType,
  getPrinterIpAddress,
  getPrinterDevice,
  getPrinterIdentity,
  queryWindowsPrinterInventory,
  XP_A160H_DRIVER_URL,
  DRIVER_DOWNLOAD_REFERER,
  MAX_DRIVER_PACKAGE_BYTES,
  storeAndVerifyXpA160hDriver,
  runVerifiedXpA160hInstaller,
};
