"use strict";

const { spawn } = require("node:child_process");

const PRINT_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$payload = [Console]::In.ReadToEnd() | ConvertFrom-Json
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
namespace SmartPosSpooler {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct DocInfo {
    public string pDocName;
    public string pOutputFile;
    public string pDataType;
  }
  public static class Native {
    [DllImport("winspool.drv", EntryPoint="OpenPrinterW", SetLastError=true, CharSet=CharSet.Unicode)]
    public static extern bool OpenPrinter(string name, out IntPtr printer, IntPtr defaults);
    [DllImport("winspool.drv", EntryPoint="ClosePrinter", SetLastError=true)]
    public static extern bool ClosePrinter(IntPtr printer);
    [DllImport("winspool.drv", EntryPoint="StartDocPrinterW", SetLastError=true, CharSet=CharSet.Unicode)]
    public static extern int StartDocPrinter(IntPtr printer, int level, ref DocInfo info);
    [DllImport("winspool.drv", EntryPoint="StartPagePrinter", SetLastError=true)]
    public static extern bool StartPagePrinter(IntPtr printer);
    [DllImport("winspool.drv", EntryPoint="WritePrinter", SetLastError=true)]
    public static extern bool WritePrinter(IntPtr printer, byte[] bytes, int count, out int written);
    [DllImport("winspool.drv", EntryPoint="EndPagePrinter", SetLastError=true)]
    public static extern bool EndPagePrinter(IntPtr printer);
    [DllImport("winspool.drv", EntryPoint="EndDocPrinter", SetLastError=true)]
    public static extern bool EndDocPrinter(IntPtr printer);
  }
}
'@
$printer = [string]$payload.printerName
$bytes = [Convert]::FromBase64String([string]$payload.data)
$handle = [IntPtr]::Zero
$documentStarted = $false
$pageStarted = $false
try {
  if (-not [SmartPosSpooler.Native]::OpenPrinter($printer, [ref]$handle, [IntPtr]::Zero)) {
    throw "Windows could not open printer queue '$printer' (error $([Runtime.InteropServices.Marshal]::GetLastWin32Error()))."
  }
  $info = New-Object SmartPosSpooler.DocInfo
  $info.pDocName = [string]$payload.documentName
  $info.pOutputFile = $null
  $info.pDataType = 'RAW'
  $jobId = [SmartPosSpooler.Native]::StartDocPrinter($handle, 1, [ref]$info)
  if ($jobId -eq 0) {
    throw "Windows could not start a raw print job (error $([Runtime.InteropServices.Marshal]::GetLastWin32Error()))."
  }
  $documentStarted = $true
  if (-not [SmartPosSpooler.Native]::StartPagePrinter($handle)) {
    throw "Windows could not start the printer page (error $([Runtime.InteropServices.Marshal]::GetLastWin32Error()))."
  }
  $pageStarted = $true
  $written = 0
  if (-not [SmartPosSpooler.Native]::WritePrinter($handle, $bytes, $bytes.Length, [ref]$written)) {
    throw "Windows could not send data to the printer (error $([Runtime.InteropServices.Marshal]::GetLastWin32Error()))."
  }
  if ($written -ne $bytes.Length) { throw "Windows accepted only $written of $($bytes.Length) print bytes." }
  [Console]::Out.WriteLine((ConvertTo-Json -Compress @{ jobId = $jobId; bytesWritten = $written }))
}
catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 1
}
finally {
  if ($pageStarted -and -not [SmartPosSpooler.Native]::EndPagePrinter($handle)) {
    throw "Windows could not finish the printer page (error $([Runtime.InteropServices.Marshal]::GetLastWin32Error()))."
  }
  if ($documentStarted -and -not [SmartPosSpooler.Native]::EndDocPrinter($handle)) {
    throw "Windows could not finalize the print job (error $([Runtime.InteropServices.Marshal]::GetLastWin32Error()))."
  }
  if ($handle -ne [IntPtr]::Zero) { [void][SmartPosSpooler.Native]::ClosePrinter($handle) }
}
`;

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

  const encodedScript = Buffer.from(PRINT_SCRIPT, "utf16le").toString("base64");
  const executable = options.executable ?? "powershell.exe";
  let child;
  try {
    child = spawn(executable, [
      "-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", encodedScript,
    ], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  } catch (error) {
    return Promise.reject(new Error(`Could not start the Windows spooler helper: ${error.message}`));
  }

  return new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(value);
    };
    const timer = setTimeout(() => {
      child.kill();
      finish(new Error("Windows did not finish sending the receipt to the printer within 30 seconds."));
    }, options.timeoutMs ?? 30_000);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", (error) => finish(new Error(`Could not start the Windows spooler helper: ${error.message}`)));
    child.on("close", (code) => {
      if (code !== 0) {
        finish(new Error(stderr.trim() || stdout.trim() || `Windows spooler helper exited with code ${code}.`));
        return;
      }
      try {
        const result = JSON.parse(stdout.trim());
        if (!Number.isInteger(result.jobId) || result.jobId <= 0 || result.bytesWritten !== bytes.length) {
          throw new Error("Windows returned an invalid spooler job result.");
        }
        finish(undefined, result);
      } catch (error) {
        finish(error instanceof Error ? error : new Error("Windows returned an invalid spooler result."));
      }
    });
    child.stdin.on("error", (error) => finish(new Error(`Could not send receipt data to the Windows spooler helper: ${error.message}`)));
    child.stdin.end(JSON.stringify({
      printerName: printerName.trim(),
      documentName: String(options.documentName ?? "Smart POS receipt"),
      data: bytes.toString("base64"),
    }));
  });
}

module.exports = { PRINT_SCRIPT, printRawReceipt };
