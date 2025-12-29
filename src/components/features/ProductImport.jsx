import React, { useState } from 'react';
import { Button, Modal } from '@/components/common';
import { Upload, Download, AlertCircle, CheckCircle, X, FileText } from 'lucide-react';
import Papa from 'papaparse';
import toast from 'react-hot-toast';

export const ProductImport = ({ isOpen, onClose, onImportComplete }) => {
    const [file, setFile] = useState(null);
    const [importing, setImporting] = useState(false);
    const [validationResults, setValidationResults] = useState(null);
    const [parsedData, setParsedData] = useState([]);

    // Handle file selection
    const handleFileChange = (e) => {
        const selectedFile = e.target.files[0];
        if (selectedFile) {
            if (selectedFile.type === 'text/csv' || selectedFile.name.endsWith('.csv')) {
                setFile(selectedFile);
                setValidationResults(null);
                setParsedData([]);
            } else {
                toast.error('Please select a CSV file');
            }
        }
    };

    // Validate CSV data
    const validateData = (data) => {
        const errors = [];
        const warnings = [];
        const validRows = [];

        data.forEach((row, index) => {
            const rowNumber = index + 2; // +2 because index starts at 0 and we skip header

            // Required field validation
            if (!row.name || row.name.trim() === '') {
                errors.push(`Row ${rowNumber}: Product name is required`);
                return;
            }

            if (!row.category || row.category.trim() === '') {
                errors.push(`Row ${rowNumber}: Category is required`);
                return;
            }

            // Price validation
            const sellingPrice = parseFloat(row.selling_price);
            const costPrice = parseFloat(row.cost_price);

            if (isNaN(sellingPrice) || sellingPrice <= 0) {
                errors.push(`Row ${rowNumber}: Valid selling price is required`);
                return;
            }

            if (isNaN(costPrice) || costPrice < 0) {
                errors.push(`Row ${rowNumber}: Valid cost price is required`);
                return;
            }

            if (costPrice > sellingPrice) {
                warnings.push(`Row ${rowNumber}: Cost price is higher than selling price`);
            }

            // Optional field warnings
            if (!row.generic_name) {
                warnings.push(`Row ${rowNumber}: Generic name is missing (recommended)`);
            }

            validRows.push({
                name: row.name.trim(),
                generic_name: row.generic_name?.trim() || '',
                category: row.category.trim(),
                manufacturer: row.manufacturer?.trim() || '',
                dosage_form: row.dosage_form?.trim() || '',
                strength: row.strength?.trim() || '',
                barcode: row.barcode?.trim() || '',
                selling_price: sellingPrice,
                cost_price: costPrice,
                reorder_level: parseInt(row.reorder_level) || 10,
                description: row.description?.trim() || '',
            });
        });

        return { errors, warnings, validRows };
    };

    // Parse and validate CSV
    const handleParseCSV = () => {
        if (!file) {
            toast.error('Please select a file first');
            return;
        }

        Papa.parse(file, {
            header: true,
            skipEmptyLines: true,
            complete: (results) => {
                if (results.errors.length > 0) {
                    toast.error('Error parsing CSV file');
                    console.error('Parse errors:', results.errors);
                    return;
                }

                if (results.data.length === 0) {
                    toast.error('CSV file is empty');
                    return;
                }

                const validation = validateData(results.data);
                setValidationResults(validation);
                setParsedData(validation.validRows);

                if (validation.errors.length === 0) {
                    toast.success(`Validated ${validation.validRows.length} products successfully`);
                } else {
                    toast.error(`Found ${validation.errors.length} errors`);
                }
            },
            error: (error) => {
                toast.error('Failed to parse CSV file');
                console.error('Parse error:', error);
            },
        });
    };

    // Import products to database
    const handleImport = async () => {
        if (!parsedData.length) {
            toast.error('No valid data to import');
            return;
        }

        if (validationResults.errors.length > 0) {
            toast.error('Please fix errors before importing');
            return;
        }

        setImporting(true);
        try {
            await onImportComplete(parsedData);
            toast.success(`Successfully imported ${parsedData.length} products`);
            handleClose();
        } catch (error) {
            toast.error('Failed to import products');
            console.error('Import error:', error);
        } finally {
            setImporting(false);
        }
    };

    // Download CSV template
    const handleDownloadTemplate = () => {
        const template = `name,generic_name,category,manufacturer,dosage_form,strength,barcode,selling_price,cost_price,reorder_level,description
Paracetamol 500mg,Acetaminophen,Analgesics,Generic Pharma,Tablet,500mg,123456789,5.50,3.00,50,Pain relief medication
Amoxicillin 250mg,Amoxicillin,Antibiotics,Beta Healthcare,Capsule,250mg,987654321,12.00,8.00,30,Antibiotic for bacterial infections
Cough Syrup,Dextromethorphan,Cough & Cold,Alpha Meds,Syrup,100ml,456789123,15.00,10.00,20,Relief from cough`;

        const blob = new Blob([template], { type: 'text/csv' });
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'product-import-template.csv';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        window.URL.revokeObjectURL(url);
        toast.success('Template downloaded');
    };

    const handleClose = () => {
        setFile(null);
        setValidationResults(null);
        setParsedData([]);
        onClose();
    };

    return (
        <Modal isOpen={isOpen} onClose={handleClose} title="Import Products from CSV" size="lg">
            <div className="space-y-6">
                {/* Instructions */}
                <div className="bg-blue-50 border border-blue-200 rounded-lg p-4">
                    <h4 className="font-medium text-blue-900 mb-2 flex items-center gap-2">
                        <AlertCircle className="w-4 h-4" />
                        Import Instructions
                    </h4>
                    <ul className="text-sm text-blue-800 space-y-1 list-disc list-inside">
                        <li>Download the CSV template to see the required format</li>
                        <li>Fill in your product data (name, category, and prices are required)</li>
                        <li>Upload your CSV file and validate it</li>
                        <li>Review any errors or warnings before importing</li>
                    </ul>
                </div>

                {/* Download Template */}
                <div>
                    <Button
                        variant="secondary"
                        icon={Download}
                        onClick={handleDownloadTemplate}
                        className="w-full"
                    >
                        Download CSV Template
                    </Button>
                </div>

                {/* File Upload */}
                <div>
                    <label className="block text-sm font-medium text-slate-700 mb-2">
                        Select CSV File
                    </label>
                    <div className="flex gap-2">
                        <label className="flex-1 cursor-pointer">
                            <div className="border-2 border-dashed border-slate-300 rounded-lg p-4 text-center hover:border-blue-400 transition-colors">
                                {file ? (
                                    <div className="flex items-center justify-center gap-2 text-green-600">
                                        <FileText className="w-5 h-5" />
                                        <span className="text-sm font-medium">{file.name}</span>
                                    </div>
                                ) : (
                                    <div className="text-slate-500">
                                        <Upload className="w-8 h-8 mx-auto mb-2" />
                                        <p className="text-sm">Click to select CSV file</p>
                                    </div>
                                )}
                            </div>
                            <input
                                type="file"
                                accept=".csv"
                                onChange={handleFileChange}
                                className="hidden"
                            />
                        </label>
                        {file && (
                            <Button variant="primary" onClick={handleParseCSV}>
                                Validate
                            </Button>
                        )}
                    </div>
                </div>

                {/* Validation Results */}
                {validationResults && (
                    <div className="space-y-4">
                        {/* Summary */}
                        <div className="grid grid-cols-3 gap-4">
                            <div className="bg-green-50 border border-green-200 rounded-lg p-3 text-center">
                                <div className="text-2xl font-bold text-green-600">
                                    {validationResults.validRows.length}
                                </div>
                                <div className="text-xs text-green-700">Valid Products</div>
                            </div>
                            <div className="bg-red-50 border border-red-200 rounded-lg p-3 text-center">
                                <div className="text-2xl font-bold text-red-600">
                                    {validationResults.errors.length}
                                </div>
                                <div className="text-xs text-red-700">Errors</div>
                            </div>
                            <div className="bg-yellow-50 border border-yellow-200 rounded-lg p-3 text-center">
                                <div className="text-2xl font-bold text-yellow-600">
                                    {validationResults.warnings.length}
                                </div>
                                <div className="text-xs text-yellow-700">Warnings</div>
                            </div>
                        </div>

                        {/* Errors */}
                        {validationResults.errors.length > 0 && (
                            <div className="bg-red-50 border border-red-200 rounded-lg p-4 max-h-40 overflow-y-auto">
                                <h5 className="font-medium text-red-900 mb-2 flex items-center gap-2">
                                    <X className="w-4 h-4" />
                                    Errors (must fix before importing)
                                </h5>
                                <ul className="text-sm text-red-800 space-y-1">
                                    {validationResults.errors.map((error, index) => (
                                        <li key={index}>• {error}</li>
                                    ))}
                                </ul>
                            </div>
                        )}

                        {/* Warnings */}
                        {validationResults.warnings.length > 0 && (
                            <div className="bg-yellow-50 border border-yellow-200 rounded-lg p-4 max-h-40 overflow-y-auto">
                                <h5 className="font-medium text-yellow-900 mb-2 flex items-center gap-2">
                                    <AlertCircle className="w-4 h-4" />
                                    Warnings (can proceed but review recommended)
                                </h5>
                                <ul className="text-sm text-yellow-800 space-y-1">
                                    {validationResults.warnings.slice(0, 10).map((warning, index) => (
                                        <li key={index}>• {warning}</li>
                                    ))}
                                    {validationResults.warnings.length > 10 && (
                                        <li className="italic">
                                            ... and {validationResults.warnings.length - 10} more
                                        </li>
                                    )}
                                </ul>
                            </div>
                        )}
                    </div>
                )}

                {/* Actions */}
                <div className="flex justify-between pt-4 border-t border-slate-200">
                    <Button variant="ghost" icon={X} onClick={handleClose}>
                        Cancel
                    </Button>
                    <Button
                        variant="primary"
                        icon={CheckCircle}
                        onClick={handleImport}
                        disabled={
                            !parsedData.length ||
                            (validationResults && validationResults.errors.length > 0) ||
                            importing
                        }
                    >
                        {importing ? 'Importing...' : `Import ${parsedData.length} Products`}
                    </Button>
                </div>
            </div>
        </Modal>
    );
};

export default ProductImport;
