import { useState, useEffect, useCallback } from 'react';
import { useAuth } from './useAuth';
import { getUserPermissions, hasPermission as checkPermission } from '@/services/permissions';

/**
 * Hook for checking user permissions
 * @returns {Object} Permission utilities
 */
export const usePermissions = () => {
  const { user } = useAuth();
  const [permissions, setPermissions] = useState([]);
  const [loading, setLoading] = useState(true);

  // Load permissions when user changes
  useEffect(() => {
    const loadPermissions = async () => {
      if (user?.id) {
        try {
          const userPerms = await getUserPermissions(user.id);
          setPermissions(userPerms);
        } catch (error) {
          console.error('Error loading permissions:', error);
          setPermissions([]);
        }
      } else {
        setPermissions([]);
      }
      setLoading(false);
    };

    loadPermissions();
  }, [user?.id]);

  // Check if user has a specific permission
  const hasPermission = useCallback(
    (permission) => {
      // Admins have all permissions
      if (user?.role === 'admin') return true;
      return permissions.includes(permission);
    },
    [permissions, user?.role]
  );

  // Check if user has any of the specified permissions
  const hasAnyPermission = useCallback(
    (permissionList) => {
      if (user?.role === 'admin') return true;
      return permissionList.some((p) => permissions.includes(p));
    },
    [permissions, user?.role]
  );

  // Check if user has all of the specified permissions
  const hasAllPermissions = useCallback(
    (permissionList) => {
      if (user?.role === 'admin') return true;
      return permissionList.every((p) => permissions.includes(p));
    },
    [permissions, user?.role]
  );

  // Check if user is admin
  const isAdmin = user?.role === 'admin';

  return {
    permissions,
    loading,
    hasPermission,
    hasAnyPermission,
    hasAllPermissions,
    isAdmin,
  };
};

export default usePermissions;
