const { app, BrowserWindow, dialog, ipcMain, net, protocol, shell } = require("electron");
const { readFile, stat, unlink, writeFile } = require("node:fs/promises");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const {
  DEFAULT_PRINTER_SETTINGS,
  DRIVER_DOWNLOAD_REFERER,
  MAX_DRIVER_PACKAGE_BYTES,
  getPrinterLiveStatus,
  getPrinterConnectionType,
  normalizePrinterSettings,
  queryWindowsPrinterInventory,
  runVerifiedXpA160hInstaller,
  storeAndVerifyXpA160hDriver,
  XP_A160H_DRIVER_URL,
} = require("./printer-management.cjs");

protocol.registerSchemesAsPrivileged([{
  scheme: "smartpos",
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
}]);

const preferenceFile = () => path.join(app.getPath("userData"), "printer-preferences.json");
const clientDistPath = app.isPackaged
  ? path.join(process.resourcesPath, "client")
  : path.resolve(__dirname, "..", "client", "dist");
let mainWindow;
let printerPoll;
let lastPrinterSnapshot = "";
let printerWatchPromise;
let inventoryQueryPromise;
let lastInventoryCheck = 0;
let cachedPrinterInventory = { devices: [], queues: [], drivers: [], warnings: [] };

function assertTrustedRenderer(event) {
  const rawUrl = event.senderFrame?.url;
  if (!rawUrl) throw new Error("Printer access is unavailable to this renderer.");
  const url = new URL(rawUrl);
  if (app.isPackaged) {
    if (url.origin !== "smartpos://app") {
      throw new Error("Printer access is unavailable to this renderer.");
    }
    return;
  }
  if (!["http://localhost:5173", "http://127.0.0.1:5173"].includes(url.origin)) {
    throw new Error("Printer access is unavailable to this renderer.");
  }
}

async function getPreferences() {
  try {
    const stored = JSON.parse(await readFile(preferenceFile(), "utf8"));
    return normalizePrinterSettings(stored);
  } catch (error) {
    if (error.code === "ENOENT") return { ...DEFAULT_PRINTER_SETTINGS };
    throw error;
  }
}

async function listPrinters() {
  if (!mainWindow || mainWindow.isDestroyed()) return [];
  return mainWindow.webContents.getPrintersAsync();
}

function getWindowsPrinterInventory() {
  if (!inventoryQueryPromise) {
    inventoryQueryPromise = queryWindowsPrinterInventory()
      .then((inventory) => ({
        ...inventory,
        queues: inventory.queues.map((queue) => {
          const liveStatus = getPrinterLiveStatus(queue);
          return {
            ...queue,
            connectionType: getPrinterConnectionType(queue.portName, queue),
            liveStatus: liveStatus.label,
            isConnected: liveStatus.isConnected,
            canPrint: liveStatus.canPrint,
          };
        }),
      }))
      .finally(() => { inventoryQueryPromise = undefined; });
  }
  return inventoryQueryPromise;
}

async function downloadXpA160hPackage() {
  const response = await net.fetch(XP_A160H_DRIVER_URL, {
    headers: { Referer: DRIVER_DOWNLOAD_REFERER },
  });
  if (!response.ok) {
    throw new Error(`The official Xprinter driver download failed with HTTP ${response.status}.`);
  }
  const responseUrl = new URL(response.url || XP_A160H_DRIVER_URL);
  if (responseUrl.protocol !== "https:" || responseUrl.hostname !== "v4.cecdn.yun300.cn") {
    throw new Error("The Xprinter driver download redirected to an unapproved host.");
  }
  const contentLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > MAX_DRIVER_PACKAGE_BYTES) {
    throw new Error("The Xprinter driver package exceeds the allowed download size.");
  }
  if (!response.body) throw new Error("The official Xprinter driver download returned no file data.");
  const chunks = [];
  let totalBytes = 0;
  for await (const chunk of response.body) {
    const bytes = Buffer.from(chunk);
    totalBytes += bytes.length;
    if (totalBytes > MAX_DRIVER_PACKAGE_BYTES) {
      throw new Error("The Xprinter driver package exceeds the allowed download size.");
    }
    chunks.push(bytes);
  }
  return Buffer.concat(chunks, totalBytes);
}

ipcMain.handle("smartpos:printers:list", async (event) => {
  assertTrustedRenderer(event);
  return listPrinters();
});

ipcMain.handle("smartpos:printers:get-preference", async (event) => {
  assertTrustedRenderer(event);
  return getPreferences();
});

ipcMain.handle("smartpos:printers:set-preference", async (event, printerName) => {
  assertTrustedRenderer(event);
  if (typeof printerName !== "string" || printerName.trim().length === 0 || printerName.trim().length > 256) {
    throw new Error("Choose a printer before saving.");
  }
  const preferences = { ...(await getPreferences()), printerName: printerName.trim() };
  await writeFile(preferenceFile(), JSON.stringify(preferences, null, 2), { encoding: "utf8", mode: 0o600 });
  return preferences;
});

ipcMain.handle("smartpos:printers:get-settings", async (event) => {
  assertTrustedRenderer(event);
  return getPreferences();
});

ipcMain.handle("smartpos:printers:set-settings", async (event, settings) => {
  assertTrustedRenderer(event);
  if (!settings || typeof settings !== "object" || Array.isArray(settings)
    || (settings.printerName !== undefined
      && (typeof settings.printerName !== "string" || settings.printerName.trim().length > 256))
    || (settings.paperWidthMm !== undefined && ![58, 80].includes(settings.paperWidthMm))
    || (settings.automaticDetection !== undefined && typeof settings.automaticDetection !== "boolean")
    || (settings.automaticReceiptPrinting !== undefined && typeof settings.automaticReceiptPrinting !== "boolean")) {
    throw new Error("Printer settings are invalid.");
  }
  const preferences = normalizePrinterSettings({ ...(await getPreferences()), ...settings });
  await writeFile(preferenceFile(), JSON.stringify(preferences, null, 2), { encoding: "utf8", mode: 0o600 });
  return preferences;
});

ipcMain.handle("smartpos:printers:get-inventory", async (event) => {
  assertTrustedRenderer(event);
  return getWindowsPrinterInventory();
});

ipcMain.handle("smartpos:printers:open-xprinter-support", async (event) => {
  assertTrustedRenderer(event);
  await shell.openExternal("https://www.xprinter.net/companyfile/11/");
});

ipcMain.handle("smartpos:printers:install-xp-a160h-driver", async (event) => {
  assertTrustedRenderer(event);
  if (process.platform !== "win32") throw new Error("The XP-A160H driver installer is only available on Windows.");
  const inventory = await getWindowsPrinterInventory();
  const devices = inventory.devices.filter((device) => /xprinter/i.test(device.name));
  if (devices.length !== 1) {
    throw new Error(devices.length
      ? "Multiple Xprinter USB devices are connected. Leave only the XP-A160H connected, then refresh detection."
      : "Connect the Xprinter USB printer before requesting its driver.");
  }
  if (inventory.drivers.some((driver) => /xprinter|xp-a160h/i.test(driver.name))) {
    throw new Error("An Xprinter print driver is already installed. No duplicate driver was downloaded or run.");
  }
  const device = devices[0];
  const response = await dialog.showMessageBox(mainWindow, {
    type: "warning",
    title: "Verify the Xprinter model",
    message: "Only continue if the physical printer label reads XP-A160H.",
    detail: `Windows detected ${device.name} with hardware ID ${device.hardwareIds.join(", ") || device.deviceId}. This generic USB identifier does not prove the model. The official Xprinter 80mm driver listing includes A160H; confirm the label before downloading it. The package will be hash-checked and signature-checked, then Windows will request administrator approval.`,
    buttons: ["Cancel", "Confirm model and install"],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  });
  if (response.response !== 1) return { status: "cancelled" };

  let installerPath = "";
  try {
    const packageBytes = await downloadXpA160hPackage();
    installerPath = await storeAndVerifyXpA160hDriver(app.getPath("temp"), packageBytes);
    await runVerifiedXpA160hInstaller(installerPath);
  } finally {
    if (installerPath) {
      try {
        await unlink(installerPath);
      } catch (error) {
        if (error.code !== "ENOENT") {
          console.error("Could not remove the temporary verified Xprinter installer:", error);
        }
      }
    }
  }

  const updatedInventory = await getWindowsPrinterInventory();
  const installedDriver = updatedInventory.drivers.find((driver) => /xprinter|xp-a160h/i.test(driver.name));
  if (!installedDriver) {
    throw new Error("The installer exited successfully, but Windows does not report an installed Xprinter print driver. Verify the driver in Windows printer settings.");
  }
  const printers = await listPrinters();
  mainWindow.webContents.send("smartpos:printers:changed", { printers, inventory: updatedInventory });
  return { status: "installed", driverName: installedDriver.name };
});

async function watchPrinterChanges() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (printerWatchPromise) return printerWatchPromise;
  printerWatchPromise = (async () => {
    const printers = await listPrinters();
    const preferences = await getPreferences();
    if (preferences.automaticDetection && Date.now() - lastInventoryCheck >= 5_000) {
      lastInventoryCheck = Date.now();
      cachedPrinterInventory = await getWindowsPrinterInventory();
    } else if (!preferences.automaticDetection) {
      cachedPrinterInventory = { devices: [], queues: [], drivers: [], warnings: [] };
    }
    const snapshot = JSON.stringify({
      printers: printers.map(({ name, status, isDefault }) => ({ name, status, isDefault })),
      inventory: cachedPrinterInventory,
    });
    if (lastPrinterSnapshot && snapshot !== lastPrinterSnapshot) {
      mainWindow.webContents.send("smartpos:printers:changed", { printers, inventory: cachedPrinterInventory });
    }
    lastPrinterSnapshot = snapshot;
  })().catch((error) => {
    console.error("Could not monitor installed printers:", error);
  }).finally(() => { printerWatchPromise = undefined; });
  return printerWatchPromise;
}

async function waitForDevelopmentServer(url) {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  throw new Error(`The Smart POS development server did not become available at ${url}.`);
}

async function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 960,
    minWidth: 1024,
    minHeight: 700,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  mainWindow.webContents.on("will-navigate", (event, target) => {
    const url = new URL(target);
    const allowed = app.isPackaged
      ? url.origin === "smartpos://app"
      : ["http://localhost:5173", "http://127.0.0.1:5173"].includes(url.origin);
    if (!allowed) event.preventDefault();
  });

  if (app.isPackaged) {
    await mainWindow.loadURL("smartpos://app/index.html");
  } else {
    const url = "http://localhost:5173";
    await waitForDevelopmentServer(url);
    await mainWindow.loadURL(url);
  }
  await watchPrinterChanges();
  if (!printerPoll) printerPoll = setInterval(() => void watchPrinterChanges(), 5_000);
}

app.whenReady().then(async () => {
  if (app.isPackaged) {
    protocol.handle("smartpos", async (request) => {
      const requestUrl = new URL(request.url);
      if (requestUrl.hostname !== "app") return new Response("Not found", { status: 404 });
      let filePath = path.resolve(clientDistPath, `.${decodeURIComponent(requestUrl.pathname)}`);
      if (filePath !== clientDistPath && !filePath.startsWith(`${clientDistPath}${path.sep}`)) {
        return new Response("Forbidden", { status: 403 });
      }
      try {
        if (!(await stat(filePath)).isFile()) filePath = path.join(clientDistPath, "index.html");
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
        if (path.extname(filePath)) return new Response("Not found", { status: 404 });
        filePath = path.join(clientDistPath, "index.html");
      }
      return net.fetch(pathToFileURL(filePath).toString());
    });
  }
  await createWindow();
}).catch((error) => {
  console.error("Smart POS could not start:", error);
  app.quit();
});

app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0) void createWindow();
});

app.on("window-all-closed", () => {
  if (printerPoll) clearInterval(printerPoll);
  printerPoll = undefined;
  if (process.platform !== "darwin") app.quit();
});
