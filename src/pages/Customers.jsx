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
  User,
  Calendar,
  ShoppingBag,
  DollarSign,
  X,
} from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { useServerList } from '@/hooks/useServerList';
import { Pager } from '@/components/common/Pager';
import api from '@/api/client';
import {
  createCustomer,
  updateCustomer,
  deleteCustomer,
  getCustomerPurchaseHistory,
  getCustomerStats,
  getCustomerCredit,
} from '@/services/customers';
import { formatCurrency } from '@/services/receipt';
import { useFormValidation } from '@/hooks/useFormValidation';
import { CommonSchemas } from '@/utils/validation';
import toast from 'react-hot-toast';

export const Customers = () => {
  const { userId, organizationId, branchId } = useAuth();
  // One page of active customers from the server, by name; the search
  // (name, phone, email) runs there too
  const customerList = useServerList('/customers', {
    params: { status: 'active', sort: 'name' },
    enabled: Boolean(organizationId),
  });
  const { rows: customers, loading, searchTerm, setSearchTerm } = customerList;
  const [summary, setSummary] = useState(null);

  // Modal states
  const [showAddModal, setShowAddModal] = useState(false);
  const [showEditModal, setShowEditModal] = useState(false);
  const [showViewModal, setShowViewModal] = useState(false);
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [selectedCustomer, setSelectedCustomer] = useState(null);
  const [customerStats, setCustomerStats] = useState(null);
  const [purchaseHistory, setPurchaseHistory] = useState([]);
  // The viewed customer's store credit: { balance, entries } or null
  const [customerCredit, setCustomerCredit] = useState(null);

  const [saving, setSaving] = useState(false);

  // Add Customer form validation
  const addCustomerValidation = useFormValidation(
    {
      full_name: '',
      phone: '',
      email: '',
      address: '',
      date_of_birth: '',
      gender: '',
      allergies: '',
      medical_conditions: '',
      notes: '',
    },
    CommonSchemas.customer,
    async (formValues) => {
      setSaving(true);
      try {
        await createCustomer(organizationId, formValues, userId, branchId);
        toast.success('Customer added successfully');
        setShowAddModal(false);
        addCustomerValidation.resetForm();
        loadCustomers();
      } catch (error) {
        console.error('Error adding customer:', error);
        toast.error('Failed to add customer');
      } finally {
        setSaving(false);
      }
    }
  );

  // Edit Customer form validation
  const editCustomerValidation = useFormValidation(
    {
      full_name: '',
      phone: '',
      email: '',
      address: '',
      date_of_birth: '',
      gender: '',
      allergies: '',
      medical_conditions: '',
      notes: '',
    },
    CommonSchemas.customer,
    async (formValues) => {
      if (!selectedCustomer?.id) {
        console.error('No customer selected or missing ID');
        toast.error('No customer selected');
        return;
      }

      setSaving(true);
      try {
        await updateCustomer(selectedCustomer.id, formValues, userId, branchId);
        toast.success('Customer updated successfully');
        setShowEditModal(false);
        editCustomerValidation.resetForm();
        setSelectedCustomer(null);
        await loadCustomers();
      } catch (error) {
        console.error('Error updating customer:', error);
        toast.error(error.message || 'Failed to update customer');
      } finally {
        setSaving(false);
      }
    }
  );

  // The cards count every active customer on the server
  const loadSummary = async () => {
    try {
      const response = await api.get('/customers/summary');
      setSummary(response.data || null);
    } catch (error) {
      console.error('Error loading the customer totals:', error);
      setSummary(null);
    }
  };

  useEffect(() => {
    if (organizationId) loadSummary();
  }, [organizationId]);

  useEffect(() => {
    if (customerList.error) toast.error(customerList.error.message || 'Failed to load customers');
  }, [customerList.error]);

  // After adding, editing or deleting a customer
  const loadCustomers = () => Promise.all([customerList.reload(), loadSummary()]);


  const handleDeleteCustomer = async () => {
    console.log('handleDeleteCustomer called', { selectedCustomer, userId, branchId });

    if (!selectedCustomer?.id) {
      console.error('No customer selected or missing ID');
      toast.error('No customer selected');
      return;
    }

    setSaving(true);
    try {
      console.log('Calling deleteCustomer with:', {
        customerId: selectedCustomer.id,
        userId,
        branchId
      });

      await deleteCustomer(selectedCustomer.id, userId, branchId);

      console.log('Customer deleted successfully');
      toast.success('Customer deleted successfully');
      setShowDeleteModal(false);
      setSelectedCustomer(null);
      await loadCustomers();
    } catch (error) {
      console.error('Error deleting customer:', error);
      toast.error(error.message || 'Failed to delete customer');
    } finally {
      setSaving(false);
    }
  };

  const openEditModal = (customer) => {
    console.log('openEditModal called with customer:', customer);
    setSelectedCustomer(customer);
    editCustomerValidation.setValues({
      full_name: customer.full_name || '',
      phone: customer.phone || '',
      email: customer.email || '',
      address: customer.address || '',
      date_of_birth: customer.date_of_birth || '',
      gender: customer.gender || '',
      allergies: customer.allergies || '',
      medical_conditions: customer.medical_conditions || '',
      notes: customer.notes || '',
    });
    setShowEditModal(true);
    console.log('Edit modal should now be open');
  };

  const openViewModal = async (customer) => {
    setSelectedCustomer(customer);
    setShowViewModal(true);
    setCustomerCredit(null);
    // Loaded on its own: users who may not see purchase history still see it
    getCustomerCredit(customer.id)
      .then(setCustomerCredit)
      .catch((error) => console.error('Error loading store credit:', error));

    try {
      const [stats, history] = await Promise.all([
        getCustomerStats(customer.id, branchId),
        getCustomerPurchaseHistory(customer.id, branchId),
      ]);
      setCustomerStats(stats);
      setPurchaseHistory(history);
    } catch (error) {
      console.error('Error loading customer details:', error);
    }
  };

  const openDeleteModal = (customer) => {
    console.log('openDeleteModal called with customer:', customer);
    setSelectedCustomer(customer);
    setShowDeleteModal(true);
    console.log('Delete modal should now be open');
  };

  const columns = [
    {
      header: 'Customer',
      accessor: 'full_name',
      render: (row) => (
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-full bg-blue-100 dark:bg-blue-900 flex items-center justify-center">
            <User className="w-5 h-5 text-blue-600 dark:text-blue-400" />
          </div>
          <div>
            <p className="font-medium text-slate-900 dark:text-white">{row.full_name}</p>
            {row.email && (
              <p className="text-sm text-slate-500 dark:text-slate-400">{row.email}</p>
            )}
          </div>
        </div>
      ),
    },
    {
      header: 'Phone',
      accessor: 'phone',
      render: (row) => (
        <span className="text-slate-600 dark:text-slate-300">{row.phone || '-'}</span>
      ),
    },
    {
      header: 'Address',
      accessor: 'address',
      render: (row) => (
        <span className="text-slate-600 dark:text-slate-300 truncate max-w-[200px] block">
          {row.address || '-'}
        </span>
      ),
    },
    {
      header: 'Loyalty Points',
      accessor: 'loyalty_points',
      render: (row) => (
        <Badge variant="primary">{row.loyalty_points || 0} pts</Badge>
      ),
    },
    {
      header: 'Store Credit',
      accessor: 'store_credit',
      render: (row) => (
        <span className="text-slate-600 dark:text-slate-300">
          {Number(row.store_credit) > 0 ? formatCurrency(row.store_credit) : '-'}
        </span>
      ),
    },
    {
      header: 'Joined',
      accessor: 'created_at',
      render: (row) => (
        <span className="text-slate-600 dark:text-slate-300">
          {new Date(row.created_at).toLocaleDateString()}
        </span>
      ),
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
            title="View Details"
          />
          <Button
            size="sm"
            variant="ghost"
            icon={Edit}
            onClick={() => openEditModal(row)}
            title="Edit"
          />
          <Button
            size="sm"
            variant="ghost"
            icon={Trash2}
            onClick={() => openDeleteModal(row)}
            title="Delete"
            className="text-red-600 hover:text-red-700 hover:bg-red-50"
          />
        </div>
      ),
    },
  ];

  return (
    <div>
      <div className="mb-6 flex justify-between items-start">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Customers</h1>
          <p className="text-slate-600 dark:text-slate-300 mt-1">Manage your customer database</p>
        </div>
        <div className="flex gap-3">
          <ExportButton
            fetchRows={customerList.fetchAll}
            columns={[
              { key: 'full_name', header: 'Full Name' },
              { key: 'phone', header: 'Phone' },
              { key: 'email', header: 'Email' },
              { key: 'address', header: 'Address' },
              { key: 'gender', header: 'Gender' },
              { key: 'date_of_birth', header: 'Date of Birth' },
              { key: 'loyalty_points', header: 'Loyalty Points' },
              { key: 'store_credit', header: 'Store Credit' },
              { key: 'created_at', header: 'Joined Date' },
            ]}
            filename="customers"
            sheetName="Customers"
          />
          <Button variant="primary" icon={Plus} onClick={() => {
            addCustomerValidation.resetForm();
            setShowAddModal(true);
          }}>
            Add Customer
          </Button>
        </div>
      </div>

      {/* Stats Cards: every active customer, counted on the server */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-6">
        <Card className="bg-blue-50 border-blue-200">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-blue-100 rounded-lg">
              <User className="w-6 h-6 text-blue-600" />
            </div>
            <div>
              <p className="text-sm text-blue-600">Total Customers</p>
              <p className="text-2xl font-bold text-blue-900">{summary ? summary.total : '-'}</p>
            </div>
          </div>
        </Card>
        <Card className="bg-purple-50 border-purple-200">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-purple-100 rounded-lg">
              <DollarSign className="w-6 h-6 text-purple-600" />
            </div>
            <div>
              <p className="text-sm text-purple-600">Avg. Loyalty Points</p>
              <p className="text-2xl font-bold text-purple-900">
                {summary ? summary.averageLoyaltyPoints : '-'}
              </p>
            </div>
          </div>
        </Card>
        <Card className="bg-orange-50 border-orange-200">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-orange-100 rounded-lg">
              <Calendar className="w-6 h-6 text-orange-600" />
            </div>
            <div>
              <p className="text-sm text-orange-600">New This Week</p>
              <p className="text-2xl font-bold text-orange-900">
                {summary ? summary.newThisWeek : '-'}
              </p>
            </div>
          </div>
        </Card>
      </div>

      {/* Search and Filters */}
      <Card className="mb-6">
        <div className="flex gap-4">
          <div className="flex-1">
            <Input
              placeholder="Search by name, phone, or email..."
              icon={Search}
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
            />
          </div>
        </div>
      </Card>

      {/* Customer Table */}
      <Card>
        {loading ? (
          <div className="text-center py-12">
            <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-blue-600 mx-auto"></div>
            <p className="mt-4 text-slate-600 dark:text-slate-300">Loading customers...</p>
          </div>
        ) : customers.length === 0 ? (
          <div className="text-center py-12">
            <User className="w-12 h-12 text-slate-400 mx-auto mb-4" />
            <p className="text-slate-600 dark:text-slate-300">No customers found</p>
            <p className="text-sm text-slate-500 mt-1">
              {searchTerm ? 'Try a different search term' : 'Add your first customer to get started'}
            </p>
          </div>
        ) : (
          <>
            <Table
              columns={columns}
              data={customers}
              emptyMessage="No customers found"
            />
            <Pager {...customerList.pagerProps} />
          </>
        )}
      </Card>

      {/* Add Customer Modal */}
      <Modal
        isOpen={showAddModal}
        onClose={() => {
          setShowAddModal(false);
          addCustomerValidation.resetForm();
        }}
        title="Add New Customer"
        size="lg"
      >
        <form onSubmit={addCustomerValidation.handleSubmit} className="space-y-4">
          <div className="grid grid-cols-2 gap-4">
            <Input
              label="Full Name"
              placeholder="Enter full name"
              {...addCustomerValidation.getFieldProps('full_name')}
              required
            />
            <Input
              label="Phone Number"
              placeholder="Enter phone number"
              {...addCustomerValidation.getFieldProps('phone')}
              icon={Phone}
              required
              helperText="Ghana format (e.g., 0244123456)"
            />
          </div>
          <div className="grid grid-cols-2 gap-4">
            <Input
              label="Email"
              type="email"
              placeholder="Enter email address"
              {...addCustomerValidation.getFieldProps('email')}
              icon={Mail}
            />
            <Select
              label="Gender"
              name="gender"
              value={addCustomerValidation.values.gender}
              onChange={addCustomerValidation.handleChange}
              options={[
                { value: '', label: 'Select Gender' },
                { value: 'male', label: 'Male' },
                { value: 'female', label: 'Female' },
                { value: 'other', label: 'Other' },
              ]}
            />
          </div>
          <div className="grid grid-cols-2 gap-4">
            <Input
              label="Date of Birth"
              type="date"
              {...addCustomerValidation.getFieldProps('date_of_birth')}
              icon={Calendar}
            />
            <Input
              label="Address"
              placeholder="Enter address"
              {...addCustomerValidation.getFieldProps('address')}
              icon={MapPin}
            />
          </div>
          <div className="grid grid-cols-2 gap-4">
            <Input
              label="Allergies"
              placeholder="List any known allergies"
              {...addCustomerValidation.getFieldProps('allergies')}
            />
            <Input
              label="Medical Conditions"
              placeholder="List any medical conditions"
              {...addCustomerValidation.getFieldProps('medical_conditions')}
            />
          </div>
          <Input
            label="Notes"
            placeholder="Additional notes about the customer"
            {...addCustomerValidation.getFieldProps('notes')}
          />
          <div className="flex justify-end gap-3 pt-4 border-t">
            <Button variant="ghost" type="button" onClick={() => {
              setShowAddModal(false);
              addCustomerValidation.resetForm();
            }}>
              Cancel
            </Button>
            <Button variant="primary" type="submit" disabled={saving || addCustomerValidation.isSubmitting}>
              {saving || addCustomerValidation.isSubmitting ? 'Saving...' : 'Add Customer'}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Edit Customer Modal */}
      <Modal
        isOpen={showEditModal}
        onClose={() => {
          setShowEditModal(false);
          editCustomerValidation.resetForm();
          setSelectedCustomer(null);
        }}
        title="Edit Customer"
        size="lg"
      >
        <form onSubmit={editCustomerValidation.handleSubmit} className="space-y-4">
          <div className="grid grid-cols-2 gap-4">
            <Input
              label="Full Name"
              placeholder="Enter full name"
              {...editCustomerValidation.getFieldProps('full_name')}
              required
            />
            <Input
              label="Phone Number"
              placeholder="Enter phone number"
              {...editCustomerValidation.getFieldProps('phone')}
              icon={Phone}
              required
              helperText="Ghana format (e.g., 0244123456)"
            />
          </div>
          <div className="grid grid-cols-2 gap-4">
            <Input
              label="Email"
              type="email"
              placeholder="Enter email address"
              {...editCustomerValidation.getFieldProps('email')}
              icon={Mail}
            />
            <Select
              label="Gender"
              name="gender"
              value={editCustomerValidation.values.gender}
              onChange={editCustomerValidation.handleChange}
              options={[
                { value: '', label: 'Select Gender' },
                { value: 'male', label: 'Male' },
                { value: 'female', label: 'Female' },
                { value: 'other', label: 'Other' },
              ]}
            />
          </div>
          <div className="grid grid-cols-2 gap-4">
            <Input
              label="Date of Birth"
              type="date"
              {...editCustomerValidation.getFieldProps('date_of_birth')}
              icon={Calendar}
            />
            <Input
              label="Address"
              placeholder="Enter address"
              {...editCustomerValidation.getFieldProps('address')}
              icon={MapPin}
            />
          </div>
          <div className="grid grid-cols-2 gap-4">
            <Input
              label="Allergies"
              placeholder="List any known allergies"
              {...editCustomerValidation.getFieldProps('allergies')}
            />
            <Input
              label="Medical Conditions"
              placeholder="List any medical conditions"
              {...editCustomerValidation.getFieldProps('medical_conditions')}
            />
          </div>
          <Input
            label="Notes"
            placeholder="Additional notes about the customer"
            {...editCustomerValidation.getFieldProps('notes')}
          />
          <div className="flex justify-end gap-3 pt-4 border-t">
            <Button variant="ghost" type="button" onClick={() => {
              setShowEditModal(false);
              editCustomerValidation.resetForm();
              setSelectedCustomer(null);
            }}>
              Cancel
            </Button>
            <Button variant="primary" type="submit" disabled={saving || editCustomerValidation.isSubmitting}>
              {saving || editCustomerValidation.isSubmitting ? 'Saving...' : 'Save Changes'}
            </Button>
          </div>
        </form>
      </Modal>

      {/* View Customer Modal */}
      <Modal
        isOpen={showViewModal}
        onClose={() => {
          setShowViewModal(false);
          setSelectedCustomer(null);
          setCustomerStats(null);
          setPurchaseHistory([]);
        }}
        title="Customer Details"
        size="lg"
      >
        {selectedCustomer && (
          <div className="space-y-6">
            {/* Customer Info */}
            <div className="flex items-start gap-4">
              <div className="w-16 h-16 rounded-full bg-blue-100 dark:bg-blue-900 flex items-center justify-center">
                <User className="w-8 h-8 text-blue-600 dark:text-blue-400" />
              </div>
              <div className="flex-1">
                <h3 className="text-xl font-bold text-slate-900 dark:text-white">{selectedCustomer.full_name}</h3>
                <div className="mt-2 space-y-1 text-sm text-slate-600 dark:text-slate-300">
                  {selectedCustomer.phone && (
                    <div className="flex items-center gap-2">
                      <Phone className="w-4 h-4" />
                      {selectedCustomer.phone}
                    </div>
                  )}
                  {selectedCustomer.email && (
                    <div className="flex items-center gap-2">
                      <Mail className="w-4 h-4" />
                      {selectedCustomer.email}
                    </div>
                  )}
                  {selectedCustomer.address && (
                    <div className="flex items-center gap-2">
                      <MapPin className="w-4 h-4" />
                      {selectedCustomer.address}
                    </div>
                  )}
                </div>
              </div>
              <Badge variant="primary">{selectedCustomer.loyalty_points || 0} Points</Badge>
            </div>

            {/* Health details: the till shows the allergies when this customer is chosen */}
            {(selectedCustomer.allergies || selectedCustomer.medical_conditions) && (
              <div className="space-y-2" data-testid="customer-health">
                {selectedCustomer.allergies && (
                  <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-900 dark:border-red-800 dark:bg-red-900/20 dark:text-red-100">
                    <span className="font-semibold">Allergies: </span>
                    {selectedCustomer.allergies}
                  </div>
                )}
                {selectedCustomer.medical_conditions && (
                  <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-100">
                    <span className="font-semibold">Medical conditions: </span>
                    {selectedCustomer.medical_conditions}
                  </div>
                )}
              </div>
            )}

            {/* Stats */}
            {customerStats && (
              <div className="grid grid-cols-4 gap-4">
                <div className="text-center p-3 bg-blue-50 rounded-lg">
                  <p className="text-xs text-blue-600">Total Spent</p>
                  <p className="text-lg font-bold text-blue-900">
                    {formatCurrency(customerStats.totalSpent)}
                  </p>
                </div>
                <div className="text-center p-3 bg-green-50 rounded-lg">
                  <p className="text-xs text-green-600">Transactions</p>
                  <p className="text-lg font-bold text-green-900">
                    {customerStats.totalTransactions}
                  </p>
                </div>
                <div className="text-center p-3 bg-purple-50 rounded-lg">
                  <p className="text-xs text-purple-600">Avg. Purchase</p>
                  <p className="text-lg font-bold text-purple-900">
                    {formatCurrency(customerStats.averageTransaction)}
                  </p>
                </div>
                <div className="text-center p-3 bg-orange-50 rounded-lg">
                  <p className="text-xs text-orange-600">Last Purchase</p>
                  <p className="text-lg font-bold text-orange-900">
                    {customerStats.lastPurchase
                      ? new Date(customerStats.lastPurchase).toLocaleDateString()
                      : 'Never'}
                  </p>
                </div>
              </div>
            )}

            {/* Store credit: refunds given as store credit add to it, sales paid with it take from it */}
            {customerCredit && (
              <div data-testid="customer-store-credit">
                <div className="flex items-center justify-between mb-3">
                  <h4 className="font-medium text-slate-900 dark:text-white">Store Credit</h4>
                  <span className="font-bold text-slate-900 dark:text-white" data-testid="store-credit-balance">
                    {formatCurrency(customerCredit.balance)}
                  </span>
                </div>
                {customerCredit.entries.length > 0 ? (
                  <ul className="divide-y divide-slate-200 dark:divide-slate-700 border border-slate-200 dark:border-slate-700 rounded-lg max-h-48 overflow-y-auto">
                    {customerCredit.entries.map((entry) => (
                      <li key={entry.id} className="flex items-start justify-between gap-4 px-3 py-2 text-sm">
                        <div>
                          <p className="text-slate-900 dark:text-white">
                            {entry.kind === 'refund'
                              ? `Refund ${entry.return_number || ''}`
                              : `Spent on sale ${entry.sale_number || ''}`}
                          </p>
                          <p className="text-xs text-slate-500 dark:text-slate-400">
                            {new Date(entry.created_at).toLocaleString()}
                            {entry.user_name ? ` · ${entry.user_name}` : ''}
                          </p>
                        </div>
                        <span className={`font-medium whitespace-nowrap ${entry.amount > 0 ? 'text-green-600 dark:text-green-400' : 'text-red-600 dark:text-red-400'}`}>
                          {entry.amount > 0 ? '+' : '-'}{formatCurrency(Math.abs(entry.amount))}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-sm text-slate-500 dark:text-slate-400">
                    No store credit yet. A refund given as store credit adds to it, to spend at the till.
                  </p>
                )}
              </div>
            )}

            {/* Purchase History */}
            <div>
              <h4 className="font-medium text-slate-900 dark:text-white mb-3">Purchase History</h4>
              {purchaseHistory.length > 0 ? (
                <div className="space-y-3 max-h-60 overflow-y-auto">
                  {purchaseHistory.slice(0, 10).map((sale) => (
                    <div
                      key={sale.id}
                      className="p-3 border border-slate-200 dark:border-slate-700 rounded-lg"
                    >
                      <div className="flex justify-between items-start">
                        <div>
                          <p className="font-medium text-slate-900 dark:text-white">
                            {sale.sale_number}
                          </p>
                          <p className="text-sm text-slate-500">
                            {new Date(sale.sale_date).toLocaleDateString()} at{' '}
                            {new Date(sale.sale_date).toLocaleTimeString()}
                          </p>
                        </div>
                        <span className="font-bold text-green-600">
                          {formatCurrency(sale.total_amount)}
                        </span>
                      </div>
                      <div className="mt-2 text-sm text-slate-600 dark:text-slate-300">
                        {sale.items.length} items: {sale.items.map(i => i.product_name).join(', ')}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-slate-500 text-center py-4">No purchase history</p>
              )}
            </div>

            <div className="flex justify-end pt-4 border-t">
              <Button variant="ghost" onClick={() => {
                setShowViewModal(false);
                setSelectedCustomer(null);
                setCustomerStats(null);
                setPurchaseHistory([]);
              }}>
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
          setSelectedCustomer(null);
        }}
        title="Delete Customer"
        size="sm"
      >
        <div className="space-y-4">
          <div className="text-center">
            <div className="mx-auto w-12 h-12 bg-red-100 rounded-full flex items-center justify-center mb-4">
              <Trash2 className="w-6 h-6 text-red-600" />
            </div>
            <p className="text-slate-600 dark:text-slate-300">
              Are you sure you want to delete{' '}
              <span className="font-bold">{selectedCustomer?.full_name}</span>?
            </p>
            <p className="text-sm text-slate-500 mt-2">
              This action cannot be undone.
            </p>
          </div>
          <div className="flex justify-end gap-3 pt-4 border-t">
            <Button variant="ghost" onClick={() => {
              setShowDeleteModal(false);
              setSelectedCustomer(null);
            }}>
              Cancel
            </Button>
            <Button
              variant="danger"
              onClick={handleDeleteCustomer}
              disabled={saving}
            >
              {saving ? 'Deleting...' : 'Delete Customer'}
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
};
