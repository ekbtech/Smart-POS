import { Printer, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { getErrorMessage } from "../../api";
import {
  discoverReceiptPrinterStatus,
  saveReceiptPrinter,
  testReceiptPrinter,
  type ReceiptPrinterDiscovery,
} from "../../thermal-printer";

export function PrinterManagementPage() {
  const [discovery, setDiscovery] = useState<ReceiptPrinterDiscovery>({
    printers: [],
    defaultPrinterName: "",
    selectedPrinterName: "",
  });
  const [loading, setLoading] = useState(true);
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const refresh = useCallback(async (discoverQz = false) => {
    try {
      const current = await discoverReceiptPrinterStatus({
        includeQzDiscovery: discoverQz && !window.smartPosDesktop,
      });
      setDiscovery(current);
      setError("");
    } catch (reason) {
      setError(getErrorMessage(reason));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const stopListening = window.smartPosDesktop?.onPrintersChanged(() => void refresh());
    return () => {
      stopListening?.();
    };
  }, [refresh]);

  const changeDefault = async (printerName: string) => {
    setNotice("");
    try {
      await saveReceiptPrinter(printerName);
      setDiscovery((current) => ({ ...current, selectedPrinterName: printerName }));
      setNotice(`Default receipt printer saved: ${printerName}.`);
      setError("");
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

  const selectedPrinter = discovery.printers.find(({ name }) => name === discovery.selectedPrinterName);

  return <section className="page-content enterprise-page">
    <div className="page-heading">
      <div><div className="eyebrow"><span className="eyebrow-dot" /> LOCAL POS DEVICE</div><h1>Printer management</h1></div>
      <button type="button" className="button button-light" onClick={() => void refresh(true)} disabled={loading}>
        <RefreshCw size={16} /> {loading ? "Detecting…" : window.smartPosDesktop ? "Refresh" : "Discover printers"}
      </button>
    </div>
    <section className="panel" aria-labelledby="receipt-printer-heading">
      <div className="enterprise-toolbar">
        <div><h2 id="receipt-printer-heading">Receipt printer</h2>
          <p>USB, network, and driver-managed COM connections appear as installed operating-system queues. Background detection does not connect to QZ Tray.</p></div>
        <Printer size={22} aria-hidden="true" />
      </div>
      {error && <div className="mpesa-config-error" role="alert">{error}</div>}
      {notice && <div className="success-banner" role="status">{notice}</div>}
      <div className="transaction-detail-summary">
        <div><span>Selected printer</span><strong>{selectedPrinter?.name ?? (discovery.selectedPrinterName || "Not configured")}</strong></div>
        <div><span>Connection status</span><strong>{selectedPrinter?.status ?? (discovery.selectedPrinterName ? "Disconnected" : "No printer selected")}</strong></div>
        <div><span>Printer type</span><strong>{selectedPrinter?.type ?? "Unknown"}</strong></div>
        <div><span>Default printer</span><strong>{selectedPrinter?.isDefault ? "Yes" : "No"}</strong></div>
      </div>
      <div className="printer-management-form">
        <label htmlFor="receipt-printer-select">Change default printer
          <select id="receipt-printer-select" value={discovery.selectedPrinterName}
            onChange={(event) => void changeDefault(event.target.value)}>
            {!discovery.selectedPrinterName && <option value="">Select an available printer</option>}
            {discovery.printers.map((printer) => <option key={printer.name} value={printer.name}>
              {printer.name}{printer.isDefault ? " (OS default)" : ""}{printer.isConnected ? "" : " (attention required)"}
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
      {discovery.printers.length > 0 && <div className="product-table-wrap"><table className="product-table">
        <thead><tr><th>Printer</th><th>Type</th><th>Status</th><th>OS default</th><th>POS default</th></tr></thead>
        <tbody>{discovery.printers.map((printer) => <tr key={printer.name}>
          <td>{printer.name}</td><td>{printer.type}</td><td>{printer.status}</td>
          <td>{printer.isDefault ? "Yes" : "No"}</td>
          <td>{printer.name === discovery.selectedPrinterName ? "Yes" : "No"}</td>
        </tr>)}</tbody>
      </table></div>}
      {!loading && discovery.printers.length === 0 && !error && <p role="status">
        {window.smartPosDesktop
          ? "No installed printer queues found. Install the printer driver and verify the Windows queue."
          : "No printer queues are loaded. Select Discover printers to query QZ Tray."}
      </p>}
      <p className="muted-copy">Printer preferences are stored locally on this computer. QZ Tray certificate authentication and RSA-SHA512 signing remain required for receipt printing.</p>
    </section>
  </section>;
}
