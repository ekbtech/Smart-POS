const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("smartPosDesktop", {
  isDesktop: true,
  listPrinters: () => ipcRenderer.invoke("smartpos:printers:list"),
  getPrinterPreference: () => ipcRenderer.invoke("smartpos:printers:get-preference"),
  setPrinterPreference: (printerName) => ipcRenderer.invoke("smartpos:printers:set-preference", printerName),
  onPrintersChanged: (callback) => {
    const listener = (_event, printers) => callback(printers);
    ipcRenderer.on("smartpos:printers:changed", listener);
    return () => ipcRenderer.removeListener("smartpos:printers:changed", listener);
  },
});
