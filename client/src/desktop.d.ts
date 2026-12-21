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
