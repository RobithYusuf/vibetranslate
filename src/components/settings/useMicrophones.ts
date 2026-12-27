import { useCallback, useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useAppStore } from '@/stores/appStore';

/** The microphones there are, which one is used, and how another one is chosen. */
export function useMicrophones() {
  const { micDeviceId, lastMicUsed, setMicDeviceId, prefs, setPref } = useAppStore();
  // Microphone list for the voice-input device picker. Labels only appear once the app has mic
  // permission (a granted recording session); before that we fall back to a generic name.
  const [micList, setMicList] = useState<{ id: string; label: string }[]>([]);
  useEffect(() => {
    let cancelled = false;
    const refresh = async () => {
      try {
        const devices = await navigator.mediaDevices.enumerateDevices();
        if (cancelled) return;
        setMicList(
          devices
            .filter((d) => d.kind === 'audioinput')
            .map((d, i) => ({ id: d.deviceId, label: d.label || `Microphone ${i + 1}` }))
            .filter((d) => d.id && d.id !== 'default')
        );
      } catch { /* enumeration unavailable */ }
    };
    void refresh();
    navigator.mediaDevices?.addEventListener?.('devicechange', refresh);
    return () => {
      cancelled = true;
      navigator.mediaDevices?.removeEventListener?.('devicechange', refresh);
    };
  }, []);

  // The same microphones as the app itself sees them (native_audio.rs): real names without any
  // permission, and which one the system records from by default. Polled while Settings is on
  // screen, because plugging a USB mic in fires no event the app can hear.
  const [nativeMics, setNativeMics] = useState<{ name: string; builtIn: boolean; isDefault: boolean; virtualInput: boolean }[]>([]);
  useEffect(() => {
    let cancelled = false;
    const refresh = () => {
      if (document.visibilityState !== 'visible') return;
      void invoke<typeof nativeMics>('native_audio_devices')
        .then((list) => {
          if (cancelled) return;
          setNativeMics((old) => (JSON.stringify(old) === JSON.stringify(list) ? old : list));
        })
        .catch(() => { /* older build or no audio host */ });
    };
    refresh();
    const timer = window.setInterval(refresh, 3000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);
  const defaultMicName = nativeMics.find((m) => m.isDefault)?.name ?? '';
  // The one a dictation records from. (With a loopback device as the system's, another is taken.)
  const micInUse = prefs.micDeviceName || (nativeMics.find((m) => m.isDefault)?.virtualInput ? lastMicUsed : defaultMicName) || lastMicUsed || '';

  // Choose a microphone by name (the native engine's key), keeping the web engine's id in step
  // when the web view knows that device, so switching engines keeps the same microphone.
  const chooseMicByName = useCallback((name: string) => {
    setPref('micDeviceName', name);
    setMicDeviceId(name ? micList.find((m) => m.label === name)?.id ?? '' : '');
  }, [micList, setMicDeviceId, setPref]);

  // A microphone chosen before 1.0.79 was saved by the web view's id only: carry it over to the
  // name the native engine selects by.
  useEffect(() => {
    if (!micDeviceId || prefs.micDeviceName) return;
    const label = micList.find((m) => m.id === micDeviceId)?.label;
    if (label && !/^Microphone \d+$/.test(label)) setPref('micDeviceName', label);
  }, [micDeviceId, micList, prefs.micDeviceName, setPref]);

  return { micList, nativeMics, defaultMicName, micInUse, chooseMicByName };
}
