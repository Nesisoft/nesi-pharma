import { useEffect, useState } from 'react';
import { DEFAULT_STOCK_SETTINGS, getStockSettings, SETTINGS_CHANGED_EVENT } from '@/services/runtimeSettings';

/**
 * Settings > System stock levels: { defaultReorderLevel, expiryAlertDays }.
 * The defaults until the server answers (or if it can't), read again when
 * Settings are saved.
 */
export function useStockSettings() {
  const [settings, setSettings] = useState(DEFAULT_STOCK_SETTINGS);

  useEffect(() => {
    let active = true;
    const load = () =>
      getStockSettings().then((value) => {
        if (active) setSettings(value);
      });
    load();
    window.addEventListener(SETTINGS_CHANGED_EVENT, load);
    return () => {
      active = false;
      window.removeEventListener(SETTINGS_CHANGED_EVENT, load);
    };
  }, []);

  return settings;
}

export default useStockSettings;
