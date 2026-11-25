import React, { useState } from 'react';
import { Card, Button, Input, Select, Alert } from '@/components/common';
import toast from 'react-hot-toast';
import {
  getNotificationSettings,
  updateNotificationSettings,
  normalizeNotificationSettings,
  requestNotificationPermission,
  runNotificationChecks,
  STOCK_NOTIFY_AT_OPTIONS,
} from '@/services/notifications';

const isDesktopApp = () => Boolean(typeof window !== 'undefined' && window.electronAPI?.isElectron);

function Switch({ checked, onChange, label }) {
  return (
    <label className="relative inline-flex items-center cursor-pointer">
      <input
        type="checkbox"
        className="sr-only peer"
        aria-label={label}
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      <div className="w-11 h-6 bg-slate-300 dark:bg-slate-600 peer-focus:outline-none peer-focus:ring-4 peer-focus:ring-blue-300 dark:peer-focus:ring-blue-800 rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all dark:border-slate-600 peer-checked:bg-blue-600"></div>
    </label>
  );
}

function Section({ title, description, enabled, onToggle, children }) {
  return (
    <div className="border-t border-slate-200 dark:border-slate-700 pt-4">
      <div className="flex items-center justify-between mb-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white">{title}</h3>
          <p className="text-sm text-slate-600 dark:text-slate-400">{description}</p>
        </div>
        <Switch checked={enabled} onChange={onToggle} label={title} />
      </div>
      {enabled && <div className="ml-4 space-y-3">{children}</div>}
    </div>
  );
}

/**
 * Settings > Notifications: what the alert check tells this PC's users
 * about (services/notifications.js; the levels are kept on this PC).
 */
export function NotificationSettings() {
  const [settings, setSettings] = useState(() => getNotificationSettings());
  // Numbers as typed; saved (in range) when the field is left
  const [drafts, setDrafts] = useState({});
  const [checking, setChecking] = useState(false);
  const [permission, setPermission] = useState(() =>
    isDesktopApp() ? 'granted' : typeof Notification !== 'undefined' ? Notification.permission : 'denied'
  );

  const save = (next) => {
    const normalized = normalizeNotificationSettings(next);
    setSettings(normalized);
    updateNotificationSettings(normalized);
  };
  const setSection = (section, changes) => save({ ...settings, [section]: { ...settings[section], ...changes } });

  const numberField = (section, field, label, { min, max }) => {
    const key = `${section}.${field}`;
    return (
      <Input
        label={label}
        type="number"
        min={min}
        max={max}
        step="1"
        value={drafts[key] ?? String(settings[section][field])}
        onChange={(e) => setDrafts((current) => ({ ...current, [key]: e.target.value }))}
        onBlur={() => {
          if (drafts[key] === undefined) return;
          setSection(section, { [field]: drafts[key] === '' ? null : Number(drafts[key]) });
          setDrafts(({ [key]: _done, ...rest }) => rest);
        }}
      />
    );
  };

  const checkNow = async () => {
    setChecking(true);
    try {
      const created = await runNotificationChecks({ force: true });
      if (created === null) toast.error('Could not check for alerts');
      else if (created.length === 0) toast.success('No new alerts');
      else toast.success(`${created.length} new alert${created.length === 1 ? '' : 's'}: see the bell`);
    } finally {
      setChecking(false);
    }
  };

  return (
    <Card title="Notification Preferences" subtitle="What Adurofie tells you about, on this PC">
      <div className="space-y-6">
        {!isDesktopApp() && (
          <div className="flex items-center justify-between p-4 bg-slate-50 dark:bg-slate-800 rounded-lg">
            <p className="text-sm text-slate-700 dark:text-slate-300">
              Browser notifications: <span className="font-semibold">{permission}</span>
            </p>
            {permission !== 'granted' && (
              <Button
                size="sm"
                onClick={async () => setPermission((await requestNotificationPermission()) ? 'granted' : 'denied')}
              >
                Enable
              </Button>
            )}
          </div>
        )}

        <div className="flex items-center justify-between py-1">
          <div>
            <p className="font-medium text-slate-900 dark:text-white">Alerts</p>
            <p className="text-sm text-slate-600 dark:text-slate-400">
              Show a notification and add it to the bell when there is a new problem
            </p>
          </div>
          <Switch checked={settings.enabled} onChange={(enabled) => save({ ...settings, enabled })} label="Alerts" />
        </div>

        {settings.enabled && (
          <>
            <Section
              title="Stock Alerts"
              description="Products running out, on each product's reorder level"
              enabled={settings.stockAlerts.enabled}
              onToggle={(enabled) => setSection('stockAlerts', { enabled })}
            >
              <Select
                label="Tell me when a product is"
                name="notifyAt"
                value={settings.stockAlerts.notifyAt}
                options={STOCK_NOTIFY_AT_OPTIONS}
                onChange={(e) => setSection('stockAlerts', { notifyAt: e.target.value })}
              />
            </Section>

            <Section
              title="Expiry Alerts"
              description="Batches in stock that have expired or expire soon"
              enabled={settings.expiryAlerts.enabled}
              onToggle={(enabled) => setSection('expiryAlerts', { enabled })}
            >
              <div className="grid grid-cols-2 gap-4">
                {numberField('expiryAlerts', 'warningDays', 'Warning (days before expiry)', { min: 1, max: 365 })}
                {numberField('expiryAlerts', 'criticalDays', 'Critical (days before expiry)', { min: 0, max: 365 })}
              </div>
            </Section>

            <Section
              title="Till Alerts"
              description="Cash sessions left open (your own till, or every till you can manage)"
              enabled={settings.cashSessionAlerts.enabled}
              onToggle={(enabled) => setSection('cashSessionAlerts', { enabled })}
            >
              <div className="grid grid-cols-2 gap-4">
                {numberField('cashSessionAlerts', 'longSessionHours', 'Open longer than (hours)', { min: 1, max: 168 })}
                {numberField('cashSessionAlerts', 'criticalSessionHours', 'Critical after (hours)', { min: 1, max: 168 })}
              </div>
            </Section>
          </>
        )}

        <Alert
          type="info"
          message="Adurofie checks about once an hour and tells you about each problem once, while it lasts. If it is fixed and comes back, you are told again."
        />
        {settings.enabled && (
          <div>
            <Button variant="outline" onClick={checkNow} disabled={checking}>
              {checking ? 'Checking...' : 'Check Now'}
            </Button>
          </div>
        )}
      </div>
    </Card>
  );
}

export default NotificationSettings;
