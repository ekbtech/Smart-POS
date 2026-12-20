declare module "qz-tray" {
  interface QzTrayApi {
    security: {
      setCertificatePromise(
        handler: (resolve: (certificate: string) => void, reject: (error: unknown) => void) => void,
        options?: { rejectOnFailure?: boolean },
      ): void;
      setSignatureAlgorithm(algorithm: "SHA512"): void;
      setSignaturePromise(
        handler: (request: string) => (resolve: (signature: string) => void, reject: (error: unknown) => void) => void,
      ): void;
    };
    websocket: {
      isActive(): boolean;
      connect(options?: { retries?: number; delay?: number }): Promise<void>;
      setClosedCallbacks(callbacks: (() => void) | Array<() => void>): void;
    };
    printers: {
      find(): Promise<string[]>;
      details(): Promise<unknown>;
      getDefault(): Promise<string>;
    };
    configs: {
      create(printer: string, options: {
        margins: number;
        orientation: "portrait";
        scaleContent: boolean;
        colorType: "blackwhite";
        units: "mm";
        size: { width: number; height: number; custom: boolean };
      }): unknown;
    };
    print(config: unknown, data: Array<{
      type: "pixel";
      format: "html";
      flavor: "plain";
      data: string;
      options: { pageWidth: number; pageHeight: number };
    }>): Promise<void>;
  }

  const qz: QzTrayApi;
  export default qz;
}

declare module "qz-tray";

interface Window {
  smartPosDesktop?: {
    isDesktop: true;
    listPrinters(): Promise<Array<{ name: string; status: number; isDefault: boolean }>>;
    getPrinterPreference(): Promise<{ printerName: string }>;
    setPrinterPreference(printerName: string): Promise<{ printerName: string }>;
    getPrinterSettings(): Promise<import("./thermal-printer").ReceiptPrinterSettings>;
    setPrinterSettings(settings: import("./thermal-printer").ReceiptPrinterSettings): Promise<import("./thermal-printer").ReceiptPrinterSettings>;
    getPrinterInventory(): Promise<import("./thermal-printer").WindowsPrinterInventory>;
    openXprinterSupport(): Promise<void>;
    installXpA160hDriver(): Promise<{ status: "installed"; driverName: string } | { status: "cancelled" }>;
    onPrintersChanged(callback: (snapshot: import("./thermal-printer").WindowsPrinterChangeSnapshot) => void): () => void;
  };
}
