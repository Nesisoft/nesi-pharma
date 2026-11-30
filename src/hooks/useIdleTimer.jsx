import { useEffect, useRef } from 'react';
import { useAuth } from './useAuth';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';

/**
 * Hook to automatically logout user after period of inactivity
 * @param {number} timeoutMinutes - Minutes of inactivity before logout (default: 30)
 */
export const useIdleTimer = (timeoutMinutes = 30) => {
  const { logout, user } = useAuth();
  const navigate = useNavigate();
  const timeoutRef = useRef(null);
  const warningTimeoutRef = useRef(null);

  const resetTimer = () => {
    // Clear existing timers
    if (timeoutRef.current) {
      clearTimeout(timeoutRef.current);
    }
    if (warningTimeoutRef.current) {
      clearTimeout(warningTimeoutRef.current);
    }

    // Set warning timer (2 minutes before logout)
    const warningTime = (timeoutMinutes - 2) * 60 * 1000;
    if (warningTime > 0) {
      warningTimeoutRef.current = setTimeout(() => {
        toast('You will be logged out in 2 minutes due to inactivity', {
          icon: '⏱️',
          duration: 10000,
        });
      }, warningTime);
    }

    // Set logout timer
    timeoutRef.current = setTimeout(() => {
      handleLogout();
    }, timeoutMinutes * 60 * 1000);
  };

  const handleLogout = async () => {
    toast.error('You have been logged out due to inactivity');
    try {
      await logout();
      navigate('/login');
    } catch (error) {
      console.error('Auto-logout failed:', error);
    }
  };

  useEffect(() => {
    // Only set up idle timer if user is logged in
    if (!user) return;

    const events = ['mousedown', 'mousemove', 'keypress', 'scroll', 'touchstart', 'click'];

    // Reset timer on any user activity
    const activityHandler = () => {
      resetTimer();
    };

    // Add event listeners
    events.forEach((event) => {
      document.addEventListener(event, activityHandler);
    });

    // Initial timer setup
    resetTimer();

    // Cleanup
    return () => {
      events.forEach((event) => {
        document.removeEventListener(event, activityHandler);
      });
      if (timeoutRef.current) {
        clearTimeout(timeoutRef.current);
      }
      if (warningTimeoutRef.current) {
        clearTimeout(warningTimeoutRef.current);
      }
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- re-armed when the user or the timeout changes; resetTimer reads the latest state
  }, [user, timeoutMinutes]);

  return null;
};
