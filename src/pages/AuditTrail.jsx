import React, { useState, useEffect } from 'react';
import { FeatureLockedHint } from '@/components/common/FeatureLockedHint';
import { Card, Button, Input, Modal, Table, Badge, Select, ExportButton } from '@/components/common';
import { Search, FileText, User, Clock, Filter, Eye, Activity, Lock } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { useFeatures } from '@/hooks/useFeatures';
import { useServerList } from '@/hooks/useServerList';
import { Pager } from '@/components/common/Pager';
import {
  getAuditSummary,
  ENTITY_TYPES,
  ACTION_TYPES,
  ACTION_LABELS,
  ENTITY_LABELS,
} from '@/services/auditTrail';
import toast from 'react-hot-toast';

export const AuditTrail = () => {
  const { organizationId } = useAuth();
  const { hasAuditLog } = useFeatures();
  const [summary, setSummary] = useState(null);
  const [selectedEntityType, setSelectedEntityType] = useState('');
  const [selectedAction, setSelectedAction] = useState('');
  const [dateRange, setDateRange] = useState('today');
  // One page of entries from the server, newest first: the search, filters
  // and dates (this PC's local days) apply to every entry, not only a page
  const logList = useServerList('/audit-logs', {
    params: { entity_type: selectedEntityType, action: selectedAction, period: dateRange },
    enabled: Boolean(organizationId) && Boolean(hasAuditLog),
    mapRow: (log) => ({
      ...log,
      // The backend already parses the JSON fields
      old_values_parsed: log.old_values || null,
      new_values_parsed: log.new_values || null,
      metadata_parsed: log.metadata || null,
    }),
  });
  const { rows: logs, loading, searchTerm, setSearchTerm } = logList;

  // Detail modal
  const [showDetailModal, setShowDetailModal] = useState(false);
  const [selectedLog, setSelectedLog] = useState(null);

  // The cards for the chosen period
  useEffect(() => {
    if (!organizationId || !hasAuditLog) return undefined;
    let cancelled = false;
    getAuditSummary(organizationId, dateRange)
      .then((data) => {
        if (!cancelled) setSummary(data);
      })
      .catch((error) => {
        console.error('Error loading the audit summary:', error);
      });
    return () => {
      cancelled = true;
    };
  }, [organizationId, hasAuditLog, dateRange]);

  useEffect(() => {
    if (logList.error) toast.error(logList.error.message || 'Failed to load audit logs');
  }, [logList.error]);

  const openDetailModal = (log) => {
    setSelectedLog(log);
    setShowDetailModal(true);
  };

  const formatDateTime = (dateStr) => {
    if (!dateStr) return '-';
    const date = new Date(dateStr);
    return date.toLocaleString('en-GB', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  };

  const getActionBadge = (action) => {
    switch (action) {
      case ACTION_TYPES.CREATE:
        return <Badge variant="success">Create</Badge>;
      case ACTION_TYPES.UPDATE:
        return <Badge variant="warning">Update</Badge>;
      case ACTION_TYPES.DELETE:
        return <Badge variant="danger">Delete</Badge>;
      case ACTION_TYPES.LOGIN:
        return <Badge variant="default">Login</Badge>;
      case ACTION_TYPES.LOGOUT:
        return <Badge variant="default">Logout</Badge>;
      case ACTION_TYPES.REFUND:
        return <Badge variant="danger">Refund</Badge>;
      case ACTION_TYPES.ADJUST:
        return <Badge variant="warning">Adjust</Badge>;
      default:
        return <Badge variant="default">{action}</Badge>;
    }
  };

  const getEntityBadge = (entityType) => {
    const colors = {
      [ENTITY_TYPES.USER]: 'bg-blue-100 text-blue-800',
      [ENTITY_TYPES.PRODUCT]: 'bg-green-100 text-green-800',
      [ENTITY_TYPES.INVENTORY]: 'bg-purple-100 text-purple-800',
      [ENTITY_TYPES.SALE]: 'bg-emerald-100 text-emerald-800',
      [ENTITY_TYPES.RETURN]: 'bg-red-100 text-red-800',
      [ENTITY_TYPES.CUSTOMER]: 'bg-orange-100 text-orange-800',
      [ENTITY_TYPES.SUPPLIER]: 'bg-cyan-100 text-cyan-800',
      [ENTITY_TYPES.PRESCRIPTION]: 'bg-pink-100 text-pink-800',
      [ENTITY_TYPES.SETTINGS]: 'bg-slate-100 text-slate-800',
      [ENTITY_TYPES.STOCK_ADJUSTMENT]: 'bg-yellow-100 text-yellow-800',
      [ENTITY_TYPES.CASH_SESSION]: 'bg-indigo-100 text-indigo-800',
    };

    const colorClass = colors[entityType] || 'bg-slate-100 text-slate-800';
    return (
      <span className={`px-2 py-1 rounded-full text-xs font-medium ${colorClass}`}>
        {ENTITY_LABELS[entityType] || entityType}
      </span>
    );
  };

  const columns = [
    {
      header: 'Timestamp',
      accessor: 'created_at',
      render: (row) => (
        <div className="text-sm">
          <p className="font-medium text-slate-900 dark:text-white">{formatDateTime(row.created_at)}</p>
        </div>
      ),
    },
    {
      header: 'User',
      accessor: 'user_name',
      render: (row) => (
        <div className="flex items-center gap-2">
          <div className="w-8 h-8 bg-slate-200 rounded-full flex items-center justify-center">
            <User className="w-4 h-4 text-slate-600" />
          </div>
          <div>
            <p className="font-medium text-slate-900 dark:text-white">{row.user_name}</p>
            <p className="text-xs text-slate-500 capitalize">{row.user_role}</p>
          </div>
        </div>
      ),
    },
    {
      header: 'Action',
      accessor: 'action',
      render: (row) => getActionBadge(row.action),
    },
    {
      header: 'Entity',
      accessor: 'entity_type',
      render: (row) => getEntityBadge(row.entity_type),
    },
    {
      header: 'Description',
      accessor: 'description',
      render: (row) => (
        <p className="text-sm text-slate-600 dark:text-slate-300 max-w-xs truncate" title={row.description}>
          {row.description}
        </p>
      ),
    },
    {
      header: 'Details',
      accessor: 'actions',
      render: (row) => (
        <Button
          size="sm"
          variant="ghost"
          icon={Eye}
          onClick={() => openDetailModal(row)}
        >
          View
        </Button>
      ),
    },
  ];

  const entityOptions = [
    { value: '', label: 'All Entities' },
    ...Object.entries(ENTITY_LABELS).map(([key, label]) => ({
      value: key,
      label,
    })),
  ];

  const actionOptions = [
    { value: '', label: 'All Actions' },
    ...Object.entries(ACTION_LABELS).map(([key, label]) => ({
      value: key,
      label,
    })),
  ];

  const dateOptions = [
    { value: 'today', label: 'Today' },
    { value: 'week', label: 'Last 7 Days' },
    { value: 'month', label: 'Last 30 Days' },
    { value: 'all', label: 'All Time' },
  ];


  // Check if audit log feature is available
  if (!hasAuditLog) {
    return (
      <div className="max-w-2xl mx-auto mt-12">
        <Card>
          <div className="bg-gradient-to-r from-indigo-50 to-purple-50 dark:from-slate-800 dark:to-slate-700 rounded-lg p-8 text-center">
            <div className="w-16 h-16 bg-indigo-100 dark:bg-indigo-900 rounded-full flex items-center justify-center mx-auto mb-4">
              <Lock className="w-8 h-8 text-indigo-600 dark:text-indigo-400" />
            </div>
            <h2 className="text-2xl font-bold text-slate-900 dark:text-white mb-2">
              Audit Trail
            </h2>
            <p className="text-slate-600 dark:text-slate-300 mb-2">
              Track all system activity, user actions, and data changes
            </p>
            <FeatureLockedHint
              feature="auditLog"
              messageClassName="text-sm text-slate-500 dark:text-slate-400 mb-6"
              linkClassName="inline-flex items-center px-6 py-3 bg-indigo-600 text-white font-medium rounded-lg hover:bg-indigo-700 transition-colors"
            />
          </div>
        </Card>
      </div>
    );
  }

  return (
    <div>
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Audit Trail</h1>
        <p className="text-slate-600 dark:text-slate-300 dark:text-slate-400 mt-1">Track all system activity and changes</p>
      </div>

      {/* Summary Cards */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mb-6">
        <Card className="bg-blue-50 dark:bg-blue-900/20 border-blue-200 dark:border-blue-800">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-blue-100 dark:bg-blue-900 rounded-lg">
              <Activity className="w-6 h-6 text-blue-600 dark:text-blue-400" />
            </div>
            <div>
              <div className="text-blue-600 dark:text-blue-400 text-sm font-medium">Total Events</div>
              <div className="text-2xl font-bold text-blue-900 dark:text-blue-100">{summary?.totalEvents || 0}</div>
            </div>
          </div>
        </Card>

        <Card className="bg-green-50 dark:bg-green-900/20 border-green-200 dark:border-green-800">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-green-100 dark:bg-green-900 rounded-lg">
              <FileText className="w-6 h-6 text-green-600 dark:text-green-400" />
            </div>
            <div>
              <div className="text-green-600 dark:text-green-400 text-sm font-medium">Creates</div>
              <div className="text-2xl font-bold text-green-900 dark:text-green-100">
                {summary?.actionCounts?.create || 0}
              </div>
            </div>
          </div>
        </Card>

        <Card className="bg-yellow-50 dark:bg-yellow-900/20 border-yellow-200 dark:border-yellow-800">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-yellow-100 dark:bg-yellow-900 rounded-lg">
              <FileText className="w-6 h-6 text-yellow-600 dark:text-yellow-400" />
            </div>
            <div>
              <div className="text-yellow-600 dark:text-yellow-400 text-sm font-medium">Updates</div>
              <div className="text-2xl font-bold text-yellow-900 dark:text-yellow-100">
                {summary?.actionCounts?.update || 0}
              </div>
            </div>
          </div>
        </Card>

        <Card className="bg-red-50 dark:bg-red-900/20 border-red-200 dark:border-red-800">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-red-100 dark:bg-red-900 rounded-lg">
              <FileText className="w-6 h-6 text-red-600 dark:text-red-400" />
            </div>
            <div>
              <div className="text-red-600 dark:text-red-400 text-sm font-medium">Deletes</div>
              <div className="text-2xl font-bold text-red-900 dark:text-red-100">
                {summary?.actionCounts?.delete || 0}
              </div>
            </div>
          </div>
        </Card>
      </div>

      {/* Filters */}
      <Card className="mb-6">
        <div className="flex flex-wrap gap-4 items-end">
          <div className="flex-1 min-w-[200px]">
            <Input
              placeholder="Search logs..."
              icon={Search}
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
            />
          </div>
          <div className="w-48">
            <Select
              value={selectedEntityType}
              onChange={(e) => setSelectedEntityType(e.target.value)}
              options={entityOptions}
              placeholder="Entity Type"
            />
          </div>
          <div className="w-40">
            <Select
              value={selectedAction}
              onChange={(e) => setSelectedAction(e.target.value)}
              options={actionOptions}
              placeholder="Action"
            />
          </div>
          <div className="flex gap-2">
            {dateOptions.map((option) => (
              <Button
                key={option.value}
                variant={dateRange === option.value ? 'primary' : 'outline'}
                size="sm"
                onClick={() => setDateRange(option.value)}
              >
                {option.label}
              </Button>
            ))}
          </div>
          <ExportButton
            fetchRows={logList.fetchAll}
            columns={[
              { key: 'created_at', header: 'Timestamp' },
              { key: 'user_name', header: 'User' },
              { key: 'action', header: 'Action' },
              { key: 'entity_type', header: 'Entity Type' },
              { key: 'entity_id', header: 'Entity ID' },
              { key: 'description', header: 'Description' },
            ]}
            filename="audit-trail"
            sheetName="Audit Trail"
          />
        </div>
      </Card>

      {/* Logs Table */}
      <Card>
        {loading ? (
          <div className="text-center py-12">
            <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-blue-600 mx-auto"></div>
            <p className="mt-4 text-slate-600 dark:text-slate-300">Loading audit logs...</p>
          </div>
        ) : logs.length === 0 ? (
          <div className="text-center py-12">
            <Clock className="w-12 h-12 text-slate-400 mx-auto mb-4" />
            <p className="text-slate-600 dark:text-slate-300 font-medium">No audit logs found</p>
            <p className="text-sm text-slate-500 mt-1">
              Activity will appear here as users interact with the system
            </p>
          </div>
        ) : (
          <>
            <Table columns={columns} data={logs} />

            <Pager {...logList.pagerProps} />
          </>
        )}
      </Card>

      {/* Detail Modal */}
      <Modal
        isOpen={showDetailModal}
        onClose={() => setShowDetailModal(false)}
        title="Audit Log Details"
        size="lg"
      >
        {selectedLog && (
          <div className="space-y-4">
            {/* Header Info */}
            <div className="grid grid-cols-2 gap-4">
              <div className="bg-slate-50 dark:bg-slate-800 rounded-lg p-3">
                <p className="text-xs text-slate-500 dark:text-slate-400 mb-1">Timestamp</p>
                <p className="font-medium text-slate-900 dark:text-white">{formatDateTime(selectedLog.created_at)}</p>
              </div>
              <div className="bg-slate-50 dark:bg-slate-800 rounded-lg p-3">
                <p className="text-xs text-slate-500 dark:text-slate-400 mb-1">User</p>
                <p className="font-medium text-slate-900 dark:text-white">{selectedLog.user_name}</p>
                <p className="text-xs text-slate-500 dark:text-slate-400 capitalize">{selectedLog.user_role}</p>
              </div>
              <div className="bg-slate-50 dark:bg-slate-800 rounded-lg p-3">
                <p className="text-xs text-slate-500 dark:text-slate-400 mb-1">Action</p>
                <div className="mt-1">{getActionBadge(selectedLog.action)}</div>
              </div>
              <div className="bg-slate-50 dark:bg-slate-800 rounded-lg p-3">
                <p className="text-xs text-slate-500 dark:text-slate-400 mb-1">Entity</p>
                <div className="mt-1">{getEntityBadge(selectedLog.entity_type)}</div>
              </div>
            </div>

            {/* Description */}
            <div className="bg-slate-50 dark:bg-slate-800 rounded-lg p-4">
              <p className="text-xs text-slate-500 dark:text-slate-400 mb-1">Description</p>
              <p className="text-slate-900 dark:text-white">{selectedLog.description}</p>
            </div>

            {/* Entity ID */}
            {selectedLog.entity_id && (
              <div className="bg-slate-50 dark:bg-slate-800 rounded-lg p-3">
                <p className="text-xs text-slate-500 dark:text-slate-400 mb-1">Entity ID</p>
                <p className="font-mono text-sm text-slate-900 dark:text-white">{selectedLog.entity_id}</p>
              </div>
            )}

            {/* Old Values */}
            {selectedLog.old_values_parsed && (
              <div>
                <p className="text-sm font-medium text-slate-700 dark:text-slate-300 mb-2">Previous Values</p>
                <pre className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg p-3 text-sm text-slate-900 dark:text-white dark:text-slate-100 overflow-x-auto">
                  {JSON.stringify(selectedLog.old_values_parsed, null, 2)}
                </pre>
              </div>
            )}

            {/* New Values */}
            {selectedLog.new_values_parsed && (
              <div>
                <p className="text-sm font-medium text-slate-700 dark:text-slate-300 mb-2">New Values</p>
                <pre className="bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 rounded-lg p-3 text-sm text-slate-900 dark:text-white dark:text-slate-100 overflow-x-auto">
                  {JSON.stringify(selectedLog.new_values_parsed, null, 2)}
                </pre>
              </div>
            )}

            {/* Metadata */}
            {selectedLog.metadata_parsed && (
              <div>
                <p className="text-sm font-medium text-slate-700 dark:text-slate-300 mb-2">Additional Info</p>
                <pre className="bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg p-3 text-sm text-slate-900 dark:text-white dark:text-slate-100 overflow-x-auto">
                  {JSON.stringify(selectedLog.metadata_parsed, null, 2)}
                </pre>
              </div>
            )}

            {/* User Agent */}
            {selectedLog.user_agent && (
              <div className="bg-slate-50 dark:bg-slate-800 rounded-lg p-3">
                <p className="text-xs text-slate-500 dark:text-slate-400 mb-1">User Agent</p>
                <p className="text-xs font-mono text-slate-600 dark:text-slate-300 break-all">{selectedLog.user_agent}</p>
              </div>
            )}

            <div className="flex justify-end pt-4">
              <Button variant="ghost" onClick={() => setShowDetailModal(false)}>
                Close
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
};
