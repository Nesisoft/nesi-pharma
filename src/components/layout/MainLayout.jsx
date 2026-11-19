import React, { useState, useEffect } from 'react';
import { Sidebar } from './Sidebar';
import { Header } from './Header';
import { ProfileModal } from '../ProfileModal';
import { NotificationBanner } from '../NotificationBanner';
import { BackupHealthBanner } from '../backup/BackupHealthBanner';
import { LicenceNoticeBanner } from '../license/LicenceNoticeBanner';
import { UpdateBar } from './UpdateBar';
import { ForcedPasswordChangeModal } from '../ForcedPasswordChange';
import { SectionErrorBoundary } from '../SectionErrorBoundary';
import { useIdleTimer } from '@/hooks/useIdleTimer';
import { useNotifications } from '@/hooks/useNotifications';
import { useAuth } from '@/hooks/useAuth';
import { useFeatures } from '@/hooks/useFeatures';
import { useElectron } from '@/hooks/useElectron';
import { requiresPasswordChange } from '@/services/auth';

export const MainLayout = ({ children }) => {
  const { userId, refreshUser } = useAuth();
  const { hasNotifications } = useFeatures();
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [showProfileModal, setShowProfileModal] = useState(false);
  const [passwordChangeRequired, setPasswordChangeRequired] = useState(false);

  // Auto-logout after 30 minutes of inactivity
  useIdleTimer(30);

  // Periodic notification checks for offline alerts
  useNotifications();

  // Electron integration (menu navigation, shortcuts, etc.)
  useElectron();

  // Check if password change is required
  useEffect(() => {
    const checkPasswordReset = async () => {
      if (userId) {
        const needsChange = await requiresPasswordChange(userId);
        setPasswordChangeRequired(needsChange);
      }
    };
    checkPasswordReset();
  }, [userId]);

  return (
    <div className="flex bg-slate-50 dark:bg-slate-900 min-h-screen">
      <Sidebar isOpen={sidebarOpen} />

      <div className={`flex-1 transition-all duration-300 ${sidebarOpen ? 'ml-64' : 'ml-20'}`}>
        {/* An app update downloading, ready or failed */}
        <UpdateBar />

        {/* Notification Permission Banner - only with the Notifications feature */}
        {hasNotifications && <NotificationBanner />}

        {/* Backups have stopped working (only for people who manage backups) */}
        <BackupHealthBanner />

        {/* Licence: features switched off, or what the licence check found (admins only) */}
        <LicenceNoticeBanner />

        <Header
          onMenuToggle={() => setSidebarOpen(!sidebarOpen)}
          onProfileClick={() => setShowProfileModal(true)}
        />

        <main className="p-6">
          <SectionErrorBoundary section="page content">
            {children}
          </SectionErrorBoundary>
        </main>
      </div>

      {/* Profile Modal */}
      <ProfileModal
        isOpen={showProfileModal}
        onClose={() => setShowProfileModal(false)}
      />

      {/* Forced Password Change Modal */}
      <ForcedPasswordChangeModal
        isOpen={passwordChangeRequired}
        userId={userId}
        onComplete={async () => {
          setPasswordChangeRequired(false);
          await refreshUser(); // Refresh user data to update password_reset_required flag
        }}
      />
    </div>
  );
};