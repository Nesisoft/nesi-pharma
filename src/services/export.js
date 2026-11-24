/**
 * Data Export Service
 * Handles exporting data to CSV and Excel formats
 */

import api from '@/api/client';
import { createLogger } from "../utils/logger";
import { formatAmount } from "../utils/money";

const log = createLogger("export");

/**
 * Convert data array to CSV string
 */
/**
 * A text cell a spreadsheet would read as a formula (=, +, -, @, or a tab or
 * carriage return first) starts with ' instead, so opening an export can't
 * run anything typed into a name or note. Numbers are left as they are.
 */
export const safeCell = (value) => {
	if (typeof value !== "string") return value;
	return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
};

// Exports read every matching row from the server, up to this many, and
// Excel files hold at most EXCEL_MAX_ROWS (CSV has no such limit)
export const EXPORT_MAX_ROWS = 100000;
export const EXCEL_MAX_ROWS = 50000;
const EXPORT_PAGE_SIZE = 1000;

/**
 * Every row of a server list (GET `path` with the list contract) that
 * matches `params`, read in pages of 1000 (?export=1). Throws when more than
 * EXPORT_MAX_ROWS match, before reading them all.
 */
export const fetchAllRows = async (path, params = {}, { mapRow } = {}) => {
	const rows = [];
	for (let page = 1; ; page += 1) {
		const response = await api.get(path, { ...params, export: 1, page, limit: EXPORT_PAGE_SIZE });
		const data = Array.isArray(response?.data) ? response.data : [];
		const total = Number(response?.total ?? data.length) || 0;
		if (total > EXPORT_MAX_ROWS) {
			throw new Error(
				`${total.toLocaleString()} rows match, more than the ${EXPORT_MAX_ROWS.toLocaleString()} an export can hold. Narrow the search, filters or dates.`
			);
		}
		rows.push(...(mapRow ? data.map(mapRow) : data));
		if (data.length < EXPORT_PAGE_SIZE || rows.length >= total) return rows;
	}
};

// The keys of the columns marked { money: true }: written as plain amounts
// with 2 decimals ('1250.50'), whatever the screen shows
const moneyKeys = (columns) => new Set((columns || []).filter((col) => col.money).map((col) => col.key || col.accessor));

export const convertToCSV = (data, columns) => {
	if (!data || data.length === 0) return "";
	const money = moneyKeys(columns);

	// Get headers from columns config or data keys
	const headers = columns
		? columns.map((col) => col.header || col.label || col.key)
		: Object.keys(data[0]);

	const keys = columns
		? columns.map((col) => col.key || col.accessor)
		: Object.keys(data[0]);

	// Create CSV header row
	const csvRows = [headers.map((h) => `"${h}"`).join(",")];

	// Create data rows
	data.forEach((row) => {
		const values = keys.map((key) => {
			let value = row[key];

			// Handle nested properties (e.g., "customer.name")
			if (key.includes(".")) {
				value = key.split(".").reduce((obj, k) => obj?.[k], row);
			}

			// Handle null/undefined
			if (value === null || value === undefined) {
				value = "";
			} else if (money.has(key)) {
				value = formatAmount(value);
			}

			// Convert to string (never a formula; money is a number we wrote) and escape quotes
			value = String(money.has(key) ? value : safeCell(value)).replace(/"/g, '""');

			// Wrap in quotes if contains comma, newline, or quotes
			if (value.includes(",") || value.includes("\n") || value.includes('"')) {
				value = `"${value}"`;
			} else {
				value = `"${value}"`;
			}

			return value;
		});
		csvRows.push(values.join(","));
	});

	return csvRows.join("\n");
};

/**
 * Download data as CSV file
 */
export const downloadCSV = (data, columns, filename = "export") => {
	const csv = convertToCSV(data, columns);
	const blob = new Blob(["\ufeff" + csv], { type: "text/csv;charset=utf-8;" });
	const url = URL.createObjectURL(blob);

	const link = document.createElement("a");
	link.href = url;
	link.download = `${filename}-${formatDateForFilename()}.csv`;
	document.body.appendChild(link);
	link.click();
	document.body.removeChild(link);
	URL.revokeObjectURL(url);

	return { success: true, filename: link.download };
};

/**
 * Convert data to Excel-compatible XML (xlsx format without external dependencies)
 */
export const convertToExcelXML = (data, columns, sheetName = "Sheet1") => {
	if (!data || data.length === 0) return "";
	const money = moneyKeys(columns);

	const headers = columns
		? columns.map((col) => col.header || col.label || col.key)
		: Object.keys(data[0]);

	const keys = columns
		? columns.map((col) => col.key || col.accessor)
		: Object.keys(data[0]);

	// Excel XML template
	let xml = `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
  xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
  <Styles>
    <Style ss:ID="Header">
      <Font ss:Bold="1"/>
      <Interior ss:Color="#E2E8F0" ss:Pattern="Solid"/>
    </Style>
    <Style ss:ID="Date">
      <NumberFormat ss:Format="yyyy-mm-dd"/>
    </Style>
    <Style ss:ID="Currency">
      <NumberFormat ss:Format="#,##0.00"/>
    </Style>
  </Styles>
  <Worksheet ss:Name="${escapeXML(sheetName)}">
    <Table>`;

	// Add header row
	xml += "\n      <Row>";
	headers.forEach((header) => {
		xml += `\n        <Cell ss:StyleID="Header"><Data ss:Type="String">${escapeXML(
			header
		)}</Data></Cell>`;
	});
	xml += "\n      </Row>";

	// Add data rows
	data.forEach((row) => {
		xml += "\n      <Row>";
		keys.forEach((key) => {
			let value = row[key];

			// Handle nested properties
			if (key.includes(".")) {
				value = key.split(".").reduce((obj, k) => obj?.[k], row);
			}

			// Determine data type
			let type = "String";
			let style = "";

			if (value === null || value === undefined) {
				value = "";
			} else if (money.has(key) && formatAmount(value) !== "") {
				type = "Number";
				style = ' ss:StyleID="Currency"';
				value = formatAmount(value);
			} else if (typeof value === "number") {
				type = "Number";
				if (
					key.toLowerCase().includes("price") ||
					key.toLowerCase().includes("amount") ||
					key.toLowerCase().includes("total")
				) {
					style = ' ss:StyleID="Currency"';
				}
			} else if (
				value instanceof Date ||
				(typeof value === "string" && /^\d{4}-\d{2}-\d{2}/.test(value))
			) {
				type = "String";
				style = ' ss:StyleID="Date"';
			}

			xml += `\n        <Cell${style}><Data ss:Type="${type}">${escapeXML(
				String(value)
			)}</Data></Cell>`;
		});
		xml += "\n      </Row>";
	});

	xml += `
    </Table>
  </Worksheet>
</Workbook>`;

	return xml;
};

/**
 * Download data as Excel file (XML format)
 */
export const downloadExcel = (
	data,
	columns,
	filename = "export",
	sheetName = "Data"
) => {
	const xml = convertToExcelXML(data, columns, sheetName);
	const blob = new Blob([xml], {
		type: "application/vnd.ms-excel;charset=utf-8;",
	});
	const url = URL.createObjectURL(blob);

	const link = document.createElement("a");
	link.href = url;
	link.download = `${filename}-${formatDateForFilename()}.xls`;
	document.body.appendChild(link);
	link.click();
	document.body.removeChild(link);
	URL.revokeObjectURL(url);

	return { success: true, filename: link.download };
};

/**
 * Escape XML special characters
 */
const escapeXML = (str) => {
	if (str === null || str === undefined) return "";
	return String(str)
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&apos;");
};

/**
 * Format date for filename
 */
const formatDateForFilename = () => {
	const now = new Date();
	return now.toISOString().split("T")[0];
};

/**
 * Export configuration presets for different data types
 */
export const EXPORT_CONFIGS = {
	products: {
		filename: "products",
		sheetName: "Products",
		columns: [
			{ key: "name", header: "Product Name" },
			{ key: "generic_name", header: "Generic Name" },
			{ key: "barcode", header: "Barcode" },
			{ key: "category_name", header: "Category" },
			{ key: "unit_price", header: "Unit Price", money: true },
			{ key: "cost_price", header: "Cost Price", money: true },
			{ key: "reorder_level", header: "Reorder Level" },
			{ key: "requires_prescription", header: "Requires Prescription" },
		],
	},
	inventory: {
		filename: "inventory",
		sheetName: "Inventory",
		columns: [
			{ key: "product_name", header: "Product Name" },
			{ key: "batch_number", header: "Batch Number" },
			{ key: "quantity", header: "Quantity" },
			{ key: "expiry_date", header: "Expiry Date" },
			{ key: "location", header: "Location" },
			{ key: "unit_cost", header: "Unit Cost", money: true },
		],
	},
	sales: {
		filename: "sales",
		sheetName: "Sales",
		columns: [
			{ key: "sale_number", header: "Sale Number" },
			{ key: "sale_date", header: "Date" },
			{ key: "customer_name", header: "Customer" },
			{ key: "total_amount", header: "Total Amount", money: true },
			{ key: "payment_method", header: "Payment Method" },
			{ key: "status", header: "Status" },
			{ key: "cashier_name", header: "Cashier" },
		],
	},
	customers: {
		filename: "customers",
		sheetName: "Customers",
		columns: [
			{ key: "full_name", header: "Full Name" },
			{ key: "phone", header: "Phone" },
			{ key: "email", header: "Email" },
			{ key: "address", header: "Address" },
			{ key: "date_of_birth", header: "Date of Birth" },
			{ key: "total_purchases", header: "Total Purchases", money: true },
			{ key: "created_at", header: "Registered Date" },
		],
	},
	prescriptions: {
		filename: "prescriptions",
		sheetName: "Prescriptions",
		columns: [
			{ key: "prescription_number", header: "Prescription Number" },
			{ key: "customer_name", header: "Patient Name" },
			{ key: "prescriber_name", header: "Prescriber" },
			{ key: "prescriber_license", header: "License Number" },
			{ key: "status", header: "Status" },
			{ key: "created_at", header: "Date" },
		],
	},
	stockMovements: {
		filename: "stock-movements",
		sheetName: "Stock Movements",
		columns: [
			{ key: "product_name", header: "Product" },
			{ key: "movement_type", header: "Type" },
			{ key: "quantity", header: "Quantity" },
			{ key: "reason", header: "Reason" },
			{ key: "reference", header: "Reference" },
			{ key: "created_at", header: "Date" },
			{ key: "created_by_name", header: "Created By" },
		],
	},
};

/**
 * Export data using preset configuration
 */
export const exportWithConfig = (data, configName, format = "csv") => {
	const config = EXPORT_CONFIGS[configName];
	if (!config) {
		throw new Error(`Unknown export configuration: ${configName}`);
	}

	if (format === "excel" || format === "xls") {
		return downloadExcel(
			data,
			config.columns,
			config.filename,
			config.sheetName
		);
	}

	return downloadCSV(data, config.columns, config.filename);
};

/**
 * Generic export function
 */
export const exportData = (data, options = {}) => {
	const {
		format = "csv",
		filename = "export",
		sheetName = "Data",
		columns = null,
	} = options;

	if (format === "excel" || format === "xls") {
		return downloadExcel(data, columns, filename, sheetName);
	}

	return downloadCSV(data, columns, filename);
};

/**
 * Check if native file save is available (Electron)
 */
export const isNativeSaveAvailable = () => {
	return typeof window !== 'undefined' && !!window.electronAPI?.saveFile;
};

/**
 * Save CSV file using native dialog (Electron) or browser download
 */
export const saveCSVNative = async (data, columns, filename = "export") => {
	const csv = convertToCSV(data, columns);
	const fullFilename = `${filename}-${formatDateForFilename()}.csv`;

	// If running in Electron, use native save dialog
	if (isNativeSaveAvailable()) {
		try {
			const result = await window.electronAPI.saveFile({
				data: "\ufeff" + csv, // UTF-8 BOM for Excel compatibility
				filename: fullFilename,
				title: "Save CSV File",
				filters: [
					{ name: "CSV Files", extensions: ["csv"] },
					{ name: "All Files", extensions: ["*"] },
				],
			});

			if (result.canceled) {
				return { success: false, canceled: true };
			}

			return { success: true, filePath: result.filePath };
		} catch (error) {
			log.error("Native CSV save failed:", error);
			// Fall back to browser download
		}
	}

	// Browser fallback
	return downloadCSV(data, columns, filename);
};

/**
 * Save Excel file using native dialog (Electron) or browser download
 */
export const saveExcelNative = async (data, columns, filename = "export", sheetName = "Data") => {
	const xml = convertToExcelXML(data, columns, sheetName);
	const fullFilename = `${filename}-${formatDateForFilename()}.xls`;

	// If running in Electron, use native save dialog
	if (isNativeSaveAvailable()) {
		try {
			const result = await window.electronAPI.saveFile({
				data: xml,
				filename: fullFilename,
				title: "Save Excel File",
				filters: [
					{ name: "Excel Files", extensions: ["xls", "xlsx"] },
					{ name: "All Files", extensions: ["*"] },
				],
			});

			if (result.canceled) {
				return { success: false, canceled: true };
			}

			return { success: true, filePath: result.filePath };
		} catch (error) {
			log.error("Native Excel save failed:", error);
			// Fall back to browser download
		}
	}

	// Browser fallback
	return downloadExcel(data, columns, filename, sheetName);
};

/**
 * Export data with native save dialog support
 */
export const exportDataNative = async (data, options = {}) => {
	const {
		format = "csv",
		filename = "export",
		sheetName = "Data",
		columns = null,
	} = options;

	if (format === "excel" || format === "xls") {
		return saveExcelNative(data, columns, filename, sheetName);
	}

	return saveCSVNative(data, columns, filename);
};

/**
 * Export using preset configuration with native save support
 */
export const exportWithConfigNative = async (data, configName, format = "csv") => {
	const config = EXPORT_CONFIGS[configName];
	if (!config) {
		throw new Error(`Unknown export configuration: ${configName}`);
	}

	if (format === "excel" || format === "xls") {
		return saveExcelNative(
			data,
			config.columns,
			config.filename,
			config.sheetName
		);
	}

	return saveCSVNative(data, config.columns, config.filename);
};

/**
 * Save any file using native dialog (Electron only)
 */
export const saveFileNative = async (content, filename, filters = []) => {
	if (!isNativeSaveAvailable()) {
		throw new Error("Native file save is only available in the desktop app");
	}

	const result = await window.electronAPI.saveFile({
		data: content,
		filename,
		title: "Save File",
		filters: filters.length > 0 ? filters : [{ name: "All Files", extensions: ["*"] }],
	});

	return result;
};

export default {
	convertToCSV,
	downloadCSV,
	convertToExcelXML,
	downloadExcel,
	exportData,
	exportWithConfig,
	EXPORT_CONFIGS,
	// Native save functions
	isNativeSaveAvailable,
	saveCSVNative,
	saveExcelNative,
	exportDataNative,
	exportWithConfigNative,
	saveFileNative,
};
