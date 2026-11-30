import api from "../api/client";
import jsPDF from "jspdf";
import html2canvas from "html2canvas";
import { createLogger } from "../utils/logger";
import { getRuntimeSettings } from "./runtimeSettings";
import { toPesewas, fromPesewas, multiply, formatCurrency } from "../utils/money";
import { blobToDataUrl } from "../utils/images";

const log = createLogger("receipt");

/**
 * One receipt, worked out once for the screen, the printed receipt and the
 * text receipt, so they always agree. In pesewas (the shared money rules),
 * given back in cedis:
 * - each line: quantity x unit price (gross), its line discount, and what
 *   was returned and refunded, in the unit it was sold in (a line sold in
 *   packs counts packs and is named "Paracetamol - Pack of 100");
 * - totals: subtotal (the lines' gross) - discounts = total, and
 *   total - refunds = net. These are the sale's own figures, so the lines add
 *   up to the subtotal and the refunds add up to the refund total.
 */
export const receiptView = (sale) => {
	const lines = (sale.items || []).map((item) => {
		// The API's quantity counts the smallest unit; unit_price is per pack
		const size = Number(item.pack_size) || 1;
		const quantity = item.sold_quantity ?? (Number(item.quantity) || 0) / size;
		const returned = item.sold_quantity_refunded ?? (Number(item.quantity_refunded) || 0) / size;
		const unitPrice = toPesewas(item.unit_price || 0);
		const name = item.productName || item.product_name || "Unknown Product";
		return {
			name: item.pack_name ? `${name} - ${item.pack_name} of ${size}` : name,
			genericName: item.genericName || item.generic_name || "",
			quantity,
			unitPrice: fromPesewas(unitPrice),
			gross: fromPesewas(multiply(unitPrice, quantity)),
			lineDiscount: fromPesewas(toPesewas(item.discount_amount || 0)),
			returned,
			refunded: fromPesewas(toPesewas(item.refunded_amount || 0)),
		};
	});
	const total = toPesewas(sale.total_amount || 0);
	const refunds = toPesewas(sale.refund_total || 0);
	return {
		lines,
		subtotal: fromPesewas(toPesewas(sale.subtotal || 0)),
		discounts: fromPesewas(toPesewas(sale.discount_amount || 0)),
		tax: fromPesewas(toPesewas(sale.tax_amount || 0)),
		total: fromPesewas(total),
		refunds: fromPesewas(refunds),
		net: fromPesewas(total - refunds),
		hasRefunds: refunds > 0,
	};
};

/**
 * Receipt Service
 * Handles receipt generation and printing via backend API
 */

// The receipt logo (1.5.0, Settings > System) as a data: URL, loaded once per
// logo: the printed receipt is a separate document (the silent print window
// runs with JavaScript off), so the picture travels inside it
const logos = new Map();
const logoDataUrl = (logoId) => {
	if (!logoId) return Promise.resolve(null);
	if (!logos.has(logoId)) {
		logos.set(
			logoId,
			api
				.getBlob(`/attachments/${encodeURIComponent(logoId)}/file`)
				.then(blobToDataUrl)
				.catch((error) => {
					logos.delete(logoId);
					log.warn("The receipt logo could not be loaded:", error);
					return null;
				})
		);
	}
	return logos.get(logoId);
};

/** The logo's src for a receipt, only a picture embedded as data (never a link) */
export const receiptLogoSrc = (settings) => {
	const value = settings?.logoDataUrl;
	return typeof value === "string" && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(value) ? value : null;
};

// What a receipt prints (the pharmacy's details, TIN, header and footer, its
// logo), from the runtime settings every role can read: a cashier's receipt
// shows the pharmacy's real name and address. The defaults are used only
// when the settings can't be loaded.
export const getReceiptSettings = async () => {
	try {
		const { receipt } = await getRuntimeSettings();
		if (!receipt) return getDefaultReceiptSettings();
		return { ...getDefaultReceiptSettings(), ...receipt, logoDataUrl: await logoDataUrl(receipt.logoId) };
	} catch (error) {
		log.error("Error loading receipt settings:", error);
		return getDefaultReceiptSettings();
	}
};

// Default receipt settings
const getDefaultReceiptSettings = () => ({
	pharmacyName: "Pharmacy",
	address: "",
	phone: "",
	email: "",
	taxNumber: "",
	branchName: "",
	currency: "GHS",
	taxRate: 0,
	receiptHeader: "",
	receiptFooter: "Thank you for your patronage!",
});

// Get sale details for receipt via API
export const getSaleDetails = async (saleId) => {
	try {
		const response = await api.get(`/sales/${saleId}/receipt`);
		if (!response.success || !response.data) {
			return null;
		}

		const sale = response.data;

		const items = (sale.items || []).map((item) => ({
			...item,
			productName: item.product_name || item.productName || "Unknown Product",
			genericName: item.generic_name || item.genericName || "",
			quantity_refunded: item.quantity_refunded || 0,
			refunded_amount: item.refunded_amount || 0,
			net_quantity: item.quantity - (item.quantity_refunded || 0),
		}));
		const view = receiptView({ ...sale, items });

		return {
			...sale,
			items,
			cashierName: sale.cashier_name || sale.cashierName || "Unknown",
			original_total: view.total,
			refund_total: view.refunds,
			net_total: view.net,
			hasRefunds: view.hasRefunds,
		};
	} catch (error) {
		log.error("Error loading sale details:", error);
		return null;
	}
};

// Generate receipt data
export const generateReceiptData = async (saleId) => {
	const [settings, saleDetails] = await Promise.all([
		getReceiptSettings(),
		getSaleDetails(saleId),
	]);

	if (!saleDetails) {
		throw new Error("Sale not found");
	}

	return {
		settings,
		sale: saleDetails,
	};
};

// The app's one money formatter ('GHS 1,250.50'), here too for the receipt's callers
export { formatCurrency };

// Format date for receipt
export const formatReceiptDate = (dateString) => {
	const date = new Date(dateString);
	return {
		date: date.toLocaleDateString("en-GB", {
			day: "2-digit",
			month: "short",
			year: "numeric",
		}),
		time: date.toLocaleTimeString("en-GB", {
			hour: "2-digit",
			minute: "2-digit",
		}),
	};
};

// Receipt printer for this PC (Settings > Printer). Printers are per machine, so these
// live in localStorage rather than in the organization settings.
export const RECEIPT_PRINTER_KEY = "defaultReceiptPrinter";
export const RECEIPT_PAPER_WIDTH_KEY = "receiptPaperWidth";
export const RECEIPT_PAPER_WIDTHS = [80, 58]; // mm

export const getReceiptPrinterSettings = () => {
	try {
		const width = Number(localStorage.getItem(RECEIPT_PAPER_WIDTH_KEY));
		return {
			printerName: localStorage.getItem(RECEIPT_PRINTER_KEY) || "",
			paperWidth: RECEIPT_PAPER_WIDTHS.includes(width) ? width : 80,
		};
	} catch {
		return { printerName: "", paperWidth: 80 };
	}
};

const HTML_ESCAPES = {
	"&": "&amp;",
	"<": "&lt;",
	">": "&gt;",
	'"': "&quot;",
	"'": "&#39;",
};

// Escape a value for insertion into receipt HTML (product names, settings, ...)
export const escapeHtml = (value) =>
	String(value ?? "").replace(/[&<>"']/g, (char) => HTML_ESCAPES[char]);

/**
 * Standalone HTML for a receipt on 80 mm or 58 mm thermal paper. Shows the same
 * content as the on-screen Receipt component, including partial refunds. Every value
 * from the sale or the settings is HTML-escaped.
 */
export const buildReceiptHtml = (receiptData, { paperWidth = 80 } = {}) => {
	const { settings, sale } = receiptData;
	const { date, time } = formatReceiptDate(sale.sale_date);
	const money = (amount) => escapeHtml(formatCurrency(amount || 0, settings.currency));
	const row = (label, value, className = "") =>
		`<div class="row ${className}"><span>${label}</span><span>${value}</span></div>`;

	const view = receiptView(sale);
	const hasRefunds = view.hasRefunds;
	const narrow = paperWidth < 80;

	return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<title>Receipt ${escapeHtml(sale.sale_number)}</title>
<style>
	@page { margin: 0; }
	* { margin: 0; padding: 0; box-sizing: border-box; }
	body {
		font-family: 'Courier New', monospace;
		font-size: ${narrow ? 11 : 12}px;
		line-height: 1.3;
		width: ${paperWidth}mm;
		padding: 4mm 5mm;
		color: #000;
	}
	.center { text-align: center; }
	.bold { font-weight: bold; }
	.header { text-align: center; border-bottom: 1px dashed #000; padding-bottom: 2mm; margin-bottom: 2mm; }
	.pharmacy-name { font-size: ${narrow ? 13 : 14}px; font-weight: bold; text-transform: uppercase; }
	.divider { border-top: 1px dashed #000; margin: 2mm 0; }
	.double-divider { border-top: 2px solid #000; margin: 2mm 0; }
	.row { display: flex; justify-content: space-between; gap: 2mm; margin: 1mm 0; }
	.row span:last-child { text-align: right; white-space: nowrap; }
	.item { margin-bottom: 1.5mm; }
	.item-name { font-weight: bold; }
	.item-details { padding-left: 2mm; }
	.muted { font-size: ${narrow ? 10 : 11}px; }
	.total-row { font-weight: bold; font-size: ${narrow ? 12 : 14}px; }
	.footer { text-align: center; margin-top: 3mm; font-size: ${narrow ? 10 : 11}px; }
	.logo { display: block; margin: 0 auto 2mm; max-width: 60%; max-height: ${narrow ? 16 : 22}mm; }
</style>
</head>
<body>
	<div class="header">
		${receiptLogoSrc(settings) ? `<img class="logo" src="${receiptLogoSrc(settings)}" alt="">` : ""}
		<div class="pharmacy-name">${escapeHtml(settings.pharmacyName)}</div>
		${settings.branchName ? `<div>${escapeHtml(settings.branchName)}</div>` : ""}
		${settings.address ? `<div>${escapeHtml(settings.address)}</div>` : ""}
		${settings.phone ? `<div>Tel: ${escapeHtml(settings.phone)}</div>` : ""}
		${settings.email ? `<div>${escapeHtml(settings.email)}</div>` : ""}
		${settings.taxNumber ? `<div>Tax ID: ${escapeHtml(settings.taxNumber)}</div>` : ""}
	</div>
	${settings.receiptHeader ? `<div class="center">${escapeHtml(settings.receiptHeader)}</div><div class="divider"></div>` : ""}
	${hasRefunds ? `<div class="center bold">REFUND GIVEN - see below</div><div class="divider"></div>` : ""}

	${row("Receipt No:", escapeHtml(sale.sale_number))}
	${row("Date:", escapeHtml(date))}
	${row("Time:", escapeHtml(time))}
	${row("Cashier:", escapeHtml(sale.cashierName || "Staff"))}

	<div class="divider"></div>
	${row("ITEM", "AMOUNT", "bold")}
	<div class="divider"></div>

	${view.lines
		.map(
			(line) => `<div class="item">
		<div class="item-name">${escapeHtml(line.name)}</div>
		${line.genericName ? `<div class="muted">${escapeHtml(line.genericName)}</div>` : ""}
		${row(`${escapeHtml(line.quantity)} x ${money(line.unitPrice)}`, money(line.gross), "item-details")}
		${line.lineDiscount > 0 ? row("Discount", `-${money(line.lineDiscount)}`, "item-details muted") : ""}
		${line.returned > 0 ? row(`${escapeHtml(line.returned)} returned`, `-${money(line.refunded)}`, "item-details muted") : ""}
	</div>`
		)
		.join("")}

	<div class="divider"></div>
	${row("Subtotal:", money(view.subtotal))}
	${view.discounts > 0 ? row("Discount:", `-${money(view.discounts)}`) : ""}
	${view.tax > 0 ? row("Tax:", money(view.tax)) : ""}
	<div class="double-divider"></div>
	${row("TOTAL:", money(view.total), "total-row")}
	${hasRefunds ? row("Refunds:", `-${money(view.refunds)}`) + row("NET TOTAL:", money(view.net), "total-row") : ""}
	<div class="double-divider"></div>

	${row("Payment:", escapeHtml(sale.payment_method))}
	${
		sale.payment_method === "Cash" && !hasRefunds
			? row("Tendered:", money(sale.amount_tendered)) + row("Change:", money(sale.change_amount))
			: ""
	}

	<div class="divider"></div>
	<div class="footer">
		${escapeHtml(settings.receiptFooter || "Thank you for your patronage!")}
		<br>
		${escapeHtml(new Date().toLocaleString("en-GB"))}
	</div>
</body>
</html>`;
};

// The frame used by the last print dialog; removed when the next print starts
let dialogFrame = null;

// Open the system print dialog for a standalone HTML document. Uses a hidden iframe
// because the desktop app blocks window.open.
const printWithDialog = (html) => {
	dialogFrame?.remove();
	const frame = document.createElement("iframe");
	frame.setAttribute("aria-hidden", "true");
	frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;";
	document.body.appendChild(frame);
	dialogFrame = frame;

	try {
		const frameWindow = frame.contentWindow;
		frameWindow.document.open();
		frameWindow.document.write(html);
		frameWindow.document.close();
		frameWindow.addEventListener("afterprint", () => {
			setTimeout(() => {
				frame.remove();
				if (dialogFrame === frame) dialogFrame = null;
			}, 0);
		});
		frameWindow.focus();
		frameWindow.print();
		return true;
	} catch (error) {
		log.error("Print dialog failed:", error);
		frame.remove();
		dialogFrame = null;
		return false;
	}
};

/**
 * Print a receipt. In the desktop app it goes silently to the receipt printer saved in
 * Settings > Printer, at the saved paper width. Without a saved printer, outside the
 * desktop app, or when the saved printer fails, the print dialog opens instead.
 *
 * @returns {Promise<{ success: boolean, method: 'silent' | 'dialog', printerName: string,
 *   silentError?: string }>} `silentError` is set when the saved printer failed and the
 *   dialog was opened as a fallback
 */
export const printReceipt = async (receiptData) => {
	const { printerName, paperWidth } = getReceiptPrinterSettings();
	let silentError;

	if (printerName && window.electronAPI?.printSilent) {
		const result = await printToThermalPrinter(receiptData, printerName, { paperWidth });
		if (result.success) {
			return { success: true, method: "silent", printerName };
		}
		silentError = result.error || "the printer did not respond";
		log.warn(`Silent print to ${printerName} failed: ${silentError}`);
	}

	const success = printWithDialog(buildReceiptHtml(receiptData, { paperWidth }));
	return { success, method: "dialog", printerName, silentError };
};

// Generate thermal printer friendly text receipt
export const generateTextReceipt = (receiptData) => {
	const { settings, sale } = receiptData;
	const { date, time } = formatReceiptDate(sale.sale_date);

	const lines = [];
	const width = 40; // Character width for thermal printer

	const center = (text) => {
		const padding = Math.floor((width - text.length) / 2);
		return " ".repeat(Math.max(0, padding)) + text;
	};

	const leftRight = (left, right) => {
		const space = width - left.length - right.length;
		return left + " ".repeat(Math.max(1, space)) + right;
	};

	const divider = "-".repeat(width);
	const doubleDivider = "=".repeat(width);

	// Header
	lines.push(center(settings.pharmacyName.toUpperCase()));
	if (settings.branchName) lines.push(center(settings.branchName));
	if (settings.address) lines.push(center(settings.address));
	if (settings.phone) lines.push(center(`Tel: ${settings.phone}`));
	if (settings.email) lines.push(center(settings.email));
	if (settings.taxNumber) lines.push(center(`Tax ID: ${settings.taxNumber}`));
	lines.push(divider);

	// Receipt info
	if (settings.receiptHeader) {
		lines.push(center(settings.receiptHeader));
		lines.push("");
	}

	lines.push(leftRight("Receipt No:", sale.sale_number));
	lines.push(leftRight("Date:", date));
	lines.push(leftRight("Time:", time));
	lines.push(leftRight("Cashier:", sale.cashierName));
	lines.push(divider);

	// Items header
	lines.push(leftRight("ITEM", "AMOUNT"));
	lines.push(divider);

	// Items and totals: the same figures as the printed receipt (receiptView)
	const view = receiptView(sale);
	const money = (amount) => formatCurrency(amount, settings.currency);
	view.lines.forEach((line) => {
		lines.push(line.name);
		lines.push(leftRight(`  ${line.quantity} x ${money(line.unitPrice)}`, money(line.gross)));
		if (line.lineDiscount > 0) lines.push(leftRight("  Discount", `-${money(line.lineDiscount)}`));
		if (line.returned > 0) lines.push(leftRight(`  ${line.returned} returned`, `-${money(line.refunded)}`));
	});

	lines.push(divider);

	lines.push(leftRight("Subtotal:", money(view.subtotal)));
	if (view.discounts > 0) lines.push(leftRight("Discount:", `-${money(view.discounts)}`));
	if (view.tax > 0) lines.push(leftRight("Tax:", money(view.tax)));
	lines.push(doubleDivider);
	lines.push(leftRight("TOTAL:", money(view.total)));
	if (view.hasRefunds) {
		lines.push(leftRight("Refunds:", `-${money(view.refunds)}`));
		lines.push(leftRight("NET TOTAL:", money(view.net)));
	}
	lines.push(doubleDivider);

	// Payment info
	lines.push(leftRight("Payment:", sale.payment_method));
	if (sale.payment_method === "Cash" && !view.hasRefunds) {
		lines.push(
			leftRight(
				"Tendered:",
				formatCurrency(sale.amount_tendered, settings.currency)
			)
		);
		lines.push(
			leftRight(
				"Change:",
				formatCurrency(sale.change_amount, settings.currency)
			)
		);
	}

	lines.push(divider);

	// Footer
	if (settings.receiptFooter) {
		lines.push("");
		lines.push(center(settings.receiptFooter));
	}
	lines.push("");
	lines.push(center(new Date().toLocaleDateString()));

	return lines.join("\n");
};

// Helper function to convert modern CSS color functions to RGB
// Handles: oklch(), oklab(), lch(), lab(), color(), hwb()
const convertModernColorToRgb = (colorStr) => {
	if (!colorStr || typeof colorStr !== "string") return colorStr;

	// Helper: Convert linear sRGB to sRGB
	const linearToSrgb = (c) => {
		if (c <= 0.0031308) return 12.92 * c;
		return 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
	};

	// Helper: Clamp and convert to 0-255
	const toRgb255 = (val) => Math.round(Math.max(0, Math.min(1, val)) * 255);

	// Helper: Format output
	const formatRgb = (r, g, b, alpha = 1) => {
		const r255 = toRgb255(r);
		const g255 = toRgb255(g);
		const b255 = toRgb255(b);
		if (alpha < 1) {
			return `rgba(${r255}, ${g255}, ${b255}, ${alpha})`;
		}
		return `rgb(${r255}, ${g255}, ${b255})`;
	};

	// Parse alpha from string like "/ 0.5" or "/ 50%"
	const parseAlpha = (alphaStr) => {
		if (!alphaStr) return 1;
		let alpha = parseFloat(alphaStr);
		if (alphaStr.includes("%")) alpha = alpha / 100;
		return alpha;
	};

	// Handle oklch()
	const oklchMatch = colorStr.match(
		/oklch\(\s*([\d.]+%?)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+%?))?\s*\)/i
	);
	if (oklchMatch) {
		let L = parseFloat(oklchMatch[1]);
		if (oklchMatch[1].includes("%")) L = L / 100;
		const C = parseFloat(oklchMatch[2]);
		const H = parseFloat(oklchMatch[3]);
		const alpha = parseAlpha(oklchMatch[4]);

		const hRad = (H * Math.PI) / 180;
		const a = C * Math.cos(hRad);
		const b = C * Math.sin(hRad);

		const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
		const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
		const s_ = L - 0.0894841775 * a - 1.291485548 * b;

		const l = l_ * l_ * l_;
		const m = m_ * m_ * m_;
		const s = s_ * s_ * s_;

		let r = +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
		let g = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
		let bVal = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s;

		return formatRgb(
			linearToSrgb(r),
			linearToSrgb(g),
			linearToSrgb(bVal),
			alpha
		);
	}

	// Handle oklab()
	const oklabMatch = colorStr.match(
		/oklab\(\s*([\d.]+%?)\s+([-\d.]+)\s+([-\d.]+)(?:\s*\/\s*([\d.]+%?))?\s*\)/i
	);
	if (oklabMatch) {
		let L = parseFloat(oklabMatch[1]);
		if (oklabMatch[1].includes("%")) L = L / 100;
		const a = parseFloat(oklabMatch[2]);
		const b = parseFloat(oklabMatch[3]);
		const alpha = parseAlpha(oklabMatch[4]);

		const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
		const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
		const s_ = L - 0.0894841775 * a - 1.291485548 * b;

		const l = l_ * l_ * l_;
		const m = m_ * m_ * m_;
		const s = s_ * s_ * s_;

		let r = +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
		let g = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
		let bVal = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s;

		return formatRgb(
			linearToSrgb(r),
			linearToSrgb(g),
			linearToSrgb(bVal),
			alpha
		);
	}

	// Handle color() function - display-p3, srgb, srgb-linear, etc.
	const colorMatch = colorStr.match(
		/color\(\s*([\w-]+)\s+([\d.]+%?)\s+([\d.]+%?)\s+([\d.]+%?)(?:\s*\/\s*([\d.]+%?))?\s*\)/i
	);
	if (colorMatch) {
		const colorSpace = colorMatch[1].toLowerCase();
		let r = parseFloat(colorMatch[2]);
		let g = parseFloat(colorMatch[3]);
		let b = parseFloat(colorMatch[4]);
		const alpha = parseAlpha(colorMatch[5]);

		// Convert percentages to 0-1 range
		if (colorMatch[2].includes("%")) r = r / 100;
		if (colorMatch[3].includes("%")) g = g / 100;
		if (colorMatch[4].includes("%")) b = b / 100;

		if (colorSpace === "display-p3") {
			// Convert Display P3 to sRGB (approximate - gamut mapping)
			// Display P3 to XYZ D65
			const xyzR = 0.4865709 * r + 0.2656677 * g + 0.1982173 * b;
			const xyzG = 0.2289746 * r + 0.6917385 * g + 0.0792869 * b;
			const xyzB = 0.0 * r + 0.0451134 * g + 1.0439444 * b;

			// XYZ D65 to linear sRGB
			let sR = +3.2404542 * xyzR - 1.5371385 * xyzG - 0.4985314 * xyzB;
			let sG = -0.969266 * xyzR + 1.8760108 * xyzG + 0.041556 * xyzB;
			let sB = +0.0556434 * xyzR - 0.2040259 * xyzG + 1.0572252 * xyzB;

			return formatRgb(
				linearToSrgb(sR),
				linearToSrgb(sG),
				linearToSrgb(sB),
				alpha
			);
		} else if (colorSpace === "srgb-linear") {
			return formatRgb(
				linearToSrgb(r),
				linearToSrgb(g),
				linearToSrgb(b),
				alpha
			);
		} else {
			// srgb or other - treat as sRGB
			return formatRgb(r, g, b, alpha);
		}
	}

	// Handle lch()
	const lchMatch = colorStr.match(
		/lch\(\s*([\d.]+%?)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+%?))?\s*\)/i
	);
	if (lchMatch) {
		let L = parseFloat(lchMatch[1]);
		if (lchMatch[1].includes("%")) L = L; // L is already 0-100 in lch
		const C = parseFloat(lchMatch[2]);
		const H = parseFloat(lchMatch[3]);
		const alpha = parseAlpha(lchMatch[4]);

		// LCH to Lab
		const hRad = (H * Math.PI) / 180;
		const a = C * Math.cos(hRad);
		const b = C * Math.sin(hRad);

		// Lab to XYZ (D65 illuminant)
		const fy = (L + 16) / 116;
		const fx = a / 500 + fy;
		const fz = fy - b / 200;

		const xn = 0.95047;
		const yn = 1.0;
		const zn = 1.08883;

		const delta = 6 / 29;
		const f = (t) => (t > delta ? t * t * t : 3 * delta * delta * (t - 4 / 29));

		const X = xn * f(fx);
		const Y = yn * f(fy);
		const Z = zn * f(fz);

		// XYZ to linear sRGB
		let r = +3.2404542 * X - 1.5371385 * Y - 0.4985314 * Z;
		let g2 = -0.969266 * X + 1.8760108 * Y + 0.041556 * Z;
		let b2 = +0.0556434 * X - 0.2040259 * Y + 1.0572252 * Z;

		return formatRgb(
			linearToSrgb(r),
			linearToSrgb(g2),
			linearToSrgb(b2),
			alpha
		);
	}

	// Handle lab()
	const labMatch = colorStr.match(
		/lab\(\s*([\d.]+%?)\s+([-\d.]+)\s+([-\d.]+)(?:\s*\/\s*([\d.]+%?))?\s*\)/i
	);
	if (labMatch) {
		let L = parseFloat(labMatch[1]);
		if (labMatch[1].includes("%")) L = L; // L is already 0-100
		const a = parseFloat(labMatch[2]);
		const b = parseFloat(labMatch[3]);
		const alpha = parseAlpha(labMatch[4]);

		// Lab to XYZ (D65 illuminant)
		const fy = (L + 16) / 116;
		const fx = a / 500 + fy;
		const fz = fy - b / 200;

		const xn = 0.95047;
		const yn = 1.0;
		const zn = 1.08883;

		const delta = 6 / 29;
		const f = (t) => (t > delta ? t * t * t : 3 * delta * delta * (t - 4 / 29));

		const X = xn * f(fx);
		const Y = yn * f(fy);
		const Z = zn * f(fz);

		// XYZ to linear sRGB
		let r = +3.2404542 * X - 1.5371385 * Y - 0.4985314 * Z;
		let g2 = -0.969266 * X + 1.8760108 * Y + 0.041556 * Z;
		let b2 = +0.0556434 * X - 0.2040259 * Y + 1.0572252 * Z;

		return formatRgb(
			linearToSrgb(r),
			linearToSrgb(g2),
			linearToSrgb(b2),
			alpha
		);
	}

	// Handle hwb()
	const hwbMatch = colorStr.match(
		/hwb\(\s*([\d.]+)\s+([\d.]+)%\s+([\d.]+)%(?:\s*\/\s*([\d.]+%?))?\s*\)/i
	);
	if (hwbMatch) {
		const H = parseFloat(hwbMatch[1]);
		let W = parseFloat(hwbMatch[2]) / 100;
		let B = parseFloat(hwbMatch[3]) / 100;
		const alpha = parseAlpha(hwbMatch[4]);

		// Normalize if W + B > 1
		if (W + B > 1) {
			const sum = W + B;
			W = W / sum;
			B = B / sum;
		}

		// HWB to RGB
		const h = H / 60;
		const i = Math.floor(h) % 6;
		const f = h - Math.floor(h);
		const v = 1 - B;

		let r, g, b2;
		switch (i) {
			case 0:
				r = v;
				g = W + f * (v - W);
				b2 = W;
				break;
			case 1:
				r = W + (1 - f) * (v - W);
				g = v;
				b2 = W;
				break;
			case 2:
				r = W;
				g = v;
				b2 = W + f * (v - W);
				break;
			case 3:
				r = W;
				g = W + (1 - f) * (v - W);
				b2 = v;
				break;
			case 4:
				r = W + f * (v - W);
				g = W;
				b2 = v;
				break;
			case 5:
				r = v;
				g = W;
				b2 = W + (1 - f) * (v - W);
				break;
			default:
				r = g = b2 = 0;
		}

		return formatRgb(r, g, b2, alpha);
	}

	// Return original if no match
	return colorStr;
};

// Download receipt as PDF
export const downloadReceiptPDF = async (
	receiptElementId = "receipt-content",
	saleNumber = "receipt"
) => {
	try {
		const receiptElement = document.getElementById(receiptElementId);
		if (!receiptElement) {
			throw new Error("Receipt element not found");
		}

		// Build a map of computed styles for each element before cloning
		// We'll use element indices since we can't transfer DOM references to cloned doc
		const computedStylesMap = new Map();
		const allOriginalElements = [
			receiptElement,
			...Array.from(receiptElement.getElementsByTagName("*")),
		];

		allOriginalElements.forEach((el, index) => {
			const computedStyle = window.getComputedStyle(el);
			const styles = {};

			// Capture all relevant style properties
			const props = [
				"color",
				"backgroundColor",
				"borderColor",
				"borderTopColor",
				"borderBottomColor",
				"borderLeftColor",
				"borderRightColor",
				"borderWidth",
				"borderStyle",
				"borderRadius",
				"padding",
				"paddingTop",
				"paddingBottom",
				"paddingLeft",
				"paddingRight",
				"margin",
				"marginTop",
				"marginBottom",
				"marginLeft",
				"marginRight",
				"fontSize",
				"fontWeight",
				"fontFamily",
				"fontStyle",
				"textAlign",
				"textDecoration",
				"lineHeight",
				"letterSpacing",
				"display",
				"flexDirection",
				"justifyContent",
				"alignItems",
				"gap",
				"width",
				"height",
				"minWidth",
				"minHeight",
				"maxWidth",
				"maxHeight",
				"position",
				"top",
				"left",
				"right",
				"bottom",
				"overflow",
				"whiteSpace",
				"wordBreak",
				"boxShadow",
				"opacity",
				"visibility",
			];

			for (const prop of props) {
				const cssProp = prop.replace(/([A-Z])/g, "-$1").toLowerCase();
				let value = computedStyle.getPropertyValue(cssProp);
				if (value) {
					// Convert any modern color functions to RGB
					value = convertModernColorToRgb(value);
					styles[prop] = value;
				}
			}

			computedStylesMap.set(index, styles);
		});

		// Create canvas using onclone to handle styles in the cloned document
		const canvas = await html2canvas(receiptElement, {
			scale: 2,
			backgroundColor: "#ffffff",
			logging: false,
			windowWidth: 300,
			onclone: (clonedDoc, clonedElement) => {
				// Remove all stylesheets from cloned document to prevent color() parsing
				const styleSheets = clonedDoc.querySelectorAll(
					'style, link[rel="stylesheet"]'
				);
				styleSheets.forEach((sheet) => sheet.remove());

				// Apply computed styles inline to all cloned elements
				const allClonedElements = [
					clonedElement,
					...Array.from(clonedElement.getElementsByTagName("*")),
				];

				allClonedElements.forEach((el, index) => {
					const styles = computedStylesMap.get(index);
					if (styles) {
						// Apply all captured styles inline
						for (const [prop, value] of Object.entries(styles)) {
							el.style[prop] = value;
						}
					}

					// Ensure background is white if not set
					if (
						!el.style.backgroundColor ||
						el.style.backgroundColor === "transparent"
					) {
						el.style.backgroundColor = "white";
					}
				});
			},
		});

		// Calculate dimensions for thermal receipt size (80mm width)
		const imgWidth = 80; // 80mm thermal receipt width
		const imgHeight = (canvas.height * imgWidth) / canvas.width;

		// Create PDF
		const pdf = new jsPDF({
			orientation: "portrait",
			unit: "mm",
			format: [imgWidth, imgHeight],
		});

		// Add canvas image to PDF
		const imgData = canvas.toDataURL("image/png");
		pdf.addImage(imgData, "PNG", 0, 0, imgWidth, imgHeight);

		// Download PDF
		pdf.save(`receipt-${saleNumber}.pdf`);

		return true;
	} catch (error) {
		log.error("Error generating PDF:", error);
		throw error;
	}
};

/**
 * Print receipt directly to a thermal printer (Electron only)
 * Uses silent printing without dialog
 *
 * @returns {Promise<{ success: boolean, error?: string }>}
 */
export const printToThermalPrinter = async (receiptData, printerName, { paperWidth = 80 } = {}) => {
	// Check if running in Electron
	if (!window.electronAPI?.printSilent) {
		log.warn("Thermal printing requires Electron desktop app");
		return { success: false, error: "Thermal printing requires desktop app" };
	}

	try {
		const result = await window.electronAPI.printSilent({
			printerName,
			html: buildReceiptHtml(receiptData, { paperWidth }),
			pageSize: { width: paperWidth * 1000, height: 297000 }, // microns
		});
		return { success: !!result?.success, error: result?.failureReason || result?.error };
	} catch (error) {
		log.error("Thermal printing failed:", error);
		return { success: false, error: error.message };
	}
};

/**
 * Save receipt PDF to a user-selected location (Electron native dialog)
 */
export const saveReceiptPDF = async (receiptElementId, saleNumber) => {
	// Check if running in Electron
	if (!window.electronAPI?.saveFile) {
		// Fall back to regular download
		return downloadReceiptPDF(receiptElementId, saleNumber);
	}

	const receiptElement = document.getElementById(receiptElementId);
	if (!receiptElement) {
		throw new Error("Receipt element not found");
	}

	try {
		// Clone and process colors (same as downloadReceiptPDF)
		const clonedElement = receiptElement.cloneNode(true);
		clonedElement.style.position = "absolute";
		clonedElement.style.left = "-9999px";
		clonedElement.style.top = "0";
		document.body.appendChild(clonedElement);

		// Create canvas
		const canvas = await html2canvas(clonedElement, {
			scale: 2,
			useCORS: true,
			logging: false,
			backgroundColor: "#ffffff",
		});

		document.body.removeChild(clonedElement);

		// Create PDF
		const imgWidth = 80;
		const imgHeight = (canvas.height * imgWidth) / canvas.width;
		const pdf = new jsPDF({
			orientation: "portrait",
			unit: "mm",
			format: [imgWidth, imgHeight + 10],
		});

		const imgData = canvas.toDataURL("image/png");
		pdf.addImage(imgData, "PNG", 0, 0, imgWidth, imgHeight);

		// Get PDF as array buffer
		const pdfData = pdf.output("arraybuffer");

		// Save using native dialog
		const result = await window.electronAPI.saveFile({
			data: Array.from(new Uint8Array(pdfData)),
			filename: `receipt-${saleNumber}.pdf`,
			title: "Save Receipt PDF",
			filters: [{ name: "PDF Files", extensions: ["pdf"] }],
		});

		return result.success;
	} catch (error) {
		log.error("Error saving PDF:", error);
		throw error;
	}
};

/**
 * Get available printers (Electron only)
 */
export const getAvailablePrinters = async () => {
	if (!window.electronAPI?.getPrinters) {
		return { success: false, printers: [] };
	}
	return window.electronAPI.getPrinters();
};

export default {
	getReceiptSettings,
	getSaleDetails,
	generateReceiptData,
	formatCurrency,
	formatReceiptDate,
	printReceipt,
	downloadReceiptPDF,
	generateTextReceipt,
	// New native Electron functions
	printToThermalPrinter,
	saveReceiptPDF,
	getAvailablePrinters,
};
