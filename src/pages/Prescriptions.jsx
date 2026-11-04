import React, { useState, useEffect } from 'react';
import { Card, Input, Button, Modal, Badge, Table, Select, ExportButton } from '@/components/common';
import {
  Search,
  Plus,
  Eye,
  Pill,
  User,
  Calendar,
  FileText,
  CheckCircle,
  Clock,
  XCircle,
  AlertTriangle,
  Trash2,
  Package,
} from 'lucide-react';
import api from '@/api/client';
import { useAuth } from '@/hooks/useAuth';
import {
  getPrescriptions,
  getPrescription,
  createPrescription,
  dispensePrescription,
  cancelPrescription,
  getPrescriptionStats,
} from '@/services/prescriptions';
import { searchCustomers } from '@/services/customers';
import { formatCurrency } from '@/services/receipt';
import toast from 'react-hot-toast';

export const Prescriptions = () => {
  const { organizationId, branchId } = useAuth();
  const [prescriptions, setPrescriptions] = useState([]);
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');

  // Modal states
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [showViewModal, setShowViewModal] = useState(false);
  const [showDispenseModal, setShowDispenseModal] = useState(false);
  const [showCancelModal, setShowCancelModal] = useState(false);
  const [selectedPrescription, setSelectedPrescription] = useState(null);

  // Create form states
  const [customerSearch, setCustomerSearch] = useState('');
  const [customerResults, setCustomerResults] = useState([]);
  const [selectedCustomer, setSelectedCustomer] = useState(null);
  const [products, setProducts] = useState([]);
  const [formData, setFormData] = useState({
    patient_name: '',
    patient_phone: '',
    prescriber_name: '',
    prescriber_license: '',
    prescriber_phone: '',
    hospital_clinic: '',
    prescription_date: new Date().toISOString().split('T')[0],
    diagnosis: '',
    notes: '',
  });
  const [prescriptionItems, setPrescriptionItems] = useState([]);
  const [newItem, setNewItem] = useState({
    product_id: '',
    quantity_prescribed: 1,
    dosage: '',
    frequency: '',
    duration: '',
    instructions: '',
  });

  // Dispense states
  const [dispenseItems, setDispenseItems] = useState([]);
  const [cancelReason, setCancelReason] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (organizationId) {
      loadPrescriptions();
      loadProducts();
      loadStats();
    }
  }, [organizationId, branchId]);

  useEffect(() => {
    if (!organizationId) return;
    const timeoutId = setTimeout(() => {
      loadPrescriptions();
    }, 300);
    return () => clearTimeout(timeoutId);
  }, [searchTerm, statusFilter]);

  const loadPrescriptions = async () => {
    try {
      setLoading(true);
      const data = await getPrescriptions(organizationId, branchId, {
        searchTerm,
        status: statusFilter,
      });
      setPrescriptions(data);
    } catch (error) {
      console.error('Error loading prescriptions:', error);
      toast.error('Failed to load prescriptions');
    } finally {
      setLoading(false);
    }
  };

  const loadProducts = async () => {
    try {
      // Get all products with stock via POS products endpoint
      const response = await api.get('/sales/pos-products');
      if (response.success && response.data) {
        // Show all products - any medication can be prescribed
        // Sort prescription-required products first for convenience
        const sortedProducts = response.data.sort((a, b) => {
          const aReq = a.requires_prescription ? 1 : 0;
          const bReq = b.requires_prescription ? 1 : 0;
          if (bReq !== aReq) return bReq - aReq; // Prescription-required first
          return a.name.localeCompare(b.name); // Then alphabetically
        });
        setProducts(sortedProducts);
      } else {
        setProducts([]);
      }
    } catch (error) {
      console.error('Error loading products:', error);
      setProducts([]);
    }
  };

  const loadStats = async () => {
    try {
      const statsData = await getPrescriptionStats(organizationId, branchId);
      setStats(statsData);
    } catch (error) {
      console.error('Error loading stats:', error);
    }
  };

  // Customer search
  useEffect(() => {
    const searchCustomersAsync = async () => {
      if (customerSearch.length >= 2) {
        const results = await searchCustomers(organizationId, customerSearch);
        setCustomerResults(results);
      } else {
        setCustomerResults([]);
      }
    };
    const timeoutId = setTimeout(searchCustomersAsync, 300);
    return () => clearTimeout(timeoutId);
  }, [customerSearch]);

  const resetForm = () => {
    setFormData({
      patient_name: '',
      patient_phone: '',
      prescriber_name: '',
      prescriber_license: '',
      prescriber_phone: '',
      hospital_clinic: '',
      prescription_date: new Date().toISOString().split('T')[0],
      diagnosis: '',
      notes: '',
    });
    setPrescriptionItems([]);
    setSelectedCustomer(null);
    setCustomerSearch('');
    setNewItem({
      product_id: '',
      quantity_prescribed: 1,
      dosage: '',
      frequency: '',
      duration: '',
      instructions: '',
    });
  };

  const addItemToPrescription = () => {
    if (!newItem.product_id) {
      toast.error('Please select a product');
      return;
    }

    const product = products.find(p => p.id === newItem.product_id);
    if (!product) return;

    setPrescriptionItems([...prescriptionItems, {
      ...newItem,
      product_name: product.name,
      generic_name: product.generic_name,
      stock: product.stock,
    }]);

    setNewItem({
      product_id: '',
      quantity_prescribed: 1,
      dosage: '',
      frequency: '',
      duration: '',
      instructions: '',
    });
  };

  const removeItemFromPrescription = (index) => {
    setPrescriptionItems(prescriptionItems.filter((_, i) => i !== index));
  };

  const handleCreatePrescription = async () => {
    if (!formData.prescriber_name) {
      toast.error('Prescriber name is required');
      return;
    }
    if (prescriptionItems.length === 0) {
      toast.error('Add at least one item to the prescription');
      return;
    }

    setSaving(true);
    try {
      await createPrescription(organizationId, branchId, {
        ...formData,
        customer_id: selectedCustomer?.id || null,
        items: prescriptionItems,
      });
      toast.success('Prescription created successfully');
      setShowCreateModal(false);
      resetForm();
      loadPrescriptions();
      loadStats();
    } catch (error) {
      console.error('Error creating prescription:', error);
      toast.error('Failed to create prescription');
    } finally {
      setSaving(false);
    }
  };

  const openViewModal = async (prescription) => {
    try {
      const fullPrescription = await getPrescription(prescription.id);
      setSelectedPrescription(fullPrescription);
      setShowViewModal(true);
    } catch (error) {
      console.error('Error loading prescription:', error);
      toast.error('Failed to load prescription details');
    }
  };

  const openDispenseModal = async (prescription) => {
    try {
      const fullPrescription = await getPrescription(prescription.id);
      setSelectedPrescription(fullPrescription);

      // Initialize dispense items with remaining quantities
      const items = fullPrescription.items
        .filter(item => item.status !== 'dispensed' && item.status !== 'cancelled')
        .map(item => ({
          item_id: item.id,
          product_name: item.product_name,
          quantity_prescribed: item.quantity_prescribed,
          quantity_dispensed: item.quantity_dispensed || 0,
          quantity_to_dispense: item.quantity_prescribed - (item.quantity_dispensed || 0),
        }));

      setDispenseItems(items);
      setShowDispenseModal(true);
    } catch (error) {
      console.error('Error loading prescription:', error);
      toast.error('Failed to load prescription');
    }
  };

  const handleDispense = async () => {
    const itemsToDispense = dispenseItems
      .filter(item => item.quantity_to_dispense > 0)
      .map(item => ({
        item_id: item.item_id,
        quantity: item.quantity_to_dispense,
      }));

    if (itemsToDispense.length === 0) {
      toast.error('No items to dispense');
      return;
    }

    setSaving(true);
    try {
      await dispensePrescription(selectedPrescription.id, branchId, itemsToDispense);
      toast.success('Prescription dispensed successfully');
      setShowDispenseModal(false);
      setSelectedPrescription(null);
      setDispenseItems([]);
      loadPrescriptions();
      loadStats();
      loadProducts();
    } catch (error) {
      console.error('Error dispensing prescription:', error);
      toast.error('Failed to dispense prescription');
    } finally {
      setSaving(false);
    }
  };

  const openCancelModal = (prescription) => {
    setSelectedPrescription(prescription);
    setCancelReason('');
    setShowCancelModal(true);
  };

  const handleCancel = async () => {
    if (!cancelReason.trim()) {
      toast.error('Please provide a cancellation reason');
      return;
    }

    setSaving(true);
    try {
      await cancelPrescription(selectedPrescription.id, cancelReason);
      toast.success('Prescription cancelled');
      setShowCancelModal(false);
      setSelectedPrescription(null);
      setCancelReason('');
      loadPrescriptions();
      loadStats();
    } catch (error) {
      console.error('Error cancelling prescription:', error);
      toast.error('Failed to cancel prescription');
    } finally {
      setSaving(false);
    }
  };

  const getStatusBadge = (status) => {
    const config = {
      pending: { variant: 'warning', icon: Clock, label: 'Pending' },
      partial: { variant: 'primary', icon: AlertTriangle, label: 'Partial' },
      dispensed: { variant: 'success', icon: CheckCircle, label: 'Dispensed' },
      cancelled: { variant: 'danger', icon: XCircle, label: 'Cancelled' },
    };
    const { variant, label } = config[status] || config.pending;
    return <Badge variant={variant}>{label}</Badge>;
  };

  const columns = [
    {
      header: 'Rx Number',
      accessor: 'prescription_number',
      render: (row) => (
        <span className="font-mono text-sm font-medium">{row.prescription_number}</span>
      ),
    },
    {
      header: 'Patient',
      accessor: 'customer_name',
      render: (row) => (
        <div>
          <p className="font-medium text-slate-900 dark:text-white">{row.customer_name}</p>
          <p className="text-sm text-slate-500">{row.patient_phone || '-'}</p>
        </div>
      ),
    },
    {
      header: 'Prescriber',
      accessor: 'prescriber_name',
      render: (row) => (
        <div>
          <p className="text-slate-900 dark:text-white">{row.prescriber_name}</p>
          <p className="text-sm text-slate-500">{row.hospital_clinic || '-'}</p>
        </div>
      ),
    },
    {
      header: 'Items',
      accessor: 'item_count',
      render: (row) => (
        <span className="text-slate-600 dark:text-slate-300">{row.item_count} items</span>
      ),
    },
    {
      header: 'Date',
      accessor: 'prescription_date',
      render: (row) => (
        <span className="text-slate-600 dark:text-slate-300">
          {new Date(row.prescription_date).toLocaleDateString()}
        </span>
      ),
    },
    {
      header: 'Status',
      accessor: 'status',
      render: (row) => getStatusBadge(row.status),
    },
    {
      header: 'Actions',
      accessor: 'actions',
      render: (row) => (
        <div className="flex gap-2">
          <Button
            size="sm"
            variant="ghost"
            icon={Eye}
            onClick={() => openViewModal(row)}
            title="View"
          />
          {row.status !== 'cancelled' && row.status !== 'dispensed' && (
            <Button
              size="sm"
              variant="primary"
              icon={Pill}
              onClick={() => openDispenseModal(row)}
              title="Dispense"
            >
              Dispense
            </Button>
          )}
          {row.status === 'pending' && (
            <Button
              size="sm"
              variant="ghost"
              icon={XCircle}
              onClick={() => openCancelModal(row)}
              title="Cancel"
              className="text-red-600 hover:text-red-700 hover:bg-red-50"
            />
          )}
        </div>
      ),
    },
  ];

  return (
    <div>
      <div className="mb-6 flex justify-between items-start">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Prescriptions</h1>
          <p className="text-slate-600 dark:text-slate-300 mt-1">Manage prescription dispensing</p>
        </div>
        <div className="flex gap-3">
          <ExportButton
            data={prescriptions}
            columns={[
              { key: 'prescription_number', header: 'Rx Number' },
              { key: 'customer_name', header: 'Patient Name' },
              { key: 'patient_phone', header: 'Patient Phone' },
              { key: 'prescriber_name', header: 'Prescriber' },
              { key: 'prescriber_license', header: 'License No.' },
              { key: 'hospital_clinic', header: 'Hospital/Clinic' },
              { key: 'prescription_date', header: 'Date' },
              { key: 'status', header: 'Status' },
              { key: 'item_count', header: 'Items' },
            ]}
            filename="prescriptions"
            sheetName="Prescriptions"
          />
          <Button
            variant="primary"
            icon={Plus}
            onClick={() => {
              resetForm();
              setShowCreateModal(true);
            }}
          >
            New Prescription
          </Button>
        </div>
      </div>

      {/* Stats Cards */}
      {stats && (
        <div className="grid grid-cols-1 md:grid-cols-5 gap-4 mb-6">
          <Card className="bg-blue-50 border-blue-200">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-blue-100 rounded-lg">
                <FileText className="w-6 h-6 text-blue-600" />
              </div>
              <div>
                <p className="text-sm text-blue-600">Total</p>
                <p className="text-2xl font-bold text-blue-900">{stats.total}</p>
              </div>
            </div>
          </Card>
          <Card className="bg-yellow-50 border-yellow-200">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-yellow-100 rounded-lg">
                <Clock className="w-6 h-6 text-yellow-600" />
              </div>
              <div>
                <p className="text-sm text-yellow-600">Pending</p>
                <p className="text-2xl font-bold text-yellow-900">{stats.pending}</p>
              </div>
            </div>
          </Card>
          <Card className="bg-purple-50 border-purple-200">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-purple-100 rounded-lg">
                <AlertTriangle className="w-6 h-6 text-purple-600" />
              </div>
              <div>
                <p className="text-sm text-purple-600">Partial</p>
                <p className="text-2xl font-bold text-purple-900">{stats.partial}</p>
              </div>
            </div>
          </Card>
          <Card className="bg-green-50 border-green-200">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-green-100 rounded-lg">
                <CheckCircle className="w-6 h-6 text-green-600" />
              </div>
              <div>
                <p className="text-sm text-green-600">Dispensed</p>
                <p className="text-2xl font-bold text-green-900">{stats.dispensed}</p>
              </div>
            </div>
          </Card>
          <Card className="bg-orange-50 border-orange-200">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-orange-100 rounded-lg">
                <Calendar className="w-6 h-6 text-orange-600" />
              </div>
              <div>
                <p className="text-sm text-orange-600">Today</p>
                <p className="text-2xl font-bold text-orange-900">{stats.todayCount}</p>
              </div>
            </div>
          </Card>
        </div>
      )}

      {/* Filters */}
      <Card className="mb-6">
        <div className="flex gap-4">
          <div className="flex-1">
            <Input
              placeholder="Search by Rx number, prescriber, or patient..."
              icon={Search}
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
            />
          </div>
          <Select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            options={[
              { value: 'all', label: 'All Status' },
              { value: 'pending', label: 'Pending' },
              { value: 'partial', label: 'Partial' },
              { value: 'dispensed', label: 'Dispensed' },
              { value: 'cancelled', label: 'Cancelled' },
            ]}
          />
        </div>
      </Card>

      {/* Prescriptions Table */}
      <Card>
        {loading ? (
          <div className="text-center py-12">
            <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-blue-600 mx-auto"></div>
            <p className="mt-4 text-slate-600 dark:text-slate-300">Loading prescriptions...</p>
          </div>
        ) : prescriptions.length === 0 ? (
          <div className="text-center py-12">
            <Pill className="w-12 h-12 text-slate-400 mx-auto mb-4" />
            <p className="text-slate-600 dark:text-slate-300">No prescriptions found</p>
          </div>
        ) : (
          <Table columns={columns} data={prescriptions} />
        )}
      </Card>

      {/* Create Prescription Modal */}
      <Modal
        isOpen={showCreateModal}
        onClose={() => {
          setShowCreateModal(false);
          resetForm();
        }}
        title="New Prescription"
        size="xl"
      >
        <div className="space-y-6 max-h-[70vh] overflow-y-auto">
          {/* Patient Section */}
          <div>
            <h4 className="font-medium text-slate-900 dark:text-white mb-3">Patient Information</h4>
            <div className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Search Existing Customer
                </label>
                <Input
                  placeholder="Search by name or phone..."
                  value={customerSearch}
                  onChange={(e) => setCustomerSearch(e.target.value)}
                  icon={Search}
                />
                {customerResults.length > 0 && (
                  <div className="mt-2 border rounded-lg divide-y max-h-40 overflow-y-auto">
                    {customerResults.map(customer => (
                      <button
                        key={customer.id}
                        className="w-full p-2 text-left hover:bg-slate-50 dark:bg-slate-800 flex justify-between items-center"
                        onClick={() => {
                          setSelectedCustomer(customer);
                          setFormData({
                            ...formData,
                            patient_name: customer.full_name,
                            patient_phone: customer.phone || '',
                          });
                          setCustomerSearch('');
                          setCustomerResults([]);
                        }}
                      >
                        <span>{customer.full_name}</span>
                        <span className="text-sm text-slate-500">{customer.phone}</span>
                      </button>
                    ))}
                  </div>
                )}
                {selectedCustomer && (
                  <div className="mt-2 p-2 bg-blue-50 rounded-lg flex justify-between items-center">
                    <span className="text-blue-700">Selected: {selectedCustomer.full_name}</span>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setSelectedCustomer(null);
                        setFormData({ ...formData, patient_name: '', patient_phone: '' });
                      }}
                    >
                      Clear
                    </Button>
                  </div>
                )}
              </div>
              <div className="grid grid-cols-2 gap-4">
                <Input
                  label="Patient Name"
                  value={formData.patient_name}
                  onChange={(e) => setFormData({ ...formData, patient_name: e.target.value })}
                  placeholder="Enter patient name"
                />
                <Input
                  label="Patient Phone"
                  value={formData.patient_phone}
                  onChange={(e) => setFormData({ ...formData, patient_phone: e.target.value })}
                  placeholder="Enter phone number"
                />
              </div>
            </div>
          </div>

          {/* Prescriber Section */}
          <div>
            <h4 className="font-medium text-slate-900 dark:text-white mb-3">Prescriber Information</h4>
            <div className="grid grid-cols-2 gap-4">
              <Input
                label="Prescriber Name"
                value={formData.prescriber_name}
                onChange={(e) => setFormData({ ...formData, prescriber_name: e.target.value })}
                placeholder="Dr. John Doe"
                required
              />
              <Input
                label="License Number"
                value={formData.prescriber_license}
                onChange={(e) => setFormData({ ...formData, prescriber_license: e.target.value })}
                placeholder="MC-12345"
              />
              <Input
                label="Hospital/Clinic"
                value={formData.hospital_clinic}
                onChange={(e) => setFormData({ ...formData, hospital_clinic: e.target.value })}
                placeholder="City Hospital"
              />
              <Input
                label="Prescription Date"
                type="date"
                value={formData.prescription_date}
                onChange={(e) => setFormData({ ...formData, prescription_date: e.target.value })}
              />
            </div>
            <div className="mt-4">
              <Input
                label="Diagnosis"
                value={formData.diagnosis}
                onChange={(e) => setFormData({ ...formData, diagnosis: e.target.value })}
                placeholder="Patient diagnosis"
              />
            </div>
          </div>

          {/* Items Section */}
          <div>
            <h4 className="font-medium text-slate-900 dark:text-white mb-3">Prescription Items</h4>
            <div className="p-4 bg-slate-50 dark:bg-slate-800 rounded-lg space-y-4">
              <div className="grid grid-cols-6 gap-2">
                <div className="col-span-2">
                  <Select
                    label="Product"
                    value={newItem.product_id}
                    onChange={(e) => setNewItem({ ...newItem, product_id: e.target.value })}
                    options={[
                      { value: '', label: 'Select Product' },
                      ...products.map(p => ({
                        value: p.id,
                        label: `${p.requires_prescription ? '[Rx] ' : ''}${p.name} (${p.stock} in stock)`,
                      })),
                    ]}
                  />
                </div>
                <Input
                  label="Qty"
                  type="number"
                  min="1"
                  value={newItem.quantity_prescribed}
                  onChange={(e) => setNewItem({ ...newItem, quantity_prescribed: parseInt(e.target.value) || 1 })}
                />
                <Input
                  label="Dosage"
                  placeholder="500mg"
                  value={newItem.dosage}
                  onChange={(e) => setNewItem({ ...newItem, dosage: e.target.value })}
                />
                <Input
                  label="Frequency"
                  placeholder="3x daily"
                  value={newItem.frequency}
                  onChange={(e) => setNewItem({ ...newItem, frequency: e.target.value })}
                />
                <div className="flex items-end">
                  <Button variant="primary" icon={Plus} onClick={addItemToPrescription}>
                    Add
                  </Button>
                </div>
              </div>

              {prescriptionItems.length > 0 && (
                <div className="border rounded-lg divide-y bg-white dark:bg-slate-800">
                  {prescriptionItems.map((item, index) => (
                    <div key={index} className="p-3 flex justify-between items-center">
                      <div>
                        <p className="font-medium">{item.product_name}</p>
                        <p className="text-sm text-slate-500">
                          Qty: {item.quantity_prescribed} | {item.dosage} | {item.frequency}
                        </p>
                      </div>
                      <Button
                        size="sm"
                        variant="ghost"
                        icon={Trash2}
                        onClick={() => removeItemFromPrescription(index)}
                        className="text-red-600"
                      />
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Notes */}
          <div>
            <Input
              label="Additional Notes"
              value={formData.notes}
              onChange={(e) => setFormData({ ...formData, notes: e.target.value })}
              placeholder="Any special instructions..."
            />
          </div>

          <div className="flex justify-end gap-3 pt-4 border-t">
            <Button variant="ghost" onClick={() => { setShowCreateModal(false); resetForm(); }}>
              Cancel
            </Button>
            <Button variant="primary" onClick={handleCreatePrescription} disabled={saving}>
              {saving ? 'Creating...' : 'Create Prescription'}
            </Button>
          </div>
        </div>
      </Modal>

      {/* View Prescription Modal */}
      <Modal
        isOpen={showViewModal}
        onClose={() => { setShowViewModal(false); setSelectedPrescription(null); }}
        title="Prescription Details"
        size="lg"
      >
        {selectedPrescription && (
          <div className="space-y-6">
            <div className="flex justify-between items-start">
              <div>
                <p className="font-mono text-lg font-bold">{selectedPrescription.prescription_number}</p>
                <p className="text-slate-500">
                  {new Date(selectedPrescription.prescription_date).toLocaleDateString()}
                </p>
              </div>
              {getStatusBadge(selectedPrescription.status)}
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div className="p-4 bg-slate-50 dark:bg-slate-800 rounded-lg">
                <h5 className="font-medium text-slate-900 dark:text-white mb-2">Patient</h5>
                <p>{selectedPrescription.customer?.full_name || selectedPrescription.patient_name || 'N/A'}</p>
                <p className="text-sm text-slate-500">{selectedPrescription.patient_phone || '-'}</p>
              </div>
              <div className="p-4 bg-slate-50 dark:bg-slate-800 rounded-lg">
                <h5 className="font-medium text-slate-900 dark:text-white mb-2">Prescriber</h5>
                <p>{selectedPrescription.prescriber_name}</p>
                <p className="text-sm text-slate-500">
                  {selectedPrescription.hospital_clinic || '-'}
                </p>
              </div>
            </div>

            {selectedPrescription.diagnosis && (
              <div>
                <h5 className="font-medium text-slate-900 dark:text-white mb-2">Diagnosis</h5>
                <p className="text-slate-600 dark:text-slate-300">{selectedPrescription.diagnosis}</p>
              </div>
            )}

            <div>
              <h5 className="font-medium text-slate-900 dark:text-white mb-3">Items</h5>
              <div className="border rounded-lg divide-y">
                {selectedPrescription.items?.map((item) => (
                  <div key={item.id} className="p-3">
                    <div className="flex justify-between items-start">
                      <div>
                        <p className="font-medium">{item.product_name}</p>
                        <p className="text-sm text-slate-500">
                          {item.dosage} | {item.frequency} | {item.duration}
                        </p>
                        {item.instructions && (
                          <p className="text-sm text-slate-600 dark:text-slate-300 mt-1">{item.instructions}</p>
                        )}
                      </div>
                      <div className="text-right">
                        <p className="font-medium">
                          {item.quantity_dispensed || 0} / {item.quantity_prescribed}
                        </p>
                        {getStatusBadge(item.status)}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="flex justify-end pt-4 border-t">
              <Button variant="ghost" onClick={() => { setShowViewModal(false); setSelectedPrescription(null); }}>
                Close
              </Button>
            </div>
          </div>
        )}
      </Modal>

      {/* Dispense Modal */}
      <Modal
        isOpen={showDispenseModal}
        onClose={() => { setShowDispenseModal(false); setSelectedPrescription(null); setDispenseItems([]); }}
        title="Dispense Prescription"
        size="lg"
      >
        {selectedPrescription && (
          <div className="space-y-4">
            <div className="p-4 bg-blue-50 rounded-lg">
              <p className="font-mono font-bold">{selectedPrescription.prescription_number}</p>
              <p className="text-slate-600 dark:text-slate-300">
                Patient: {selectedPrescription.customer?.full_name || selectedPrescription.patient_name}
              </p>
            </div>

            <div className="space-y-3">
              {dispenseItems.map((item, index) => (
                <div key={item.item_id} className="p-4 border rounded-lg">
                  <div className="flex justify-between items-center mb-2">
                    <span className="font-medium">{item.product_name}</span>
                    <span className="text-sm text-slate-500">
                      Prescribed: {item.quantity_prescribed} | Dispensed: {item.quantity_dispensed}
                    </span>
                  </div>
                  <div className="flex items-center gap-4">
                    <label className="text-sm text-slate-600 dark:text-slate-300">Quantity to dispense:</label>
                    <Input
                      type="number"
                      min="0"
                      max={item.quantity_prescribed - item.quantity_dispensed}
                      value={item.quantity_to_dispense}
                      onChange={(e) => {
                        const newItems = [...dispenseItems];
                        newItems[index].quantity_to_dispense = Math.min(
                          parseInt(e.target.value) || 0,
                          item.quantity_prescribed - item.quantity_dispensed
                        );
                        setDispenseItems(newItems);
                      }}
                      className="w-24"
                    />
                  </div>
                </div>
              ))}
            </div>

            <div className="flex justify-end gap-3 pt-4 border-t">
              <Button variant="ghost" onClick={() => { setShowDispenseModal(false); setSelectedPrescription(null); setDispenseItems([]); }}>
                Cancel
              </Button>
              <Button variant="primary" icon={Pill} onClick={handleDispense} disabled={saving}>
                {saving ? 'Dispensing...' : 'Confirm Dispense'}
              </Button>
            </div>
          </div>
        )}
      </Modal>

      {/* Cancel Modal */}
      <Modal
        isOpen={showCancelModal}
        onClose={() => { setShowCancelModal(false); setSelectedPrescription(null); setCancelReason(''); }}
        title="Cancel Prescription"
        size="sm"
      >
        <div className="space-y-4">
          <div className="text-center">
            <div className="mx-auto w-12 h-12 bg-red-100 rounded-full flex items-center justify-center mb-4">
              <XCircle className="w-6 h-6 text-red-600" />
            </div>
            <p className="text-slate-600 dark:text-slate-300">
              Are you sure you want to cancel prescription{' '}
              <span className="font-bold">{selectedPrescription?.prescription_number}</span>?
            </p>
          </div>
          <Input
            label="Cancellation Reason"
            value={cancelReason}
            onChange={(e) => setCancelReason(e.target.value)}
            placeholder="Reason for cancellation..."
            required
          />
          <div className="flex justify-end gap-3 pt-4 border-t">
            <Button variant="ghost" onClick={() => { setShowCancelModal(false); setSelectedPrescription(null); setCancelReason(''); }}>
              Back
            </Button>
            <Button variant="danger" onClick={handleCancel} disabled={saving}>
              {saving ? 'Cancelling...' : 'Confirm Cancel'}
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
};
