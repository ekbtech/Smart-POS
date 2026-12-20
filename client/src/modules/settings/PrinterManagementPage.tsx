import { Printer, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { getErrorMessage } from "../../api";
import {
  discoverReceiptPrinterStatus,
  getReceiptPrinterSettings,
  onQzTrayConnectionChange,
  saveReceiptPrinter,
  saveReceiptPrinterSettings,
  testReceiptPrinter,
  type ReceiptPrinterDiscovery,
  type ReceiptPrinterSettings,
  type WindowsPrinterInventory,
} from "../../thermal-printer";

export function PrinterManagementPage() {
  const [discovery, setDiscovery] = useState<ReceiptPrinterDiscovery>({
    printers: [],
    defaultPrinterName: "",
    selectedPrinterName: "",
  });
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [settings, setSettings] = useState<ReceiptPrinterSettings>({
    printerName: "",
    paperWidthMm: 80,
    automaticDetection: true,
    automaticReceiptPrinting: true,
  });
  const [inventory, setInventory] = useState<WindowsPrinterInventory>({ devices: [], queues: [], drivers: [] });
  const [installingDriver, setInstallingDriver] = useState(false);
  const [lastRefresh, setLastRefresh] = useState<Date | null>(null);
  const [discoveryStatus, setDiscoveryStatus] = useState<"Connected" | "Disconnected" | "Detecting" | "Ready" | "Error">("Detecting");
  const refreshInFlight = useRef(false);

  const refresh = useCallback(async (loadUsbInventory = true) => {
    if (refreshInFlight.current) return;
    refreshInFlight.current = true;
    setRefreshing(true);
    setDiscoveryStatus("Detecting");
    try {
      const current = await discoverReceiptPrinterStatus();
      setDiscovery(current);
      setSettings(await getReceiptPrinterSettings());
      const selected = current.printers.find(({ name }) => name === current.selectedPrinterName);
      setDiscoveryStatus(selected
        ? selected.status === "Ready" ? "Ready" : selected.isConnected ? "Connected" : "Disconnected"
        : "Disconnected");
      if (window.smartPosDesktop && loadUsbInventory) {
        const nextInventory = await window.smartPosDesktop.getPrinterInventory();
        setInventory(nextInventory);
        setLastRefresh(nextInventory.sampledAt ? new Date(nextInventory.sampledAt) : new Date());
      } else {
        if (!window.smartPosDesktop) setInventory({ devices: [], queues: [], drivers: [] });
        setLastRefresh(new Date());
      }
      setError("");
    } catch (reason) {
      setDiscoveryStatus("Error");
      if (!window.smartPosDesktop) {
        setDiscovery((current) => {
          const selected = current.printers.find(({ name }) => name === current.selectedPrinterName);
          return {
            ...current,
            printers: selected
              ? [{ ...selected, status: "Disconnected", isConnected: false }]
              : [],
          };
        });
      }
      setError(getErrorMessage(reason));
    } finally {
      refreshInFlight.current = false;
      setRefreshing(false);
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const liveRefresh = window.setInterval(() => void refresh(true), 5_000);
    const stopQzListening = window.smartPosDesktop ? undefined : onQzTrayConnectionChange((connected) => {
      if (connected) {
        void refresh();
        return;
      }
      setDiscoveryStatus("Disconnected");
      setDiscovery((current) => {
        const selected = current.printers.find(({ name }) => name === current.selectedPrinterName);
        return {
          ...current,
          printers: selected
            ? [{ ...selected, status: "Disconnected", isConnected: false }]
            : [],
        };
      });
    });
    const stopListening = window.smartPosDesktop?.onPrintersChanged((snapshot) => {
      setInventory(snapshot.inventory);
      setLastRefresh(snapshot.inventory.sampledAt ? new Date(snapshot.inventory.sampledAt) : new Date());
      void refresh(false);
    });
    return () => {
      window.clearInterval(liveRefresh);
      stopQzListening?.();
      stopListening?.();
    };
  }, [refresh]);

  const changeDefault = async (printerName: string) => {
    setNotice("");
    try {
      await saveReceiptPrinter(printerName);
      setDiscovery((current) => ({ ...current, selectedPrinterName: printerName }));
      setSettings((current) => ({ ...current, printerName }));
      setNotice(`Default receipt printer saved: ${printerName}.`);
      setError("");
    } catch (reason) {
      setError(getErrorMessage(reason));
    }
  };

  const installXprinterDriver = async () => {
    if (!window.smartPosDesktop) return;
    setInstallingDriver(true);
    setNotice("");
    try {
      const result = await window.smartPosDesktop.installXpA160hDriver();
      if (result.status === "cancelled") {
        setNotice("Driver installation was cancelled. No driver change was made.");
      } else {
        setNotice(`Windows now reports the installed driver "${result.driverName}".`);
        await refresh();
      }
      setError("");
    } catch (reason) {
      setError(getErrorMessage(reason));
    } finally {
      setInstallingDriver(false);
    }
  };

  const updateSetting = async (update: Partial<ReceiptPrinterSettings>) => {
    const next = { ...settings, ...update };
    try {
      await saveReceiptPrinterSettings(next);
      setSettings(next);
      setNotice("Printer settings saved on this computer.");
      setError("");
    } catch (reason) {
      setError(getErrorMessage(reason));
    }
  };

  const openVendorDriverPage = async () => {
    try {
      if (window.smartPosDesktop) await window.smartPosDesktop.openXprinterSupport();
      else window.open("https://www.xprinter.net/companyfile/11/", "_blank", "noopener,noreferrer");
    } catch (reason) {
      setError(getErrorMessage(reason));
    }
  };

  const sendTestPrint = async () => {
    if (!discovery.selectedPrinterName) return;
    setTesting(true);
    setNotice("");
    try {
      await testReceiptPrinter(discovery.selectedPrinterName);
      setNotice(`Test receipt sent to ${discovery.selectedPrinterName}. Confirm it printed physically.`);
      setError("");
    } catch (reason) {
      setError(getErrorMessage(reason));
    } finally {
      setTesting(false);
    }
  };

  const getQueueStatus = (queue: WindowsPrinterInventory["queues"][number]) => {
    if (queue.liveStatus) return queue.liveStatus;
    if (queue.workOffline) return "Offline";
    return "Status unavailable";
  };
  const getStatusColor = (status: string) => {
    if (status === "Ready" || status === "Connected") return "connected";
    if (status === "Disconnected") return "offline";
    if (status === "Detecting") return "busy";
    if (status === "Error") return "error";
    if (status === "Printing") return "printing";
    if (status === "Busy") return "busy";
    if (status === "Offline") return "offline";
    if (status === "Paper Out" || status === "Paper Jam") return "paper";
    if (status === "Connected - Idle") return "connected";
    return "unknown";
  };

  const selectedPrinter = discovery.printers.find(({ name }) => name === discovery.selectedPrinterName);
  const installedXprinterDriver = inventory.drivers.find((driver) => /xprinter|xp-a160h/i.test(driver.name));
  const xprinterUsbDetected = inventory.devices.some((device) => /xprinter/i.test(device.name));
  const xprinterDetected = inventory.devices.some((device) => /xprinter/i.test(device.name))
    || discovery.printers.some((printer) => /xprinter/i.test(printer.name));

  return <section className="page-content enterprise-page">
    <div className="page-heading">
      <div><div className="eyebrow"><span className="eyebrow-dot" /> LOCAL POS DEVICE</div><h1>Printer management</h1></div>
      <button type="button" className="button button-light" onClick={() => void refresh()} disabled={loading || refreshing}>
        <RefreshCw size={16} /> {loading || refreshing ? "Detecting…" : "Refresh Printers"}
      </button>
    </div>
    <section className="panel" aria-labelledby="receipt-printer-heading">
      <div className="enterprise-toolbar">
        <div><h2 id="receipt-printer-heading">Receipt printer</h2>
          <p>Printer queues refresh automatically while this page is open. QZ Tray supplies the live queue names in the browser; the desktop app also shows Windows spooler and USB status.</p></div>
        <Printer size={22} aria-hidden="true" />
      </div>
      <div className="printer-refresh-meta" role="status">
        <span>Discovery: {discoveryStatus}</span>
        <span>{lastRefresh ? `Last successful refresh: ${lastRefresh.toLocaleTimeString("en-KE")}` : "Waiting for first printer refresh"}</span>
        <span>Automatic refresh every 5 seconds</span>
      </div>
      {error && <div className="mpesa-config-error" role="alert">{error}</div>}
      {notice && <div className="success-banner" role="status">{notice}</div>}
      <div className="transaction-detail-summary">
        <div><span>Selected printer</span><strong>{selectedPrinter?.name ?? (discovery.selectedPrinterName || "Not configured")}</strong></div>
        <div><span>Connection status</span><strong>{selectedPrinter?.status ?? (discovery.selectedPrinterName ? "Disconnected" : "No printer selected")}</strong></div>
        <div><span>Printer type</span><strong>{selectedPrinter?.type ?? "Unknown"}</strong></div>
        <div><span>Default printer</span><strong>{selectedPrinter?.isDefault ? "Yes" : "No"}</strong></div>
        <div><span>Receipt paper</span><strong>{settings.paperWidthMm}mm</strong></div>
      </div>
      <div className="printer-management-form">
        <label htmlFor="receipt-printer-select">Change default printer
          <select id="receipt-printer-select" value={discovery.selectedPrinterName}
            onChange={(event) => void changeDefault(event.target.value)}>
            {!discovery.selectedPrinterName && <option value="">Select an available printer</option>}
            {discovery.selectedPrinterName && !selectedPrinter?.isConnected
              && <option value={discovery.selectedPrinterName} disabled>{discovery.selectedPrinterName} (Disconnected)</option>}
            {discovery.printers.filter(({ isConnected }) => isConnected).map((printer) => <option key={printer.name} value={printer.name}>
              {printer.name}{printer.isDefault ? " (OS default)" : ""}
            </option>)}
          </select>
        </label>
      </div>
      <div className="row-actions">
        <button type="button" className="button button-primary" onClick={() => void sendTestPrint()}
          disabled={!selectedPrinter?.isConnected || testing}>
          <Printer size={16} /> {testing ? "Sending test…" : "Test print"}
        </button>
        <span role="status">{discovery.printers.length} printer queue{discovery.printers.length === 1 ? "" : "s"} detected</span>
      </div>
      <div className="printer-management-form">
        <label htmlFor="receipt-paper-width">Receipt paper width
          <select id="receipt-paper-width" value={settings.paperWidthMm}
            onChange={(event) => void updateSetting({ paperWidthMm: event.target.value === "58" ? 58 : 80 })}>
            <option value={58}>58mm</option>
            <option value={80}>80mm</option>
          </select>
        </label>
        <label className="printer-setting-toggle">
          <input type="checkbox" checked={settings.automaticDetection}
            onChange={(event) => void updateSetting({ automaticDetection: event.target.checked })} />
          Automatically detect newly installed printers
        </label>
        <label className="printer-setting-toggle">
          <input type="checkbox" checked={settings.automaticReceiptPrinting}
            onChange={(event) => void updateSetting({ automaticReceiptPrinting: event.target.checked })} />
          Print receipts automatically after completed sales
        </label>
      </div>
      {discovery.printers.length > 0 && <div className="product-table-wrap"><table className="product-table">
        <thead><tr><th>Printer</th><th>Type</th><th>Status</th><th>OS default</th><th>POS default</th></tr></thead>
        <tbody>{discovery.printers.map((printer) => <tr key={printer.name}>
          <td>{printer.name}</td><td>{printer.type}</td><td>{printer.status}</td>
          <td>{printer.isDefault ? "Yes" : "No"}</td>
          <td>{printer.name === discovery.selectedPrinterName ? "Yes" : "No"}</td>
        </tr>)}</tbody>
      </table></div>}
      {window.smartPosDesktop && <>
        <h3>Connected USB printer devices</h3>
        {inventory.devices.length
          ? <div className="product-table-wrap"><table className="product-table">
            <thead><tr><th>Windows device name</th><th>Reported manufacturer</th><th>Hardware ID</th><th>Device status</th><th>PnP driver check</th></tr></thead>
            <tbody>{inventory.devices.map((device) => <tr key={device.deviceId}>
              <td>{device.name}</td>
              <td>{device.manufacturer || "Not reported"}</td>
              <td><code>{device.hardwareIds.join(", ") || device.deviceId}</code></td>
              <td>{device.status}</td>
              <td>{device.problemCode === 0
                ? "No Windows PnP problem reported; this does not verify the thermal print driver"
                : device.problemCode === null ? "Unknown" : `Windows problem code ${device.problemCode}`}</td>
            </tr>)}</tbody>
          </table></div>
          : <p role="status">No matching USB printer device was detected. Printer queues connected over network or COM may still appear above.</p>}
        <h3>Installed Windows printer queues</h3>
        {inventory.queues.length
          ? <div className="product-table-wrap"><table className="product-table">
            <thead><tr><th>Printer</th><th>Connection type</th><th>Installed print driver</th><th>Port</th><th>Live status</th><th>POS default</th></tr></thead>
            <tbody>{inventory.queues.map((queue) => <tr key={queue.name} className={queue.name === discovery.selectedPrinterName ? "printer-selected-row" : ""}>
              <td><strong>{queue.name}</strong></td>
              <td>{queue.connectionType ?? "Unknown"}</td>
              <td>{queue.driverName || "Not reported"}</td>
              <td>{queue.portName || "Not reported"}</td>
              <td><span className={`printer-status-badge printer-status-${getStatusColor(getQueueStatus(queue))}`}>{getQueueStatus(queue)}</span></td>
              <td>{queue.name === discovery.selectedPrinterName ? "Yes" : "No"}</td>
            </tr>)}</tbody>
          </table></div>
          : <p role="status">Windows did not report any installed printer queues.</p>}
        <div className="printer-driver-guidance">
          <strong>Driver installation</strong>
          <p>Smart POS reports the USB hardware ID and the installed Windows queue driver but does not guess or silently install a driver. The detected device identity must match the exact printer model and a signed vendor package before automatic installation is safe.</p>
          {installedXprinterDriver && <p role="status">Windows reports the Xprinter driver "{installedXprinterDriver.name}" as installed. The queue and physical printer still need to be verified.</p>}
          {window.smartPosDesktop && xprinterUsbDetected && !installedXprinterDriver && <button
            type="button"
            className="button button-primary"
            disabled={installingDriver}
            onClick={() => void installXprinterDriver()}
          >{installingDriver ? "Verifying and starting installer…" : "Install verified XP-A160H driver"}</button>}
          {xprinterDetected && <button type="button" className="button button-light" onClick={() => void openVendorDriverPage()}>
            Open official Xprinter 80mm driver page
          </button>}
        </div>
      </>}
      {!loading && discovery.printers.length === 0 && !error && <p role="status">
        {window.smartPosDesktop
          ? "No installed printer queues found. Install the printer driver and verify the Windows queue."
          : "No printer queues are available. Make sure QZ Tray is running and authenticated."}
      </p>}
      <p className="muted-copy">Printer preferences are stored locally on this computer. QZ Tray certificate authentication and RSA-SHA512 signing remain required for receipt printing. Browser detection queries live QZ Tray queues; the desktop app also uses Windows device and queue metadata. Detection never installs a driver or changes the Windows default printer.</p>
    </section>
  </section>;
}
