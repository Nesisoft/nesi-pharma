import React, { useState, useEffect, useMemo } from 'react';
import { Button, Badge } from '@/components/common';
import {
  ChevronDown,
  ChevronRight,
  RotateCcw,
  Shield,
  Check,
  X,
  Info,
} from 'lucide-react';
import {
  PERMISSION_GROUPS,
  PERMISSION_LABELS,
  ROLE_DEFAULT_PERMISSIONS,
} from '@/services/permissions';

/**
 * PermissionsEditor Component
 *
 * A comprehensive permission management interface that displays permissions
 * grouped by category with checkboxes. Shows role defaults and allows
 * customization.
 *
 * @param {Object} props
 * @param {string} props.role - User's role (admin, pharmacist, technician, cashier)
 * @param {string[]} props.selectedPermissions - Currently selected permissions
 * @param {function} props.onChange - Callback when permissions change (permissions[]) => void
 * @param {boolean} props.readOnly - If true, disables all editing
 * @param {boolean} props.showDiff - If true, highlights custom changes from defaults
 * @param {boolean} props.compact - If true, uses a more compact layout
 */
export const PermissionsEditor = ({
  role = 'cashier',
  selectedPermissions = [],
  onChange,
  readOnly = false,
  showDiff = true,
  compact = false,
}) => {
  const [expandedGroups, setExpandedGroups] = useState({});
  const [selectAll, setSelectAll] = useState(false);

  // Get role defaults
  const roleDefaults = useMemo(() => {
    return new Set(ROLE_DEFAULT_PERMISSIONS[role] || []);
  }, [role]);

  // Get selected permissions as a Set for O(1) lookup
  const selectedSet = useMemo(() => {
    return new Set(selectedPermissions);
  }, [selectedPermissions]);

  // Calculate diff from defaults
  const { added, removed } = useMemo(() => {
    const added = [];
    const removed = [];

    // Permissions added beyond defaults
    for (const p of selectedPermissions) {
      if (!roleDefaults.has(p)) {
        added.push(p);
      }
    }

    // Permissions removed from defaults
    for (const p of roleDefaults) {
      if (!selectedSet.has(p)) {
        removed.push(p);
      }
    }

    return { added, removed };
  }, [selectedPermissions, roleDefaults, selectedSet]);

  // Initialize expanded state - expand groups that have custom permissions
  useEffect(() => {
    if (showDiff && (added.length > 0 || removed.length > 0)) {
      const groupsWithChanges = {};
      Object.entries(PERMISSION_GROUPS).forEach(([groupName, permissions]) => {
        const hasChanges = permissions.some(
          p => added.includes(p) || removed.includes(p)
        );
        if (hasChanges) {
          groupsWithChanges[groupName] = true;
        }
      });
      setExpandedGroups(prev => ({ ...prev, ...groupsWithChanges }));
    }
  }, [added, removed, showDiff]);

  const toggleGroup = (groupName) => {
    setExpandedGroups(prev => ({
      ...prev,
      [groupName]: !prev[groupName],
    }));
  };

  const togglePermission = (permission) => {
    if (readOnly) return;

    const newPermissions = selectedSet.has(permission)
      ? selectedPermissions.filter(p => p !== permission)
      : [...selectedPermissions, permission];

    onChange(newPermissions);
  };

  const toggleGroupPermissions = (groupName, permissions) => {
    if (readOnly) return;

    const allSelected = permissions.every(p => selectedSet.has(p));
    let newPermissions;

    if (allSelected) {
      // Deselect all in group
      newPermissions = selectedPermissions.filter(p => !permissions.includes(p));
    } else {
      // Select all in group
      const toAdd = permissions.filter(p => !selectedSet.has(p));
      newPermissions = [...selectedPermissions, ...toAdd];
    }

    onChange(newPermissions);
  };

  const resetToDefaults = () => {
    if (readOnly) return;
    onChange([...roleDefaults]);
  };

  const selectAllPermissions = () => {
    if (readOnly) return;
    const allPermissions = Object.values(PERMISSION_GROUPS).flat();
    onChange(allPermissions);
  };

  const deselectAllPermissions = () => {
    if (readOnly) return;
    onChange([]);
  };

  // Calculate stats
  const totalPermissions = Object.values(PERMISSION_GROUPS).flat().length;
  const selectedCount = selectedPermissions.length;
  const hasCustomizations = added.length > 0 || removed.length > 0;

  return (
    <div className="space-y-4">
      {/* Header with stats and actions */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b dark:border-slate-700">
        <div className="flex items-center gap-3">
          <Shield className="w-5 h-5 text-blue-600 dark:text-blue-400" />
          <div>
            <span className="font-medium text-slate-900 dark:text-white">
              {selectedCount} / {totalPermissions} permissions
            </span>
            {hasCustomizations && showDiff && (
              <span className="ml-2 text-sm text-slate-500 dark:text-slate-400">
                ({added.length > 0 && <span className="text-green-600">+{added.length}</span>}
                {added.length > 0 && removed.length > 0 && ', '}
                {removed.length > 0 && <span className="text-red-600">-{removed.length}</span>}
                {' '}from defaults)
              </span>
            )}
          </div>
        </div>

        {!readOnly && (
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="ghost"
              onClick={resetToDefaults}
              title="Reset to role defaults"
              disabled={!hasCustomizations}
            >
              <RotateCcw className="w-4 h-4 mr-1" />
              Reset
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={selectAllPermissions}
              disabled={selectedCount === totalPermissions}
            >
              Select All
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={deselectAllPermissions}
              disabled={selectedCount === 0}
            >
              Clear All
            </Button>
          </div>
        )}
      </div>

      {/* Legend */}
      {showDiff && !compact && (
        <div className="flex flex-wrap items-center gap-4 text-xs text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-800 rounded-lg p-2">
          <div className="flex items-center gap-1">
            <div className="w-3 h-3 rounded bg-blue-100 dark:bg-blue-900 border border-blue-300 dark:border-blue-700"></div>
            <span>Role Default</span>
          </div>
          <div className="flex items-center gap-1">
            <div className="w-3 h-3 rounded bg-green-100 dark:bg-green-900 border border-green-300 dark:border-green-700"></div>
            <span>Added</span>
          </div>
          <div className="flex items-center gap-1">
            <div className="w-3 h-3 rounded bg-red-100 dark:bg-red-900 border border-red-300 dark:border-red-700"></div>
            <span>Removed</span>
          </div>
        </div>
      )}

      {/* Permission Groups */}
      <div className={`space-y-2 ${compact ? 'max-h-64 overflow-y-auto' : 'max-h-96 overflow-y-auto'}`}>
        {Object.entries(PERMISSION_GROUPS).map(([groupName, permissions]) => {
          const isExpanded = expandedGroups[groupName];
          const groupSelectedCount = permissions.filter(p => selectedSet.has(p)).length;
          const allSelected = groupSelectedCount === permissions.length;
          const someSelected = groupSelectedCount > 0 && !allSelected;

          // Check if group has any customizations
          const groupHasAdded = permissions.some(p => added.includes(p));
          const groupHasRemoved = permissions.some(p => removed.includes(p));

          return (
            <div
              key={groupName}
              className="border dark:border-slate-700 rounded-lg overflow-hidden"
            >
              {/* Group Header */}
              <div
                className={`flex items-center justify-between p-3 cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800 ${
                  isExpanded ? 'border-b dark:border-slate-700 bg-slate-50 dark:bg-slate-800' : ''
                }`}
                onClick={() => toggleGroup(groupName)}
              >
                <div className="flex items-center gap-3">
                  {isExpanded ? (
                    <ChevronDown className="w-4 h-4 text-slate-400" />
                  ) : (
                    <ChevronRight className="w-4 h-4 text-slate-400" />
                  )}
                  <span className="font-medium text-slate-900 dark:text-white">
                    {groupName}
                  </span>
                  <Badge variant={allSelected ? 'success' : someSelected ? 'warning' : 'default'}>
                    {groupSelectedCount}/{permissions.length}
                  </Badge>
                  {showDiff && (groupHasAdded || groupHasRemoved) && (
                    <span className="text-xs">
                      {groupHasAdded && <span className="text-green-600">+</span>}
                      {groupHasRemoved && <span className="text-red-600">-</span>}
                    </span>
                  )}
                </div>

                {!readOnly && (
                  <div onClick={e => e.stopPropagation()}>
                    <input
                      type="checkbox"
                      checked={allSelected}
                      ref={el => el && (el.indeterminate = someSelected)}
                      onChange={() => toggleGroupPermissions(groupName, permissions)}
                      className="w-4 h-4 text-blue-600 rounded border-slate-300 dark:border-slate-600 focus:ring-blue-500 dark:bg-slate-700"
                    />
                  </div>
                )}
              </div>

              {/* Group Permissions */}
              {isExpanded && (
                <div className="p-3 space-y-2 bg-white dark:bg-slate-900">
                  {permissions.map(permission => {
                    const isSelected = selectedSet.has(permission);
                    const isDefault = roleDefaults.has(permission);
                    const isAdded = added.includes(permission);
                    const isRemoved = removed.includes(permission);

                    let bgClass = '';
                    if (showDiff) {
                      if (isAdded) bgClass = 'bg-green-50 dark:bg-green-900/20 border-l-2 border-green-500';
                      else if (isRemoved) bgClass = 'bg-red-50 dark:bg-red-900/20 border-l-2 border-red-500';
                      else if (isDefault && isSelected) bgClass = 'bg-blue-50 dark:bg-blue-900/20 border-l-2 border-blue-500';
                    }

                    return (
                      <label
                        key={permission}
                        className={`flex items-center gap-3 p-2 rounded-lg cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800 ${bgClass} ${
                          readOnly ? 'cursor-default' : ''
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => togglePermission(permission)}
                          disabled={readOnly}
                          className="w-4 h-4 text-blue-600 rounded border-slate-300 dark:border-slate-600 focus:ring-blue-500 dark:bg-slate-700 disabled:opacity-50"
                        />
                        <span className={`flex-1 text-sm ${
                          isSelected ? 'text-slate-900 dark:text-white' : 'text-slate-500 dark:text-slate-400'
                        }`}>
                          {PERMISSION_LABELS[permission] || permission}
                        </span>
                        {showDiff && (
                          <div className="flex items-center gap-1">
                            {isDefault && (
                              <Badge variant="primary" className="text-xs">
                                Default
                              </Badge>
                            )}
                            {isAdded && (
                              <Badge variant="success" className="text-xs">
                                Added
                              </Badge>
                            )}
                            {isRemoved && (
                              <Badge variant="danger" className="text-xs">
                                Removed
                              </Badge>
                            )}
                          </div>
                        )}
                      </label>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Footer info */}
      {!compact && (
        <div className="flex items-start gap-2 p-3 bg-blue-50 dark:bg-blue-900/20 rounded-lg text-sm text-blue-700 dark:text-blue-300">
          <Info className="w-4 h-4 flex-shrink-0 mt-0.5" />
          <div>
            <strong>Note:</strong> Only changes from role defaults are stored.
            If role defaults are updated in the future, users will automatically
            inherit new default permissions unless explicitly customized.
          </div>
        </div>
      )}
    </div>
  );
};

export default PermissionsEditor;
