import React, { useState } from 'react';
import { Modal, Button, Card } from '@/components/common';
import {
  ShoppingCart,
  Package,
  Users,
  TrendingDown,
  AlertTriangle,
  DollarSign,
  Settings,
  BookOpen,
  ChevronRight,
  X,
} from 'lucide-react';

/**
 * User Guide Component
 * Provides contextual help and tutorials for common workflows
 */
export const UserGuide = ({ isOpen, onClose, initialTopic = null }) => {
  const [selectedTopic, setSelectedTopic] = useState(initialTopic);

  const guides = [
    {
      id: 'pos',
      title: 'Making a Sale (POS)',
      icon: ShoppingCart,
      color: 'blue',
      steps: [
        {
          title: '1. Navigate to POS',
          description: 'Click on "Point of Sale" in the sidebar menu.',
        },
        {
          title: '2. Scan or Search Products',
          description: 'Use the barcode scanner (F2) or search for products by name. Click on a product to add it to the cart.',
        },
        {
          title: '3. Adjust Quantities',
          description: 'Use the +/- buttons or type the quantity directly for each item in the cart.',
        },
        {
          title: '4. Apply Discounts (Optional)',
          description: 'Enter discount amount or percentage in the discount field if needed.',
        },
        {
          title: '5. Select Customer (Optional)',
          description: 'Click "Select Customer" to associate the sale with a customer for loyalty points.',
        },
        {
          title: '6. Process Payment',
          description: 'Click "Process Payment", enter amount received, and select payment method (Cash, Card, Mobile Money).',
        },
        {
          title: '7. Print Receipt',
          description: 'After payment, the receipt will auto-generate. Click "Print Receipt" or "New Sale" to continue.',
        },
      ],
      tips: [
        'Press F2 to focus on the barcode scanner',
        'Press F4 to quickly process payment',
        'Press Escape to clear the cart',
      ],
    },
    {
      id: 'inventory',
      title: 'Managing Inventory',
      icon: Package,
      color: 'green',
      steps: [
        {
          title: '1. Navigate to Inventory',
          description: 'Click on "Inventory" in the sidebar menu.',
        },
        {
          title: '2. Add New Stock',
          description: 'Click "Add Stock" button in the top right corner.',
        },
        {
          title: '3. Select or Scan Product',
          description: 'Choose a product from the dropdown or scan its barcode.',
        },
        {
          title: '4. Enter Stock Details',
          description: 'Fill in: Batch Number (required), Quantity (required), Cost Price, Selling Price, Expiry Date, Supplier, and Date Received.',
        },
        {
          title: '5. Validate and Save',
          description: 'Ensure all required fields are filled correctly (phone numbers in Ghana format: 0244123456), then click "Add Stock".',
        },
        {
          title: '6. View Stock Movements',
          description: 'Check the "Stock Movements" tab to track all inventory changes and adjustments.',
        },
      ],
      tips: [
        'Always enter batch numbers for tracking',
        'Set expiry dates to get alerts before products expire',
        'Use the search bar to quickly find products',
        'Export inventory data using the export button',
      ],
    },
    {
      id: 'products',
      title: 'Adding New Products',
      icon: Package,
      color: 'purple',
      steps: [
        {
          title: '1. Navigate to Products',
          description: 'Click on "Products" in the sidebar menu.',
        },
        {
          title: '2. Click Add Product',
          description: 'Click the "Add Product" button in the top right.',
        },
        {
          title: '3. Enter Product Details',
          description: 'Fill in: Product Name (required), Category (required), Unit of Measure, Selling Price (required), Cost Price, Barcode, and Description.',
        },
        {
          title: '4. Set Pricing',
          description: 'Enter cost price and selling price. The system will calculate profit margins automatically.',
        },
        {
          title: '5. Add Barcode',
          description: 'Scan or manually enter the product barcode (6-20 alphanumeric characters).',
        },
        {
          title: '6. Save Product',
          description: 'Click "Add Product" to save. The product will now appear in your product list and POS.',
        },
      ],
      tips: [
        'Use meaningful product names for easy searching',
        'Assign products to categories for better organization',
        'Add barcodes to enable quick scanning in POS',
        'Update reorder levels to get low stock alerts',
      ],
    },
    {
      id: 'customers',
      title: 'Managing Customers',
      icon: Users,
      color: 'orange',
      steps: [
        {
          title: '1. Navigate to Customers',
          description: 'Click on "Customers" in the sidebar menu.',
        },
        {
          title: '2. Add New Customer',
          description: 'Click "Add Customer" button.',
        },
        {
          title: '3. Enter Customer Information',
          description: 'Fill in: Full Name (required), Phone Number (required in Ghana format: 0244123456), Email (optional), Address, Gender, Date of Birth.',
        },
        {
          title: '4. Add Medical Information',
          description: 'Enter any known allergies, medical conditions, and notes for better customer care.',
        },
        {
          title: '5. Save Customer',
          description: 'Click "Add Customer" to save. The customer will earn loyalty points on future purchases.',
        },
        {
          title: '6. View Purchase History',
          description: 'Click the eye icon to view customer\'s purchase history and statistics.',
        },
      ],
      tips: [
        'Keep customer phone numbers updated for communication',
        'Document allergies and medical conditions for safety',
        'Use the search bar to quickly find customers',
        'Export customer data for marketing or analysis',
      ],
    },
    {
      id: 'alerts',
      title: 'Monitoring Stock Alerts',
      icon: AlertTriangle,
      color: 'red',
      steps: [
        {
          title: '1. Low Stock Alerts',
          description: 'Navigate to "Low Stock Alerts" to see products below reorder level.',
        },
        {
          title: '2. Expiry Alerts',
          description: 'Check "Expiry Alerts" to see products expiring soon (within 90 days by default; change it with "Expiring Soon (days)" in Settings > System).',
        },
        {
          title: '3. Take Action',
          description: 'Click "Reorder" on low stock items to create a purchase order, or "Remove" on expired items.',
        },
        {
          title: '4. Set Reorder Levels',
          description: 'Update reorder levels in the Products page to customize when you get low stock alerts.',
        },
      ],
      tips: [
        'Check alerts daily to avoid stockouts',
        'Plan orders ahead based on expiry dates',
        'Remove expired products immediately',
        'Set appropriate reorder levels based on sales velocity',
      ],
    },
    {
      id: 'reports',
      title: 'Viewing Reports',
      icon: DollarSign,
      color: 'indigo',
      steps: [
        {
          title: '1. Access Reports',
          description: 'Navigate to "Reports" in the sidebar menu.',
        },
        {
          title: '2. Select Report Type',
          description: 'Choose from: Sales Reports, Inventory Reports, Customer Reports, or Financial Reports.',
        },
        {
          title: '3. Set Date Range',
          description: 'Use the date pickers to filter reports by specific date ranges (Today, This Week, This Month, Custom).',
        },
        {
          title: '4. Filter Data',
          description: 'Apply filters like category, branch, payment method, or user to drill down into specific data.',
        },
        {
          title: '5. Export Reports',
          description: 'Click the export button to download reports as Excel or PDF for further analysis.',
        },
      ],
      tips: [
        'Review daily sales reports at the end of each day',
        'Compare week-over-week performance',
        'Use reports to identify best-selling products',
        'Track profitability by category or supplier',
      ],
    },
  ];

  const currentGuide = selectedTopic
    ? guides.find((g) => g.id === selectedTopic)
    : null;

  const handleBackToTopics = () => {
    setSelectedTopic(null);
  };

  const handleTopicSelect = (topicId) => {
    setSelectedTopic(topicId);
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={currentGuide ? currentGuide.title : 'User Guide'}
      size="lg"
    >
      <div className="max-h-[70vh] overflow-y-auto">
        {!currentGuide ? (
          // Topics List
          <div className="space-y-4">
            <div className="mb-6">
              <div className="flex items-center gap-3 mb-4">
                <BookOpen className="w-6 h-6 text-blue-600" />
                <p className="text-slate-600 dark:text-slate-300">
                  Select a topic to view step-by-step guides for common workflows.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3">
              {guides.map((guide) => {
                const Icon = guide.icon;
                return (
                  <button
                    key={guide.id}
                    onClick={() => handleTopicSelect(guide.id)}
                    className={`flex items-center gap-4 p-4 bg-${guide.color}-50 dark:bg-${guide.color}-900/20 border border-${guide.color}-200 dark:border-${guide.color}-800 rounded-lg hover:bg-${guide.color}-100 dark:hover:bg-${guide.color}-900/30 transition-colors text-left`}
                  >
                    <div className={`p-3 bg-${guide.color}-100 dark:bg-${guide.color}-900 rounded-lg`}>
                      <Icon className={`w-6 h-6 text-${guide.color}-600 dark:text-${guide.color}-400`} />
                    </div>
                    <div className="flex-1">
                      <h3 className="font-semibold text-slate-900 dark:text-white">
                        {guide.title}
                      </h3>
                      <p className="text-sm text-slate-600 dark:text-slate-400">
                        {guide.steps.length} steps
                      </p>
                    </div>
                    <ChevronRight className="w-5 h-5 text-slate-400" />
                  </button>
                );
              })}
            </div>

            <div className="mt-8 pt-6 border-t border-slate-200 dark:border-slate-700">
              <div className="bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-lg p-4">
                <h4 className="font-medium text-blue-900 dark:text-blue-100 mb-2">
                  Need More Help?
                </h4>
                <p className="text-sm text-blue-700 dark:text-blue-300">
                  Contact support at{' '}
                  <a href="mailto:support@pharmapms.com" className="underline">
                    support@pharmapms.com
                  </a>{' '}
                  or call +233 XX XXX XXXX
                </p>
              </div>
            </div>
          </div>
        ) : (
          // Selected Guide
          <div className="space-y-6">
            <Button
              variant="ghost"
              size="sm"
              onClick={handleBackToTopics}
              className="mb-4"
            >
              ← Back to Topics
            </Button>

            {/* Steps */}
            <div className="space-y-4">
              {currentGuide.steps.map((step, index) => (
                <Card key={index} className="p-4">
                  <h4 className="font-semibold text-slate-900 dark:text-white mb-2">
                    {step.title}
                  </h4>
                  <p className="text-sm text-slate-600 dark:text-slate-300">
                    {step.description}
                  </p>
                </Card>
              ))}
            </div>

            {/* Tips */}
            {currentGuide.tips && currentGuide.tips.length > 0 && (
              <div className="bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 rounded-lg p-4">
                <h4 className="font-semibold text-green-900 dark:text-green-100 mb-3 flex items-center gap-2">
                  <Settings className="w-5 h-5" />
                  Pro Tips
                </h4>
                <ul className="space-y-2">
                  {currentGuide.tips.map((tip, index) => (
                    <li
                      key={index}
                      className="text-sm text-green-700 dark:text-green-300 flex items-start gap-2"
                    >
                      <span className="text-green-600 dark:text-green-400 mt-1">•</span>
                      <span>{tip}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </div>

      <div className="flex justify-end gap-3 mt-6 pt-4 border-t border-slate-200 dark:border-slate-700">
        <Button variant="primary" onClick={onClose}>
          Close
        </Button>
      </div>
    </Modal>
  );
};

/**
 * Help Button Component
 * Renders a floating help button that opens the user guide
 */
export const HelpButton = () => {
  const [showGuide, setShowGuide] = useState(false);

  return (
    <>
      <button
        onClick={() => setShowGuide(true)}
        className="fixed bottom-6 right-6 w-14 h-14 bg-blue-600 hover:bg-blue-700 text-white rounded-full shadow-lg flex items-center justify-center transition-all hover:scale-110 z-50"
        title="Help & User Guide"
      >
        <BookOpen className="w-6 h-6" />
      </button>

      <UserGuide isOpen={showGuide} onClose={() => setShowGuide(false)} />
    </>
  );
};
