import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { Card, Input, Button, Modal, Badge, Table, ExportButton } from '@/components/common';
import {
  Search,
  Plus,
  Eye,
  Pill,
  Calendar,
  FileText,
  CheckCircle,
  Clock,
  XCircle,
  AlertTriangle,
  Trash2,
  Paperclip,
} from 'lucide-react';
import { ScanPages, PendingScanPages } from '@/components/features/ScanPages';
import { uploadAttachment } from '@/services/attachments';
import { useAuth } from '@/hooks/useAuth';
import { useServerList } from '@/hooks/useServerList';
import { useListBranch, withBranch } from '@/hooks/useListBranch';
import { ListBranchPicker, OtherBranchNotice } from '@/components/reports/ReportBranchPicker';
import { Pager } from '@/components/common/Pager';
import { SearchSelect } from '@/components/common/SearchSelect';
import { ACTIVE_BY_NAME, productLabel } from '@/components/common/pickers';
import { MedicineClassBadge } from '@/components/features/MedicineClassBadge';
import {
  getPrescription,
  createPrescription,
  cancelPrescription,
  getPrescriptionStats,
  canDispense,
} from '@/services/prescriptions';
import { searchCustomers } from '@/services/customers';
import toast from 'react-hot-toast';

/** This PC's local day, YYYY-MM-DD */
const localDay = (date = new Date()) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
/** A stored day (YYYY-MM-DD) or time, shown as 29 Nov 2026 */
const formatDay = (value) => {
  if (!value) return '-';
  const text = String(value);
  const date = /^\d{4}-\d{2}-\d{2}$/.test(text) ? new Date(`${text}T00:00:00`) : new Date(text);
  return Number.isNaN(date.getTime()) ? '-' : date.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
};
const formatDateTime = (value) =>
  value ? new Date(value).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '-';

const STATUS_FILTERS = [['open', 'Open'], ['dispensed', 'Dispensed'], ['cancelled', 'Cancelled'], ['', 'All']];
const STATUS_BADGES = {
  pending: { variant: 'warning', label: 'Pending' },
  partial: { variant: 'primary', label: 'Part-dispensed' },
  dispensed: { variant: 'success', label: 'Dispensed' },
  cancelled: { variant: 'danger', label: 'Cancelled' },
};

const emptyForm = () => ({
  patient_name: '',
  patient_phone: '',
  prescriber_name: '',
  prescriber_license: '',
  prescriber_phone: '',
  hospital_clinic: '',
  prescription_date: localDay(),
  valid_until: '',
  diagnosis: '',
  notes: '',
});
const emptyItem = () => ({ product_id: '', quantity: 1, dosage: '', frequency: '', duration: '' });

/**
 * Prescriptions (1.5.0, backend routes/prescriptions.js): written down here,
 * dispensed at the till as a sale with the prescription, in one go or in
 * parts, each item up to its prescribed quantity, always checked by a
 * pharmacist (owner's decisions). A prescription past its "valid until" date
 * can't be dispensed; a cancelled one keeps what was dispensed.
 */
export const Prescriptions = () => {
  const { organizationId, hasPermission } = useAuth();
  const navigate = useNavigate();
  // The branch shown: the user's own, or on the cloud another to look at (only)
  const listBranch = useListBranch();
  const viewBranch = listBranch.branch;
  const otherBranch = listBranch.otherBranch;
  const canEdit = hasPermission('prescriptions.edit') && !otherBranch;
  const canCreate = hasPermission('prescriptions.create') && !otherBranch;
  const canUseTill = hasPermission('pos.access') && !otherBranch;
  const [stats, setStats] = useState(null);
  const [status, setStatus] = useState('open');
  // One page of the branch's prescriptions from the server, newest first;
  // the search (number, prescriber, patient) runs there
  const prescriptionList = useServerList('/prescriptions', {
    params: withBranch(viewBranch, { status }),
    enabled: Boolean(organizationId) && listBranch.ready,
  });
  const { rows: prescriptions, loading, searchTerm, setSearchTerm } = prescriptionList;

  // Modal states
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [showViewModal, setShowViewModal] = useState(false);
  const [showCancelModal, setShowCancelModal] = useState(false);
  const [selectedPrescription, setSelectedPrescription] = useState(null);

  // Create form states
  const [customerSearch, setCustomerSearch] = useState('');
  const [customerResults, setCustomerResults] = useState([]);
  const [selectedCustomer, setSelectedCustomer] = useState(null);
  // The product chosen in the "add item" picker (any active product can be prescribed)
  const [newItemProduct, setNewItemProduct] = useState(null);
  const [formData, setFormData] = useState(emptyForm);
  const [prescriptionItems, setPrescriptionItems] = useState([]);
  const [newItem, setNewItem] = useState(emptyItem);
  // Scanned pages of the new prescription, saved once it is created (1.5.0)
  const [pendingPages, setPendingPages] = useState([]);

  const [cancelReason, setCancelReason] = useState('');
  const [saving, setSaving] = useState(false);

  const loadStats = useCallback(async () => {
    try {
      setStats(await getPrescriptionStats(viewBranch));
    } catch {
      // The cards stay hidden; the list still works
    }
  }, [viewBranch]);

  useEffect(() => {
    if (organizationId && listBranch.ready) loadStats();
  }, [organizationId, listBranch.ready, loadStats]);

  useEffect(() => {
    if (prescriptionList.error) toast.error(prescriptionList.error.message || 'Failed to load prescriptions');
  }, [prescriptionList.error]);

  // After creating or cancelling a prescription
  const loadPrescriptions = () => Promise.all([prescriptionList.reload(), loadStats()]);

  // Pages added or removed in the details: the list's paperclip follows
  // (stable, so the pages aren't loaded again on every render)
  const selectedRef = useRef(null);
  selectedRef.current = selectedPrescription;
  const reloadListRef = useRef(prescriptionList.reload);
  reloadListRef.current = prescriptionList.reload;
  const onScanCountChange = useCallback((count) => {
    const current = selectedRef.current;
    if (current && Number(current.scan_count || 0) !== count) {
      setSelectedPrescription({ ...current, scan_count: count });
      reloadListRef.current?.();
    }
  }, []);

  // Customer search
  useEffect(() => {
    const searchCustomersAsync = async () => {
      if (customerSearch.length >= 2) {
        setCustomerResults(await searchCustomers(organizationId, customerSearch));
      } else {
        setCustomerResults([]);
      }
    };
    const timeoutId = setTimeout(searchCustomersAsync, 300);
    return () => clearTimeout(timeoutId);
  }, [customerSearch, organizationId]);

  const resetForm = () => {
    setFormData(emptyForm());
    setPrescriptionItems([]);
    setSelectedCustomer(null);
    setCustomerSearch('');
    setNewItem(emptyItem());
    setNewItemProduct(null);
    pendingPages.forEach((page) => URL.revokeObjectURL(page.url));
    setPendingPages([]);
  };

  const addItemToPrescription = () => {
    if (!newItem.product_id) {
      toast.error('Please select a product');
      return;
    }
    const product = newItemProduct;
    if (!product || product.id !== newItem.product_id) return;
    if (!(Number(newItem.quantity) > 0)) {
      toast.error('The quantity must be above 0');
      return;
    }

    setPrescriptionItems([...prescriptionItems, {
      ...newItem,
      quantity: Number(newItem.quantity),
      product_name: product.name,
      medicine_class: product.medicine_class,
      controlled_drug: product.controlled_drug,
    }]);
    setNewItemProduct(null);
    setNewItem(emptyItem());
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
      const created = await createPrescription({
        ...formData,
        customer_id: selectedCustomer?.id || null,
        items: prescriptionItems,
      });
      // Then its scanned pages, in order; a page that fails can be added from its details
      let unsaved = 0;
      for (const page of pendingPages) {
        try {
          await uploadAttachment({ entityType: 'prescription', entityId: created.id, picture: page.picture, fileName: page.fileName });
        } catch {
          unsaved += 1;
        }
      }
      if (unsaved) {
        toast.error(`Prescription ${created.prescription_number} was created, but ${unsaved} scanned page(s) weren't saved. Add them from its details.`, { duration: 8000 });
      }
      toast.success('Prescription created');
      setShowCreateModal(false);
      resetForm();
      loadPrescriptions();
    } catch (error) {
      toast.error(error.message || 'Failed to create prescription');
    } finally {
      setSaving(false);
    }
  };

  const openViewModal = async (prescription) => {
    try {
      const fullPrescription = await getPrescription(prescription.id);
      if (!fullPrescription) {
        toast.error('That prescription no longer exists');
        return;
      }
      setSelectedPrescription(fullPrescription);
      setShowViewModal(true);
    } catch (error) {
      toast.error(error.message || 'Failed to load prescription details');
    }
  };

  // Dispensing is a sale: the till loads what is left of the prescription
  const dispenseAtTill = (prescription) => navigate(`/pos?prescription=${encodeURIComponent(prescription.id)}`);

  const openCancelModal = (prescription) => {
    setSelectedPrescription(prescription);
    setCancelReason('');
    setShowCancelModal(true);
  };

  const handleCancel = async () => {
    if (!cancelReason.trim()) {
      toast.error('Please give a reason');
      return;
    }

    setSaving(true);
    try {
      await cancelPrescription(selectedPrescription.id, cancelReason.trim());
      toast.success('Prescription cancelled');
      setShowCancelModal(false);
      setShowViewModal(false);
      setSelectedPrescription(null);
      setCancelReason('');
      loadPrescriptions();
    } catch (error) {
      toast.error(error.message || 'Failed to cancel prescription');
    } finally {
      setSaving(false);
    }
  };

  const statusBadge = (prescription) => {
    const { variant, label } = STATUS_BADGES[prescription.status] || STATUS_BADGES.pending;
    return (
      <span className="inline-flex gap-1 flex-wrap">
        <Badge variant={variant}>{label}</Badge>
        {prescription.is_expired && <Badge variant="danger">Expired</Badge>}
      </span>
    );
  };

  const patientName = (row) => row.customer_name || row.patient_name || 'Walk-in patient';
  const patientPhone = (row) => row.customer_phone || row.patient_phone || '-';

  const columns = [
    {
      header: 'Rx Number',
      accessor: 'prescription_number',
      render: (row) => (
        <span className="inline-flex items-center gap-1 font-mono text-sm font-medium">
          {row.prescription_number}
          {Number(row.scan_count) > 0 && (
            <span title={`${row.scan_count} scanned page(s)`} className="text-slate-400">
              <Paperclip className="w-3.5 h-3.5" />
            </span>
          )}
        </span>
      ),
    },
    {
      header: 'Patient',
      accessor: 'customer_name',
      render: (row) => (
        <div>
          <p className="font-medium text-slate-900 dark:text-white">{patientName(row)}</p>
          <p className="text-sm text-slate-500">{patientPhone(row)}</p>
        </div>
      ),
    },
    {
      header: 'Prescriber',
      accessor: 'prescriber_name',
      render: (row) => (
        <div>
          <p className="text-slate-900 dark:text-white">{row.prescriber_name || '-'}</p>
          <p className="text-sm text-slate-500">{row.hospital_clinic || '-'}</p>
        </div>
      ),
    },
    {
      header: 'Items',
      accessor: 'item_count',
      render: (row) => <span className="text-slate-600 dark:text-slate-300">{Number(row.item_count) || 0}</span>,
    },
    {
      header: 'Written',
      accessor: 'prescription_date',
      render: (row) => <span className="text-slate-600 dark:text-slate-300">{formatDay(row.prescription_date || row.created_at)}</span>,
    },
    {
      header: 'Valid Until',
      accessor: 'valid_until',
      render: (row) => <span className="text-slate-600 dark:text-slate-300">{row.valid_until ? formatDay(row.valid_until) : '-'}</span>,
    },
    {
      header: 'Status',
      accessor: 'status',
      render: (row) => statusBadge(row),
    },
    {
      header: 'Actions',
      accessor: 'actions',
      render: (row) => (
        <div className="flex gap-2">
          <Button size="sm" variant="ghost" icon={Eye} onClick={() => openViewModal(row)} title={`View ${row.prescription_number}`} />
          {canUseTill && canDispense(row) && (
            <Button size="sm" variant="primary" icon={Pill} onClick={() => dispenseAtTill(row)} title="Dispense at the till">
              Dispense
            </Button>
          )}
          {canEdit && ['pending', 'partial'].includes(row.status) && (
            <Button
              size="sm"
              variant="ghost"
              icon={XCircle}
              onClick={() => openCancelModal(row)}
              title={`Cancel ${row.prescription_number}`}
              className="text-red-600 hover:text-red-700 hover:bg-red-50"
            />
          )}
        </div>
      ),
    },
  ];

  const statCards = stats
    ? [
        { label: 'Total', value: stats.total, icon: FileText, tone: 'blue' },
        { label: 'Pending', value: stats.pending, icon: Clock, tone: 'yellow' },
        { label: 'Part-dispensed', value: stats.partial, icon: AlertTriangle, tone: 'purple' },
        { label: 'Dispensed', value: stats.dispensed, icon: CheckCircle, tone: 'green' },
        { label: 'Past Valid Date', value: stats.expired, icon: Calendar, tone: 'orange' },
      ]
    : [];
  const TONES = {
    blue: ['bg-blue-50 border-blue-200', 'bg-blue-100', 'text-blue-600', 'text-blue-900'],
    yellow: ['bg-yellow-50 border-yellow-200', 'bg-yellow-100', 'text-yellow-600', 'text-yellow-900'],
    purple: ['bg-purple-50 border-purple-200', 'bg-purple-100', 'text-purple-600', 'text-purple-900'],
    green: ['bg-green-50 border-green-200', 'bg-green-100', 'text-green-600', 'text-green-900'],
    orange: ['bg-orange-50 border-orange-200', 'bg-orange-100', 'text-orange-600', 'text-orange-900'],
  };

  return (
    <div>
      <div className="mb-6 flex justify-between items-start">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Prescriptions</h1>
          <p className="text-slate-600 dark:text-slate-300 mt-1">Record prescriptions and dispense them at the till, checked by a pharmacist</p>
        </div>
        <div className="flex flex-wrap items-start gap-3">
          <ListBranchPicker {...listBranch} />
          <ExportButton
            fetchRows={prescriptionList.fetchAll}
            columns={[
              { key: 'prescription_number', header: 'Rx Number' },
              { key: 'customer_name', header: 'Customer' },
              { key: 'patient_name', header: 'Patient Name' },
              { key: 'patient_phone', header: 'Patient Phone' },
              { key: 'prescriber_name', header: 'Prescriber' },
              { key: 'prescriber_license', header: 'License No.' },
              { key: 'hospital_clinic', header: 'Hospital/Clinic' },
              { key: 'prescription_date', header: 'Written' },
              { key: 'valid_until', header: 'Valid Until' },
              { key: 'status', header: 'Status' },
              { key: 'item_count', header: 'Items' },
            ]}
            filename="prescriptions"
            sheetName="Prescriptions"
          />
          {canCreate && (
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
          )}
        </div>
      </div>
      {otherBranch && (
        <div className="mb-6">
          <OtherBranchNotice branch={otherBranch} what="prescriptions" />
        </div>
      )}

      {/* Stats Cards */}
      {stats && (
        <div className="grid grid-cols-1 md:grid-cols-5 gap-4 mb-6">
          {statCards.map(({ label, value, icon, tone }) => {
            const [card, iconBox, labelText, valueText] = TONES[tone];
            const CardIcon = icon;
            return (
              <Card key={label} className={card}>
                <div className="flex items-center gap-3">
                  <div className={`p-2 rounded-lg ${iconBox}`}>
                    <CardIcon className={`w-6 h-6 ${labelText}`} />
                  </div>
                  <div>
                    <p className={`text-sm ${labelText}`}>{label}</p>
                    <p className={`text-2xl font-bold ${valueText}`}>{Number(value) || 0}</p>
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {/* Filters */}
      <Card className="mb-6">
        <div className="flex flex-wrap gap-4 items-center">
          <div className="flex-1 min-w-[200px]">
            <Input
              placeholder="Search by Rx number, prescriber, or patient..."
              icon={Search}
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
            />
          </div>
          <div className="flex gap-2">
            {STATUS_FILTERS.map(([value, label]) => (
              <Button key={label} size="sm" variant={status === value ? 'primary' : 'outline'} onClick={() => setStatus(value)}>
                {label}
              </Button>
            ))}
          </div>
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
          <>
            <Table columns={columns} data={prescriptions} />
            <Pager {...prescriptionList.pagerProps} />
          </>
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
                label="Prescriber Phone"
                value={formData.prescriber_phone}
                onChange={(e) => setFormData({ ...formData, prescriber_phone: e.target.value })}
                placeholder="Optional"
              />
              <Input
                label="Prescription Date"
                type="date"
                max={localDay()}
                value={formData.prescription_date}
                onChange={(e) => setFormData({ ...formData, prescription_date: e.target.value })}
              />
              <Input
                label="Valid Until (optional)"
                type="date"
                min={localDay()}
                value={formData.valid_until}
                onChange={(e) => setFormData({ ...formData, valid_until: e.target.value })}
                helperText="After this day the till won't dispense it"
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
                  <SearchSelect
                    label="Product"
                    path="/products"
                    params={ACTIVE_BY_NAME}
                    placeholder="Search products..."
                    getOptionLabel={(p) => productLabel(p)}
                    value={newItem.product_id}
                    onChange={(e) => {
                      setNewItem({ ...newItem, product_id: e.target.value });
                      setNewItemProduct(e.target.item);
                    }}
                  />
                </div>
                <Input
                  label="Qty"
                  type="number"
                  min="1"
                  value={newItem.quantity}
                  onChange={(e) => setNewItem({ ...newItem, quantity: e.target.value })}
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
                        <p className="font-medium flex items-center gap-2">
                          {item.product_name}
                          <MedicineClassBadge product={item} />
                        </p>
                        <p className="text-sm text-slate-500">
                          Qty: {item.quantity}{item.dosage ? ` | ${item.dosage}` : ''}{item.frequency ? ` | ${item.frequency}` : ''}
                        </p>
                      </div>
                      <Button
                        size="sm"
                        variant="ghost"
                        icon={Trash2}
                        onClick={() => removeItemFromPrescription(index)}
                        className="text-red-600"
                        title={`Remove ${item.product_name}`}
                      />
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* The paper prescription: photos or scans of its pages (optional) */}
          <div>
            <h4 className="font-medium text-slate-900 dark:text-white mb-2">Scanned Prescription (optional)</h4>
            <PendingScanPages pages={pendingPages} onChange={setPendingPages} label="Prescription" />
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
                  Written {formatDay(selectedPrescription.prescription_date || selectedPrescription.created_at)}
                  {selectedPrescription.valid_until ? ` · valid until ${formatDay(selectedPrescription.valid_until)}` : ''}
                </p>
              </div>
              {statusBadge(selectedPrescription)}
            </div>

            {selectedPrescription.status === 'cancelled' && (
              <div className="p-3 rounded-lg bg-red-50 text-red-700 text-sm">
                Cancelled {formatDateTime(selectedPrescription.cancelled_at)}: {selectedPrescription.cancel_reason}
              </div>
            )}
            {selectedPrescription.is_expired && (
              <div className="p-3 rounded-lg bg-orange-50 text-orange-700 text-sm">
                This prescription is past its valid-until date, so the till won&apos;t dispense it.
              </div>
            )}

            <div className="grid grid-cols-2 gap-4">
              <div className="p-4 bg-slate-50 dark:bg-slate-800 rounded-lg">
                <h5 className="font-medium text-slate-900 dark:text-white mb-2">Patient</h5>
                <p>{patientName(selectedPrescription)}</p>
                <p className="text-sm text-slate-500">{patientPhone(selectedPrescription)}</p>
              </div>
              <div className="p-4 bg-slate-50 dark:bg-slate-800 rounded-lg">
                <h5 className="font-medium text-slate-900 dark:text-white mb-2">Prescriber</h5>
                <p>{selectedPrescription.prescriber_name || '-'}</p>
                <p className="text-sm text-slate-500">
                  {[selectedPrescription.hospital_clinic, selectedPrescription.prescriber_license].filter(Boolean).join(' · ') || '-'}
                </p>
              </div>
            </div>

            <div>
              <h5 className="font-medium text-slate-900 dark:text-white mb-2">Scanned Prescription</h5>
              <ScanPages
                entityType="prescription"
                entityId={selectedPrescription.id}
                label={`Prescription ${selectedPrescription.prescription_number}`}
                canAdd={(canCreate || canEdit) && selectedPrescription.status !== 'cancelled'}
                canRemove={(canCreate || canEdit) && selectedPrescription.status === 'pending'}
                lockedHint={selectedPrescription.status === 'pending' ? null : 'Kept as the record: pages can be added but not removed once anything is dispensed.'}
                onCountChange={onScanCountChange}
              />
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
                  <div key={item.id} className="p-3 flex justify-between items-start gap-4">
                    <div>
                      <p className="font-medium flex items-center gap-2">
                        {item.product_name}
                        <MedicineClassBadge product={item} />
                      </p>
                      <p className="text-sm text-slate-500">
                        {[item.dosage, item.frequency, item.duration].filter(Boolean).join(' | ') || '-'}
                      </p>
                      {item.notes && <p className="text-sm text-slate-600 dark:text-slate-300 mt-1">{item.notes}</p>}
                    </div>
                    <div className="text-right text-sm whitespace-nowrap">
                      <p className="font-medium">{item.quantity_dispensed} of {item.quantity} dispensed</p>
                      <p className={item.quantity_left > 0 ? 'text-amber-600' : 'text-green-600'}>
                        {item.quantity_left > 0 ? `${item.quantity_left} left` : 'Done'}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div>
              <h5 className="font-medium text-slate-900 dark:text-white mb-3">Dispensed</h5>
              {selectedPrescription.dispensings?.length ? (
                <div className="border rounded-lg divide-y text-sm">
                  {selectedPrescription.dispensings.map((sale) => (
                    <div key={sale.id} className="p-3 flex justify-between gap-4">
                      <span className="font-mono">{sale.sale_number}</span>
                      <span className="text-slate-500">{formatDateTime(sale.sale_date)}</span>
                      <span>Sold by {sale.sold_by || '-'}, checked by {sale.checked_by || '-'}</span>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-sm text-slate-500">Nothing dispensed yet.</p>
              )}
            </div>

            <div className="flex justify-end gap-3 pt-4 border-t">
              {canEdit && ['pending', 'partial'].includes(selectedPrescription.status) && (
                <Button variant="outline" icon={XCircle} onClick={() => openCancelModal(selectedPrescription)}>
                  Cancel Prescription
                </Button>
              )}
              {canUseTill && canDispense(selectedPrescription) && (
                <Button variant="primary" icon={Pill} onClick={() => dispenseAtTill(selectedPrescription)}>
                  Dispense at the Till
                </Button>
              )}
              <Button variant="ghost" onClick={() => { setShowViewModal(false); setSelectedPrescription(null); }}>
                Close
              </Button>
            </div>
          </div>
        )}
      </Modal>

      {/* Cancel Modal */}
      <Modal
        isOpen={showCancelModal}
        onClose={() => { setShowCancelModal(false); setCancelReason(''); }}
        title="Cancel Prescription"
        size="sm"
      >
        <div className="space-y-4">
          <div className="text-center">
            <div className="mx-auto w-12 h-12 bg-red-100 rounded-full flex items-center justify-center mb-4">
              <XCircle className="w-6 h-6 text-red-600" />
            </div>
            <p className="text-slate-600 dark:text-slate-300">
              Cancel prescription <span className="font-bold">{selectedPrescription?.prescription_number}</span>? The till
              won&apos;t dispense it any more; anything already dispensed stays recorded.
            </p>
          </div>
          <Input
            label="Reason"
            value={cancelReason}
            onChange={(e) => setCancelReason(e.target.value)}
            placeholder="e.g. The doctor changed the medicine"
            required
          />
          <div className="flex justify-end gap-3 pt-4 border-t">
            <Button variant="ghost" onClick={() => { setShowCancelModal(false); setCancelReason(''); }}>
              Back
            </Button>
            <Button variant="danger" onClick={handleCancel} disabled={saving}>
              {saving ? 'Cancelling...' : 'Cancel Prescription'}
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
};
