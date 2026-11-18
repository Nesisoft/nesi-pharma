import React, { useState, useRef, useEffect } from 'react';
import { Download, FileSpreadsheet, FileText, ChevronDown } from 'lucide-react';
import { saveCSVNative, saveExcelNative, isNativeSaveAvailable, EXCEL_MAX_ROWS } from '@/services/export';
import toast from 'react-hot-toast';

/**
 * Export rows to CSV or Excel. With fetchRows (async () => rows), the export
 * reads every matching row from the server when clicked (fetchAllRows in
 * src/services/export.js), not only the page on screen; data is then only
 * what is shown.
 */
export const ExportButton = ({
  data,
  fetchRows,
  columns,
  filename = 'export',
  sheetName = 'Data',
  disabled = false,
  size = 'md',
  variant = 'secondary',
  label = 'Export',
  showDropdown = true,
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const dropdownRef = useRef(null);
  const isNative = isNativeSaveAvailable();

  // Close dropdown when clicking outside
  useEffect(() => {
    const handleClickOutside = (event) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target)) {
        setIsOpen(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const handleExport = async (format) => {
    if (!fetchRows && (!data || data.length === 0)) {
      toast.error('No data to export');
      return;
    }

    setExporting(true);
    setIsOpen(false);

    try {
      let rows = data;
      if (fetchRows) {
        try {
          rows = await fetchRows();
        } catch (error) {
          toast.error(error.message || 'Could not read the rows to export');
          return;
        }
      }
      if (!rows || rows.length === 0) {
        toast.error('No data to export');
        return;
      }
      if (format !== 'csv' && rows.length > EXCEL_MAX_ROWS) {
        toast.error(`${rows.length.toLocaleString()} rows are too many for Excel (at most ${EXCEL_MAX_ROWS.toLocaleString()}). Export CSV instead.`, { duration: 6000 });
        return;
      }

      let result;
      if (format === 'csv') {
        result = await saveCSVNative(rows, columns, filename);
      } else {
        result = await saveExcelNative(rows, columns, filename, sheetName);
      }

      // Check if user canceled the native save dialog
      if (result.canceled) {
        return; // Don't show any message on cancel
      }

      // Show success with file path if native, or generic message for browser
      if (result.filePath) {
        toast.success(`Saved to: ${result.filePath.split(/[\\/]/).pop()}`);
      } else {
        toast.success(`Exported ${rows.length} records to ${format.toUpperCase()}`);
      }
    } catch (error) {
      console.error('Export failed:', error);
      toast.error('Failed to export data');
    } finally {
      setExporting(false);
    }
  };

  const sizeClasses = {
    sm: 'px-3 py-1.5 text-sm',
    md: 'px-4 py-2',
    lg: 'px-5 py-2.5 text-lg',
  };

  const variantClasses = {
    primary: 'bg-blue-600 hover:bg-blue-700 text-white',
    secondary: 'bg-white dark:bg-slate-700 border border-slate-300 dark:border-slate-600 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-600',
    ghost: 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700',
  };

  if (!showDropdown) {
    return (
      <button
        onClick={() => handleExport('csv')}
        disabled={disabled || exporting || (!fetchRows && !data?.length)}
        className={`
          inline-flex items-center rounded-lg font-medium transition-colors
          disabled:opacity-50 disabled:cursor-not-allowed
          ${sizeClasses[size]}
          ${variantClasses[variant]}
        `}
      >
        <Download className="w-4 h-4 mr-2" />
        {exporting ? 'Exporting...' : label}
      </button>
    );
  }

  return (
    <div className="relative" ref={dropdownRef}>
      <button
        onClick={() => setIsOpen(!isOpen)}
        disabled={disabled || exporting || (!fetchRows && !data?.length)}
        className={`
          inline-flex items-center rounded-lg font-medium transition-colors
          disabled:opacity-50 disabled:cursor-not-allowed
          ${sizeClasses[size]}
          ${variantClasses[variant]}
        `}
      >
        <Download className="w-4 h-4 mr-2" />
        {exporting ? 'Exporting...' : label}
        <ChevronDown className={`w-4 h-4 ml-2 transition-transform ${isOpen ? 'rotate-180' : ''}`} />
      </button>

      {isOpen && (
        <div className="absolute right-0 mt-2 w-48 rounded-lg shadow-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 z-50">
          <div className="py-1">
            <button
              onClick={() => handleExport('csv')}
              className="w-full flex items-center px-4 py-2 text-sm text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700"
            >
              <FileText className="w-4 h-4 mr-3 text-green-600" />
              Export as CSV
            </button>
            <button
              onClick={() => handleExport('excel')}
              className="w-full flex items-center px-4 py-2 text-sm text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700"
            >
              <FileSpreadsheet className="w-4 h-4 mr-3 text-blue-600" />
              Export as Excel
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

export default ExportButton;
