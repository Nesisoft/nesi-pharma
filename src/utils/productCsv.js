/**
 * CSV files for Products > Import CSV
 *
 * The screen only turns the file into rows; the backend checks every value
 * (POST /products/bulk, backend/src/services/productImport.js), so the
 * "Check file" step and the import apply exactly the same rules.
 */

// Pack sizes (owner's decision): pack1_name, pack1_size, pack1_price,
// pack1_barcode, ... up to MAX_PACKS packs; the template shows TEMPLATE_PACKS
export const MAX_IMPORT_PACKS = 5;
const TEMPLATE_PACKS = 2;
const PACK_FIELDS = [
	{ field: "name", help: "A bigger unit it is sold in, e.g. Strip" },
	{ field: "size", help: "How many of the unit one holds, e.g. 10" },
	{ field: "price", help: "Its own price; empty: size x the batch's selling price" },
	{ field: "barcode", help: "Its own barcode (scanning it sells one pack)" },
];
const packColumns = (n) =>
	PACK_FIELDS.map(({ field, help }) => ({ key: `pack${n}_${field}`, header: `pack${n}_${field}`, pack: n, help: n === 1 ? help : undefined }));

// The columns of the import file, in template order
export const IMPORT_COLUMNS = [
	{ key: "name", header: "name", required: true, help: "Product name, e.g. Paracetamol 500mg" },
	{ key: "generic_name", header: "generic_name", help: "Generic (INN) name" },
	{ key: "brand", header: "brand", help: "Brand or manufacturer" },
	{ key: "category", header: "category", help: "Created if it doesn't exist (administrators)" },
	{ key: "dosage_form", header: "dosage_form", help: "Tablet, Capsule, Syrup..." },
	{ key: "strength", header: "strength", help: "500mg, 100ml..." },
	{ key: "unit_of_measure", header: "unit", help: "How it is counted: tablet, bottle, pack..." },
	{ key: "barcode", header: "barcode", help: "Format the column as Text in Excel" },
	{ key: "requires_prescription", header: "prescription_only", help: "yes or no" },
	{ key: "reorder_level", header: "reorder_level", help: "Whole number; 10 if empty" },
	{ key: "description", header: "description" },
	{ key: "quantity", header: "quantity", stock: true, help: "Opening stock; leave empty for no stock" },
	{ key: "batch_number", header: "batch_number", stock: true, help: "Needed with a quantity" },
	{ key: "expiry_date", header: "expiry_date", stock: true, help: "Day first: 31/03/2027, or 03/2027 for the end of March" },
	{ key: "cost_price", header: "cost_price", stock: true, help: "Per unit, e.g. 3.00" },
	{ key: "selling_price", header: "selling_price", stock: true, help: "Per unit, e.g. 5.50" },
	...Array.from({ length: TEMPLATE_PACKS }, (_, i) => packColumns(i + 1)).flat(),
];

// Other ways people label the same columns (compared after normalizeHeader)
const ALIASES = {
	name: ["product", "product_name", "item", "item_name", "drug", "drug_name", "medicine"],
	generic_name: ["generic", "inn"],
	brand: ["manufacturer", "brand_name", "maker"],
	category: ["category_name", "group", "class"],
	dosage_form: ["form", "dosage"],
	unit_of_measure: ["unit", "uom", "unit_of_measure"],
	barcode: ["bar_code", "ean", "upc", "sku"],
	requires_prescription: ["prescription_only", "prescription", "rx", "pom", "requires_prescription", "rx_only"],
	reorder_level: ["reorder", "reorder_point", "minimum_stock", "min_stock"],
	description: ["notes", "remarks"],
	quantity: ["qty", "stock", "quantity_in_stock", "opening_stock", "opening_quantity", "units"],
	batch_number: ["batch", "batch_no", "lot", "lot_number", "lot_no"],
	expiry_date: ["expiry", "exp", "exp_date", "expiration", "expiration_date", "expires"],
	cost_price: ["cost", "unit_cost", "buying_price", "purchase_price"],
	selling_price: ["price", "unit_price", "retail_price", "sale_price", "sales_price"],
};

const HEADER_TO_KEY = new Map();
for (const column of IMPORT_COLUMNS) {
	HEADER_TO_KEY.set(column.key, column.key);
	HEADER_TO_KEY.set(normalizeHeader(column.header), column.key);
}
for (const [key, aliases] of Object.entries(ALIASES)) {
	for (const alias of aliases) HEADER_TO_KEY.set(normalizeHeader(alias), key);
}
// Every pack's columns, also written "Pack 1 Name" or "pack 1 size"
for (let n = 1; n <= MAX_IMPORT_PACKS; n += 1) {
	for (const { field } of PACK_FIELDS) {
		const key = `pack${n}_${field}`;
		HEADER_TO_KEY.set(key, key);
		HEADER_TO_KEY.set(`pack_${n}_${field}`, key);
	}
}

/**
 * "Selling Price (GH₵)" -> "selling_price"
 */
export function normalizeHeader(header) {
	return String(header ?? "")
		.replace(/^\uFEFF/, "")
		.replace(/\(.*?\)/g, "")
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "_")
		.replace(/^_+|_+$/g, "");
}

/**
 * Turn Papa.parse output (header: true) into import rows.
 * data: the parsed objects, in file order (empty lines included, so row
 * numbers match the spreadsheet: the header is row 1).
 * Returns { rows, unknownColumns, missingName, duplicateColumns }.
 */
export function rowsFromParsedCsv(data, fields) {
	const mapping = new Map();
	const unknownColumns = [];
	const duplicateColumns = [];
	for (const field of fields || []) {
		const key = HEADER_TO_KEY.get(normalizeHeader(field));
		if (!key) {
			// Papa names Excel's blank trailing columns _1, _2...: not the user's columns
			if (normalizeHeader(field) && !/^_\d+$/.test(String(field).trim())) unknownColumns.push(field);
			continue;
		}
		if ([...mapping.values()].includes(key)) {
			duplicateColumns.push(field);
			continue;
		}
		mapping.set(field, key);
	}

	const rows = [];
	(data || []).forEach((record, index) => {
		const row = { row: index + 2 };
		let hasValue = false;
		for (const [field, key] of mapping) {
			const value = record?.[field];
			if (value !== undefined && value !== null && String(value).trim() !== "") {
				row[key] = String(value);
				hasValue = true;
			}
		}
		// Blank lines (or lines with only unknown columns) aren't products
		if (hasValue) rows.push(row);
	});

	return {
		rows,
		unknownColumns,
		duplicateColumns,
		missingName: ![...mapping.values()].includes("name"),
	};
}

function csvCell(value) {
	const text = String(value ?? "");
	return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/**
 * The downloadable sample file: the columns, and rows showing a product with
 * two batches sold by the tablet, the strip and the pack, and one without stock
 */
export function buildTemplateCsv() {
	const year = new Date().getFullYear() + 2;
	const examples = [
		{
			name: "Paracetamol 500mg", generic_name: "Paracetamol", brand: "Example Pharma", category: "Analgesics",
			dosage_form: "Tablet", strength: "500mg", unit_of_measure: "tablet", barcode: "6001234567890",
			requires_prescription: "no", reorder_level: "100", description: "",
			quantity: "500", batch_number: "PCM2401", expiry_date: `31/03/${year}`, cost_price: "0.20", selling_price: "0.50",
			pack1_name: "Strip", pack1_size: "10", pack1_price: "", pack1_barcode: "",
			pack2_name: "Pack", pack2_size: "100", pack2_price: "45.00", pack2_barcode: "6001234567906",
		},
		{
			name: "Paracetamol 500mg", generic_name: "Paracetamol", brand: "Example Pharma", category: "Analgesics",
			dosage_form: "Tablet", strength: "500mg", unit_of_measure: "tablet", barcode: "6001234567890",
			requires_prescription: "no", reorder_level: "100", description: "",
			quantity: "300", batch_number: "PCM2409", expiry_date: `30/09/${year + 1}`, cost_price: "0.22", selling_price: "0.50",
			pack1_name: "Strip", pack1_size: "10", pack1_price: "", pack1_barcode: "",
			pack2_name: "Pack", pack2_size: "100", pack2_price: "45.00", pack2_barcode: "6001234567906",
		},
		{
			name: "Amoxicillin 250mg", generic_name: "Amoxicillin", brand: "Sample Labs", category: "Antibiotics",
			dosage_form: "Capsule", strength: "250mg", unit_of_measure: "capsule", barcode: "6009876543210",
			requires_prescription: "yes", reorder_level: "50", description: "Course of 5 days",
			quantity: "200", batch_number: "AMX0317", expiry_date: `30/06/${year}`, cost_price: "0.60", selling_price: "1.20",
		},
		{
			name: "Cough Syrup 100ml", generic_name: "Dextromethorphan", brand: "", category: "Cough & Cold",
			dosage_form: "Syrup", strength: "100ml", unit_of_measure: "bottle", barcode: "",
			requires_prescription: "no", reorder_level: "10", description: "No stock yet",
			quantity: "", batch_number: "", expiry_date: "", cost_price: "", selling_price: "",
		},
	];
	const lines = [IMPORT_COLUMNS.map((column) => column.header).join(",")];
	for (const example of examples) {
		lines.push(IMPORT_COLUMNS.map((column) => csvCell(example[column.key])).join(","));
	}
	return `${lines.join("\r\n")}\r\n`;
}
