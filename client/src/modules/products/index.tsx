import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpDown, Camera, CircleDollarSign, PackagePlus, Plus, Search, ShieldCheck, X, RotateCcw, Download, QrCode, RefreshCw, ScanBarcode, Smartphone, Trash2, Upload } from "lucide-react";
import { useRef, useState } from "react";
import { useEffect } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { api, getErrorMessage, type Product, type User } from "../../api";
import { SpreadsheetGrid } from "../../SpreadsheetGrid";
import { RecordModal as RecordEditModal } from "../../RecordModal";
import { ProductBarcodeScanner } from "../scanner/ProductBarcodeScanner";
import { EmptyState, ErrorBanner, LoadingRows, downloadCsv, money } from "../../shared";

type ProductLookupResponse = {
  found: boolean;
  duplicate?: { id: number; sku: string; name: string; isActive: boolean };
  externalLookupSkipped?: boolean;
  name?: string;
  brand?: string;
  category?: string;
  packageSize?: string;
  description?: string;
  imageUrl?: string;
};

const unitForPackageSize = (value: string): Product["unit"] | undefined => {
  const match = value.match(/(?:^|\s)\d+(?:[.,]\d+)?\s*(kg|g|ml|l|litre|liter)\b/i);
  const unit = match?.[1]?.toLowerCase();
  if (unit === "kg") return "kg";
  if (unit === "g") return "g";
  if (unit === "ml") return "ml";
  if (unit === "l" || unit === "litre" || unit === "liter") return "litre";
  return undefined;
};

const normalizedCategory = (value: string) => value.toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

const matchingCategory = (suggestion: string, existingCategories: string[] | undefined) => {
  const candidates = suggestion.split(/[>,]/).map(normalizedCategory).filter(Boolean);
  return existingCategories?.find((category) => candidates.includes(normalizedCategory(category)));
};

const generateInternalBarcode = () => {
  const randomParts = crypto.getRandomValues(new Uint32Array(2));
  const randomDigits = ((BigInt(randomParts[0]!) << 32n) | BigInt(randomParts[1]!)) % 10_000_000_000n;
  const data = `20${randomDigits.toString().padStart(10, "0")}`;
  const weightedSum = [...data].reduce((sum, digit, index) => sum + Number(digit) * (index % 2 === 0 ? 1 : 3), 0);
  return `${data}${(10 - (weightedSum % 10)) % 10}`;
};

const productCsvFields = ["sku", "barcode", "name", "brand", "packageSize", "description", "category", "unit", "sellingPrice", "purchasePrice", "taxRate", "reorderLevel", "openingStock", "currentStock"];

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (quoted) {
      if (character === '"' && text[index + 1] === '"') { cell += '"'; index += 1; }
      else if (character === '"') quoted = false;
      else cell += character;
    } else if (character === '"' && cell.length === 0) quoted = true;
    else if (character === ",") { row.push(cell); cell = ""; }
    else if (character === "\n") {
      row.push(cell.replace(/\r$/, ""));
      if (row.some((value) => value.trim())) rows.push(row);
      row = [];
      cell = "";
    } else cell += character;
  }
  if (quoted) throw new Error("The CSV file contains an unclosed quoted field.");
  if (cell.length || row.length) {
    row.push(cell.replace(/\r$/, ""));
    if (row.some((value) => value.trim())) rows.push(row);
  }
  return rows;
}

export function ProductsPage({ user, mode }: { user: User; mode: "add" | "list" }) {
  const query = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const isAdmin = user.roles.includes("admin");
  const canManage = user.roles.some((role) => ["admin", "manager", "inventory_manager"].includes(role));
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("");
  const [stockStatus, setStockStatus] = useState("");
  const [sort, setSort] = useState("name");
  const [direction, setDirection] = useState<"asc" | "desc">("asc");
  const [includeInactive, setIncludeInactive] = useState(canManage);
  const [formError, setFormError] = useState("");
  const [success, setSuccess] = useState("");
  const [lookupMessage, setLookupMessage] = useState("");
  const [lookupNeedsRetry, setLookupNeedsRetry] = useState(false);
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [activateOnSave, setActivateOnSave] = useState(false);
  const [productFormOpen, setProductFormOpen] = useState(mode === "add");
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [imagePreview, setImagePreview] = useState<string | null>(null);
  const [lookupImageUrl, setLookupImageUrl] = useState<string | null>(null);
  const [barcodeCameraOpen, setBarcodeCameraOpen] = useState(false);
  const [registrationScannerOpen, setRegistrationScannerOpen] = useState(false);
  const [registrationPairing, setRegistrationPairing] = useState<{ id: string; qr: string; expiresAt: string } | null>(null);
  const [registrationScannerError, setRegistrationScannerError] = useState("");
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState<{ imported: number; inactive: number; failures: string[]; failureCount: number } | null>(null);
  const productsEndRef = useRef<HTMLDivElement>(null);
  const lastLookupBarcodeRef = useRef("");
  const lastLookupResultRef = useRef<{ barcode: string; result: ProductLookupResponse } | null>(null);
  const barcodeLookupRequestsRef = useRef(new Map<string, Promise<ProductLookupResponse | null>>());
  const processedRegistrationScansRef = useRef(new Set<string>());
  const registrationScanProcessingRef = useRef(false);
  const autoLookupValuesRef = useRef<Partial<Record<"name" | "brand" | "category" | "packageSize" | "description" | "unit", string>>>({});
  const schema = z.object({
    sku: z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9._-]+$/, "Use letters, numbers, dots, dashes, or underscores."),
    barcode: z.string().trim().max(64).optional(),
    name: z.string().trim().min(2).max(180),
    brand: z.string().trim().max(120).optional(),
    packageSize: z.string().trim().min(1, "Packaging size is required.").max(80),
    description: z.string().trim().max(2000).optional(),
    category: z.string().trim().min(2).max(100),
    unit: z.enum(["piece", "pack", "packet", "carton", "kg", "g", "litre", "ml", "block", "book", "box", "ream", "roll", "set"]),
    sellingPrice: z.string().regex(/^\d{1,10}(\.\d{1,2})?$/).refine((value) => Number(value) > 0),
    purchasePrice: z.string().regex(/^\d{1,10}(\.\d{1,2})?$/).optional().or(z.literal("")),
    taxRate: z.string().regex(/^\d{1,3}(\.\d{1,2})?$/).refine((value) => Number(value) <= 100),
    reorderLevel: z.string().regex(/^\d{1,9}(\.\d{1,3})?$/),
    openingStock: z.string().regex(/^\d{1,9}(\.\d{1,3})?$/),
  });
  const importSchema = schema.extend({
    sellingPrice: z.string().regex(/^\d{1,10}(\.\d{1,2})?$/).refine((value) => Number(value) >= 0),
  });
  type ProductForm = z.infer<typeof schema>;
  const emptyForm: ProductForm = {
    sku: "", barcode: "", name: "", brand: "", packageSize: "", description: "", category: "", unit: "piece",
    sellingPrice: "", purchasePrice: "", taxRate: "0", reorderLevel: "0", openingStock: "0",
  };
  const form = useForm<ProductForm>({ resolver: zodResolver(schema), defaultValues: emptyForm });
  const productFormValues = (product: Product): ProductForm => ({
    sku: product.sku,
    barcode: product.barcode ?? "",
    name: product.name,
    brand: product.brand ?? "",
    packageSize: product.packageSize ?? "",
    description: product.description ?? "",
    category: product.category,
    unit: product.unit as ProductForm["unit"],
    sellingPrice: product.sellingPrice,
    purchasePrice: product.purchasePrice ?? "",
    taxRate: product.taxRate,
    reorderLevel: product.reorderLevel,
    openingStock: "0",
  });
  useEffect(() => {
    setProductFormOpen(mode === "add");
    setEditingProduct(null);
    setActivateOnSave(false);
    setImageFile(null);
    setLookupImageUrl(null);
    setLookupMessage("");
    setFormError("");
    form.reset(emptyForm);

    if (mode === "add") {
      const stateProduct = (location.state as { product?: Product } | null)?.product;
      if (stateProduct) {
        setEditingProduct(stateProduct);
        setActivateOnSave(false);
        setImageFile(null);
        setLookupImageUrl(null);
        setLookupMessage("");
        setFormError("");
        form.reset(productFormValues(stateProduct));
      }
    }
  }, [mode, location.key]);
  const barcodeInputValue = form.watch("barcode") ?? "";
  const barcodeLookup = useMutation({
    mutationFn: async (barcode: string) => (await api.post<ProductLookupResponse>("/products/lookup/barcode", { barcode })).data,
    onSuccess: (result, barcode) => {
      if ((form.getValues("barcode") ?? "").trim() !== barcode) return;
      lastLookupBarcodeRef.current = barcode;
      lastLookupResultRef.current = { barcode, result };
      if (result.duplicate) {
        setLookupImageUrl(null);
        autoLookupValuesRef.current = {};
        setLookupNeedsRetry(false);
        const status = result.duplicate.isActive ? "active" : "archived";
        const message = `Barcode already belongs to ${status} product ${result.duplicate.name} (${result.duplicate.sku}).`;
        setLookupMessage(message);
        setFormError(message);
        return;
      }
      if (!result.found) {
        setLookupImageUrl(null);
        autoLookupValuesRef.current = {};
        setLookupNeedsRetry(true);
        setLookupMessage(result.externalLookupSkipped
          ? "Online product lookup supports valid UPC/EAN codes. This barcode was kept; enter product details manually."
          : "Product not found. Please enter product details manually.");
        return;
      }
      setLookupNeedsRetry(false);
      const setLookupField = (
        field: "name" | "brand" | "category" | "packageSize" | "description",
        value: string | undefined,
      ) => {
        if (!value) return;
        const currentValue = form.getValues(field) ?? "";
        const previousLookupValue = autoLookupValuesRef.current[field];
        if (currentValue && currentValue !== previousLookupValue) return;
        if (field === "name") form.setValue("name", value, { shouldDirty: true });
        else if (field === "brand") form.setValue("brand", value, { shouldDirty: true });
        else if (field === "category") form.setValue("category", value, { shouldDirty: true });
        else if (field === "packageSize") form.setValue("packageSize", value, { shouldDirty: true });
        else form.setValue("description", value, { shouldDirty: true });
        autoLookupValuesRef.current[field] = value;
      };
      setLookupField("name", result.name);
      setLookupField("brand", result.brand);
      setLookupField("category", result.category
        ? matchingCategory(result.category, categories.data) ?? result.category
        : undefined);
      if (result.packageSize) {
        setLookupField("packageSize", result.packageSize);
        const unit = unitForPackageSize(result.packageSize);
        const currentUnit = form.getValues("unit");
        const previousUnit = autoLookupValuesRef.current.unit;
        if (unit && (!form.getFieldState("unit").isDirty || currentUnit === previousUnit)) {
          form.setValue("unit", unit, { shouldDirty: true });
          autoLookupValuesRef.current.unit = unit;
        }
      }
      setLookupField("description", result.description);
      setLookupImageUrl(result.imageUrl ?? null);
      const categoryMatched = result.category && matchingCategory(result.category, categories.data);
      setLookupMessage(`Product information found for ${barcode}${result.category && !categoryMatched ? `; review the suggested category “${result.category}”` : ""}. Review and edit it before saving.`);
      setFormError("");
    },
    onError: (error, barcode) => {
      if ((form.getValues("barcode") ?? "").trim() !== barcode) return;
      setLookupNeedsRetry(true);
      setLookupMessage("Online lookup failed. The barcode was kept; retry or enter product details manually.");
      setFormError(`${getErrorMessage(error)} The scanned barcode remains in the form; enter product details manually.`);
    },
  });
  const createRegistrationPairing = useMutation({
    mutationFn: async () => {
      if (window.location.protocol !== "https:" || ["localhost", "127.0.0.1"].includes(window.location.hostname)) {
        throw new Error("Open Smart POS through a trusted, phone-reachable HTTPS address before pairing.");
      }
      const { data } = await api.post<{ id: string; pairToken: string; expiresAt: string }>("/products/scanner/pairing");
      const scannerOrigin = import.meta.env.VITE_PUBLIC_APP_URL?.trim() || window.location.origin;
      const url = new URL("/mobile-scanner", scannerOrigin);
      if (url.protocol !== "https:") throw new Error("The mobile scanner page must be hosted at an HTTPS address.");
      url.hash = new URLSearchParams({ pair: `${data.id}.${data.pairToken}` }).toString();
      const { default: QRCode } = await import("qrcode");
      const qr = await QRCode.toDataURL(url.toString(), { width: 260, margin: 1, errorCorrectionLevel: "M" });
      return { id: data.id, qr, expiresAt: data.expiresAt };
    },
    onSuccess: (pairing) => {
      processedRegistrationScansRef.current.clear();
      setRegistrationPairing(pairing);
      setRegistrationScannerError("");
    },
    onError: (error) => setRegistrationScannerError(getErrorMessage(error)),
  });
  const registrationScannerQuery = useQuery({
    queryKey: ["registration-phone-scanner", registrationPairing?.id],
    queryFn: async () => (await api.get<{
      paired: boolean;
      scannerConnected: boolean;
      scans: Array<{ id: string; barcode: string; createdAt: number }>;
    }>(`/products/scanner/pairing/${registrationPairing!.id}/poll`)).data,
    enabled: Boolean(registrationPairing),
    refetchInterval: 1200,
    retry: false,
  });
  const lookupBarcode = (barcode: string, retry = false): Promise<ProductLookupResponse | null> => {
    const value = barcode.trim();
    if (!/^[\x21-\x7E]{1,64}$/.test(value)) {
      setFormError("Enter a printable barcode of up to 64 characters.");
      return Promise.resolve(null);
    }
    const activeRequest = barcodeLookupRequestsRef.current.get(value);
    if (activeRequest) return activeRequest;
    if (!retry && lastLookupResultRef.current?.barcode === value) {
      return Promise.resolve(lastLookupResultRef.current.result);
    }
    if (lastLookupBarcodeRef.current && lastLookupBarcodeRef.current !== value) {
      for (const [field, previousValue] of Object.entries(autoLookupValuesRef.current) as Array<[keyof typeof autoLookupValuesRef.current, string]>) {
        if (form.getValues(field) === previousValue) {
          if (field === "unit") form.resetField("unit", { defaultValue: "piece" });
          else form.setValue(field, "", { shouldDirty: true });
        }
      }
      autoLookupValuesRef.current = {};
      lastLookupBarcodeRef.current = "";
      lastLookupResultRef.current = null;
      setLookupImageUrl(null);
    }
    setFormError("");
    setSuccess("");
    setLookupMessage("");
    setLookupNeedsRetry(false);
    const request = (async () => {
      try {
        return await barcodeLookup.mutateAsync(value);
      } catch {
        return null;
      } finally {
        barcodeLookupRequestsRef.current.delete(value);
      }
    })();
    barcodeLookupRequestsRef.current.set(value, request);
    return request;
  };
  useEffect(() => {
    if (editingProduct) return;
    const value = barcodeInputValue.trim();
    if (!/^[\x21-\x7E]{3,64}$/.test(value)) return;
    if (lastLookupResultRef.current?.barcode === value) return;
    const delay = /^\d{8}$|^\d{12,14}$/.test(value) ? 450 : 800;
    const timer = window.setTimeout(() => { void lookupBarcode(value); }, delay);
    return () => window.clearTimeout(timer);
  }, [barcodeInputValue, editingProduct]);
  const disconnectRegistrationScanner = useMutation({
    mutationFn: () => api.delete(`/products/scanner/pairing/${registrationPairing!.id}`),
    onSuccess: () => {
      processedRegistrationScansRef.current.clear();
      registrationScanProcessingRef.current = false;
      setRegistrationPairing(null);
      setRegistrationScannerError("");
      void query.removeQueries({ queryKey: ["registration-phone-scanner"] });
    },
    onError: (error) => setRegistrationScannerError(getErrorMessage(error)),
  });
  useEffect(() => {
    const scan = (registrationScannerQuery.data?.scans ?? [])
      .find((item) => !processedRegistrationScansRef.current.has(item.id));
    if (!registrationPairing || !registrationScannerQuery.data?.paired || !scan
      || registrationScanProcessingRef.current) return;
    processedRegistrationScansRef.current.add(scan.id);
    registrationScanProcessingRef.current = true;
    void (async () => {
      let acknowledgement: {
        status: "added" | "unknown" | "rejected" | "error";
        message: string;
        productName?: string;
      };
      try {
        form.setValue("barcode", scan.barcode, { shouldDirty: true });
        const result = await lookupBarcode(scan.barcode);
        if (!result) {
          acknowledgement = {
            status: "error",
            message: "Online product lookup failed. Barcode kept; enter product details manually.",
          };
        } else if (result.duplicate) {
          acknowledgement = {
            status: "rejected",
            message: `Barcode is already registered to ${result.duplicate.name}.`,
            productName: result.duplicate.name,
          };
        } else if (result.found) {
          acknowledgement = {
            status: "added",
            message: "Product details were sent to the Add Product form. Review them before saving.",
            ...(result.name ? { productName: result.name } : {}),
          };
        } else {
          acknowledgement = {
            status: "unknown",
            message: result.externalLookupSkipped
              ? "Barcode kept. Enter product details manually."
              : "No external product match. Barcode kept; enter product details manually.",
          };
        }
      } catch (error) {
        acknowledgement = { status: "error", message: getErrorMessage(error).slice(0, 200) };
      }
      try {
        await api.post(`/products/scanner/pairing/${registrationPairing.id}/ack`, {
          scanId: scan.id,
          ...acknowledgement,
        });
        setRegistrationScannerError("");
      } catch (error) {
        processedRegistrationScansRef.current.delete(scan.id);
        setRegistrationScannerError(`Could not confirm the phone scan: ${getErrorMessage(error)}`);
      } finally {
        registrationScanProcessingRef.current = false;
        void query.invalidateQueries({ queryKey: ["registration-phone-scanner", registrationPairing.id] });
      }
    })();
  }, [registrationScannerQuery.data, registrationPairing, barcodeLookup, form, query]);
  const filters = { search, category, stockStatus, sort, direction, includeInactive };
  const products = useInfiniteQuery({
    queryKey: ["products", filters],
    initialPageParam: 1,
    queryFn: async ({ pageParam }) => (await api.get<{
      products: Product[];
      pagination: { page: number; pageSize: number; total: number; totalPages: number };
    }>("/products", { params: { ...filters, page: pageParam, pageSize: 100 } })).data,
    getNextPageParam: (lastPage) => lastPage.pagination.page < lastPage.pagination.totalPages
      ? lastPage.pagination.page + 1
      : undefined,
  });
  const categories = useQuery({
    queryKey: ["product-categories"],
    queryFn: async () => (await api.get<{ categories: string[] }>("/products/categories")).data.categories,
  });
  useEffect(() => {
    const sentinel = productsEndRef.current;
    if (!sentinel || !products.hasNextPage || products.isFetchNextPageError) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting && !products.isFetchingNextPage) void products.fetchNextPage();
    }, { rootMargin: "400px" });
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [products.fetchNextPage, products.hasNextPage, products.isFetchNextPageError, products.isFetchingNextPage]);
  useEffect(() => {
    if (!imageFile) { setImagePreview(null); return; }
    const url = URL.createObjectURL(imageFile);
    setImagePreview(url);
    return () => URL.revokeObjectURL(url);
  }, [imageFile]);

  const create = useMutation({
    mutationFn: async (values: ProductForm) => {
      const { data } = await api.post<{ product: { id: number } }>("/products", {
        ...values, barcode: values.barcode || undefined,
      });
      let imageError: string | null = null;
      if (imageFile) {
        try {
          await api.put(`/products/${data.product.id}/image`, imageFile, { headers: { "Content-Type": imageFile.type } });
        } catch (error) {
          imageError = getErrorMessage(error);
        }
      } else if (lookupImageUrl) {
        try {
          await api.post(`/products/${data.product.id}/image/import`, { imageUrl: lookupImageUrl });
        } catch (error) {
          imageError = getErrorMessage(error);
        }
      }
      return imageError;
    },
    onSuccess: (imageError) => {
      form.reset(emptyForm);
      setImageFile(null);
      setLookupImageUrl(null);
      autoLookupValuesRef.current = {};
      lastLookupBarcodeRef.current = "";
      lastLookupResultRef.current = null;
      setFormError("");
      setLookupMessage("");
      setSuccess(imageError
        ? `Product saved, but its image could not be uploaded: ${imageError}`
        : "Product saved. Its opening stock is now in the branch ledger.");
      if (mode === "list") setProductFormOpen(false);
      void query.invalidateQueries({ queryKey: ["products"] });
      void query.invalidateQueries({ queryKey: ["product-categories"] });
      void query.invalidateQueries({ queryKey: ["inventory-summary"] });
      void query.invalidateQueries({ queryKey: ["dashboard"] });
    },
    onError: (error) => setFormError(getErrorMessage(error)),
  });
  const update = useMutation({
    mutationFn: async (values: ProductForm) => {
      await api.patch(`/products/${editingProduct!.id}`, {
        sku: values.sku, barcode: values.barcode || null, name: values.name,
        brand: values.brand || null, packageSize: values.packageSize || null, description: values.description || null, category: values.category,
        unit: values.unit, sellingPrice: values.sellingPrice, purchasePrice: values.purchasePrice || null,
        taxRate: values.taxRate, reorderLevel: values.reorderLevel,
        isActive: editingProduct!.isActive || activateOnSave,
      });
      let imageError: string | null = null;
      if (imageFile) {
        try {
          await api.put(`/products/${editingProduct!.id}/image`, imageFile, { headers: { "Content-Type": imageFile.type } });
        } catch (error) {
          imageError = getErrorMessage(error);
        }
      } else if (lookupImageUrl) {
        try {
          await api.post(`/products/${editingProduct!.id}/image/import`, { imageUrl: lookupImageUrl });
        } catch (error) {
          imageError = getErrorMessage(error);
        }
      }
      return imageError;
    },
    onSuccess: (imageError) => {
      setEditingProduct(null);
      setActivateOnSave(false);
      setImageFile(null);
      setLookupImageUrl(null);
      autoLookupValuesRef.current = {};
      lastLookupBarcodeRef.current = "";
      lastLookupResultRef.current = null;
      setLookupMessage("");
      form.reset(emptyForm);
      if (mode === "list") setProductFormOpen(false);
      setSuccess(imageError ? `Product details saved, but its image could not be uploaded: ${imageError}` : "Product details updated.");
      void query.invalidateQueries({ queryKey: ["products"] });
      void query.invalidateQueries({ queryKey: ["product-categories"] });
      void query.invalidateQueries({ queryKey: ["inventory-summary"] });
      void query.invalidateQueries({ queryKey: ["reports"] });
      void query.invalidateQueries({ queryKey: ["dashboard"] });
    },
    onError: (error) => setFormError(getErrorMessage(error)),
  });
  const beginProductEdit = (product: Product) => {
    setEditingProduct(product);
    setProductFormOpen(true);
    setActivateOnSave(false);
    setImageFile(null);
    setLookupImageUrl(null);
    setLookupMessage("");
    setFormError("");
    setSuccess("");
    autoLookupValuesRef.current = {};
    lastLookupBarcodeRef.current = "";
    lastLookupResultRef.current = null;
    form.reset(productFormValues(product));
  };
  const closeProductEdit = () => {
    if (create.isPending || update.isPending || removeImage.isPending) return;
    if ((form.formState.isDirty || imageFile !== null || lookupImageUrl !== null || activateOnSave)
      && !window.confirm("Discard your unsaved changes?")) return;
    setEditingProduct(null);
    setActivateOnSave(false);
    setImageFile(null);
    setLookupImageUrl(null);
    setLookupMessage("");
    autoLookupValuesRef.current = {};
    lastLookupBarcodeRef.current = "";
    lastLookupResultRef.current = null;
    form.reset(emptyForm);
    setFormError("");
    if (mode === "add") navigate("/products/list");
    else setProductFormOpen(false);
  };
  const removeImage = useMutation({
    mutationFn: (id: number) => api.delete(`/products/${id}/image`),
    onSuccess: () => {
      setImageFile(null);
      setEditingProduct((current) => current ? { ...current, hasImage: false } : current);
      setSuccess("Product image removed.");
      void query.invalidateQueries({ queryKey: ["products"] });
    },
    onError: (error) => setFormError(getErrorMessage(error)),
  });
  const archive = useMutation({
    mutationFn: (id: number) => api.patch(`/products/${id}`, { isActive: false }),
    onSuccess: () => {
      setSuccess("Product archived and removed from the active catalogue.");
      void query.invalidateQueries({ queryKey: ["products"] });
      void query.invalidateQueries({ queryKey: ["inventory-summary"] });
      void query.invalidateQueries({ queryKey: ["product-categories"] });
      void query.invalidateQueries({ queryKey: ["dashboard"] });
    },
    onError: (error) => setFormError(getErrorMessage(error)),
  });
  const deleteProduct = useMutation({
    mutationFn: (id: number) => api.delete(`/products/${id}`),
    onSuccess: () => {
      setSuccess("Product moved to the Recycle Bin. It can be restored for 30 days.");
      void query.invalidateQueries({ queryKey: ["products"] });
      void query.invalidateQueries({ queryKey: ["inventory-summary"] });
      void query.invalidateQueries({ queryKey: ["product-categories"] });
      void query.invalidateQueries({ queryKey: ["dashboard"] });
      void query.invalidateQueries({ queryKey: ["reports"] });
      void query.invalidateQueries({ queryKey: ["recycle-bin"] });
      void query.invalidateQueries({ queryKey: ["inventory"] });
      void query.invalidateQueries({ queryKey: ["inventory-expiry"] });
    },
    onError: (error) => setFormError(getErrorMessage(error)),
  });

  const exportProducts = async () => {
    setFormError("");
    try {
      const first = await api.get<{ products: Product[]; pagination: { totalPages: number } }>("/products", {
        params: { ...filters, page: 1, pageSize: 100 },
      });
      const rows = [...first.data.products];
      for (let currentPage = 2; currentPage <= first.data.pagination.totalPages; currentPage += 1) {
        const { data } = await api.get<{ products: Product[] }>("/products", {
          params: { ...filters, page: currentPage, pageSize: 100 },
        });
        rows.push(...data.products);
      }
      downloadCsv("smart-pos-products.csv", [
        productCsvFields,
        ...rows.map((product) => [
          product.sku, product.barcode ?? "", product.name, product.brand ?? "", product.packageSize ?? "", product.description ?? "", product.category, product.unit,
          product.sellingPrice, product.purchasePrice ?? "", product.taxRate, product.reorderLevel, "0", product.stock,
        ]),
      ]);
    } catch (error) {
      setFormError(`Export failed: ${getErrorMessage(error)}`);
    }
  };
  const importProducts = async (file: File) => {
    setImporting(true);
    setImportResult(null);
    setFormError("");
    try {
      const [headerRow, ...dataRows] = parseCsv(await file.text());
      if (!headerRow) throw new Error("The CSV file is empty.");
      if (dataRows.length > 1000) throw new Error("Import supports up to 1,000 products per CSV file.");
      const headerNames = headerRow.map((header) => header.trim().toLowerCase().replace(/[^a-z0-9]/g, ""));
      const aliases: Record<string, string[]> = {
        sku: ["sku", "productcode", "code"], barcode: ["barcode"], name: ["name", "productname"],
        brand: ["brand"], packageSize: ["packagesize", "packsize", "size"], description: ["description"],
        category: ["category"], unit: ["unit"], sellingPrice: ["sellingprice", "price"],
        purchasePrice: ["purchaseprice", "purchasecost"], taxRate: ["taxrate", "tax"],
        reorderLevel: ["reorderlevel", "reorderat"], openingStock: ["openingstock", "stock"],
      };
      const columnIndexes = Object.fromEntries(Object.entries(aliases).map(([field, names]) => [
        field, headerNames.findIndex((header) => names.includes(header)),
      ]));
      const requiredFields = ["sku", "name", "category", "unit", "sellingPrice"];
      const missing = requiredFields.filter((field) => columnIndexes[field] === -1);
      if (missing.length) throw new Error(`Missing required CSV columns: ${missing.join(", ")}.`);
      let imported = 0;
      let inactive = 0;
      const failures: string[] = [];
      for (const [index, row] of dataRows.entries()) {
        const value = (field: string, fallback = "") => {
          const columnIndex = columnIndexes[field];
          return columnIndex >= 0 ? row[columnIndex]?.trim() ?? fallback : fallback;
        };
        const sellingPrice = value("sellingPrice") || "0";
        const unpriced = Number(sellingPrice) === 0;
        const parsed = importSchema.safeParse({
          sku: value("sku"), barcode: value("barcode"), name: value("name"),
          brand: value("brand"), packageSize: value("packageSize"), category: value("category"),
          description: value("description"),
          unit: value("unit").trim().toLowerCase(),
          sellingPrice, purchasePrice: value("purchasePrice"),
          taxRate: value("taxRate", "0") || "0", reorderLevel: value("reorderLevel", "0") || "0",
          openingStock: value("openingStock", "0") || "0",
        });
        if (!parsed.success) {
          failures.push(`Row ${index + 2}: invalid product fields.`);
          continue;
        }
        try {
          const product = { ...parsed.data, barcode: parsed.data.barcode || undefined };
          await api.post("/products", unpriced ? { ...product, isActive: false } : product);
          imported += 1;
          if (unpriced) inactive += 1;
        } catch (error) {
          failures.push(`Row ${index + 2}: ${getErrorMessage(error)}`);
        }
      }
      setImportResult({ imported, inactive, failures: failures.slice(0, 8), failureCount: failures.length });
      if (inactive > 0) setIncludeInactive(true);
      void query.invalidateQueries({ queryKey: ["products"] });
      void query.invalidateQueries({ queryKey: ["product-categories"] });
      void query.invalidateQueries({ queryKey: ["inventory-summary"] });
      void query.invalidateQueries({ queryKey: ["dashboard"] });
    } catch (error) {
      setFormError(`Import failed: ${getErrorMessage(error)}`);
    } finally {
      setImporting(false);
    }
  };

  const rows = products.data?.pages.flatMap((pageData) => pageData.products) ?? [];
  const pagination = products.data?.pages.at(-1)?.pagination;
  return (
    <section className="page-content products-page">
      <div className="page-heading">
        <div><div className="eyebrow"><span className="eyebrow-dot" /> PRODUCT MANAGEMENT</div><h1>{mode === "add" ? editingProduct ? "Edit product" : "Add a product" : "Product catalogue"}<span className="heading-period">.</span></h1><p>{mode === "add" ? "Scan a barcode to identify products, then review details and stock before saving." : "Manage your products, prices and branch stock levels."}</p></div>
        <div className="products-heading-actions">
          {canManage && mode === "list" && <button className="button button-dark product-add-button" type="button" onClick={() => {
            form.reset(emptyForm);
            setEditingProduct(null);
            setProductFormOpen(true);
            setFormError("");
            setSuccess("");
          }}><Plus size={16} /> Add Product</button>}
          <div className="product-total"><PackagePlus size={17} /> {pagination?.total ?? "—"} PRODUCTS</div>
        </div>
      </div>
      {success && <div role="status" className="success-banner">{success}<button onClick={() => setSuccess("")} aria-label="Dismiss"><X size={15} /></button></div>}
      {formError && !editingProduct && <ErrorBanner message={formError} onRetry={() => setFormError("")} />}
      {((mode === "add" && canManage && productFormOpen) || (mode === "list" && canManage && (editingProduct !== null || productFormOpen))) && <RecordEditModal
        title={editingProduct ? "Edit product" : "Add product"}
        className="product-edit-modal"
        open={editingProduct !== null || mode === "list"}
        closeDisabled={create.isPending || update.isPending || removeImage.isPending}
        onRequestClose={closeProductEdit}
        actions={<>
          <button className="button button-light" type="button" onClick={closeProductEdit}
            disabled={create.isPending || update.isPending || removeImage.isPending}>Cancel</button>
          <button className="button button-dark" type="submit" form="product-edit-form"
            disabled={create.isPending || update.isPending || removeImage.isPending}>
            {editingProduct ? update.isPending ? "Saving…" : "Save Changes" : create.isPending ? "Saving product…" : "Save Product"}
          </button>
        </>}
      >
      {editingProduct && formError && <ErrorBanner message={formError} onRetry={() => setFormError("")} />}
      <section className="panel create-product-panel">
        <div className="create-heading"><div className="create-icon"><PackagePlus size={17} /></div><div><div className="eyebrow">PRODUCT REGISTRATION</div><h2>{editingProduct ? "Product information" : "New inventory item"}</h2></div></div>
        <p className="create-description">{editingProduct ? "Update product details while preserving its existing inventory history." : "Identify the product, confirm its details and set the opening stock for this branch."}</p>
        <form id={editingProduct || (mode === "list" && productFormOpen) ? "product-edit-form" : undefined} className="product-form" onSubmit={form.handleSubmit((values) => { setFormError(""); setSuccess(""); editingProduct ? update.mutate(values) : create.mutate(values); })}>
          <section className="product-scan-panel" aria-labelledby="product-scan-heading">
            <div className="product-scan-copy"><div className="product-scan-icon"><ScanBarcode size={22} /></div><div><h3 id="product-scan-heading">Scan product barcode</h3><p>USB scanners can scan directly here. New UPC/EAN codes are checked automatically against your catalogue and online product sources.</p></div></div>
            <div className="product-scan-controls">
              <label className="product-scan-input" htmlFor="product-registration-barcode">
                <span>Barcode</span>
                <input id="product-registration-barcode" placeholder="Scan or enter barcode" autoComplete="off" {...form.register("barcode")} onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    lookupBarcode(event.currentTarget.value);
                  }
                }} />
              </label>
              <button className="small-action" type="button" disabled={barcodeLookup.isPending} onClick={() => setBarcodeCameraOpen(true)}><Camera size={15} /> Camera</button>
              <button className="small-action product-lookup-button" type="button" disabled={barcodeLookup.isPending} onClick={() => { void lookupBarcode(form.getValues("barcode") ?? "", lookupNeedsRetry); }}>
                {barcodeLookup.isPending ? <><RefreshCw size={14} className="product-loading-icon" /> Looking up…</> : <><Search size={14} /> {lookupNeedsRetry ? "Retry lookup" : "Look up"}</>}
              </button>
              {!editingProduct && <button className="button button-dark product-phone-scanner-button" type="button" disabled={createRegistrationPairing.isPending} onClick={() => {
                setRegistrationScannerOpen(true);
                setRegistrationScannerError("");
                if (!registrationPairing
                  || Date.now() >= Date.parse(registrationPairing.expiresAt)
                  || registrationScannerQuery.data?.paired) {
                  createRegistrationPairing.mutate();
                }
              }}><Smartphone size={16} /> {createRegistrationPairing.isPending ? "Creating QR…" : "Connect Phone Scanner"}</button>}
            </div>
            <div className={`product-scan-feedback${lookupNeedsRetry ? " is-retry" : ""}`} aria-live="polite">
              {barcodeLookup.isPending
                ? <><RefreshCw size={14} className="product-loading-icon" /> Checking the catalogue and product sources…</>
                : lookupMessage
                  ? <><ShieldCheck size={14} /> {lookupMessage}</>
                  : form.formState.errors.barcode
                    ? <span className="product-validation-message">{form.formState.errors.barcode.message}</span>
                    : <><ShieldCheck size={14} /> Product details will be retrieved where available and can be edited before saving.</>}
            </div>
            <button className="product-internal-barcode" type="button" onClick={() => {
              form.setValue("barcode", generateInternalBarcode(), { shouldDirty: true });
              setLookupImageUrl(null);
              autoLookupValuesRef.current = {};
              lastLookupBarcodeRef.current = "";
              lastLookupResultRef.current = null;
              setLookupMessage("");
              setSuccess("An internal-use EAN-13 barcode was generated. Print or attach a matching label before using it.");
              setFormError("");
            }}>Generate internal EAN-13</button>
          </section>

          <section className="product-information-section" aria-labelledby="product-information-heading">
            <div className="product-section-heading"><div className="product-section-icon"><PackagePlus size={18} /></div><div><h3 id="product-information-heading">Product information</h3><p>Review and edit the product identity and catalogue details.</p></div></div>
            <div className="product-information-layout">
              <div className="product-image-field">
                <span className="product-image-label">Product image</span>
                <div className="product-image-preview">
                  {imagePreview || lookupImageUrl || (editingProduct?.hasImage ? `/api/products/${editingProduct.id}/image` : null)
                    ? <img src={imagePreview ?? lookupImageUrl ?? `/api/products/${editingProduct!.id}/image`} alt="Product preview" onError={() => { if (lookupImageUrl) setLookupImageUrl(null); }} />
                    : <div className="product-image-empty"><PackagePlus size={30} /><span>Product image preview</span></div>}
                </div>
                <div className="product-image-actions">
                  <label className="small-action file-action"><Upload size={14} /> {imageFile || lookupImageUrl || editingProduct?.hasImage ? "Change image" : "Upload image"}<input type="file" accept="image/jpeg,image/png,image/webp" onChange={(event) => {
                    const file = event.target.files?.[0];
                    if (!file) return;
                    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > 5 * 1024 * 1024) {
                      setFormError("Choose a JPEG, PNG, or WebP image up to 5 MB.");
                    } else {
                      setFormError("");
                      setImageFile(file);
                      setLookupImageUrl(null);
                    }
                    event.currentTarget.value = "";
                  }} /></label>
                  {(imageFile || lookupImageUrl || editingProduct?.hasImage) && <button type="button" className="small-action small-action-danger" disabled={removeImage.isPending} onClick={() => {
                    if (editingProduct?.hasImage && !imageFile && !lookupImageUrl) removeImage.mutate(editingProduct.id);
                    else { setImageFile(null); setLookupImageUrl(null); }
                  }}><Trash2 size={14} /> {removeImage.isPending ? "Removing…" : "Remove image"}</button>}
                </div>
                <small className="product-image-hint">JPEG, PNG or WebP · maximum 5 MB · displayed in catalogue</small>
                {lookupImageUrl && <small className="product-image-hint">Matched image will be saved with this product.</small>}
              </div>
              <div className="product-entry-grid-wrap">
                <SpreadsheetGrid className="product-entry-grid">
                  <thead><tr><th colSpan={2}>PRODUCT IDENTITY</th><th colSpan={2}>CLASSIFICATION</th></tr></thead>
                  <tbody>
                    <tr>
                      <th scope="row">Product name <span className="required-mark">*</span></th>
                      <td><input placeholder="e.g. Long-life milk" {...form.register("name")} />{form.formState.errors.name && <small className="product-validation-message">{form.formState.errors.name.message}</small>}</td>
                      <th scope="row">Brand</th><td><input placeholder="Optional" {...form.register("brand")} /></td>
                    </tr>
                    <tr>
                      <th scope="row">Packaging size <span className="required-mark">*</span></th>
                      <td><input placeholder="e.g. 500 g or 1 L" {...form.register("packageSize")} />{form.formState.errors.packageSize && <small className="product-validation-message">{form.formState.errors.packageSize.message}</small>}</td>
                      <th scope="row">SKU / product code <span className="required-mark">*</span></th>
                      <td><input placeholder="e.g. DAIR-012" {...form.register("sku")} />{form.formState.errors.sku && <small className="product-validation-message">Enter a valid product code.</small>}</td>
                    </tr>
                    <tr>
                      <th scope="row">Category</th>
                      <td><input placeholder="e.g. Dairy" list="product-category-options" {...form.register("category")} /><datalist id="product-category-options">{categories.data?.map((item) => <option value={item} key={item} />)}</datalist>{form.formState.errors.category && <small className="product-validation-message">Enter a product category.</small>}</td>
                      <th scope="row">Unit of measurement</th>
                      <td><select {...form.register("unit")}><option value="piece">Piece</option><option value="pack">Pack</option><option value="packet">Packet</option><option value="carton">Carton</option><option value="kg">Kilogram</option><option value="g">Gram</option><option value="litre">Litre</option><option value="ml">Millilitre</option><option value="block">Block</option><option value="book">Book</option><option value="box">Box</option><option value="ream">Ream</option><option value="roll">Roll</option><option value="set">Set</option></select></td>
                    </tr>
                    <tr>
                      <th scope="row">Product description</th>
                      <td colSpan={3}><textarea rows={3} placeholder="Optional product description" {...form.register("description")} />{form.formState.errors.description && <small className="product-validation-message">Description must be 2,000 characters or fewer.</small>}</td>
                    </tr>
                  </tbody>
                </SpreadsheetGrid>
              </div>
            </div>
          </section>

          <section className="product-business-section" aria-labelledby="product-business-heading">
            <div className="product-section-heading"><div className="product-section-icon business"><CircleDollarSign size={18} /></div><div><h3 id="product-business-heading">Business details</h3><p>Set prices and stock thresholds for this branch.</p></div></div>
            <div className="product-entry-grid-wrap">
              <SpreadsheetGrid className="product-entry-grid product-business-entry-grid">
                <thead><tr><th colSpan={2}>PRICING & STOCK</th><th colSpan={2}>CONTROL</th></tr></thead>
                <tbody>
                  <tr>
                    <th scope="row">Purchase price (KES)</th>
                    <td><input inputMode="decimal" placeholder="0.00" {...form.register("purchasePrice")} />{form.formState.errors.purchasePrice && <small className="product-validation-message">Enter a valid purchase price.</small>}</td>
                    <th scope="row">Selling price (KES) <span className="required-mark">*</span></th>
                    <td><input inputMode="decimal" placeholder="0.00" {...form.register("sellingPrice")} />{form.formState.errors.sellingPrice && <small className="product-validation-message">Enter a valid selling price.</small>}</td>
                  </tr>
                  <tr>
                    {!editingProduct ? <>
                      <th scope="row">Opening stock <span className="required-mark">*</span></th>
                      <td><input inputMode="decimal" placeholder="0" {...form.register("openingStock")} />{form.formState.errors.openingStock && <small className="product-validation-message">Enter a valid opening quantity.</small>}</td>
                    </> : <><th scope="row">Minimum stock level</th>
                      <td><input inputMode="decimal" placeholder="0" {...form.register("reorderLevel")} />{form.formState.errors.reorderLevel && <small className="product-validation-message">Enter a valid minimum quantity.</small>}</td>
                    </>}
                    <th scope="row">{editingProduct ? "Tax rate (%)" : "Minimum stock level"}</th>
                    <td>{editingProduct
                      ? <><input inputMode="decimal" placeholder="0" {...form.register("taxRate")} />{form.formState.errors.taxRate && <small className="product-validation-message">Use a rate from 0 to 100.</small>}</>
                      : <><input inputMode="decimal" placeholder="0" {...form.register("reorderLevel")} />{form.formState.errors.reorderLevel && <small className="product-validation-message">Enter a valid minimum quantity.</small>}</>}
                    </td>
                  </tr>
                  {!editingProduct && <tr>
                    <th scope="row">Tax rate (%)</th>
                    <td><input inputMode="decimal" placeholder="0" {...form.register("taxRate")} />{form.formState.errors.taxRate && <small className="product-validation-message">Use a rate from 0 to 100.</small>}</td>
                    <th scope="row" aria-hidden="true" />
                    <td aria-hidden="true" />
                  </tr>}
                </tbody>
              </SpreadsheetGrid>
            </div>
            {editingProduct && !editingProduct.isActive && <label className="product-activate-option">
              <input type="checkbox" checked={activateOnSave} onChange={(event) => setActivateOnSave(event.target.checked)} />
              Activate after saving. Enter a positive selling price before activating.
            </label>}
          </section>

          <div className="product-form-actions">
            <div className="product-form-note"><ShieldCheck size={15} /> Opening stock is recorded in the branch stock ledger.</div>
            <div className="product-form-buttons">
              <button type="button" className="small-action" onClick={() => {
                if (editingProduct) {
                  form.reset(productFormValues(editingProduct));
                } else form.reset(emptyForm);
                setActivateOnSave(false);
                setImageFile(null);
                setLookupImageUrl(null);
                autoLookupValuesRef.current = {};
                lastLookupBarcodeRef.current = "";
                lastLookupResultRef.current = null;
                setLookupMessage("");
                setFormError("");
              }}><RotateCcw size={14} /> Reset</button>
              <button type="button" className="small-action" onClick={() => {
                if (editingProduct) closeProductEdit();
                else if (mode === "list") closeProductEdit();
                else navigate("/products/list");
              }}>Cancel</button>
              <button className="button button-dark create-product-button" disabled={create.isPending || update.isPending}><Plus size={16} /> {editingProduct ? update.isPending ? "Updating…" : "Save changes" : create.isPending ? "Saving product…" : "Save Product"}</button>
            </div>
          </div>
        </form>
      </section>
      </RecordEditModal>}
      {mode === "list" && <section id="product-catalogue" className="panel product-table-panel">
        <div className="products-toolbar">
          <div><div className="eyebrow">PRODUCT LIST</div><h2>Catalogue</h2></div>
          <label className="table-search"><Search size={15} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Find by name, SKU or barcode" /></label>
        </div>
        <div className="catalogue-controls">
          <select aria-label="Filter by category" value={category} onChange={(event) => setCategory(event.target.value)}>
            <option value="">All categories</option>{categories.data?.map((item) => <option value={item} key={item}>{item}</option>)}
          </select>
          <select aria-label="Filter by stock status" value={stockStatus} onChange={(event) => setStockStatus(event.target.value)}>
            <option value="">All stock statuses</option><option value="in_stock">In stock</option><option value="low_stock">Low stock</option><option value="out_of_stock">Out of stock</option>
          </select>
          <select aria-label="Sort products" value={sort} onChange={(event) => setSort(event.target.value)}>
            <option value="name">Sort: Name</option><option value="price">Sort: Selling price</option><option value="stock">Sort: Stock quantity</option>
          </select>
          <button className="small-action" type="button" onClick={() => setDirection((current) => current === "asc" ? "desc" : "asc")} title={`Sort ${direction === "asc" ? "ascending" : "descending"}`}><ArrowUpDown size={14} /> {direction === "asc" ? "Ascending" : "Descending"}</button>
          {canManage && <label className="product-include-inactive"><input type="checkbox" checked={includeInactive} onChange={(event) => setIncludeInactive(event.target.checked)} /> Include inactive / awaiting price</label>}
          {canManage && <>
            <label className={`small-action file-action ${importing ? "is-disabled" : ""}`}><Upload size={14} /> {importing ? "Importing…" : "Import CSV"}<input type="file" accept=".csv,text/csv" disabled={importing} onChange={(event) => { const file = event.target.files?.[0]; if (file) { if (file.size > 5 * 1024 * 1024) setFormError("CSV files must be 5 MB or smaller."); else void importProducts(file); } event.currentTarget.value = ""; }} /></label>
          </>}
          <button className="small-action" type="button" onClick={() => void exportProducts()}><Download size={14} /> Export CSV</button>
        </div>
        {importResult && <div role="status" className="import-result">
          <strong>Imported {importResult.imported} product{importResult.imported === 1 ? "" : "s"}{importResult.inactive ? `; ${importResult.inactive} inactive awaiting price` : ""}.</strong>
          {importResult.failureCount > 0 && <span>{importResult.failureCount} row(s) need attention: {importResult.failures.join(" · ")}{importResult.failureCount > importResult.failures.length ? " · More errors omitted" : ""}</span>}
        </div>}
        {products.isError && <ErrorBanner message={getErrorMessage(products.error)} onRetry={() => void products.refetch()} />}
        {categories.isError && <ErrorBanner message={getErrorMessage(categories.error)} onRetry={() => void categories.refetch()} />}
        {products.isPending ? <LoadingRows /> : rows.length ? <>
          <div className="product-table-wrap"><table className="product-table catalogue-table">
            <thead><tr><th>IMAGE</th><th>PRODUCT</th><th>SKU</th><th>BARCODE</th><th>CATEGORY</th><th>SELLING PRICE</th><th>PURCHASE COST</th><th>AVAILABLE</th><th>STATUS</th>{canManage && <th>ACTION</th>}</tr></thead>
            <tbody>{rows.map((product) => {
              const stock = Number(product.stock);
              const status = !product.isActive
                ? Number(product.sellingPrice) <= 0 ? "INACTIVE · PRICE REQUIRED" : "INACTIVE"
                : stock <= 0 ? "OUT OF STOCK" : stock <= Number(product.reorderLevel) ? "LOW STOCK" : "IN STOCK";
              const statusClass = !product.isActive ? "status-inactive" : stock <= 0 ? "status-out" : status === "LOW STOCK" ? "status-low" : "";
              return <tr key={product.id}>
                <td className="product-image-cell">
                  {product.hasImage
                    ? <img className="product-thumbnail" src={`/api/products/${product.id}/image`} alt={`${product.name} product`} loading="lazy" />
                    : <span className="product-image-placeholder">{product.name.slice(0, 1).toUpperCase()}</span>}
                </td>
                <td className="product-name-cell"><div className="table-product-name">
                  <div><strong>{product.name}</strong><small>{[product.brand, product.packageSize || product.unit].filter(Boolean).join(" · ")}</small></div>
                </div></td>
                <td className="sku-cell">{product.sku}</td>
                <td className="barcode-cell">{product.barcode || "—"}</td>
                <td className="category-cell">{product.category}</td>
                <td className="price-cell">{money(product.sellingPrice)}</td>
                <td>{product.purchasePrice ? money(product.purchasePrice) : "—"}</td>
                <td className="stock-cell">{Number(product.stock).toLocaleString("en-KE", { maximumFractionDigits: 3 })}</td>
                <td><span className={`product-status ${statusClass}`}><i /> {status}</span></td>
                {canManage && <td className="row-actions">
                  <button className="small-action" type="button" onClick={() => beginProductEdit(product)}>Edit</button>
                  {product.isActive && stock <= 0 && <button className="small-action small-action-danger" onClick={() => archive.mutate(product.id)} disabled={archive.isPending}>Archive</button>}
                  <button
                    className="small-action small-action-danger"
                    type="button"
                    disabled={deleteProduct.isPending || (stock > 0 && !isAdmin)}
                    title={stock > 0 && !isAdmin ? "Products with stock can only be deleted by an administrator." : "Move this product to the Recycle Bin."}
                    onClick={() => {
                      const confirmation = isAdmin
                        ? `Move ${product.name} to the Recycle Bin? Its stock and purchase history, plus entire sales containing it (including other items, payments, and refunds), will be permanently deleted after 30 days unless restored. Resolve pending payments and open stock or purchase operations first.`
                        : `Move ${product.name} to the Recycle Bin? Products with stock or transaction history require administrator approval.`;
                      if (window.confirm(confirmation)) {
                        setFormError("");
                        deleteProduct.mutate(product.id);
                      }
                    }}
                  ><Trash2 size={12} /> Delete</button>
                </td>}
              </tr>;
            })}</tbody>
          </table></div>
          <div ref={productsEndRef} className="catalogue-load-more" aria-live="polite">
            {products.isFetchNextPageError
              ? <button className="small-action" type="button" onClick={() => void products.fetchNextPage()}>Could not load more · retry</button>
              : products.isFetchingNextPage
              ? `Loading more products · ${rows.length} of ${pagination?.total ?? rows.length}`
              : products.hasNextPage
                ? `Showing ${rows.length} of ${pagination?.total ?? rows.length} · scroll to load more`
                : `All ${pagination?.total ?? rows.length} products loaded`}
          </div>
        </> : <EmptyState title="No products match these filters" detail="Adjust the search or filters, or register a new product." />}
      </section>}
      {barcodeCameraOpen && <ProductBarcodeScanner
        initialBarcode={form.getValues("barcode") ?? ""}
        lookupPending={barcodeLookup.isPending}
        onClose={() => setBarcodeCameraOpen(false)}
        onLookup={(barcode) => {
          form.setValue("barcode", barcode, { shouldDirty: true });
          lookupBarcode(barcode);
        }}
      />}
      {registrationScannerOpen && <div className="pos-confirm-screen phone-pairing-screen" role="dialog" aria-modal="true" aria-labelledby="registration-scanner-title">
        <section className="phone-pairing-card">
          <button className="phone-pairing-close" aria-label="Close phone scanner pairing" onClick={() => setRegistrationScannerOpen(false)}><X size={18} /></button>
          <span className="pos-confirm-eyebrow">PRODUCT REGISTRATION</span>
          <h2 id="registration-scanner-title">Connect Phone Scanner</h2>
          <p>Scan this temporary QR code with Android. Scanned barcodes are checked against your catalogue, then new EAN/UPC codes are looked up online and filled into this form.</p>
          {(window.location.protocol !== "https:" || ["localhost", "127.0.0.1"].includes(window.location.hostname)) && <div className="phone-pairing-notice" role="note">
            A pairing QR code cannot be created from {window.location.origin}. Open Smart POS at a trusted HTTPS address reachable by both this computer and your phone, then try again.
          </div>}
          {registrationScannerError && <div className="pos-login-error" role="alert">{registrationScannerError}</div>}
          {registrationPairing && registrationScannerQuery.data?.paired ? <div className={`phone-pairing-status ${registrationScannerQuery.data.scannerConnected ? "connected" : ""}`}>
            <Smartphone size={19} /><div><strong>{registrationScannerQuery.data.scannerConnected ? "Phone scanner connected" : "Phone paired"}</strong><span>{registrationScannerQuery.data.scannerConnected ? "Ready to scan a new product barcode." : "Waiting for the phone scanner to reconnect."}</span></div>
          </div> : registrationPairing && Date.now() < Date.parse(registrationPairing.expiresAt)
            ? <img className="phone-pairing-qr" src={registrationPairing.qr} alt="One-time product registration pairing QR code" />
            : <div className="phone-pairing-placeholder"><QrCode size={28} /><span>{createRegistrationPairing.isPending ? "Creating secure pairing code…" : "Create a short-lived pairing QR code."}</span></div>}
          {registrationScannerQuery.isError && <div className="pos-login-error" role="alert">{getErrorMessage(registrationScannerQuery.error)}</div>}
          <div className="phone-pairing-actions">
            {registrationScannerQuery.data?.paired && <button className="cancel" disabled={disconnectRegistrationScanner.isPending} onClick={() => disconnectRegistrationScanner.mutate()}>
              {disconnectRegistrationScanner.isPending ? "Disconnecting…" : "Disconnect phone"}
            </button>}
            {!registrationPairing || Date.now() >= Date.parse(registrationPairing.expiresAt) || registrationScannerQuery.data?.paired
              ? <button className="confirm" disabled={createRegistrationPairing.isPending} onClick={() => createRegistrationPairing.mutate()}>
                {createRegistrationPairing.isPending ? "Creating…" : registrationScannerQuery.data?.paired ? "Pair another phone" : "Create pairing QR"}
              </button>
              : <span>Pairing code expires at {new Date(registrationPairing.expiresAt).toLocaleTimeString("en-KE")}.</span>}
            <button className="cancel" onClick={() => setRegistrationScannerOpen(false)}>Close</button>
          </div>
          <small className="phone-pairing-security">A trusted HTTPS app and backend are required. The QR code is single-use and expires after 90 seconds.</small>
        </section>
      </div>}
    </section>
  );
}
