const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("smartPosDesktop", {
  isDesktop: true,
  listPrinters: () => ipcRenderer.invoke("smartpos:printers:list"),
  getPrinterPreference: () => ipcRenderer.invoke("smartpos:printers:get-preference"),
  setPrinterPreference: (printerName) => ipcRenderer.invoke("smartpos:printers:set-preference", printerName),
  getPrinterSettings: () => ipcRenderer.invoke("smartpos:printers:get-settings"),
  setPrinterSettings: (settings) => ipcRenderer.invoke("smartpos:printers:set-settings", settings),
  getPrinterInventory: () => ipcRenderer.invoke("smartpos:printers:get-inventory"),
  openXprinterSupport: () => ipcRenderer.invoke("smartpos:printers:open-xprinter-support"),
  installXpA160hDriver: () => ipcRenderer.invoke("smartpos:printers:install-xp-a160h-driver"),
  onPrintersChanged: (callback) => {
    const listener = (_event, printers) => callback(printers);
    ipcRenderer.on("smartpos:printers:changed", listener);
    return () => ipcRenderer.removeListener("smartpos:printers:changed", listener);
  },
});
