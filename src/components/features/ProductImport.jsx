import React, { useRef, useState } from 'react';
import Papa from 'papaparse';
import toast from 'react-hot-toast';
import { AlertCircle, CheckCircle, Download, FileText, Loader2, RefreshCw, Upload, X } from 'lucide-react';
import { Button, Modal } from '@/components/common';
import { useAuth } from '@/hooks/useAuth';
import { bulkImportProducts } from '@/services/products';
import { IMPORT_COLUMNS, buildTemplateCsv, rowsFromParsedCsv } from '@/utils/productCsv';
import { formatCurrency } from '@/services/receipt';

const MAX_ROWS = 5000;
const MAX_FILE_BYTES = 10 * 1024 * 1024;

/**
 * Parse a CSV file. Excel's "CSV (Comma delimited)" saves in the Windows
 * code page, not UTF-8: if the text has broken characters, read it again
 * as Windows-1252.
 */
function parseFile(file, encoding = 'UTF-8') {
  return new Promise((resolve, reject) => {
    Papa.parse(file, {
      header: true,
      skipEmptyLines: false,
      encoding,
      complete: (results) => resolve(results),
      error: (error) => reject(error),
    });
  }).then((results) => {
    const broken = encoding === 'UTF-8' && JSON.stringify(results.data).includes('�');
    return broken ? parseFile(file, 'windows-1252') : results;
  });
}

const plural = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/**
 * Does this PC write dates month first (US settings)? Then a file Excel saved
 * here may have 01/05/2027 for 5 January; the backend warns about such dates.
 */
function pcUsesMonthFirstDates() {
  try {
    const parts = new Intl.DateTimeFormat().formatToParts(new Date(2000, 11, 31));
    return parts.findIndex((part) => part.type === 'month') < parts.findIndex((part) => part.type === 'day');
  } catch {
    return false;
  }
}

function ProblemList({ title, items, tone }) {
  if (!items.length) return null;
  const styles =
    tone === 'error'
      ? 'bg-red-50 border-red-200 text-red-800 dark:bg-red-950/40 dark:border-red-900 dark:text-red-200'
      : 'bg-amber-50 border-amber-200 text-amber-800 dark:bg-amber-950/40 dark:border-amber-900 dark:text-amber-200';
  return (
    <div className={`border rounded-lg p-3 ${styles}`}>
      <p className="font-medium text-sm mb-2">{title}</p>
      <ul className="text-sm space-y-1 max-h-48 overflow-y-auto pr-1" aria-label={title}>
        {items.map((item, index) => (
          <li key={index}>
            {item.row ? <span className="font-medium">Row {item.row}: </span> : null}
            {item.message}
          </li>
        ))}
      </ul>
    </div>
  );
}

export const ProductImport = ({ isOpen, onClose, onImported }) => {
  const { hasPermission } = useAuth();
  const canAddStock = hasPermission('inventory.add_stock');
  const canSeeCosts = hasPermission('inventory.view_cost_prices');

  const inputRef = useRef(null);
  // Bumped for every file chosen: a slow check of an earlier file must not
  // show its results next to the rows of the current one
  const fileVersion = useRef(0);
  const [file, setFile] = useState(null);
  const [rows, setRows] = useState([]);
  const [fileProblems, setFileProblems] = useState([]);
  const [fileNotes, setFileNotes] = useState([]);
  const [check, setCheck] = useState(null);
  const [checkError, setCheckError] = useState(null);
  const [busy, setBusy] = useState(null); // 'reading' | 'checking' | 'importing'
  const [result, setResult] = useState(null);

  const reset = () => {
    setFile(null);
    setRows([]);
    setFileProblems([]);
    setFileNotes([]);
    setCheck(null);
    setCheckError(null);
    setBusy(null);
    setResult(null);
    if (inputRef.current) inputRef.current.value = '';
  };

  const handleClose = () => {
    if (busy === 'importing') return;
    // Work still running for this file (reading, checking) is now stale
    fileVersion.current += 1;
    if (result?.imported) onImported?.(result);
    reset();
    onClose();
  };

  const runCheck = async (checkRows, checkFile) => {
    const version = fileVersion.current;
    setBusy('checking');
    setCheck(null);
    setCheckError(null);
    try {
      const checked = await bulkImportProducts(checkRows, {
        dryRun: true,
        fileName: checkFile?.name,
        pcMonthFirst: pcUsesMonthFirstDates(),
      });
      if (version === fileVersion.current) setCheck(checked);
    } catch (error) {
      if (version === fileVersion.current) {
        setCheckError(error.code ? error.message : 'Could not reach the Adurofie data service. Please try again.');
      }
    } finally {
      if (version === fileVersion.current) setBusy(null);
    }
  };

  const handleFileChange = async (event) => {
    const selected = event.target.files?.[0];
    if (!selected) return;
    fileVersion.current += 1;
    const version = fileVersion.current;
    reset();
    setFile(selected);

    if (!/\.csv$/i.test(selected.name)) {
      setFileProblems([{ message: 'Choose a .csv file. In Excel: File > Save As > CSV UTF-8 (Comma delimited).' }]);
      return;
    }
    if (selected.size > MAX_FILE_BYTES) {
      setFileProblems([{ message: 'The file is larger than 10 MB. Split it into smaller files.' }]);
      return;
    }

    setBusy('reading');
    let parsed;
    try {
      parsed = await parseFile(selected);
    } catch {
      if (version !== fileVersion.current) return;
      setBusy(null);
      setFileProblems([{ message: 'The file could not be read. Save it again as CSV and try once more.' }]);
      return;
    }
    if (version !== fileVersion.current) return;

    const problems = [];
    const notes = [];
    const quoteError = parsed.errors.find((error) => error.type === 'Quotes');
    if (quoteError) {
      problems.push({
        // Papa counts the header line in a Quotes error's row (not in others)
        row: quoteError.row !== undefined ? quoteError.row + 1 : null,
        message: 'A quote (") is not closed, so the file can\'t be read past this row. Fix it in the spreadsheet and save again.',
      });
    }
    const { rows: fileRows, unknownColumns, duplicateColumns, missingName } = rowsFromParsedCsv(parsed.data, parsed.meta.fields);
    if (missingName) {
      problems.push({ message: 'The file has no "name" column. Use the sample file\'s column names in the first row.' });
    }
    if (!fileRows.length && !missingName) {
      problems.push({ message: 'The file has no product rows.' });
    }
    if (fileRows.length > MAX_ROWS) {
      problems.push({ message: `The file has ${fileRows.length} rows; import at most ${MAX_ROWS} at a time.` });
    }
    if (unknownColumns.length) {
      notes.push({ message: `These columns are not imported: ${unknownColumns.join(', ')}` });
    }
    if (duplicateColumns.length) {
      notes.push({ message: `These columns repeat an earlier one and are ignored: ${duplicateColumns.join(', ')}` });
    }

    setRows(fileRows);
    setFileProblems(problems);
    setFileNotes(notes);
    setBusy(null);
    if (!problems.length) await runCheck(fileRows, selected);
  };

  const handleImport = async () => {
    setBusy('importing');
    try {
      const imported = await bulkImportProducts(rows, { fileName: file?.name, pcMonthFirst: pcUsesMonthFirstDates() });
      setResult(imported);
      setCheck(imported);
      toast.success(
        `Imported ${plural(imported.summary.productsToCreate, 'new product')} and ${plural(imported.summary.batchesToAdd, 'stock batch', 'stock batches')}`
      );
    } catch (error) {
      if (error.details) {
        // The data changed since the check: show the new problems
        setCheck(error.details);
        toast.error(error.message, { duration: 8000 });
      } else {
        toast.error(error.code ? error.message : 'Could not reach the Adurofie data service. Please try again.', { duration: 8000 });
      }
    } finally {
      setBusy(null);
    }
  };

  const handleDownloadTemplate = () => {
    const blob = new Blob([buildTemplateCsv()], { type: 'text/csv;charset=utf-8' });
    const url = window.URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'adurofie-product-import-sample.csv';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.URL.revokeObjectURL(url);
  };

  const summary = check?.summary;
  const errors = check?.errors || [];
  const warnings = [...fileNotes, ...(check?.warnings || [])];
  const nothingToDo = summary && summary.productsToCreate === 0 && summary.batchesToAdd === 0;
  const canImport = !busy && !result && summary && !errors.length && !fileProblems.length && !nothingToDo;

  const stockColumns = IMPORT_COLUMNS.filter((column) => column.stock).map((column) => column.header).join(', ');

  return (
    <Modal isOpen={isOpen} onClose={handleClose} title="Import products from a CSV file" size="lg">
      <div className="space-y-5">
        {!result && (
          <div className="bg-blue-50 border border-blue-200 rounded-lg p-4 text-sm text-blue-900 dark:bg-blue-950/40 dark:border-blue-900 dark:text-blue-100">
            <p className="font-medium mb-2 flex items-center gap-2">
              <AlertCircle className="w-4 h-4" />
              How it works
            </p>
            <ul className="space-y-1 list-disc list-inside">
              <li>One row per product. Only <strong>name</strong> is required.</li>
              <li>
                Add opening stock by filling {stockColumns}. A product with several batches gets one row per batch.
              </li>
              <li>
                Sold in strips or packs too? Fill pack1_name and pack1_size (e.g. Strip and 10), and if you like
                pack1_price and pack1_barcode; pack2_ to pack5_ for more. Stock is still counted in the unit. Pack sizes
                are saved for new products only.
              </li>
              <li>
                Write expiry dates day first (31/03/2027, or 03/2027 for the end of March). In Excel, format the barcode and
                expiry_date columns as Text before typing, so Excel doesn't change them.
              </li>
              <li>Products and batches already in Adurofie are not added again, so the same file can be imported twice safely.</li>
              <li>The file is checked first. If any row has a problem, nothing is imported.</li>
            </ul>
            {!canAddStock && (
              <p className="mt-2">Your account can import products but not stock: leave the quantity column empty.</p>
            )}
          </div>
        )}

        {!result && (
          <div className="flex flex-col sm:flex-row gap-3">
            <Button variant="secondary" icon={Download} onClick={handleDownloadTemplate} className="sm:flex-1">
              Download sample file
            </Button>
            <label className="sm:flex-[2] cursor-pointer group">
              <div className="border-2 border-dashed border-slate-300 dark:border-slate-600 rounded-lg px-4 py-3 text-center hover:border-blue-400 transition-colors group-focus-within:ring-2 group-focus-within:ring-blue-500">
                {file ? (
                  <span className="inline-flex items-center gap-2 text-sm font-medium text-slate-700 dark:text-slate-200">
                    <FileText className="w-4 h-4" />
                    {file.name} (choose another)
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-2 text-sm text-slate-500 dark:text-slate-400">
                    <Upload className="w-4 h-4" />
                    Choose CSV file
                  </span>
                )}
              </div>
              <input
                ref={inputRef}
                type="file"
                accept=".csv,text/csv"
                onChange={handleFileChange}
                disabled={busy === 'importing'}
                aria-label="Choose CSV file"
                className="sr-only"
                data-testid="product-import-file"
              />
            </label>
          </div>
        )}

        {busy && busy !== 'importing' && (
          <p className="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-300">
            <Loader2 className="w-4 h-4 animate-spin" />
            {busy === 'reading' ? 'Reading the file...' : `Checking ${plural(rows.length, 'row')}...`}
          </p>
        )}

        <ProblemList title="The file can't be imported" items={fileProblems} tone="error" />
        <ProblemList
          title="The file could not be checked"
          items={checkError ? [{ message: checkError }] : []}
          tone="warning"
        />

        {summary && (
          <div className="space-y-3">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-center">
              <div className="rounded-lg border border-slate-200 dark:border-slate-700 p-3">
                <div className="text-2xl font-bold text-slate-900 dark:text-white">{summary.productsToCreate}</div>
                <div className="text-xs text-slate-600 dark:text-slate-400">{result ? 'New products' : 'New products to add'}</div>
              </div>
              <div className="rounded-lg border border-slate-200 dark:border-slate-700 p-3">
                <div className="text-2xl font-bold text-slate-900 dark:text-white">{summary.productsExisting}</div>
                <div className="text-xs text-slate-600 dark:text-slate-400">Already in Products</div>
              </div>
              <div className="rounded-lg border border-slate-200 dark:border-slate-700 p-3">
                <div className="text-2xl font-bold text-slate-900 dark:text-white">{summary.batchesToAdd}</div>
                <div className="text-xs text-slate-600 dark:text-slate-400">
                  Stock batches ({summary.unitsToAdd.toLocaleString()} units)
                </div>
              </div>
              <div className={`rounded-lg border p-3 ${errors.length ? 'border-red-300 dark:border-red-800' : 'border-slate-200 dark:border-slate-700'}`}>
                <div className={`text-2xl font-bold ${errors.length ? 'text-red-600' : 'text-slate-900 dark:text-white'}`}>
                  {summary.errorRows}
                </div>
                <div className="text-xs text-slate-600 dark:text-slate-400">Rows with problems</div>
              </div>
            </div>
            <p className="text-sm text-slate-600 dark:text-slate-300">
              {summary.categoriesToCreate.length > 0 && (
                <>New categories: {summary.categoriesToCreate.join(', ')}. </>
              )}
              {summary.packsToCreate > 0 && <>{plural(summary.packsToCreate, 'pack size')} for the new products. </>}
              {summary.batchesSkipped > 0 && <>{plural(summary.batchesSkipped, 'batch', 'batches')} already in stock (not added again). </>}
              {canSeeCosts && summary.batchesToAdd > 0 && <>Opening stock value at cost: {formatCurrency(summary.stockValueAtCost)}.</>}
            </p>
          </div>
        )}

        {result?.imported && (
          <div className="flex items-start gap-2 rounded-lg border border-green-200 bg-green-50 p-3 text-sm text-green-800 dark:bg-green-950/40 dark:border-green-900 dark:text-green-200">
            <CheckCircle className="w-4 h-4 mt-0.5 flex-shrink-0" />
            <p>Import complete. The products are in Products{summary.batchesToAdd > 0 ? ', and their stock is ready to sell at the till' : ''}.</p>
          </div>
        )}

        <ProblemList
          title={`Problems to fix in the file (${plural(errors.length, 'problem')}). Nothing is imported until they are fixed.`}
          items={errors}
          tone="error"
        />
        <ProblemList title={`Worth checking (${plural(warnings.length, 'note')})`} items={warnings} tone="warning" />

        {nothingToDo && !result && !errors.length && (
          <p className="text-sm text-slate-600 dark:text-slate-300">
            Everything in this file is already in Adurofie, so there is nothing to import.
          </p>
        )}

        <div className="flex justify-between gap-3 pt-4 border-t border-slate-200 dark:border-slate-700">
          {result ? (
            <span />
          ) : (
            <Button variant="ghost" icon={X} onClick={handleClose} disabled={busy === 'importing'}>
              Cancel
            </Button>
          )}
          <div className="flex gap-3">
            {!result && file && rows.length > 0 && !fileProblems.length && (
              <Button variant="secondary" icon={RefreshCw} onClick={() => runCheck(rows, file)} disabled={Boolean(busy)}>
                Check again
              </Button>
            )}
            {result ? (
              <Button variant="primary" icon={CheckCircle} onClick={handleClose}>
                Done
              </Button>
            ) : (
              <Button variant="primary" icon={busy === 'importing' ? Loader2 : CheckCircle} onClick={handleImport} disabled={!canImport}>
                {busy === 'importing'
                  ? 'Importing...'
                  : summary
                    ? `Import ${plural(summary.productsToCreate, 'product')}${summary.batchesToAdd ? ` and ${plural(summary.batchesToAdd, 'batch', 'batches')}` : ''}`
                    : 'Import'}
              </Button>
            )}
          </div>
        </div>
      </div>
    </Modal>
  );
};

export default ProductImport;
