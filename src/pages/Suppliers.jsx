import React, { useState, useEffect } from 'react';
import { Card, Input, Button, Modal, Badge, Table, Select, ExportButton } from '@/components/common';
import {
  Search,
  Plus,
  Edit,
  Trash2,
  Eye,
  Phone,
  Mail,
  MapPin,
  Building2,
  User,
  Package,
  DollarSign,
  Calendar,
  RefreshCw,
  FileText,
  TruckIcon,
} from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import {
  getSuppliers,
  createSupplier,
  updateSupplier,
  deleteSupplier,
  toggleSupplierStatus,
  getSupplierPurchaseHistory,
  getSupplierStats,
} from '@/services/suppliers';
import { formatCurrency } from '@/services/receipt';
import { useFormValidation } from '@/hooks/useFormValidation';
import { CommonSchemas } from '@/utils/validation';
import toast from 'react-hot-toast';

export const Suppliers = () => {
  const { userId, organizationId, branchId } = useAuth();
  const [suppliers, setSuppliers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const [showInactive, setShowInactive] = useState(false);

  // Modal states
  const [showAddModal, setShowAddModal] = useState(false);
  const [showEditModal, setShowEditModal] = useState(false);
  const [showViewModal, setShowViewModal] = useState(false);
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [selectedSupplier, setSelectedSupplier] = useState(null);
  const [supplierStats, setSupplierStats] = useState(null);
  const [purchaseHistory, setPurchaseHistory] = useState([]);

  const [saving, setSaving] = useState(false);

  // Add Supplier form validation
  const addSupplierValidation = useFormValidation(
    {
      name: '',
      contact_person: '',
      phone: '',
      email: '',
      address: '',
      payment_terms: '',
      notes: '',
    },
    CommonSchemas.supplier,
    async (formValues) => {
      setSaving(true);
      try {
        await createSupplier(organizationId, formValues, userId, branchId);
        toast.success('Supplier added successfully');
        setShowAddModal(false);
        addSupplierValidation.resetForm();
        loadSuppliers();
      } catch (error) {
        console.error('Error adding supplier:', error);
        toast.error(error.message || 'Failed to add supplier');
      } finally {
        setSaving(false);
      }
    }
  );

  // Edit Supplier form validation
  const editSupplierValidation = useFormValidation(
    {
      name: '',
      contact_person: '',
      phone: '',
      email: '',
      address: '',
      payment_terms: '',
      notes: '',
    },
    CommonSchemas.supplier,
    async (formValues) => {
      if (!selectedSupplier?.id) {
        console.error('No supplier selected or missing ID');
        toast.error('No supplier selected');
        return;
      }

      setSaving(true);
      try {
        await updateSupplier(selectedSupplier.id, formValues, userId, branchId);
        toast.success('Supplier updated successfully');
        setShowEditModal(false);
        editSupplierValidation.resetForm();
        setSelectedSupplier(null);
        await loadSuppliers();
      } catch (error) {
        console.error('Error updating supplier:', error);
        toast.error(error.message || 'Failed to update supplier');
      } finally {
        setSaving(false);
      }
    }
  );

  useEffect(() => {
    if (organizationId) {
      loadSuppliers();
    }
  }, [organizationId, showInactive]);

  useEffect(() => {
    if (!organizationId) return;
    const timeoutId = setTimeout(() => {
      loadSuppliers();
    }, 300);
    return () => clearTimeout(timeoutId);
  }, [searchTerm]);

  const loadSuppliers = async () => {
    try {
      setLoading(true);
      const data = await getSuppliers(organizationId, {
        searchTerm,
        includeInactive: showInactive,
      });
      setSuppliers(data);
    } catch (error) {
      console.error('Error loading suppliers:', error);
      toast.error('Failed to load suppliers');
    } finally {
      setLoading(false);
    }
  };

  const handleDeleteSupplier = async () => {
    console.log('handleDeleteSupplier called', { selectedSupplier, userId, branchId });

    if (!selectedSupplier?.id) {
      console.error('No supplier selected or missing ID');
      toast.error('No supplier selected');
      return;
    }

    setSaving(true);
    try {
      console.log('Calling deleteSupplier with:', {
        supplierId: selectedSupplier.id,
        userId,
        branchId
      });

      await deleteSupplier(selectedSupplier.id, userId, branchId);

      console.log('Supplier deleted successfully');
      toast.success('Supplier deactivated successfully');
      setShowDeleteModal(false);
      setSelectedSupplier(null);
      await loadSuppliers();
    } catch (error) {
      console.error('Error deleting supplier:', error);
      toast.error(error.message || 'Failed to delete supplier');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleStatus = async (supplier) => {
    try {
      const newStatus = await toggleSupplierStatus(supplier.id, userId, branchId);
      toast.success(`Supplier ${newStatus === 1 ? 'activated' : 'deactivated'} successfully`);
      loadSuppliers();
    } catch (error) {
      console.error('Error toggling supplier status:', error);
      toast.error('Failed to update supplier status');
    }
  };

  const openEditModal = (supplier) => {
    console.log('openEditModal called with supplier:', supplier);
    setSelectedSupplier(supplier);
    editSupplierValidation.setValues({
      name: supplier.name || '',
      contact_person: supplier.contact_person || '',
      phone: supplier.phone || '',
      email: supplier.email || '',
      address: supplier.address || '',
      payment_terms: supplier.payment_terms || '',
      notes: supplier.notes || '',
    });
    setShowEditModal(true);
    console.log('Edit modal should now be open');
  };

  const openViewModal = async (supplier) => {
    setSelectedSupplier(supplier);
    setShowViewModal(true);

    try {
      const [stats, history] = await Promise.all([
        getSupplierStats(supplier.id, branchId),
        getSupplierPurchaseHistory(supplier.id, branchId),
      ]);
      setSupplierStats(stats);
      setPurchaseHistory(history);
    } catch (error) {
      console.error('Error loading supplier details:', error);
    }
  };

  const openDeleteModal = (supplier) => {
    console.log('openDeleteModal called with supplier:', supplier);
    setSelectedSupplier(supplier);
    setShowDeleteModal(true);
    console.log('Delete modal should now be open');
  };

  const columns = [
    {
      header: 'Supplier',
      accessor: 'name',
      render: (row) => (
        <div className="flex items-center gap-3">
          <div className={`w-10 h-10 rounded-full flex items-center justify-center ${
            row.is_active !== 0 ? 'bg-blue-100 dark:bg-blue-900' : 'bg-slate-100 dark:bg-slate-800'
          }`}>
            <Building2 className={`w-5 h-5 ${
              row.is_active !== 0 ? 'text-blue-600 dark:text-blue-400' : 'text-slate-400'
            }`} />
          </div>
          <div>
            <p className={`font-medium ${
              row.is_active !== 0 ? 'text-slate-900 dark:text-white' : 'text-slate-400'
            }`}>
              {row.name}
            </p>
            {row.contact_person && (
              <p className="text-sm text-slate-500">{row.contact_person}</p>
            )}
          </div>
        </div>
      ),
    },
    {
      header: 'Contact',
      accessor: 'phone',
      render: (row) => (
        <div className="text-sm">
          {row.phone && (
            <div className="flex items-center gap-1 text-slate-600 dark:text-slate-300 dark:text-slate-400">
              <Phone className="w-3 h-3" />
              {row.phone}
            </div>
          )}
          {row.email && (
            <div className="flex items-center gap-1 text-slate-500">
              <Mail className="w-3 h-3" />
              {row.email}
            </div>
          )}
          {!row.phone && !row.email && (
            <span className="text-slate-400">-</span>
          )}
        </div>
      ),
    },
    {
      header: 'Address',
      accessor: 'address',
      render: (row) => (
        <span className="text-slate-600 dark:text-slate-300 dark:text-slate-400 truncate max-w-[200px] block">
          {row.address || '-'}
        </span>
      ),
    },
    {
      header: 'Status',
      accessor: 'is_active',
      render: (row) => (
        <Badge variant={row.is_active !== 0 ? 'success' : 'default'}>
          {row.is_active !== 0 ? 'Active' : 'Inactive'}
        </Badge>
      ),
    },
    {
      header: 'Actions',
      accessor: 'actions',
      render: (row) => (
        <div className="flex gap-1">
          <Button
            size="sm"
            variant="ghost"
            icon={Eye}
            onClick={() => openViewModal(row)}
            title="View Details"
          />
          <Button
            size="sm"
            variant="ghost"
            icon={Edit}
            onClick={() => openEditModal(row)}
            title="Edit"
          />
          {row.is_active !== 0 ? (
            <Button
              size="sm"
              variant="ghost"
              icon={Trash2}
              onClick={() => openDeleteModal(row)}
              title="Deactivate"
              className="text-red-600 hover:text-red-700 hover:bg-red-50 dark:hover:bg-red-900/20"
            />
          ) : (
            <Button
              size="sm"
              variant="ghost"
              icon={RefreshCw}
              onClick={() => handleToggleStatus(row)}
              title="Reactivate"
              className="text-green-600 hover:text-green-700 hover:bg-green-50 dark:hover:bg-green-900/20"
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
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Suppliers</h1>
          <p className="text-slate-600 dark:text-slate-300 dark:text-slate-400 mt-1">Manage your supplier database</p>
        </div>
        <div className="flex gap-3">
          <ExportButton
            data={suppliers}
            columns={[
              { key: 'name', header: 'Supplier Name' },
              { key: 'contact_person', header: 'Contact Person' },
              { key: 'phone', header: 'Phone' },
              { key: 'email', header: 'Email' },
              { key: 'address', header: 'Address' },
              { key: 'payment_terms', header: 'Payment Terms' },
              { key: 'notes', header: 'Notes' },
              { key: 'created_at', header: 'Added Date' },
            ]}
            filename="suppliers"
            sheetName="Suppliers"
          />
          <Button
            variant="primary"
            icon={Plus}
            onClick={() => {
              addSupplierValidation.resetForm();
              setShowAddModal(true);
            }}
          >
            Add Supplier
          </Button>
        </div>
      </div>

      {/* Stats Cards */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mb-6">
        <Card className="bg-blue-50 dark:bg-blue-900/20 border-blue-200 dark:border-blue-800">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-blue-100 dark:bg-blue-900 rounded-lg">
              <Building2 className="w-6 h-6 text-blue-600 dark:text-blue-400" />
            </div>
            <div>
              <p className="text-sm text-blue-600 dark:text-blue-400">Total Suppliers</p>
              <p className="text-2xl font-bold text-blue-900 dark:text-blue-100">{suppliers.length}</p>
            </div>
          </div>
        </Card>
        <Card className="bg-green-50 dark:bg-green-900/20 border-green-200 dark:border-green-800">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-green-100 dark:bg-green-900 rounded-lg">
              <TruckIcon className="w-6 h-6 text-green-600 dark:text-green-400" />
            </div>
            <div>
              <p className="text-sm text-green-600 dark:text-green-400">Active Suppliers</p>
              <p className="text-2xl font-bold text-green-900 dark:text-green-100">
                {suppliers.filter(s => s.is_active !== 0).length}
              </p>
            </div>
          </div>
        </Card>
        <Card className="bg-purple-50 dark:bg-purple-900/20 border-purple-200 dark:border-purple-800">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-purple-100 dark:bg-purple-900 rounded-lg">
              <Phone className="w-6 h-6 text-purple-600 dark:text-purple-400" />
            </div>
            <div>
              <p className="text-sm text-purple-600 dark:text-purple-400">With Contact Info</p>
              <p className="text-2xl font-bold text-purple-900 dark:text-purple-100">
                {suppliers.filter(s => s.phone || s.email).length}
              </p>
            </div>
          </div>
        </Card>
        <Card className="bg-orange-50 dark:bg-orange-900/20 border-orange-200 dark:border-orange-800">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-orange-100 dark:bg-orange-900 rounded-lg">
              <Calendar className="w-6 h-6 text-orange-600 dark:text-orange-400" />
            </div>
            <div>
              <p className="text-sm text-orange-600 dark:text-orange-400">Added This Month</p>
              <p className="text-2xl font-bold text-orange-900 dark:text-orange-100">
                {suppliers.filter(s => {
                  const monthAgo = new Date();
                  monthAgo.setDate(monthAgo.getDate() - 30);
                  return new Date(s.created_at) > monthAgo;
                }).length}
              </p>
            </div>
          </div>
        </Card>
      </div>

      {/* Search and Filters */}
      <Card className="mb-6">
        <div className="flex gap-4 items-center">
          <div className="flex-1">
            <Input
              placeholder="Search by name, contact person, phone, or email..."
              icon={Search}
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
            />
          </div>
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={showInactive}
              onChange={(e) => setShowInactive(e.target.checked)}
              className="w-4 h-4 text-blue-600 rounded border-slate-300 focus:ring-blue-500"
            />
            <span className="text-sm text-slate-600 dark:text-slate-300 dark:text-slate-400">Show inactive</span>
          </label>
          <Button
            variant="ghost"
            icon={RefreshCw}
            onClick={loadSuppliers}
            title="Refresh"
          />
        </div>
      </Card>

      {/* Suppliers Table */}
      <Card>
        {loading ? (
          <div className="text-center py-12">
            <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-blue-600 mx-auto"></div>
            <p className="mt-4 text-slate-600 dark:text-slate-300 dark:text-slate-400">Loading suppliers...</p>
          </div>
        ) : suppliers.length === 0 ? (
          <div className="text-center py-12">
            <Building2 className="w-12 h-12 text-slate-400 mx-auto mb-4" />
            <p className="text-slate-600 dark:text-slate-300 dark:text-slate-400">No suppliers found</p>
            <p className="text-sm text-slate-500 mt-1">
              {searchTerm ? 'Try a different search term' : 'Add your first supplier to get started'}
            </p>
          </div>
        ) : (
          <Table
            columns={columns}
            data={suppliers}
            emptyMessage="No suppliers found"
          />
        )}
      </Card>

      {/* Add Supplier Modal */}
      <Modal
        isOpen={showAddModal}
        onClose={() => {
          setShowAddModal(false);
          addSupplierValidation.resetForm();
        }}
        title="Add New Supplier"
        size="lg"
      >
        <form onSubmit={addSupplierValidation.handleSubmit} className="space-y-4">
          <div className="grid grid-cols-2 gap-4">
            <Input
              label="Supplier Name"
              placeholder="Enter supplier/company name"
              {...addSupplierValidation.getFieldProps('name')}
              required
              icon={Building2}
            />
            <Input
              label="Contact Person"
              placeholder="Enter contact person name"
              {...addSupplierValidation.getFieldProps('contact_person')}
              icon={User}
            />
          </div>
          <div className="grid grid-cols-2 gap-4">
            <Input
              label="Phone Number"
              placeholder="Enter phone number"
              {...addSupplierValidation.getFieldProps('phone')}
              icon={Phone}
              required
              helperText="Ghana format (e.g., 0244123456)"
            />
            <Input
              label="Email"
              type="email"
              placeholder="Enter email address"
              {...addSupplierValidation.getFieldProps('email')}
              icon={Mail}
            />
          </div>
          <Input
            label="Address"
            placeholder="Enter full address"
            {...addSupplierValidation.getFieldProps('address')}
            icon={MapPin}
          />
          <div className="grid grid-cols-2 gap-4">
            <Input
              label="Payment Terms"
              placeholder="e.g., Net 30, COD"
              {...addSupplierValidation.getFieldProps('payment_terms')}
              icon={FileText}
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
              Notes
            </label>
            <textarea
              className="w-full px-3 py-2 border border-slate-300 dark:border-slate-600 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 bg-white dark:bg-slate-800 text-slate-900 dark:text-white"
              rows={3}
              placeholder="Additional notes about the supplier..."
              name="notes"
              value={addSupplierValidation.values.notes}
              onChange={addSupplierValidation.handleChange}
              onBlur={addSupplierValidation.handleBlur}
            />
            {addSupplierValidation.touched.notes && addSupplierValidation.errors.notes && (
              <p className="mt-1 text-sm text-red-600">{addSupplierValidation.errors.notes}</p>
            )}
          </div>
          <div className="flex justify-end gap-3 pt-4 border-t dark:border-slate-700">
            <Button
              variant="ghost"
              type="button"
              onClick={() => {
                setShowAddModal(false);
                addSupplierValidation.resetForm();
              }}
            >
              Cancel
            </Button>
            <Button variant="primary" type="submit" disabled={saving || addSupplierValidation.isSubmitting}>
              {saving || addSupplierValidation.isSubmitting ? 'Adding...' : 'Add Supplier'}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Edit Supplier Modal */}
      <Modal
        isOpen={showEditModal}
        onClose={() => {
          setShowEditModal(false);
          editSupplierValidation.resetForm();
          setSelectedSupplier(null);
        }}
        title="Edit Supplier"
        size="lg"
      >
        <form onSubmit={editSupplierValidation.handleSubmit} className="space-y-4">
          <div className="grid grid-cols-2 gap-4">
            <Input
              label="Supplier Name"
              placeholder="Enter supplier/company name"
              {...editSupplierValidation.getFieldProps('name')}
              required
              icon={Building2}
            />
            <Input
              label="Contact Person"
              placeholder="Enter contact person name"
              {...editSupplierValidation.getFieldProps('contact_person')}
              icon={User}
            />
          </div>
          <div className="grid grid-cols-2 gap-4">
            <Input
              label="Phone Number"
              placeholder="Enter phone number"
              {...editSupplierValidation.getFieldProps('phone')}
              icon={Phone}
              required
              helperText="Ghana format (e.g., 0244123456)"
            />
            <Input
              label="Email"
              type="email"
              placeholder="Enter email address"
              {...editSupplierValidation.getFieldProps('email')}
              icon={Mail}
            />
          </div>
          <Input
            label="Address"
            placeholder="Enter full address"
            {...editSupplierValidation.getFieldProps('address')}
            icon={MapPin}
          />
          <div className="grid grid-cols-2 gap-4">
            <Input
              label="Payment Terms"
              placeholder="e.g., Net 30, COD"
              {...editSupplierValidation.getFieldProps('payment_terms')}
              icon={FileText}
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
              Notes
            </label>
            <textarea
              className="w-full px-3 py-2 border border-slate-300 dark:border-slate-600 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 bg-white dark:bg-slate-800 text-slate-900 dark:text-white"
              rows={3}
              placeholder="Additional notes about the supplier..."
              name="notes"
              value={editSupplierValidation.values.notes}
              onChange={editSupplierValidation.handleChange}
              onBlur={editSupplierValidation.handleBlur}
            />
            {editSupplierValidation.touched.notes && editSupplierValidation.errors.notes && (
              <p className="mt-1 text-sm text-red-600">{editSupplierValidation.errors.notes}</p>
            )}
          </div>
          <div className="flex justify-end gap-3 pt-4 border-t dark:border-slate-700">
            <Button
              variant="ghost"
              type="button"
              onClick={() => {
                setShowEditModal(false);
                editSupplierValidation.resetForm();
                setSelectedSupplier(null);
              }}
            >
              Cancel
            </Button>
            <Button variant="primary" type="submit" disabled={saving || editSupplierValidation.isSubmitting}>
              {saving || editSupplierValidation.isSubmitting ? 'Saving...' : 'Save Changes'}
            </Button>
          </div>
        </form>
      </Modal>

      {/* View Supplier Modal */}
      <Modal
        isOpen={showViewModal}
        onClose={() => {
          setShowViewModal(false);
          setSelectedSupplier(null);
          setSupplierStats(null);
          setPurchaseHistory([]);
        }}
        title="Supplier Details"
        size="lg"
      >
        {selectedSupplier && (
          <div className="space-y-6">
            {/* Supplier Info */}
            <div className="flex items-start gap-4">
              <div className={`w-16 h-16 rounded-full flex items-center justify-center ${
                selectedSupplier.is_active !== 0 ? 'bg-blue-100 dark:bg-blue-900' : 'bg-slate-100 dark:bg-slate-800'
              }`}>
                <Building2 className={`w-8 h-8 ${
                  selectedSupplier.is_active !== 0 ? 'text-blue-600 dark:text-blue-400' : 'text-slate-400'
                }`} />
              </div>
              <div className="flex-1">
                <h3 className="text-xl font-bold text-slate-900 dark:text-white">
                  {selectedSupplier.name}
                </h3>
                {selectedSupplier.contact_person && (
                  <p className="text-slate-500 flex items-center gap-1">
                    <User className="w-4 h-4" />
                    {selectedSupplier.contact_person}
                  </p>
                )}
                <Badge
                  variant={selectedSupplier.is_active !== 0 ? 'success' : 'default'}
                  className="mt-2"
                >
                  {selectedSupplier.is_active !== 0 ? 'Active' : 'Inactive'}
                </Badge>
              </div>
            </div>

            {/* Contact Info */}
            <div className="grid grid-cols-2 gap-4">
              <div className="p-3 bg-slate-50 dark:bg-slate-800 rounded-lg">
                <div className="flex items-center gap-2 text-slate-500 mb-1">
                  <Phone className="w-4 h-4" />
                  <span className="text-sm">Phone</span>
                </div>
                <p className="font-medium text-slate-900 dark:text-white">
                  {selectedSupplier.phone || 'Not provided'}
                </p>
              </div>
              <div className="p-3 bg-slate-50 dark:bg-slate-800 rounded-lg">
                <div className="flex items-center gap-2 text-slate-500 mb-1">
                  <Mail className="w-4 h-4" />
                  <span className="text-sm">Email</span>
                </div>
                <p className="font-medium text-slate-900 dark:text-white">
                  {selectedSupplier.email || 'Not provided'}
                </p>
              </div>
            </div>

            {selectedSupplier.address && (
              <div className="p-3 bg-slate-50 dark:bg-slate-800 rounded-lg">
                <div className="flex items-center gap-2 text-slate-500 mb-1">
                  <MapPin className="w-4 h-4" />
                  <span className="text-sm">Address</span>
                </div>
                <p className="font-medium text-slate-900 dark:text-white">
                  {selectedSupplier.address}
                </p>
              </div>
            )}

            {selectedSupplier.payment_terms && (
              <div className="p-3 bg-blue-50 dark:bg-blue-900/20 rounded-lg">
                <div className="flex items-center gap-2 text-blue-600 dark:text-blue-400 mb-1">
                  <FileText className="w-4 h-4" />
                  <span className="text-sm">Payment Terms</span>
                </div>
                <p className="font-medium text-blue-900 dark:text-blue-100">
                  {selectedSupplier.payment_terms}
                </p>
              </div>
            )}

            {/* Stats */}
            {supplierStats && (
              <div className="grid grid-cols-4 gap-4">
                <div className="text-center p-3 bg-green-50 dark:bg-green-900/20 rounded-lg">
                  <p className="text-xs text-green-600 dark:text-green-400">Total Purchases</p>
                  <p className="text-lg font-bold text-green-900 dark:text-green-100">
                    {supplierStats.totalPurchases}
                  </p>
                </div>
                <div className="text-center p-3 bg-blue-50 dark:bg-blue-900/20 rounded-lg">
                  <p className="text-xs text-blue-600 dark:text-blue-400">Total Value</p>
                  <p className="text-lg font-bold text-blue-900 dark:text-blue-100">
                    {formatCurrency(supplierStats.totalValue)}
                  </p>
                </div>
                <div className="text-center p-3 bg-purple-50 dark:bg-purple-900/20 rounded-lg">
                  <p className="text-xs text-purple-600 dark:text-purple-400">Products</p>
                  <p className="text-lg font-bold text-purple-900 dark:text-purple-100">
                    {supplierStats.uniqueProducts}
                  </p>
                </div>
                <div className="text-center p-3 bg-orange-50 dark:bg-orange-900/20 rounded-lg">
                  <p className="text-xs text-orange-600 dark:text-orange-400">Last Purchase</p>
                  <p className="text-lg font-bold text-orange-900 dark:text-orange-100">
                    {supplierStats.lastPurchase
                      ? new Date(supplierStats.lastPurchase).toLocaleDateString()
                      : 'Never'}
                  </p>
                </div>
              </div>
            )}

            {/* Purchase History */}
            <div>
              <h4 className="font-medium text-slate-900 dark:text-white mb-3">Purchase History</h4>
              {purchaseHistory.length > 0 ? (
                <div className="space-y-3 max-h-60 overflow-y-auto">
                  {purchaseHistory.slice(0, 10).map((record) => (
                    <div
                      key={record.id}
                      className="p-3 border border-slate-200 dark:border-slate-700 rounded-lg"
                    >
                      <div className="flex justify-between items-start">
                        <div>
                          <p className="font-medium text-slate-900 dark:text-white">
                            {record.product_name}
                          </p>
                          <p className="text-sm text-slate-500">
                            Batch: {record.batch_number || 'N/A'} | Qty: {record.quantity_in_stock}
                          </p>
                          <p className="text-xs text-slate-400">
                            {record.date_received
                              ? new Date(record.date_received).toLocaleDateString()
                              : new Date(record.created_at).toLocaleDateString()}
                          </p>
                        </div>
                        <span className="font-bold text-green-600 dark:text-green-400">
                          {formatCurrency((record.cost_price || 0) * (record.quantity_in_stock || 0))}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-slate-500 text-center py-4">No purchase history</p>
              )}
            </div>

            {/* Notes */}
            {selectedSupplier.notes && (
              <div className="p-3 bg-slate-50 dark:bg-slate-800 rounded-lg">
                <p className="text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">Notes</p>
                <p className="text-slate-600 dark:text-slate-300 dark:text-slate-400">{selectedSupplier.notes}</p>
              </div>
            )}

            <div className="flex justify-end pt-4 border-t dark:border-slate-700">
              <Button
                variant="ghost"
                onClick={() => {
                  setShowViewModal(false);
                  setSelectedSupplier(null);
                  setSupplierStats(null);
                  setPurchaseHistory([]);
                }}
              >
                Close
              </Button>
            </div>
          </div>
        )}
      </Modal>

      {/* Delete Confirmation Modal */}
      <Modal
        isOpen={showDeleteModal}
        onClose={() => {
          setShowDeleteModal(false);
          setSelectedSupplier(null);
        }}
        title="Deactivate Supplier"
        size="sm"
      >
        <div className="space-y-4">
          <div className="text-center">
            <div className="mx-auto w-12 h-12 bg-red-100 dark:bg-red-900/30 rounded-full flex items-center justify-center mb-4">
              <Trash2 className="w-6 h-6 text-red-600 dark:text-red-400" />
            </div>
            <p className="text-slate-600 dark:text-slate-300 dark:text-slate-400">
              Are you sure you want to deactivate{' '}
              <span className="font-bold">{selectedSupplier?.name}</span>?
            </p>
            <p className="text-sm text-slate-500 mt-2">
              You can reactivate this supplier later if needed.
            </p>
          </div>
          <div className="flex justify-end gap-3 pt-4 border-t dark:border-slate-700">
            <Button
              variant="ghost"
              onClick={() => {
                setShowDeleteModal(false);
                setSelectedSupplier(null);
              }}
            >
              Cancel
            </Button>
            <Button variant="danger" onClick={handleDeleteSupplier} disabled={saving}>
              {saving ? 'Deactivating...' : 'Deactivate'}
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
};
