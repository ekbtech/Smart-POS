import { Eye, PlugZap, Printer, RefreshCw, Trash2 } from "lucide-react";
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { getErrorMessage } from "../../api";
import {
  discoverReceiptPrinterStatus,
  getPrinterAgentJobs,
  getPrinterAgentStatus,
  refreshReceiptPrinterStatus,
  removeSavedPrinterConfiguration,
  saveReceiptPrinter,
  saveReceiptPrinterSettings,
  testReceiptPrinter,
  type LocalPrinterJob,
  type PrinterRole,
  type ReceiptPrinterDiscovery,
  type ReceiptPrinterInfo,
  type ReceiptPrinterSettings,
  type WindowsPrinterInventory,
} from "../../thermal-printer";

const emptyInventory: WindowsPrinterInventory = { devices: [], queues: [], drivers: [], warnings: [] };
const defaultSettings: ReceiptPrinterSettings = {
  printerName: "",
  printerRoles: { receipt: { printerName: "" }, invoice: { printerName: "" } },
  paperWidthMm: 80,
  automaticDetection: true,
  automaticReceiptPrinting: true,
};
const emptyDiscovery: ReceiptPrinterDiscovery = {
  printers: [],
  defaultPrinterName: "",
  selectedPrinterName: "",
  inventory: emptyInventory,
  settings: defaultSettings,
  sampledAt: "",
  isScanning: false,
  lastScanError: "",
  role: "receipt",
};

function statusColor(status: string): string {
  if (status === "Ready" || status === "Connected" || status === "Connected - Idle") return "connected";
  if (status === "Printing") return "printing";
  if (status === "Busy") return "busy";
  if (status === "Error") return "error";
  if (status === "Offline" || status === "Disconnected") return "offline";
  if (status === "Paper Out" || status === "Paper Jam") return "paper";
  return "unknown";
}

function printerIdentityLabel(printer: ReceiptPrinterInfo): string {
  const identifier = printer.deviceIdentifier || printer.pnpDeviceId;
  return identifier || "Windows does not report a unique device identifier";
}

export function PrinterManagementPage() {
  const [discovery, setDiscovery] = useState<ReceiptPrinterDiscovery>(emptyDiscovery);
  const [settings, setSettings] = useState<ReceiptPrinterSettings>(defaultSettings);
  const [jobs, setJobs] = useState<LocalPrinterJob[]>([]);
  const [role, setRole] = useState<PrinterRole>("receipt");
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [testingPrinter, setTestingPrinter] = useState("");
  const [serviceStatus, setServiceStatus] = useState<"connected" | "disconnected">("disconnected");
  const [agentReady, setAgentReady] = useState(false);
  const [detailsPrinter, setDetailsPrinter] = useState("");
  const [installingDriver, setInstallingDriver] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [lastRefresh, setLastRefresh] = useState<Date | null>(null);
  const refreshInFlight = useRef(false);

  const refresh = useCallback(async (force = false) => {
    if (refreshInFlight.current) return;
    refreshInFlight.current = true;
    setRefreshing(true);
    try {
      const currentServiceStatus = await getPrinterAgentStatus();
      setServiceStatus(currentServiceStatus);
      if (currentServiceStatus === "disconnected") {
        setAgentReady(false);
        setError("The local Windows printer agent is not running. Start or install the agent, then refresh.");
        setDiscovery((current) => ({
          ...current,
          printers: current.selectedPrinterName
            ? current.printers
              .filter((printer) => printer.name === current.selectedPrinterName)
              .map((printer) => ({ ...printer, status: "Disconnected", isConnected: false }))
            : [],
        }));
        return;
      }

      const current = force
        ? await refreshReceiptPrinterStatus(role)
        : await discoverReceiptPrinterStatus(role);
      setDiscovery(current);
      setSettings(current.settings);
      setAgentReady(true);
      setLastRefresh(current.sampledAt ? new Date(current.sampledAt) : new Date());
      const currentJobs = await getPrinterAgentJobs();
      setJobs(currentJobs);
      setError(current.lastScanError);
    } catch (reason) {
      const message = getErrorMessage(reason);
      setAgentReady(false);
      if (await getPrinterAgentStatus() === "disconnected") setServiceStatus("disconnected");
      setError(message);
      setDiscovery((current) => ({
        ...current,
        printers: current.selectedPrinterName
          ? current.printers
            .filter((printer) => printer.name === current.selectedPrinterName)
            .map((printer) => ({ ...printer, status: "Disconnected", isConnected: false }))
          : [],
      }));
      setJobs([]);
    } finally {
      refreshInFlight.current = false;
      setRefreshing(false);
      setLoading(false);
    }
  }, [role]);

  useEffect(() => {
    void refresh(true);
    const timer = window.setInterval(() => void refresh(), 5_000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  const changeDefault = async (printerName: string) => {
    setNotice("");
    try {
      await saveReceiptPrinter(printerName, role);
      await refresh(true);
      setNotice(`The ${role} printer is now ${printerName}.`);
      setError("");
    } catch (reason) {
      setError(getErrorMessage(reason));
    }
  };

  const sendTestPrint = async (printerName: string) => {
    setTestingPrinter(printerName);
    setNotice("");
    try {
      await testReceiptPrinter(printerName, role);
      setNotice(`Test receipt was accepted by the Windows spooler for ${printerName}. Confirm it printed physically.`);
      await refresh();
      setError("");
    } catch (reason) {
      setError(getErrorMessage(reason));
    } finally {
      setTestingPrinter("");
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

  const removeConfiguration = async () => {
    try {
      await removeSavedPrinterConfiguration(role);
      await refresh(true);
      setNotice(`Saved ${role} printer configuration was removed. Windows queues were not changed.`);
      setError("");
    } catch (reason) {
      setError(getErrorMessage(reason));
    }
  };

  const installXprinterDriver = async () => {
    if (!window.smartPosDesktop) return;
    setInstallingDriver(true);
    try {
      const result = await window.smartPosDesktop.installXpA160hDriver();
      if (result.status === "cancelled") {
        setNotice("Driver installation was cancelled. No driver change was made.");
      } else {
        setNotice(`Windows now reports the installed driver "${result.driverName}".`);
        await refresh(true);
      }
      setError("");
    } catch (reason) {
      setError(getErrorMessage(reason));
    } finally {
      setInstallingDriver(false);
    }
  };

  const refreshConnection = async (printer: ReceiptPrinterInfo) => {
    await refresh(true);
    setNotice(`Printer status refreshed for ${printer.name}. Disconnect or reconnect its cable in Windows if it remains offline.`);
  };

  const selectedPrinterName = discovery.selectedPrinterName;
  const selectedPrinter = discovery.printers.find((printer) => printer.name === selectedPrinterName);
  const xprinterUsbDetected = discovery.inventory.devices.some((device) =>
    /xprinter/i.test(`${device.name} ${device.manufacturer}`));
  const xprinterDetected = xprinterUsbDetected || discovery.printers.some((printer) =>
    /xprinter/i.test(`${printer.name} ${printer.manufacturer} ${printer.driverName}`));
  const installedXprinterDriver = discovery.inventory.drivers.find((driver) =>
    /xprinter|xp-a160h/i.test(driver.name));

  return <section className="page-content enterprise-page">
    <div className="page-heading">
      <div>
        <div className="eyebrow"><span className="eyebrow-dot" /> LOCAL POS DEVICE</div>
        <h1>Printer management</h1>
      </div>
      <button type="button" className="button button-light" onClick={() => void refresh(true)} disabled={loading || refreshing}>
        <RefreshCw size={16} /> {refreshing ? "Scanning…" : "Refresh printers"}
      </button>
    </div>

    <section className="panel" aria-labelledby="printer-management-heading">
      <div className="enterprise-toolbar">
        <div>
          <h2 id="printer-management-heading">Windows printer agent</h2>
          <p>Printers are detected from Windows queues and Plug and Play device identifiers. USB arrival and removal events trigger a rescan, with a five-second reconciliation scan as a fallback.</p>
        </div>
        <Printer size={22} aria-hidden="true" />
      </div>
      <div className="printer-refresh-meta" role="status">
        <span>Agent: {serviceStatus === "connected" ? "Connected" : "Not running"}</span>
        <span>Discovery: {refreshing || discovery.isScanning ? "Scanning" : settings.automaticDetection ? "Watching for device changes" : "Automatic detection paused"}</span>
        <span>{lastRefresh ? `Last successful scan: ${lastRefresh.toLocaleTimeString("en-KE")}` : "Waiting for first successful scan"}</span>
      </div>

      {error && <div className="mpesa-config-error" role="alert">{error}</div>}
      {notice && <div className="success-banner" role="status">{notice}</div>}

      {serviceStatus === "disconnected" && <div className="printer-driver-guidance">
        <strong>Local printer service unavailable</strong>
        <p>Smart POS will automatically discover Windows printers when the local printer service is running. No pairing code or printer registration is required.</p>
      </div>}

      <div className="transaction-detail-summary">
        <div><span>Configured {role} printer</span><strong>{selectedPrinter?.name ?? (selectedPrinterName || "Not configured")}</strong></div>
        <div><span>Connection status</span><strong>{selectedPrinter?.status ?? (selectedPrinterName ? "Disconnected" : "No printer selected")}</strong></div>
        <div><span>Manufacturer / model</span><strong>{selectedPrinter
          ? [selectedPrinter.manufacturer, selectedPrinter.model].filter(Boolean).join(" / ") || "Not reported by Windows"
          : "Unknown"}</strong></div>
        <div><span>Connection type</span><strong>{selectedPrinter?.connectionType ?? "Unknown"}</strong></div>
        <div><span>Receipt paper</span><strong>{settings.paperWidthMm}mm</strong></div>
      </div>

      <div className="printer-management-form">
        <label htmlFor="printer-role">Printer role
          <select id="printer-role" value={role} onChange={(event) => setRole(event.target.value as PrinterRole)}>
            <option value="receipt">Receipt printing</option>
            <option value="invoice">Invoice printing</option>
          </select>
        </label>
        <label htmlFor="printer-queue-select">Windows printer queue for {role}
          <select id="printer-queue-select" value={selectedPrinterName}
            onChange={(event) => void changeDefault(event.target.value)}>
            <option value="">Select a Windows printer queue</option>
            {discovery.printers.map((printer) => <option key={printer.name} value={printer.name}>
              {printer.name} — {printer.status}
            </option>)}
          </select>
        </label>
      </div>

      {discovery.printers.length > 0 && <div className="product-table-wrap">
        <table className="product-table">
          <thead><tr>
            <th>Printer name</th><th>Manufacturer / model</th><th>Connection</th><th>IP address</th><th>Device identifier</th>
            <th>Windows queue</th><th>Status</th><th>OS default</th><th>POS default</th><th>Last detected</th><th>Actions</th>
          </tr></thead>
          <tbody>{discovery.printers.map((printer) => <Fragment key={printer.name}>
            <tr className={printer.name === selectedPrinterName ? "printer-selected-row" : ""}>
              <td><strong>{printer.name}</strong></td>
              <td>{[printer.manufacturer, printer.model].filter(Boolean).join(" / ") || "Not reported"}</td>
              <td>{printer.connectionType}</td>
              <td>{printer.ipAddress || "—"}</td>
              <td><code>{printerIdentityLabel(printer)}</code></td>
              <td>{printer.name}</td>
              <td><span className={`printer-status-badge printer-status-${statusColor(printer.status)}`}>{printer.status}</span></td>
              <td>{printer.isDefault === null ? "Unknown" : printer.isDefault ? "Yes" : "No"}</td>
              <td>{printer.roles.includes(role) ? "Yes" : "No"}</td>
              <td>{printer.lastDetectedAt ? new Date(printer.lastDetectedAt).toLocaleTimeString("en-KE") : "Unavailable"}</td>
              <td><div className="row-actions">
                {!printer.roles.includes(role) && <button type="button" className="button button-light"
                  onClick={() => void changeDefault(printer.name)}>Set as default</button>}
                <button type="button" className="button button-light" disabled={!printer.isConnected
                  || !printer.roles.includes(role) || testingPrinter === printer.name}
                  onClick={() => void sendTestPrint(printer.name)}>
                  <Printer size={14} /> {testingPrinter === printer.name ? "Testing…" : "Test print"}
                </button>
                {!printer.isConnected && <button type="button" className="button button-light"
                  onClick={() => void refreshConnection(printer)}>
                  <PlugZap size={14} /> Rescan
                </button>}
                <button type="button" className="button button-light"
                  aria-expanded={detailsPrinter === printer.name}
                  onClick={() => setDetailsPrinter((current) => current === printer.name ? "" : printer.name)}>
                  <Eye size={14} /> Details
                </button>
                {printer.roles.includes(role) && <button type="button" className="button button-light"
                  onClick={() => void removeConfiguration()}>
                  <Trash2 size={14} /> Remove saved
                </button>}
              </div></td>
            </tr>
            {detailsPrinter === printer.name && <tr>
              <td colSpan={11}>
                <div className="printer-driver-guidance">
                  <strong>Windows-reported printer details</strong>
                  <span>Plug and Play instance: <code>{printer.pnpDeviceId || "Not reported"}</code></span>
                  <span>Hardware IDs: <code>{printer.hardwareIds.join(", ") || "Not reported"}</code></span>
                  <span>Port: <code>{printer.portName || "Not reported"}</code> (shown for diagnostics; never used as permanent identity)</span>
                  <span>Network IP: <code>{printer.ipAddress || "Not reported by Windows"}</code></span>
                  <span>Driver: {printer.driverName || "Not reported"}</span>
                  <span>Connection status is based on Windows spooler and PnP fields; successful spooler submission does not prove paper output.</span>
                </div>
              </td>
            </tr>}
          </Fragment>)}</tbody>
        </table>
      </div>}

      {!loading && agentReady && discovery.printers.length === 0 && <p role="status">
        Windows did not report any installed printer queues. Connect the printer, install the model-specific Windows driver if needed, and refresh.
      </p>}

      <div className="printer-management-form">
        <label htmlFor="printer-paper-width">Receipt paper width
          <select id="printer-paper-width" value={settings.paperWidthMm}
            onChange={(event) => void updateSetting({ paperWidthMm: event.target.value === "58" ? 58 : 80 })}>
            <option value={58}>58mm</option>
            <option value={80}>80mm</option>
          </select>
        </label>
        <label className="printer-setting-toggle">
          <input type="checkbox" checked={settings.automaticDetection}
            onChange={(event) => void updateSetting({ automaticDetection: event.target.checked })} />
          Automatically discover Windows printer and USB changes
        </label>
        <label className="printer-setting-toggle">
          <input type="checkbox" checked={settings.automaticReceiptPrinting}
            onChange={(event) => void updateSetting({ automaticReceiptPrinting: event.target.checked })} />
          Print receipts automatically after completed sales
        </label>
      </div>

      {window.smartPosDesktop && xprinterUsbDetected && !installedXprinterDriver
        && <div className="printer-driver-guidance">
          <strong>Driver installation</strong>
          <p>Windows reported an Xprinter device. Confirm its exact model before using an official manufacturer driver; Smart POS will not infer the driver from a generic USB identifier.</p>
          <button type="button" className="button button-primary" disabled={installingDriver}
            onClick={() => void installXprinterDriver()}>
            {installingDriver ? "Verifying and starting installer…" : "Install verified XP-A160H driver"}
          </button>
        </div>}
      {xprinterDetected && <div className="printer-driver-guidance">
        <strong>Model-specific driver information</strong>
        <p>Choose the exact model and Windows 11 driver from the manufacturer. The agent will not download, install, or claim a driver without administrator approval and verification.</p>
        <button type="button" className="button button-light"
          onClick={() => window.smartPosDesktop
            ? void window.smartPosDesktop.openXprinterSupport()
            : window.open("https://www.xprinter.net/companyfile/11/", "_blank", "noopener,noreferrer")}>
          Open official Xprinter support
        </button>
      </div>}

      {agentReady && <section aria-labelledby="printer-job-log-heading">
        <h3 id="printer-job-log-heading">Recent local print jobs</h3>
        {jobs.length
          ? <div className="product-table-wrap"><table className="product-table">
            <thead><tr><th>Receipt</th><th>Printer</th><th>Role</th><th>Submitted</th><th>Status</th><th>Details</th></tr></thead>
            <tbody>{jobs.map((job) => <tr key={job.id}>
              <td>{job.receiptNumber || "—"}</td><td>{job.printerName}</td><td>{job.role}</td>
              <td>{job.submittedAt ? new Date(job.submittedAt).toLocaleString("en-KE") : "—"}</td>
              <td><span className={`printer-status-badge printer-status-${statusColor(job.status)}`}>{job.status}</span></td>
              <td>{job.error || (job.spoolerJobId ? `Windows job ${job.spoolerJobId}` : "No spooler job id")}</td>
            </tr>)}</tbody>
          </table></div>
          : <p>No print jobs have been recorded by this local agent.</p>}
      </section>}

      <p className="muted-copy">Printer preferences and print-job history are stored on this cashier computer. USB reconnection is monitored through Windows device events; the agent does not create queues or change Windows ports. When Windows does not expose a unique physical identifier, queue renames cannot be safely matched automatically. Unplugging or reconnecting a USB cable is performed at the device; use Rescan to request an immediate Windows inventory.</p>
    </section>
  </section>;
}
