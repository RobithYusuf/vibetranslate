import { useState, useEffect } from 'react';
import { getDeviceId } from '@/utils/deviceId';
import { open as openUrl } from '@tauri-apps/plugin-shell';
import { getVersion } from '@tauri-apps/api/app';
import { useAppStore } from '../stores/appStore';
import { Lock, AlertCircle } from 'lucide-react';
import APP_CONFIG from '../config';
import { useI18n } from '@/i18n';

interface PaywallProps {
  onActivated: () => void;
}

export function Paywall({ onActivated }: PaywallProps) {
  const [licenseKey, setLicenseKey] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [appVersion, setAppVersion] = useState('1.0.0');
  
  const { setLicenseKey: saveLicenseKey, setLicenseStatus } = useAppStore();
  const { t } = useI18n();

  useEffect(() => {
    getVersion().then(v => setAppVersion(v)).catch(() => {});
  }, []);
  
  const handleActivate = async () => {
    if (!licenseKey.trim()) {
      setError(t('paywallEnterKey'));
      return;
    }
    
    setLoading(true);
    setError(null);
    
    try {
      const machineId = getDeviceId();
      
      const response = await fetch(`${APP_CONFIG.API_URL}/api/license/activate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          licenseKey: licenseKey.trim(),
          machineId,
          platform: navigator.platform,
          appVersion,
        }),
      });
      
      const data = await response.json();
      
      if (data.success) {
        saveLicenseKey(licenseKey.trim());
        setLicenseStatus('valid');
        onActivated();
      } else {
        setError(data.error || t('paywallInvalid'));
      }
    } catch (err) {
      setError(t('paywallOffline'));
    } finally {
      setLoading(false);
    }
  };
  
  const handleBuy = async () => {
    // Was invoke('open_url') — a command that doesn't exist in Rust, so this always threw
    // and fell back to window.open(), which does nothing from a Tauri webview: the button
    // was simply dead. The shell plugin is already a dependency and already permitted.
    try {
      await openUrl(APP_CONFIG.PRICING_URL);
    } catch (err) {
      console.warn('[Paywall] Could not open the browser:', err);
    }
  };
  
  return (
    <div className="h-full flex items-center justify-center bg-canvas text-ink p-8">
      <div className="max-w-[400px] w-full text-center">
        <div className="w-[60px] h-[60px] mx-auto mb-5 rounded-[14px] bg-accent-soft grid place-items-center">
          <Lock size={26} className="text-accent" strokeWidth={2} />
        </div>

        <h1 className="text-[22px] font-bold tracking-[-0.01em] mb-2">{t('paywallTitle')}</h1>
        <p className="text-[13px] leading-[1.5] text-ink-2 mb-6">{t('paywallDesc')}</p>

        <input
          type="text"
          value={licenseKey}
          onChange={(e) => setLicenseKey(e.target.value.toUpperCase())}
          placeholder="VIBE-XXXX-XXXX-XXXX"
          aria-label={t('paywallKeyLabel')}
          spellCheck={false}
          className="w-full h-11 px-4 bg-field border border-line-strong rounded-[8px] text-center text-[17px] tracking-[0.14em] font-mono text-ink placeholder:text-ink-3 focus:outline-none focus:border-accent focus:ring-[3px] focus:ring-accent/20 disabled:opacity-60"
          disabled={loading}
        />

        {error && (
          <div role="alert" className="mt-3 flex items-center justify-center gap-1.5 text-[12.5px] text-danger">
            <AlertCircle size={14} className="shrink-0" /> {error}
          </div>
        )}

        <div className="flex gap-2.5 mt-4">
          <button
            onClick={handleActivate}
            disabled={loading || !licenseKey.trim()}
            className="flex-1 h-9 rounded-[7px] bg-accent text-accent-on text-[13px] font-medium hover:bg-accent-hover transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {loading ? t('paywallActivating') : t('paywallActivate')}
          </button>
          <button
            onClick={handleBuy}
            className="flex-1 h-9 rounded-[7px] bg-field text-ink border border-line-strong shadow-control text-[13px] font-medium hover:bg-group-2 transition-colors"
          >
            {t('paywallBuy')}
          </button>
        </div>

        <p className="mt-5 text-[12px] text-ink-2">
          {t('paywallHelp')} {APP_CONFIG.SUPPORT_EMAIL}
        </p>
      </div>
    </div>
  );
}
