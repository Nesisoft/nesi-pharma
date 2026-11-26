import React, { useState, useEffect } from 'react';
import { Card, Input, Button, Modal, Badge, Table, Select } from '@/components/common';
import { PermissionsEditor } from '@/components/features';
import {
  Search,
  Plus,
  Edit,
  Trash2,
  Eye,
  User,
  Mail,
  Shield,
  Key,
  UserCheck,
  UserX,
  Calendar,
  ShoppingBag,
  DollarSign,
  RefreshCw,
  Settings,
  Copy,
} from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { useServerList } from '@/hooks/useServerList';
import { Pager } from '@/components/common/Pager';
import api from '@/api/client';
import { resetUserPassword as adminResetPassword } from '@/services/auth';
import { getPlanUsage } from '@/services/license';
import {
  createUser,
  updateUser,
  deleteUser,
  setUserActive,
  getUserStats,
  USER_ROLES,
  ROLE_LABELS,
  ROLE_DESCRIPTIONS,
} from '@/services/users';
import {
  ROLE_DEFAULT_PERMISSIONS,
  getUserPermissions,
  setUserPermissions,
} from '@/services/permissions';
import { formatCurrency } from '@/services/receipt';
import { useFormValidation } from '@/hooks/useFormValidation';
import { CommonSchemas, ValidationRules } from '@/utils/validation';
import toast from 'react-hot-toast';

export const Users = () => {
  const { userId, organizationId, branchId, user: currentUser, isAdmin } = useAuth();
  const [showInactive, setShowInactive] = useState(false);
  // One page of users from the server, by name (active ones unless "Show
  // inactive" is ticked); the search runs there too
  const userList = useServerList('/users', {
    params: { status: showInactive ? 'all' : 'active', sort: 'name' },
    enabled: Boolean(organizationId),
  });
  const { rows: users, loading, searchTerm, setSearchTerm } = userList;
  const [summary, setSummary] = useState(null);

  // Modal states
  const [showAddModal, setShowAddModal] = useState(false);
  const [showEditModal, setShowEditModal] = useState(false);
  const [showViewModal, setShowViewModal] = useState(false);
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [showResetPasswordModal, setShowResetPasswordModal] = useState(false);
  const [selectedUser, setSelectedUser] = useState(null);
  const [userStats, setUserStats] = useState(null);
  const [userPermissions, setUserPermissionsState] = useState([]);

  const [saving, setSaving] = useState(false);

  // Permissions state for Add/Edit modals
  const [addUserPermissions, setAddUserPermissions] = useState([]);
  const [editUserPermissions, setEditUserPermissions] = useState([]);
  const [showPermissionsSection, setShowPermissionsSection] = useState(false);

  // Form validation - Add User
  const addUserValidation = useFormValidation(
    {
      username: '',
      email: '',
      full_name: '',
      role: USER_ROLES.CASHIER,
      password: '',
      confirmPassword: '',
    },
    {
      ...CommonSchemas.user,
      password: [ValidationRules.required, ValidationRules.passwordStrength],
      confirmPassword: [ValidationRules.required, ValidationRules.matches('password', 'password')],
    },
    async (formValues) => {
      setSaving(true);
      try {
        await createUser(organizationId, branchId, {
          username: formValues.username,
          email: formValues.email,
          full_name: formValues.full_name,
          role: formValues.role,
          password: formValues.password,
          permissions: addUserPermissions.length > 0 ? addUserPermissions : undefined,
        }, userId);
        toast.success('User created successfully');
        setShowAddModal(false);
        addUserValidation.resetForm();
        setAddUserPermissions([]);
        setShowPermissionsSection(false);
        loadUsers();
      } catch (error) {
        console.error('Error creating user:', error);
        toast.error(error.message || 'Failed to create user');
      } finally {
        setSaving(false);
      }
    }
  );

  // Form validation - Edit User
  const editUserValidation = useFormValidation(
    {
      username: '',
      email: '',
      full_name: '',
      role: USER_ROLES.CASHIER,
    },
    CommonSchemas.user,
    async (formValues) => {
      setSaving(true);
      try {
        // Update user details
        await updateUser(selectedUser.id, {
          username: formValues.username,
          email: formValues.email,
          full_name: formValues.full_name,
          role: formValues.role,
        }, userId);

        // Update permissions if changed
        if (editUserPermissions.length > 0) {
          await setUserPermissions(selectedUser.id, editUserPermissions);
        }

        toast.success('User updated successfully');
        setShowEditModal(false);
        editUserValidation.resetForm();
        setEditUserPermissions([]);
        loadUsers();
      } catch (error) {
        console.error('Error updating user:', error);
        toast.error(error.message || 'Failed to update user');
      } finally {
        setSaving(false);
      }
    }
  );

  // The temporary password of the last reset, shown once in the reset dialog
  const [temporaryPassword, setTemporaryPassword] = useState('');

  // The plan's user limit: { used, limit } (limit -1 = unlimited, null = not known)
  const [userLimit, setUserLimit] = useState(null);
  const atUserLimit = typeof userLimit?.limit === 'number' && userLimit.limit >= 0 && userLimit.used >= userLimit.limit;

  // The cards count every user on the server
  const loadSummary = async () => {
    getPlanUsage().then((usage) => setUserLimit(usage?.users || null));
    try {
      const response = await api.get('/users/summary');
      setSummary(response.data || null);
    } catch (error) {
      console.error('Error loading the user totals:', error);
      setSummary(null);
    }
  };

  useEffect(() => {
    if (organizationId) loadSummary();
  }, [organizationId]);

  useEffect(() => {
    if (userList.error) toast.error(userList.error.message || 'Failed to load users');
  }, [userList.error]);

  // After adding, editing, (de)activating or deleting a user
  const loadUsers = () => Promise.all([userList.reload(), loadSummary()]);

  const handleDeleteUser = async () => {
    setSaving(true);
    try {
      await deleteUser(selectedUser.id, currentUser.id);
      toast.success('User deactivated successfully');
      setShowDeleteModal(false);
      setSelectedUser(null);
      loadUsers();
    } catch (error) {
      console.error('Error deleting user:', error);
      toast.error(error.message || 'Failed to delete user');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleStatus = async (user) => {
    const activate = Number(user.is_active) !== 1;
    try {
      await setUserActive(user.id, activate);
      toast.success(`${user.full_name || user.username} ${activate ? 'activated' : 'deactivated'}`);
      loadUsers();
    } catch (error) {
      console.error('Error changing user status:', error);
      toast.error(error.message || 'Failed to update user status');
    }
  };

  const handleResetPassword = async () => {
    setSaving(true);
    try {
      const result = await adminResetPassword(userId, selectedUser.id);
      setTemporaryPassword(result?.temporaryPassword || '');
      loadUsers();
    } catch (error) {
      console.error('Error resetting password:', error);
      toast.error(error.message || 'Failed to reset password');
    } finally {
      setSaving(false);
    }
  };

  const closeResetPasswordModal = () => {
    setShowResetPasswordModal(false);
    setTemporaryPassword('');
    setSelectedUser(null);
  };

  const copyTemporaryPassword = async () => {
    try {
      await navigator.clipboard.writeText(temporaryPassword);
      toast.success('Password copied');
    } catch {
      toast.error('Could not copy it: write it down instead');
    }
  };

  const openEditModal = async (user) => {
    setSelectedUser(user);
    editUserValidation.setValues({
      username: user.username || '',
      email: user.email || '',
      full_name: user.full_name || '',
      role: user.role || USER_ROLES.CASHIER,
    });

    // Load user's current permissions
    try {
      const permissions = await getUserPermissions(user.id);
      setEditUserPermissions(permissions);
    } catch (error) {
      console.error('Error loading user permissions:', error);
      // Fall back to role defaults
      setEditUserPermissions(ROLE_DEFAULT_PERMISSIONS[user.role] || []);
    }

    setShowEditModal(true);
  };

  const openViewModal = async (user) => {
    setSelectedUser(user);
    setShowViewModal(true);

    try {
      const [stats, permissions] = await Promise.all([
        getUserStats(user.id),
        getUserPermissions(user.id),
      ]);
      setUserStats(stats);
      setUserPermissionsState(permissions);
    } catch (error) {
      console.error('Error loading user details:', error);
      // Fall back to role defaults for permissions
      setUserPermissionsState(ROLE_DEFAULT_PERMISSIONS[user.role] || []);
    }
  };

  const openDeleteModal = (user) => {
    setSelectedUser(user);
    setShowDeleteModal(true);
  };

  const openResetPasswordModal = (user) => {
    setSelectedUser(user);
    setTemporaryPassword('');
    setShowResetPasswordModal(true);
  };

  const getRoleBadgeVariant = (role) => {
    switch (role) {
      case USER_ROLES.ADMIN:
        return 'danger';
      case USER_ROLES.PHARMACIST:
        return 'primary';
      case USER_ROLES.TECHNICIAN:
        return 'warning';
      case USER_ROLES.CASHIER:
        return 'success';
      default:
        // accountant, inventory manager ('default' is not a Badge variant)
        return 'gray';
    }
  };

  const columns = [
    {
      header: 'User',
      accessor: 'username',
      render: (row) => (
        <div className="flex items-center gap-3">
          <div className={`w-10 h-10 rounded-full flex items-center justify-center ${
            row.is_active === 1 ? 'bg-blue-100' : 'bg-slate-100'
          }`}>
            <User className={`w-5 h-5 ${row.is_active === 1 ? 'text-blue-600' : 'text-slate-400'}`} />
          </div>
          <div>
            <p className={`font-medium ${row.is_active === 1 ? 'text-slate-900' : 'text-slate-400'}`}>
              {row.full_name || row.username}
            </p>
            <p className="text-sm text-slate-500">@{row.username}</p>
          </div>
        </div>
      ),
    },
    {
      header: 'Email',
      accessor: 'email',
      render: (row) => (
        <span className="text-slate-600 dark:text-slate-300">{row.email || '-'}</span>
      ),
    },
    {
      header: 'Role',
      accessor: 'role',
      render: (row) => (
        <Badge variant={getRoleBadgeVariant(row.role)}>
          {ROLE_LABELS[row.role] || row.role}
        </Badge>
      ),
    },
    {
      header: 'Status',
      accessor: 'is_active',
      render: (row) => (
        <Badge variant={row.is_active === 1 ? 'success' : 'default'}>
          {row.is_active === 1 ? 'Active' : 'Inactive'}
        </Badge>
      ),
    },
    {
      header: 'Last Login',
      accessor: 'last_login_at',
      render: (row) => (
        <span className="text-slate-600 dark:text-slate-300">
          {row.last_login_at
            ? new Date(row.last_login_at).toLocaleDateString()
            : 'Never'}
        </span>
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
            disabled={!isAdmin && row.id !== currentUser.id}
          />
          <Button
            size="sm"
            variant="ghost"
            icon={Key}
            onClick={() => openResetPasswordModal(row)}
            title={row.id === currentUser.id ? 'Change your own password in My Profile' : 'Reset Password'}
            disabled={!isAdmin || row.id === currentUser.id}
          />
          {row.is_active === 1 ? (
            <Button
              size="sm"
              variant="ghost"
              icon={UserX}
              onClick={() => handleToggleStatus(row)}
              title="Deactivate"
              className="text-orange-600 hover:text-orange-700 hover:bg-orange-50"
              disabled={row.id === currentUser.id || !isAdmin}
            />
          ) : (
            <Button
              size="sm"
              variant="ghost"
              icon={UserCheck}
              onClick={() => handleToggleStatus(row)}
              title="Activate"
              className="text-green-600 hover:text-green-700 hover:bg-green-50"
              disabled={!isAdmin}
            />
          )}
          <Button
            size="sm"
            variant="ghost"
            icon={Trash2}
            onClick={() => openDeleteModal(row)}
            title="Delete"
            className="text-red-600 hover:text-red-700 hover:bg-red-50"
            disabled={row.id === currentUser.id || !isAdmin}
          />
        </div>
      ),
    },
  ];

  // Role options for select
  const roleOptions = Object.entries(ROLE_LABELS).map(([value, label]) => ({
    value,
    label,
  }));

  return (
    <div>
      <div className="mb-6 flex justify-between items-start">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">User Management</h1>
          <p className="text-slate-600 dark:text-slate-300 dark:text-slate-400 mt-1">Manage system users and their roles</p>
          {typeof userLimit?.limit === 'number' && userLimit.limit >= 0 && (
            <p
              className={`text-sm mt-1 ${atUserLimit ? 'text-red-600 dark:text-red-400' : 'text-slate-500 dark:text-slate-400'}`}
              data-testid="user-limit"
            >
              Your plan allows {userLimit.limit} {userLimit.limit === 1 ? 'active user' : 'active users'}: {userLimit.used} in use.
              {atUserLimit && ' To add someone, deactivate a user or move to a bigger plan in Settings > License.'}
            </p>
          )}
        </div>
        <Button
          variant="primary"
          icon={Plus}
          onClick={() => {
            addUserValidation.resetForm();
            setShowAddModal(true);
          }}
          disabled={!isAdmin || atUserLimit}
          title={atUserLimit ? "Your plan's user limit is reached" : undefined}
        >
          Add User
        </Button>
      </div>

      {/* Stats Cards */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mb-6">
        <Card className="bg-blue-50 dark:bg-blue-900/20 border-blue-200 dark:border-blue-800">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-blue-100 dark:bg-blue-900 rounded-lg">
              <User className="w-6 h-6 text-blue-600 dark:text-blue-400" />
            </div>
            <div>
              <p className="text-sm text-blue-600 dark:text-blue-400">Total Users</p>
              <p className="text-2xl font-bold text-blue-900 dark:text-blue-100">{summary ? summary.total : '-'}</p>
            </div>
          </div>
        </Card>
        <Card className="bg-green-50 dark:bg-green-900/20 border-green-200 dark:border-green-800">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-green-100 dark:bg-green-900 rounded-lg">
              <UserCheck className="w-6 h-6 text-green-600 dark:text-green-400" />
            </div>
            <div>
              <p className="text-sm text-green-600 dark:text-green-400">Active Users</p>
              <p className="text-2xl font-bold text-green-900 dark:text-green-100">
                {summary ? summary.active : '-'}
              </p>
            </div>
          </div>
        </Card>
        <Card className="bg-purple-50 dark:bg-purple-900/20 border-purple-200 dark:border-purple-800">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-purple-100 dark:bg-purple-900 rounded-lg">
              <Shield className="w-6 h-6 text-purple-600 dark:text-purple-400" />
            </div>
            <div>
              <p className="text-sm text-purple-600 dark:text-purple-400">Administrators</p>
              <p className="text-2xl font-bold text-purple-900 dark:text-purple-100">
                {summary ? summary.admins : '-'}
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
              <p className="text-sm text-orange-600 dark:text-orange-400">Logged in Today</p>
              <p className="text-2xl font-bold text-orange-900 dark:text-orange-100">
                {summary ? summary.signedInToday : '-'}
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
              placeholder="Search by username, name, or email..."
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
            onClick={loadUsers}
            title="Refresh"
          />
        </div>
      </Card>

      {/* Users Table */}
      <Card>
        {loading ? (
          <div className="text-center py-12">
            <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-blue-600 mx-auto"></div>
            <p className="mt-4 text-slate-600 dark:text-slate-300 dark:text-slate-400">Loading users...</p>
          </div>
        ) : users.length === 0 ? (
          <div className="text-center py-12">
            <User className="w-12 h-12 text-slate-400 mx-auto mb-4" />
            <p className="text-slate-600 dark:text-slate-300 dark:text-slate-400">No users found</p>
            <p className="text-sm text-slate-500 mt-1">
              {searchTerm ? 'Try a different search term' : 'Add your first user to get started'}
            </p>
          </div>
        ) : (
          <>
            <Table
              columns={columns}
              data={users}
              emptyMessage="No users found"
            />
            <Pager {...userList.pagerProps} />
          </>
        )}
      </Card>

      {/* Add User Modal */}
      <Modal
        isOpen={showAddModal}
        onClose={() => {
          setShowAddModal(false);
          addUserValidation.resetForm();
          setAddUserPermissions([]);
          setShowPermissionsSection(false);
        }}
        title="Add New User"
        size="xl"
      >
        <form onSubmit={addUserValidation.handleSubmit} className="space-y-4">
          <div className="grid grid-cols-2 gap-4">
            <Input
              label="Username"
              placeholder="Enter username"
              {...addUserValidation.getFieldProps('username')}
              required
              icon={User}
            />
            <Input
              label="Full Name"
              placeholder="Enter full name"
              {...addUserValidation.getFieldProps('full_name')}
              required
            />
          </div>
          <div className="grid grid-cols-2 gap-4">
            <Input
              label="Email"
              type="email"
              placeholder="Enter email address"
              {...addUserValidation.getFieldProps('email')}
              icon={Mail}
            />
            <Select
              label="Role"
              name="role"
              value={addUserValidation.values.role}
              onChange={(e) => {
                addUserValidation.handleChange(e);
                // Reset permissions to new role's defaults when role changes
                setAddUserPermissions(ROLE_DEFAULT_PERMISSIONS[e.target.value] || []);
              }}
              options={[
                { value: '', label: 'Select Role' },
                ...roleOptions,
              ]}
            />
          </div>
          <div className="p-3 bg-slate-50 dark:bg-slate-800 rounded-lg">
            <p className="text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
              Role: {ROLE_LABELS[addUserValidation.values.role]}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {ROLE_DESCRIPTIONS[addUserValidation.values.role]}
            </p>
          </div>

          {/* Permissions Section */}
          <div className="border dark:border-slate-700 rounded-lg">
            <button
              type="button"
              onClick={() => setShowPermissionsSection(!showPermissionsSection)}
              className="w-full flex items-center justify-between p-3 text-left hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg"
            >
              <div className="flex items-center gap-2">
                <Settings className="w-4 h-4 text-slate-500" />
                <span className="font-medium text-slate-700 dark:text-slate-300">
                  Customize Permissions
                </span>
                <Badge variant="default" className="text-xs">
                  {addUserPermissions.length > 0 ? addUserPermissions.length : ROLE_DEFAULT_PERMISSIONS[addUserValidation.values.role]?.length || 0} permissions
                </Badge>
              </div>
              <span className="text-sm text-blue-600 dark:text-blue-400">
                {showPermissionsSection ? 'Hide' : 'Show'}
              </span>
            </button>
            {showPermissionsSection && (
              <div className="p-3 border-t dark:border-slate-700">
                <PermissionsEditor
                  role={addUserValidation.values.role}
                  selectedPermissions={addUserPermissions.length > 0 ? addUserPermissions : ROLE_DEFAULT_PERMISSIONS[addUserValidation.values.role] || []}
                  onChange={setAddUserPermissions}
                  showDiff={true}
                  compact={true}
                />
              </div>
            )}
          </div>

          <div className="grid grid-cols-2 gap-4">
            <Input
              label="Password"
              type="password"
              placeholder="Enter password"
              {...addUserValidation.getFieldProps('password')}
              required
              icon={Key}
              helperText="At least 8 characters; not a common password or the username"
            />
            <Input
              label="Confirm Password"
              type="password"
              placeholder="Confirm password"
              {...addUserValidation.getFieldProps('confirmPassword')}
              required
              icon={Key}
            />
          </div>
          <div className="flex justify-end gap-3 pt-4 border-t dark:border-slate-700">
            <Button
              variant="ghost"
              type="button"
              onClick={() => {
                setShowAddModal(false);
                addUserValidation.resetForm();
              }}
            >
              Cancel
            </Button>
            <Button
              variant="primary"
              type="submit"
              disabled={saving || addUserValidation.isSubmitting}
            >
              {saving || addUserValidation.isSubmitting ? 'Creating...' : 'Create User'}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Edit User Modal */}
      <Modal
        isOpen={showEditModal}
        onClose={() => {
          setShowEditModal(false);
          editUserValidation.resetForm();
          setEditUserPermissions([]);
        }}
        title="Edit User"
        size="xl"
      >
        <form onSubmit={editUserValidation.handleSubmit} className="space-y-4">
          <div className="grid grid-cols-2 gap-4">
            <Input
              label="Username"
              placeholder="Enter username"
              {...editUserValidation.getFieldProps('username')}
              required
              icon={User}
            />
            <Input
              label="Full Name"
              placeholder="Enter full name"
              {...editUserValidation.getFieldProps('full_name')}
              required
            />
          </div>
          <div className="grid grid-cols-2 gap-4">
            <Input
              label="Email"
              type="email"
              placeholder="Enter email address"
              {...editUserValidation.getFieldProps('email')}
              icon={Mail}
            />
            <Select
              label="Role"
              name="role"
              value={editUserValidation.values.role}
              onChange={(e) => {
                editUserValidation.handleChange(e);
                // Reset permissions to new role's defaults when role changes
                setEditUserPermissions(ROLE_DEFAULT_PERMISSIONS[e.target.value] || []);
              }}
              options={[
                { value: '', label: 'Select Role' },
                ...roleOptions,
              ]}
              disabled={selectedUser?.id === currentUser?.id}
            />
          </div>
          {selectedUser?.id === currentUser?.id && (
            <p className="text-sm text-amber-600 dark:text-amber-400">
              You cannot change your own role
            </p>
          )}
          <div className="p-3 bg-slate-50 dark:bg-slate-800 rounded-lg">
            <p className="text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
              Role: {ROLE_LABELS[editUserValidation.values.role]}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {ROLE_DESCRIPTIONS[editUserValidation.values.role]}
            </p>
          </div>

          {/* Permissions Section */}
          <div className="border dark:border-slate-700 rounded-lg p-3">
            <div className="flex items-center gap-2 mb-3">
              <Settings className="w-4 h-4 text-slate-500" />
              <span className="font-medium text-slate-700 dark:text-slate-300">
                User Permissions
              </span>
              <Badge variant="primary" className="text-xs">
                {editUserPermissions.length} permissions
              </Badge>
            </div>
            <PermissionsEditor
              role={editUserValidation.values.role}
              selectedPermissions={editUserPermissions}
              onChange={setEditUserPermissions}
              showDiff={true}
              compact={true}
            />
          </div>

          <div className="flex justify-end gap-3 pt-4 border-t dark:border-slate-700">
            <Button
              variant="ghost"
              type="button"
              onClick={() => {
                setShowEditModal(false);
                editUserValidation.resetForm();
                setEditUserPermissions([]);
              }}
            >
              Cancel
            </Button>
            <Button
              variant="primary"
              type="submit"
              disabled={saving || editUserValidation.isSubmitting}
            >
              {saving || editUserValidation.isSubmitting ? 'Saving...' : 'Save Changes'}
            </Button>
          </div>
        </form>
      </Modal>

      {/* View User Modal */}
      <Modal
        isOpen={showViewModal}
        onClose={() => {
          setShowViewModal(false);
          setSelectedUser(null);
          setUserStats(null);
          setUserPermissionsState([]);
        }}
        title="User Details"
        size="xl"
      >
        {selectedUser && (
          <div className="space-y-6">
            {/* User Info */}
            <div className="flex items-start gap-4">
              <div className={`w-16 h-16 rounded-full flex items-center justify-center ${
                selectedUser.is_active === 1 ? 'bg-blue-100' : 'bg-slate-100'
              }`}>
                <User className={`w-8 h-8 ${
                  selectedUser.is_active === 1 ? 'text-blue-600' : 'text-slate-400'
                }`} />
              </div>
              <div className="flex-1">
                <h3 className="text-xl font-bold text-slate-900 dark:text-white">
                  {selectedUser.full_name || selectedUser.username}
                </h3>
                <p className="text-slate-500">@{selectedUser.username}</p>
                <div className="mt-2 flex gap-2">
                  <Badge variant={getRoleBadgeVariant(selectedUser.role)}>
                    {ROLE_LABELS[selectedUser.role]}
                  </Badge>
                  <Badge variant={selectedUser.is_active === 1 ? 'success' : 'default'}>
                    {selectedUser.is_active === 1 ? 'Active' : 'Inactive'}
                  </Badge>
                </div>
              </div>
            </div>

            {/* Contact Info */}
            <div className="grid grid-cols-2 gap-4">
              <div className="p-3 bg-slate-50 dark:bg-slate-800 rounded-lg">
                <div className="flex items-center gap-2 text-slate-500 mb-1">
                  <Mail className="w-4 h-4" />
                  <span className="text-sm">Email</span>
                </div>
                <p className="font-medium text-slate-900 dark:text-white">
                  {selectedUser.email || 'Not provided'}
                </p>
              </div>
              <div className="p-3 bg-slate-50 dark:bg-slate-800 rounded-lg">
                <div className="flex items-center gap-2 text-slate-500 mb-1">
                  <Calendar className="w-4 h-4" />
                  <span className="text-sm">Last Login</span>
                </div>
                <p className="font-medium text-slate-900 dark:text-white">
                  {selectedUser.last_login_at
                    ? new Date(selectedUser.last_login_at).toLocaleString()
                    : 'Never'}
                </p>
              </div>
            </div>

            {/* Permissions Section */}
            <div className="border dark:border-slate-700 rounded-lg p-4">
              <div className="flex items-center gap-2 mb-3">
                <Shield className="w-5 h-5 text-blue-600 dark:text-blue-400" />
                <span className="font-medium text-slate-900 dark:text-white">
                  {ROLE_LABELS[selectedUser.role]} Permissions
                </span>
                <Badge variant="primary" className="text-xs">
                  {userPermissions.length} permissions
                </Badge>
              </div>
              <p className="text-sm text-slate-500 dark:text-slate-400 mb-3">
                {ROLE_DESCRIPTIONS[selectedUser.role]}
              </p>
              <PermissionsEditor
                role={selectedUser.role}
                selectedPermissions={userPermissions}
                onChange={() => {}}
                readOnly={true}
                showDiff={true}
                compact={true}
              />
            </div>

            {/* Stats */}
            {userStats && (
              <div className="grid grid-cols-3 gap-4">
                <div className="text-center p-3 bg-green-50 dark:bg-green-900/20 rounded-lg">
                  <p className="text-xs text-green-600 dark:text-green-400">Sales, last {userStats.days} days</p>
                  <p className="text-lg font-bold text-green-900 dark:text-green-100" data-testid="user-stats-count">
                    {userStats.salesCount}
                  </p>
                </div>
                <div className="text-center p-3 bg-blue-50 dark:bg-blue-900/20 rounded-lg">
                  <p className="text-xs text-blue-600 dark:text-blue-400">Sold, last {userStats.days} days</p>
                  <p className="text-lg font-bold text-blue-900 dark:text-blue-100" data-testid="user-stats-total">
                    {formatCurrency(userStats.salesTotal)}
                  </p>
                </div>
                <div className="text-center p-3 bg-purple-50 dark:bg-purple-900/20 rounded-lg">
                  <p className="text-xs text-purple-600 dark:text-purple-400">Sales today</p>
                  <p className="text-lg font-bold text-purple-900 dark:text-purple-100" data-testid="user-stats-today">
                    {userStats.todayCount} ({formatCurrency(userStats.todayTotal)})
                  </p>
                </div>
              </div>
            )}

            {/* Account Info */}
            <div className="text-sm text-slate-500 dark:text-slate-400">
              <p>Created: {new Date(selectedUser.created_at).toLocaleString()}</p>
              {selectedUser.updated_at && (
                <p>Updated: {new Date(selectedUser.updated_at).toLocaleString()}</p>
              )}
            </div>

            <div className="flex justify-end pt-4 border-t dark:border-slate-700">
              <Button
                variant="ghost"
                onClick={() => {
                  setShowViewModal(false);
                  setSelectedUser(null);
                  setUserStats(null);
                  setUserPermissionsState([]);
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
          setSelectedUser(null);
        }}
        title="Deactivate User"
        size="sm"
      >
        <div className="space-y-4">
          <div className="text-center">
            <div className="mx-auto w-12 h-12 bg-red-100 rounded-full flex items-center justify-center mb-4">
              <UserX className="w-6 h-6 text-red-600" />
            </div>
            <p className="text-slate-600 dark:text-slate-300 dark:text-slate-400">
              Are you sure you want to deactivate{' '}
              <span className="font-bold">{selectedUser?.full_name || selectedUser?.username}</span>?
            </p>
            <p className="text-sm text-slate-500 mt-2">
              The user will no longer be able to log in. You can reactivate them later.
            </p>
          </div>
          <div className="flex justify-end gap-3 pt-4 border-t dark:border-slate-700">
            <Button
              variant="ghost"
              onClick={() => {
                setShowDeleteModal(false);
                setSelectedUser(null);
              }}
            >
              Cancel
            </Button>
            <Button variant="danger" onClick={handleDeleteUser} disabled={saving}>
              {saving ? 'Deactivating...' : 'Deactivate User'}
            </Button>
          </div>
        </div>
      </Modal>

      {/* Reset Password Modal */}
      <Modal
        isOpen={showResetPasswordModal}
        onClose={closeResetPasswordModal}
        title="Reset Password"
        size="sm"
      >
        {temporaryPassword ? (
          <div className="space-y-4" data-testid="temporary-password-result">
            <p className="text-sm text-slate-700 dark:text-slate-300">
              Give this password to {selectedUser?.full_name || selectedUser?.username}. They will
              choose their own password when they sign in with it. It is not shown again.
            </p>
            <div className="flex items-center gap-2">
              <code
                className="flex-1 text-center text-xl font-mono tracking-wider bg-slate-100 dark:bg-slate-700 text-slate-900 dark:text-slate-100 px-3 py-2 rounded-lg select-all"
                data-testid="temporary-password"
              >
                {temporaryPassword}
              </code>
              <Button variant="ghost" icon={Copy} onClick={copyTemporaryPassword} title="Copy" />
            </div>
            <div className="flex justify-end pt-4 border-t dark:border-slate-700">
              <Button variant="primary" onClick={closeResetPasswordModal}>
                Done
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-lg p-4">
              <div className="flex items-start gap-3">
                <Key className="w-5 h-5 text-amber-600 dark:text-amber-400 flex-shrink-0 mt-0.5" />
                <div>
                  <p className="font-medium text-amber-900 dark:text-amber-100">
                    Reset password for {selectedUser?.full_name || selectedUser?.username}?
                  </p>
                  <p className="text-sm text-amber-700 dark:text-amber-300 mt-1">
                    Their current password stops working and they are signed out.
                  </p>
                </div>
              </div>
            </div>

            <div className="bg-slate-50 dark:bg-slate-800 rounded-lg p-4 space-y-2">
              <p className="text-sm font-medium text-slate-700 dark:text-slate-300">What happens next:</p>
              <ul className="text-sm text-slate-600 dark:text-slate-400 space-y-1 list-disc list-inside">
                <li>You get a temporary password to give them</li>
                <li>They choose their own password when they next sign in</li>
                <li>If they were locked out after wrong passwords, they can sign in again</li>
                <li>The reset is recorded in the audit trail</li>
              </ul>
            </div>

            <div className="flex justify-end gap-3 pt-4 border-t dark:border-slate-700">
              <Button variant="ghost" onClick={closeResetPasswordModal}>
                Cancel
              </Button>
              <Button variant="primary" onClick={handleResetPassword} disabled={saving}>
                {saving ? 'Resetting...' : 'Reset Password'}
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
};
