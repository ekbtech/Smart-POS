import { Camera, CameraOff, X, QrCode, RefreshCw } from "lucide-react";
import type { BrowserMultiFormatReader } from "@zxing/browser";
import { useRef, useState } from "react";
import { useEffect } from "react";
import { api, getErrorMessage } from "../../api";

export function MobileScannerPage() {
  const [pairingId, setPairingId] = useState("");
  const [scannerToken, setScannerToken] = useState("");
  const [scannerMode, setScannerMode] = useState<"pos" | "registration">("pos");
  const [pairingMessage, setPairingMessage] = useState("Scan the pairing QR code displayed on the POS computer.");
  const [cameraError, setCameraError] = useState("");
  const [manualBarcode, setManualBarcode] = useState("");
  const [result, setResult] = useState<{ id?: string; barcode: string; status: string; message: string; productName?: string } | null>(null);
  const [desktopConnected, setDesktopConnected] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [sending, setSending] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const readerRef = useRef<BrowserMultiFormatReader | null>(null);
  const controlsRef = useRef<{ stop: () => void } | null>(null);
  const lastDetectedCodeRef = useRef("");
  const lastDetectionAtRef = useRef(0);
  const sendingRef = useRef(false);
  const awaitingResultRef = useRef(false);
  const pendingResultIdRef = useRef("");
  const pollingRef = useRef(false);

  useEffect(() => {
    let active = true;
    const fragment = new URLSearchParams(window.location.hash.slice(1));
    const pair = fragment.get("pair");
    const separator = pair?.indexOf(".") ?? -1;
    if (pair && separator > 0) {
      const id = pair.slice(0, separator);
      const pairToken = pair.slice(separator + 1);
      window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}`);
      void api.post<{ scannerToken: string; mode: "pos" | "registration" }>(`/pos/scanner/pair/${id}`, { token: pairToken })
        .then(({ data }) => {
          if (!active) return;
          window.sessionStorage.setItem(`smart-pos-scanner:${id}`, data.scannerToken);
          window.sessionStorage.setItem("smart-pos-scanner-id", id);
          window.sessionStorage.setItem("smart-pos-scanner-mode", data.mode);
          setPairingId(id);
          setScannerToken(data.scannerToken);
          setScannerMode(data.mode);
          setPairingMessage(data.mode === "registration"
            ? "Phone paired. Connect to the Products form to identify a new product."
            : "Phone paired. Connect to the POS computer to scan products.");
        })
        .catch((error: unknown) => setPairingMessage(getErrorMessage(error)));
    } else {
      const id = window.sessionStorage.getItem("smart-pos-scanner-id") ?? "";
      const token = id ? window.sessionStorage.getItem(`smart-pos-scanner:${id}`) ?? "" : "";
      const savedMode = window.sessionStorage.getItem("smart-pos-scanner-mode");
      if (id && token) {
        setPairingId(id);
        setScannerToken(token);
        setScannerMode(savedMode === "registration" ? "registration" : "pos");
        setPairingMessage(savedMode === "registration"
          ? "Reconnecting to your product registration session…"
          : "Reconnecting to your paired POS session…");
      }
    }
    return () => { active = false; };
  }, []);

  const sendBarcode = async (barcode: string) => {
    if (!pairingId || !scannerToken || sendingRef.current || awaitingResultRef.current) return;
    sendingRef.current = true;
    setSending(true);
    try {
      const { data } = await api.post<{ accepted: boolean; duplicate: boolean; scanId?: string }>(
        `/pos/scanner/${pairingId}/scans`,
        { barcode },
        { headers: { Authorization: `Bearer ${scannerToken}` } },
      );
      if (data.duplicate) {
        setPairingMessage("Duplicate camera read ignored. Move the camera away and scan again.");
      } else {
        if (data.scanId) {
          awaitingResultRef.current = true;
          pendingResultIdRef.current = data.scanId;
          setResult({ id: data.scanId, barcode, status: "pending", message: "Barcode sent. Waiting for POS…" });
        }
      }
      setCameraError("");
      setManualBarcode("");
    } catch (error) {
      awaitingResultRef.current = false;
      setCameraError(getErrorMessage(error));
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  useEffect(() => {
    if (!pairingId || !scannerToken) return;
    let active = true;
    const checkConnection = async () => {
      if (pollingRef.current) return;
      pollingRef.current = true;
      try {
        const { data } = await api.get<{
          connected: boolean;
          latestResult: { id: string; barcode: string; status: string; message: string; productName?: string } | null;
        }>(`/pos/scanner/${pairingId}/status`, { headers: { Authorization: `Bearer ${scannerToken}` } });
        if (!active) return;
        setCameraError("");
        setDesktopConnected(data.connected);
        if (data.latestResult?.id === pendingResultIdRef.current) {
          awaitingResultRef.current = false;
          pendingResultIdRef.current = "";
          setResult(data.latestResult);
        }
      } catch (error) {
        if (active) {
          setDesktopConnected(false);
          setCameraError(getErrorMessage(error));
        }
      } finally {
        pollingRef.current = false;
      }
    };
    void checkConnection();
    const timer = window.setInterval(() => void checkConnection(), 1500);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [pairingId, scannerToken]);

  const reconnect = async () => {
    setCameraError("");
    try {
      const { data } = await api.post<{ connected: boolean }>(
        `/pos/scanner/${pairingId}/reconnect`,
        {},
        { headers: { Authorization: `Bearer ${scannerToken}` } },
      );
      setCameraError("");
      setDesktopConnected(data.connected);
      setPairingMessage(data.connected ? "Connected to the POS computer." : "Paired, but the POS computer is not responding.");
    } catch (error) {
      setDesktopConnected(false);
      setCameraError(getErrorMessage(error));
    }
  };

  const disconnect = async () => {
    if (!pairingId || !scannerToken) return;
    try {
      await api.post(`/pos/scanner/${pairingId}/disconnect`, {}, {
        headers: { Authorization: `Bearer ${scannerToken}` },
      });
    } catch (error) {
      setCameraError(getErrorMessage(error));
      return;
    }
    stopCamera();
    window.sessionStorage.removeItem(`smart-pos-scanner:${pairingId}`);
    window.sessionStorage.removeItem("smart-pos-scanner-id");
    window.sessionStorage.removeItem("smart-pos-scanner-mode");
    awaitingResultRef.current = false;
    pendingResultIdRef.current = "";
    setPairingId("");
    setScannerToken("");
    setDesktopConnected(false);
    setResult(null);
    setPairingMessage("Scanner disconnected. Scan a new pairing QR code to connect again.");
  };

  const stopCamera = () => {
    controlsRef.current?.stop();
    controlsRef.current = null;
    setScanning(false);
  };
  const startCamera = async () => {
    setCameraError("");
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      setCameraError("Camera access requires this scanner page to be opened over trusted HTTPS.");
      return;
    }
    const video = videoRef.current;
    if (!video) return;
    try {
      const { BrowserMultiFormatReader: Reader } = await import("@zxing/browser");
      readerRef.current ??= new Reader();
      const permissionStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" } },
      });
      permissionStream.getTracks().forEach((track) => track.stop());
      const videoDevices = await Reader.listVideoInputDevices();
      const rearCamera = videoDevices.find((device) => /back|rear|environment/i.test(device.label))
        ?? videoDevices.at(-1);
      const controls = await readerRef.current.decodeFromVideoDevice(
        rearCamera?.deviceId,
        video,
        (decoded) => {
          if (!decoded) {
            if (lastDetectedCodeRef.current && Date.now() - lastDetectionAtRef.current > 800) {
              lastDetectedCodeRef.current = "";
            }
            return;
          }
          const barcode = decoded.getText().trim();
          if (!barcode) return;
          lastDetectionAtRef.current = Date.now();
          if (sendingRef.current || awaitingResultRef.current || barcode === lastDetectedCodeRef.current) return;
          lastDetectedCodeRef.current = barcode;
          void sendBarcode(barcode);
        },
      );
      controlsRef.current = controls;
      setScanning(true);
    } catch (error) {
      setCameraError(error instanceof Error ? error.message : "The rear camera could not be started.");
      setScanning(false);
    }
  };

  useEffect(() => () => controlsRef.current?.stop(), []);

  return (
    <main className="mobile-scanner-page">
      <header className="mobile-scanner-header">
        <span className="brand-mark">s</span>
        <div><strong>Smart POS</strong><small>Phone barcode scanner</small></div>
        <span className={`scanner-connection ${desktopConnected ? "connected" : ""}`}><i />{desktopConnected ? "Laptop connected" : "Laptop offline"}</span>
      </header>
      <section className="mobile-scanner-card">
        <div className="eyebrow"><span className="eyebrow-dot" /> {scannerMode === "registration" ? "PRODUCT REGISTRATION" : "WIRELESS CHECKOUT"}</div>
        <h1>{scannerMode === "registration" ? "Identify a product" : "Scan a product"}</h1>
        <p>{pairingMessage}</p>
        {!window.isSecureContext && <div className="scanner-notice">Open this page through trusted HTTPS to allow Android camera access.</div>}
        {!pairingId || !scannerToken ? (
          <div className="scanner-waiting"><QrCode size={34} /><strong>Pair with the POS computer</strong><span>Open the phone-scanner option at the register and scan its one-time QR code.</span></div>
        ) : <>
          <div className="scanner-video-wrap">
            <video ref={videoRef} muted playsInline autoPlay aria-label="Live barcode camera preview" />
            {scanning && <div className="scanner-target" aria-hidden="true"><i /></div>}
            {!scanning && <div className="scanner-camera-placeholder"><Camera size={30} /><span>Rear camera is stopped</span></div>}
          </div>
          <div className="scanner-controls">
            {!scanning
              ? <button className="scanner-primary" onClick={() => void startCamera()}><Camera size={17} /> Start scanning</button>
              : <button className="scanner-stop" onClick={stopCamera}><CameraOff size={17} /> Stop scanning</button>}
            <button className="scanner-reconnect" onClick={() => void reconnect()}><RefreshCw size={16} /> Reconnect</button>
            <button className="scanner-reconnect" onClick={() => void disconnect()}><X size={16} /> Disconnect</button>
          </div>
          <form className="scanner-manual-form" onSubmit={(event) => {
            event.preventDefault();
            const barcode = manualBarcode.trim();
            if (barcode) void sendBarcode(barcode);
          }}>
            <label htmlFor="manual-mobile-barcode">Enter barcode manually</label>
            <div><input id="manual-mobile-barcode" value={manualBarcode} onChange={(event) => setManualBarcode(event.target.value)} autoComplete="off" maxLength={64} /><button disabled={!manualBarcode.trim() || sending || awaitingResultRef.current}>{sending ? "Sending…" : "Send"}</button></div>
          </form>
          <div className={`scanner-feedback ${result?.status === "added" ? "success" : result?.status === "unknown" || cameraError ? "failure" : ""}`} role="status" aria-live="polite">
            {cameraError ? cameraError : result
              ? <>{result.message}{result.productName && <small>{result.productName} · {result.barcode}</small>}</>
              : desktopConnected ? "Ready. Point the rear camera at a product barcode." : "Waiting for the POS computer to connect."}
          </div>
        </>}
        <p className="scanner-format-note">EAN-13 · EAN-8 · UPC-A · UPC-E · Code 128</p>
      </section>
    </main>
  );
}
