import api from "../api/client";
import jsPDF from "jspdf";
import html2canvas from "html2canvas";
import { createLogger } from "../utils/logger";

const log = createLogger("receipt");

/**
 * Receipt Service
 * Handles receipt generation and printing via backend API
 */

// Get organization settings for receipt via API
export const getReceiptSettings = async () => {
	try {
		const response = await api.get("/settings/receipt");
		if (!response.success) {
			return getDefaultReceiptSettings();
		}
		return response.data || getDefaultReceiptSettings();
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

		// Calculate refund info for items
		const itemsWithProducts = (sale.items || []).map((item) => {
			const netQuantity = item.quantity - (item.quantity_refunded || 0);
			const netAmount = (item.subtotal || 0) - (item.refunded_amount || 0);
			return {
				...item,
				productName: item.product_name || item.productName || "Unknown Product",
				genericName: item.generic_name || item.genericName || "",
				original_quantity: item.quantity,
				original_subtotal: item.subtotal || 0,
				quantity_refunded: item.quantity_refunded || 0,
				refunded_amount: item.refunded_amount || 0,
				net_quantity: netQuantity,
				net_subtotal: netAmount,
				hasRefunds: (item.quantity_refunded || 0) > 0,
			};
		});

		// Calculate totals
		const originalTotal = sale.total_amount || 0;
		const refundTotal = sale.refund_total || 0;
		const netTotal = sale.net_amount ?? originalTotal;
		const hasRefunds = refundTotal > 0;

		return {
			...sale,
			items: itemsWithProducts,
			cashierName: sale.cashier_name || sale.cashierName || "Unknown",
			original_total: originalTotal,
			refund_total: refundTotal,
			net_total: netTotal,
			hasRefunds,
			activeItems: itemsWithProducts.filter((item) => item.net_quantity > 0),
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

// Format currency
export const formatCurrency = (amount, currency = "GHS") => {
	return `${currency} ${parseFloat(amount).toFixed(2)}`;
};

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

// Print receipt using browser print dialog
export const printReceipt = (receiptElementId = "receipt-content") => {
	const receiptContent = document.getElementById(receiptElementId);
	if (!receiptContent) {
		log.error("Receipt element not found");
		return false;
	}

	const printWindow = window.open("", "_blank", "width=400,height=600");
	if (!printWindow) {
		log.error("Could not open print window");
		return false;
	}

	printWindow.document.write(`
    <!DOCTYPE html>
    <html>
    <head>
      <title>Receipt</title>
      <style>
        @media print {
          @page {
            size: 80mm auto;
            margin: 0;
          }
        }

        * {
          margin: 0;
          padding: 0;
          box-sizing: border-box;
        }

        body {
          font-family: 'Courier New', monospace;
          font-size: 12px;
          line-height: 1.4;
          padding: 10px;
          max-width: 80mm;
          margin: 0 auto;
        }

        .receipt-header {
          text-align: center;
          border-bottom: 1px dashed #000;
          padding-bottom: 10px;
          margin-bottom: 10px;
        }

        .pharmacy-name {
          font-size: 16px;
          font-weight: bold;
          text-transform: uppercase;
        }

        .receipt-info {
          margin-bottom: 10px;
          padding-bottom: 10px;
          border-bottom: 1px dashed #000;
        }

        .receipt-row {
          display: flex;
          justify-content: space-between;
          margin-bottom: 4px;
        }

        .items-header {
          border-bottom: 1px solid #000;
          padding-bottom: 5px;
          margin-bottom: 5px;
          font-weight: bold;
        }

        .item {
          margin-bottom: 8px;
          padding-bottom: 8px;
          border-bottom: 1px dotted #ccc;
        }

        .item-name {
          font-weight: bold;
        }

        .item-details {
          display: flex;
          justify-content: space-between;
          font-size: 11px;
          color: #555;
        }

        .totals {
          border-top: 1px dashed #000;
          padding-top: 10px;
          margin-top: 10px;
        }

        .total-row {
          display: flex;
          justify-content: space-between;
          margin-bottom: 5px;
        }

        .grand-total {
          font-size: 14px;
          font-weight: bold;
          border-top: 2px solid #000;
          padding-top: 5px;
          margin-top: 5px;
        }

        .receipt-footer {
          text-align: center;
          margin-top: 15px;
          padding-top: 10px;
          border-top: 1px dashed #000;
          font-style: italic;
        }

        .barcode {
          text-align: center;
          font-family: 'Libre Barcode 39', monospace;
          font-size: 28px;
          margin-top: 10px;
        }
      </style>
    </head>
    <body>
      ${receiptContent.innerHTML}
    </body>
    </html>
  `);

	printWindow.document.close();
	printWindow.focus();

	// Wait for content to load before printing
	setTimeout(() => {
		printWindow.print();
		printWindow.close();
	}, 250);

	return true;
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
	if (settings.address) lines.push(center(settings.address));
	if (settings.phone) lines.push(center(`Tel: ${settings.phone}`));
	if (settings.email) lines.push(center(settings.email));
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

	// Items
	sale.items.forEach((item) => {
		lines.push(item.productName);
		lines.push(
			leftRight(
				`  ${item.quantity} x ${formatCurrency(
					item.unit_price,
					settings.currency
				)}`,
				formatCurrency(item.subtotal, settings.currency)
			)
		);
	});

	lines.push(divider);

	// Totals
	lines.push(
		leftRight("Subtotal:", formatCurrency(sale.subtotal, settings.currency))
	);
	if (sale.discount_amount > 0) {
		lines.push(
			leftRight(
				"Discount:",
				`-${formatCurrency(sale.discount_amount, settings.currency)}`
			)
		);
	}
	if (sale.tax_amount > 0) {
		lines.push(
			leftRight("Tax:", formatCurrency(sale.tax_amount, settings.currency))
		);
	}
	lines.push(doubleDivider);
	lines.push(
		leftRight("TOTAL:", formatCurrency(sale.total_amount, settings.currency))
	);
	lines.push(doubleDivider);

	// Payment info
	lines.push(leftRight("Payment:", sale.payment_method));
	if (sale.payment_method === "Cash") {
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
 */
export const printToThermalPrinter = async (receiptData, printerName) => {
	// Check if running in Electron
	if (!window.electronAPI?.printSilent) {
		log.warn("Thermal printing requires Electron desktop app");
		return { success: false, error: "Thermal printing requires desktop app" };
	}

	const { settings, sale } = receiptData;
	const { date, time } = formatReceiptDate(sale.sale_date);

	// Generate thermal-optimized HTML for 80mm receipt paper
	const receiptHtml = `
		<!DOCTYPE html>
		<html>
		<head>
			<meta charset="utf-8">
			<style>
				@page {
					size: 80mm auto;
					margin: 0;
				}
				* {
					margin: 0;
					padding: 0;
					box-sizing: border-box;
				}
				body {
					font-family: 'Courier New', monospace;
					font-size: 12px;
					line-height: 1.3;
					padding: 5mm;
					width: 80mm;
				}
				.center { text-align: center; }
				.bold { font-weight: bold; }
				.header {
					text-align: center;
					border-bottom: 1px dashed #000;
					padding-bottom: 3mm;
					margin-bottom: 3mm;
				}
				.pharmacy-name {
					font-size: 14px;
					font-weight: bold;
					text-transform: uppercase;
				}
				.divider {
					border-top: 1px dashed #000;
					margin: 2mm 0;
				}
				.double-divider {
					border-top: 2px solid #000;
					margin: 2mm 0;
				}
				.row {
					display: flex;
					justify-content: space-between;
					margin: 1mm 0;
				}
				.item-name {
					font-weight: bold;
				}
				.item-details {
					padding-left: 3mm;
				}
				.total-row {
					font-weight: bold;
					font-size: 14px;
				}
				.footer {
					text-align: center;
					margin-top: 3mm;
					font-size: 11px;
				}
			</style>
		</head>
		<body>
			<div class="header">
				<div class="pharmacy-name">${settings.pharmacyName}</div>
				${settings.address ? `<div>${settings.address}</div>` : ""}
				${settings.phone ? `<div>Tel: ${settings.phone}</div>` : ""}
				${settings.email ? `<div>${settings.email}</div>` : ""}
			</div>

			${settings.receiptHeader ? `<div class="center">${settings.receiptHeader}</div>` : ""}

			<div class="row"><span>Receipt No:</span><span>${sale.sale_number}</span></div>
			<div class="row"><span>Date:</span><span>${date}</span></div>
			<div class="row"><span>Time:</span><span>${time}</span></div>
			<div class="row"><span>Cashier:</span><span>${sale.cashierName || "Staff"}</span></div>

			<div class="divider"></div>

			<div class="row bold"><span>ITEM</span><span>AMOUNT</span></div>
			<div class="divider"></div>

			${sale.items
				.map(
					(item) => `
				<div class="item-name">${item.productName}</div>
				<div class="row item-details">
					<span>${item.quantity} x ${formatCurrency(item.unit_price, settings.currency)}</span>
					<span>${formatCurrency(item.subtotal, settings.currency)}</span>
				</div>
			`
				)
				.join("")}

			<div class="divider"></div>

			<div class="row"><span>Subtotal:</span><span>${formatCurrency(sale.subtotal, settings.currency)}</span></div>
			${
				sale.discount_amount > 0
					? `<div class="row"><span>Discount:</span><span>-${formatCurrency(sale.discount_amount, settings.currency)}</span></div>`
					: ""
			}
			${
				sale.tax_amount > 0
					? `<div class="row"><span>Tax:</span><span>${formatCurrency(sale.tax_amount, settings.currency)}</span></div>`
					: ""
			}

			<div class="double-divider"></div>
			<div class="row total-row"><span>TOTAL:</span><span>${formatCurrency(sale.total_amount, settings.currency)}</span></div>
			<div class="double-divider"></div>

			<div class="row"><span>Payment:</span><span>${sale.payment_method}</span></div>
			${
				sale.payment_method === "Cash"
					? `
				<div class="row"><span>Tendered:</span><span>${formatCurrency(sale.amount_tendered, settings.currency)}</span></div>
				<div class="row"><span>Change:</span><span>${formatCurrency(sale.change_amount, settings.currency)}</span></div>
			`
					: ""
			}

			<div class="divider"></div>

			<div class="footer">
				${settings.receiptFooter || "Thank you for your patronage!"}
				<br>
				${new Date().toLocaleDateString()}
			</div>
		</body>
		</html>
	`;

	try {
		const result = await window.electronAPI.printSilent({
			printerName,
			html: receiptHtml,
			pageSize: { width: 80000, height: 297000 }, // 80mm width in microns
		});

		return result;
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
