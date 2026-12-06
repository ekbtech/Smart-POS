import { Camera, CameraOff, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

type ProductBarcodeScannerProps = {
  initialBarcode: string;
  lookupPending: boolean;
  onClose: () => void;
  onLookup: (barcode: string) => void;
};

export function ProductBarcodeScanner({
  initialBarcode,
  lookupPending,
  onClose,
  onLookup,
}: ProductBarcodeScannerProps) {
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState("");
  const [manualBarcode, setManualBarcode] = useState(initialBarcode);
  const videoRef = useRef<HTMLVideoElement>(null);
  const controlsRef = useRef<{ stop: () => void } | null>(null);
  const barcodeHandledRef = useRef(false);

  const stopCamera = () => {
    controlsRef.current?.stop();
    controlsRef.current = null;
    setScanning(false);
  };

  const closeScanner = () => {
    stopCamera();
    onClose();
  };

  const submitBarcode = (value: string) => {
    const barcode = value.trim();
    if (!/^[\x21-\x7E]{1,64}$/.test(barcode)) {
      setError("Enter a printable barcode of up to 64 characters.");
      return;
    }
    closeScanner();
    onLookup(barcode);
  };

  const startCamera = async () => {
    setError("");
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      setError("Camera access requires this page to be opened over trusted HTTPS.");
      return;
    }
    const video = videoRef.current;
    if (!video) return;
    try {
      const { BrowserMultiFormatReader: Reader } = await import("@zxing/browser");
      const permissionStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } } });
      permissionStream.getTracks().forEach((track) => track.stop());
      const devices = await Reader.listVideoInputDevices();
      const rearCamera = devices.find((device) => /back|rear|environment/i.test(device.label)) ?? devices.at(-1);
      barcodeHandledRef.current = false;
      controlsRef.current = await new Reader().decodeFromVideoDevice(
        rearCamera?.deviceId,
        video,
        (decoded) => {
          if (!decoded || barcodeHandledRef.current) return;
          const barcode = decoded.getText().trim();
          if (!/^[\x21-\x7E]{1,64}$/.test(barcode)) {
            setError("This code is not a supported printable barcode.");
            return;
          }
          barcodeHandledRef.current = true;
          setManualBarcode(barcode);
          closeScanner();
          onLookup(barcode);
        },
      );
      setScanning(true);
    } catch (cameraError) {
      setError(cameraError instanceof Error ? cameraError.message : "The rear camera could not be started.");
      setScanning(false);
    }
  };

  useEffect(() => () => controlsRef.current?.stop(), []);

  return <div className="product-barcode-backdrop" role="dialog" aria-modal="true" aria-labelledby="product-barcode-title">
    <section className="product-barcode-dialog">
      <button className="product-barcode-close" type="button" aria-label="Close barcode scanner" onClick={closeScanner}><X size={18} /></button>
      <span className="eyebrow">PRODUCT LOOKUP</span>
      <h2 id="product-barcode-title">Scan a product barcode</h2>
      <p>Use your device camera or enter the barcode manually. Product details are retrieved automatically from online catalogues when available.</p>
      <video ref={videoRef} muted playsInline autoPlay aria-label="Live barcode camera preview" />
      {error && <div className="pos-login-error" role="alert">{error}</div>}
      <div className="product-barcode-dialog-actions">
        {!scanning
          ? <button className="button button-dark" type="button" onClick={() => void startCamera()}><Camera size={15} /> Start camera</button>
          : <button className="small-action" type="button" onClick={stopCamera}><CameraOff size={15} /> Stop camera</button>}
      </div>
      <form className="product-barcode-manual" onSubmit={(event) => {
        event.preventDefault();
        submitBarcode(manualBarcode);
      }}>
        <label htmlFor="manual-product-barcode">Manual barcode entry</label>
        <div><input id="manual-product-barcode" value={manualBarcode} onChange={(event) => setManualBarcode(event.target.value)} autoComplete="off" maxLength={64} />
          <button className="small-action" type="submit" disabled={lookupPending}>{lookupPending ? "Looking up…" : "Use & look up"}</button></div>
      </form>
      <small>Supports EAN-13, EAN-8, UPC-A, UPC-E and Code 128. Internet product lookup is available for EAN/UPC formats only. Camera access requires HTTPS.</small>
    </section>
  </div>;
}
