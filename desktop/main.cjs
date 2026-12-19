const { app, BrowserWindow, ipcMain, net, protocol } = require("electron");
const { readFile, stat, writeFile } = require("node:fs/promises");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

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
    return { printerName: typeof stored.printerName === "string" ? stored.printerName : "" };
  } catch (error) {
    if (error.code === "ENOENT") return { printerName: "" };
    throw error;
  }
}

async function listPrinters() {
  if (!mainWindow || mainWindow.isDestroyed()) return [];
  return mainWindow.webContents.getPrintersAsync();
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
  const preferences = { printerName: printerName.trim() };
  await writeFile(preferenceFile(), JSON.stringify(preferences, null, 2), { encoding: "utf8", mode: 0o600 });
  return preferences;
});

async function watchPrinterChanges() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try {
    const printers = await listPrinters();
    const snapshot = JSON.stringify(printers.map(({ name, status, isDefault }) => ({ name, status, isDefault })));
    if (lastPrinterSnapshot && snapshot !== lastPrinterSnapshot) {
      mainWindow.webContents.send("smartpos:printers:changed", printers);
    }
    lastPrinterSnapshot = snapshot;
  } catch (error) {
    console.error("Could not monitor installed printers:", error);
  }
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
  printerPoll = setInterval(() => void watchPrinterChanges(), 10_000);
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
  if (process.platform !== "darwin") app.quit();
});
