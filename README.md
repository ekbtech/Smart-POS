# Smart POS

A React + TypeScript retail operations application with an Express API and MySQL persistence. The current foundation includes authenticated, role-gated access; branch-scoped staff management; an editable product catalogue; inventory adjustments, expiry batches, physical stock counts, and inter-branch transfers; supplier and purchase-order workflows; customer records; cashier shifts and cash movements; expense submissions and approvals; sales history and cash refunds; transactional cash, verified bank-transfer, cash/bank split, and configuration-gated Daraja STK/C2B payments with cashier confirmation; and branch-scoped reports with CSV export.

## Requirements

- Node.js 20+
- MySQL 8+

## Local setup

1. Copy `.env.example` to `.env` and set a strong `JWT_SECRET`, MySQL connection, and initial admin credentials.
2. Create the configured MySQL database and user.
3. Run `npm install`.
4. Run `npm run db:migrate` and `npm run db:seed`.
5. Run `npm run dev`. The web app is at `http://localhost:5173`; the API listens on port 4000.

## Render deployment

The root `render.yaml` defines one Render web service. It builds the client and API together, serves the client and `/api` from the same HTTPS origin, and applies database migrations before starting the API. Render supplies `PORT` and `JWT_SECRET`; set `DATABASE_URL` in the Render dashboard.

This application requires MySQL 8. Render does not provide a managed MySQL service, so attach a separately hosted MySQL 8 database that accepts connections from Render. Do not use a laptop's `localhost` or private-LAN database address. If you want to keep current business data, back it up and import it into the hosted database before pointing the app at it; deployment does not copy local data.

To create the first administrator in a brand-new, empty database, temporarily set `SEED_ADMIN_EMAIL`, a strong `SEED_ADMIN_PASSWORD`, and `SEED_SAMPLE_PRODUCTS=false` in the Render environment, then run `npm run db:seed` from the Render Shell. This creates the initial branch and administrator without adding demo products. Remove those temporary variables after seeding. Do not run the seed against an existing production database unless you intend to grant the specified account administrator access.

The Blueprint uses Render's free web-service plan, which can sleep when idle and is not appropriate for uninterrupted shop operations. Choose an always-on plan in Render for production use. Configure `CLIENT_ORIGIN` to your exact HTTPS custom-domain origin if you add one. Payment, WhatsApp, and backup integrations also need their server-side credentials/configuration; backup storage must be durable and separate from the live database, not the web service's ephemeral filesystem.

### Automatic 80mm receipt printing (QZ Tray)

After the server confirms a sale, the POS clears the cart and prepares the next sale immediately. It then loads that saved sale's receipt and sends a compact HTML receipt to the selected local printer through QZ Tray; it does not open the browser print dialog or preview. QZ receives an explicit custom page size using the configured 58mm/80mm width and a height estimated from the receipt, so thermal queues without a Windows-reported default paper size can still print. A printer failure leaves the sale completed and shows **Retry receipt**, which only reloads and prints the existing sale—it never submits another payment.

Set up every cashier computer:

1. Install QZ Tray and the thermal printer driver, connect the printer, and configure its driver for an 80mm continuous/receipt roll with suitable margins.
2. Open the POS in a secure browser context (HTTPS in production; localhost for development), sign in to POS, select **Receipt printer**, refresh the printer list, choose the 80mm thermal printer, and save it. The selection is local to that browser on that computer.
3. Configure a QZ Tray signing certificate and private key on the API server. Production silent printing requires a certificate trusted by QZ Tray, issued through QZ Industries' certificate process. The public certificate and private key must be the matching pair. Do not use demo signing keys in production.
4. Set server environment variables `QZ_CERTIFICATE_BASE64` and `QZ_PRIVATE_KEY_BASE64` to the Base64-encoded contents of the QZ `digital-certificate.txt` and private-key PEM files. For PowerShell, encode each file with:

   ```powershell
   [Convert]::ToBase64String([IO.File]::ReadAllBytes("C:\path\to\digital-certificate.txt"))
   [Convert]::ToBase64String([IO.File]::ReadAllBytes("C:\path\to\private-key.pem"))
   ```

   Store both values only in the hosting provider's server environment (for example, Railway service variables). Never put the private key in frontend variables, source control, or chat. Restart/redeploy the API after changing the variables.

The POS server exposes the certificate and an RSA-SHA512 signing operation only to an authenticated POS session. It checks that the PEM certificate is current and matches the configured RSA private key. In the browser edition, QZ Tray connects when the POS or Printer Management screen is open and reuses that connection to refresh the live queue list every five seconds; it does not connect on unrelated modules. Concurrent requests share one connection and one in-flight discovery. Certificate retrieval is fail-closed: if the endpoint or certificate is invalid, Smart POS rejects the QZ request instead of sending a blank certificate and falling back to QZ Tray's repeated unsigned-access prompt.

QZ Tray must be installed and running on each cashier computer; the hosted API cannot directly access a remote cashier's USB printer. The certificate must still be issued and trusted through QZ Industries; Smart POS does not suppress QZ Tray's authorization or revocation checks. If QZ Tray reports an untrusted, expired, or revoked certificate, stop printing and replace/reconfigure the certificate and matching private key on the server, then establish trust through QZ Tray's supported process. A successful QZ response means the job was handed to the local print service; verify the physical printer, paper size, and test receipt before cashier use. Transaction History retains its separate manual browser-print option.

### Windows desktop app and printer management

The Electron shell discovers installed Windows printer queues and, when automatic detection is enabled, reads present USB printer PnP identifiers, hardware IDs, manufacturer, device status, Windows queue driver/port details, print jobs, offline flags, and supported spooler error fields. Queue, USB, and live printer status information refreshes every 5 seconds and is shown with the last successful refresh time; this desktop monitoring does not connect to QZ Tray. The browser edition uses `qz.printers.find()` for fresh queue names while POS or Printer Management is active. When QZ Tray exposes a unique stable device or port identifier, Smart POS stores it and follows that printer if its Windows queue is renamed; it never silently switches a disconnected selection to an unrelated printer. If QZ Tray does not expose a unique identity, the saved queue remains marked disconnected until the cashier selects a current queue. **Settings → Printers** stores the selected queue and preferences locally, supports 58mm or 80mm receipt formatting, live printer status, automatic receipt printing, and explicit test printing. It does not change the Windows default printer.

The desktop reports the model and hardware ID Windows actually exposes. Generic USB printer IDs and an installed queue name are not sufficient proof of an exact printer model. For the XP-A160H only, **Install verified XP-A160H driver** is shown when a matching Xprinter USB device is detected and no Xprinter print driver is reported. The cashier must confirm the model label in a native confirmation prompt. Smart POS downloads the 80mm package linked by [Xprinter's official driver page](https://www.xprinter.net/companyfile/41.html), verifies its pinned SHA-256 and Windows Authenticode signature/publisher, then launches it with Windows `RunAs`; a normal UAC approval is required. Afterward Smart POS checks that Windows reports an Xprinter print driver before reporting success. Other Xprinter models, ambiguous/multiple devices, and unknown hardware IDs are not automatically installed; use the manufacturer page and standard Windows setup. Network and driver-managed COM printers remain available through their installed OS queues; a USB connection is not assumed to be a COM port.

For local development, run `npm run dev:desktop`. To build the Windows installer, first configure the production API URL in the root `.env` as `VITE_API_BASE_URL=https://your-api-host/api`, then run `npm run desktop:dist`. The API deployment's `CLIENT_ORIGIN` must include `smartpos://app` as well as any browser frontend origin, separated by commas, so credentialed desktop requests are allowed. The desktop uses a secure custom application origin; do not allow wildcard CORS origins or the opaque `null` origin.

Install QZ Tray and the printer's Windows driver on each cashier computer. Silent receipt printing still requires a production QZ-trusted certificate and the matching signing key on the API. The Electron shell does not bypass QZ Tray's certificate checks or its trust prompts. A successful test-print request confirms job submission only; confirm that the receipt physically prints.

### Android phone barcode scanner

From POS, select **Phone scanner**; from an Add Product form, select **Connect Phone Scanner**. Each flow creates a one-time QR code. On Android Chrome, scan it to open `/mobile-scanner`, grant camera access, and use the rear camera (EAN-13, EAN-8, UPC-A, UPC-E, and Code 128). Manual barcode entry, connection status, reconnect, and disconnect controls are available on the phone. The laptop also shows whether the phone is connected and can revoke its pairing.

POS-mode scans use exact local barcode lookup for the active cashier's branch and add/increment cart items; checkout is still required to complete the sale and deduct stock. Product-registration scans are delivered to the open Add Product form, checked for local duplicates, and then automatically looked up against Open Food Facts and UPCitemdb for valid EAN/UPC codes. Review the retrieved data and enter prices and opening stock before saving.

For remote use across different networks, deploy the frontend and API at publicly reachable HTTPS origins and configure:

- `CLIENT_ORIGIN` to the exact frontend origin (scheme and host, plus port if nonstandard), allowing the browser's credentialed API requests.
- `VITE_API_BASE_URL` to the deployed API base URL, including `/api`.
- `VITE_PUBLIC_APP_URL` to the frontend HTTPS origin embedded in the pairing QR code.

These `VITE_*` values are read at frontend build time. Rebuild the client after changing them. Both the laptop browser and phone must reach the same public HTTPS frontend/API and shared MySQL database; the short-lived QR link uses `VITE_PUBLIC_APP_URL`, and `VITE_API_BASE_URL` points the phone and laptop frontend to the same API. The service uses authenticated HTTPS polling with pairing tokens and scanner bearer tokens (no raw database credentials are sent to the phone). Android camera access requires a trusted HTTPS context.

If the database/API run only on the laptop, a phone on a different network cannot reach `localhost` or a private LAN address. Use a securely configured HTTPS reverse proxy or managed tunnel for the web app/API, set the origin/API variables above, and restrict access with application authentication; never expose the MySQL port or development server directly to the internet. Alternatively deploy the app/API/database to a reachable host. For local testing, use a phone-reachable hostname with a trusted certificate; a self-signed development certificate may not be trusted by Android Chrome.

Apply migrations `015_mobile_scanner.sql` and `018_mobile_registration_scanner.sql` before deploying scanner pairing. Pairing tokens are single-use and expire after 90 seconds; scanner bearer tokens are stored only as hashes and are bound to either the active POS session or authenticated product-registration session. Pending scans and pairing state are stored in MySQL, so they survive API restarts and can be shared by multiple API instances. The phone and laptop exchange status and queued scans using authenticated HTTPS polling (not WebSockets); the laptop polls approximately every 1.2 seconds. Pair again if the short-lived QR expires. Verify deployed HTTPS origins, CORS configuration, migration, reverse-proxy/tunnel controls, and Android camera access before relying on remote scanning.

### Two-stage product barcode identification

In Products, **Scan** opens an in-page camera scanner for EAN-13, EAN-8, UPC-A, UPC-E, and Code 128. Barcode entry and USB, camera, and paired-phone scans trigger lookup automatically. Before any internet request, the API checks the existing product table for the exact barcode; an existing active or archived product is reported as a duplicate and is not sent to an external catalogue. Valid EAN/UPC codes are checked against Open Food Facts first and UPCitemdb as a fallback; other barcode formats and invalid check digits remain available for manual registration without an unsupported online request. Successful and not-found lookups are cached briefly to reduce repeat requests. The UPCitemdb no-signup trial is limited to 100 combined requests per day, so it is only used when Open Food Facts has no match. Returned name, description, brand, category, package size, and product image are used only when provided by a source. Existing categories are matched without auto-creating one; unmatched suggestions remain editable in the category field. Staff can edit retrieved fields, enter prices and opening stock manually, retry a lookup, or generate an internal-use EAN-13 with the restricted-circulation `20` prefix. Database uniqueness constraints remain the final protection against duplicate SKUs and barcodes. Images are imported by the API only from an Open Food Facts image path or a recent UPCitemdb result over HTTPS whose host resolves only to public IP addresses; redirects are rejected, image types and file signatures are validated, images are limited to 5 MB, and the existing product-image storage is reused.

At POS checkout, USB/keyboard-emulating scanners and paired phone scanners resolve barcodes against the local branch inventory only. Unknown scanned barcodes display “Product not found in inventory. Contact administrator.” The cashier cannot register products from checkout; scanning only adds or increments a cart item and does not complete a sale or deduct stock. Ordinary typed product search remains available.

Run `npm run db:migrate` to apply migrations `016_product_lookup_fields.sql` and `017_product_description.sql` before deploying these fields. They are additive and preserve existing catalogue data. Registration lookup requires outbound HTTPS access from the API to `world.openfoodfacts.org` and `api.upcitemdb.com`; checkout does not make an external request. Online product details can be incomplete or incorrect, so review them before saving. The scanner uses the existing ZXing library and requires a trusted HTTPS browser context for camera access.

### Importing unpriced catalogues

The Products CSV importer accepts up to 1,000 products per file. A blank or zero selling price imports the product as inactive with zero opening stock, so it remains out of POS checkout, sales, and purchase selectors until priced. Managers can enable **Include inactive / awaiting price**, edit a product, enter a positive selling price, and select **Activate after saving**. Rows with a positive selling price retain the regular active-product import behavior. The importer supports the bookshop units `Piece`, `Pack`, `Book`, `Block`, `Box`, `Ream`, `Roll`, and `Set` (stored as lowercase unit identifiers); no database migration is needed because product units use a `VARCHAR` column.

The seed command refuses to run without an explicitly configured admin password. Keep `.env` private.

## API

The API is served under `/api`. Authentication, staff, dashboard, reports, catalogue, checkout, inventory, supplier, purchase order, customer, shift, expense, and refund endpoints are documented in [docs/API.md](./docs/API.md).

All monetary values are stored as MySQL `DECIMAL`. The sale API computes prices and totals from the database, locks inventory rows, rejects insufficient stock by default, and commits sale, payments, stock movements, and audit data in one transaction. Cash and administrator-verified bank transfers are supported, including cash/bank split tender. Daraja STK Push and direct C2B PayBill/Till payments are implemented server-side. A sale is finalized only after provider verification and an authorized cashier confirms it; ambiguous direct payments remain unmatched. Configure server-side Daraja credentials and public HTTPS callback URLs, and register C2B URLs with Daraja before taking direct payments. Card terminal references are recorded after cashier confirmation; the POS does not independently verify them with a card provider. Run `npm run db:migrate` to apply all migrations, including `server/migrations/026_mpesa_c2b_payments.sql`, `server/migrations/027_recycle_bin.sql`, `server/migrations/028_purchase_request_workflow.sql`, and `server/migrations/029_manual_purchase_orders.sql`, before enabling the expanded M-Pesa workflows, product recycle bin, and purchasing approval workflows. Do not treat initiated or unconfirmed external payments as paid.

## Project layout

- `client/src/App.tsx` — application entry and route composition.
- `client/src/modules/` — feature-owned React pages for dashboard, POS, products, inventory, purchasing, sales, reports, staff, customers, shifts, expenses, scanner, and settings.
- `client/src/shared.tsx` — reusable UI and cross-feature helpers; API types/services and printer, offline, and loading utilities remain in their dedicated source files.
- `client/` — React, Vite, Tailwind CSS, React Router, TanStack Query.
- `server/` — Express API, validation, authentication, and MySQL services.
- `server/migrations/` — versioned SQL migrations.

## Current scope and remaining work

The operations listed above have application screens and API workflows. Product archival is blocked while any branch has on-hand/reserved inventory or an open purchase order. Receiving can record batch codes and expiry dates; checkout consumes unexpired lots by earliest expiry, and expired quantities are excluded from saleable stock. Stock counts snapshot active products and reconcile variances through the inventory and batch ledgers. Inter-branch transfers move quantity and lot metadata on dispatch, then reconcile received quantities and shortages at the destination. Reports cover sales trends, cashiers, products, categories, payment mix, expenses, purchasing, inventory valuation, and low stock; CSV export is provided. Gross and net profit are suppressed when cost snapshots are incomplete. This is still an incremental foundation, not a claim that every requested production module is complete. Card-provider integration, offline synchronization, KRA eTIMS, and invoice-generator connectivity are not implemented. Daraja M-Pesa and database-backed workflows require deployment configuration and end-to-end testing against a configured MySQL 8 instance before production use.

Before deploying, configure HTTPS, secrets, database backups, least-privilege database access, and operational monitoring. Use provider-approved test environments for external payments.
