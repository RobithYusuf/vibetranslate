import { useEffect, useState, useRef } from 'react';
import {
  register,
  unregister,
  isRegistered,
} from '@tauri-apps/plugin-global-shortcut';
import { encodeMouseShortcut } from '@/utils/mouseShortcut';

interface UseGlobalShortcutOptions {
  shortcut: string;
  onTrigger: () => void;
  enabled?: boolean;
  onRelease?: () => void;
}

// A standalone function key (F1–F24) is a valid global hotkey on its own.
const isFunctionKey = (s: string) => /^F([1-9]|1[0-9]|2[0-4])$/i.test(s.trim());

// Validate shortcut format
function isValidShortcut(shortcut: string): boolean {
  if (!shortcut) return false;
  // Mouse shortcuts belong to the native mouse hook, never to the keyboard plugin.
  if (encodeMouseShortcut(shortcut) !== null) return false;
  const invalidChars = /[´`~§±]/;
  if (invalidChars.test(shortcut)) return false;
  const parts = shortcut.split('+');
  // A single key is allowed (a function key, or any other key the user chose despite the
  // warning Settings shows); a lone modifier is not.
  if (parts.length < 2) return isFunctionKey(shortcut) || !['control', 'ctrl', 'alt', 'shift', 'meta', 'command', 'commandorcontrol', 'super', 'doubletap'].includes(shortcut.trim().toLowerCase());
  return shortcut.length >= 3;
}

// Global registry to track all registered shortcuts across hook instances
const globalRegistry = new Map<string, boolean>();

export function useGlobalShortcut({
  shortcut,
  onTrigger,
  onRelease,
  enabled = true,
}: UseGlobalShortcutOptions) {
  const [isActive, setIsActive] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  
  // Use ref for callback to avoid re-registration
  const onTriggerRef = useRef(onTrigger);
  const onReleaseRef = useRef(onRelease);
  const lastShortcutRef = useRef<string | null>(null);
  
  // Update callback ref
  useEffect(() => {
    onTriggerRef.current = onTrigger;
  }, [onTrigger]);

  useEffect(() => {
    onReleaseRef.current = onRelease;
  }, [onRelease]);

  useEffect(() => {
    // If disabled, unregister the shortcut
    if (!enabled) {
      const doUnregister = async () => {
        if (lastShortcutRef.current && globalRegistry.get(lastShortcutRef.current)) {
          try {
            console.log(`🔴 [Shortcut] Disabling: ${lastShortcutRef.current}`);
            await unregister(lastShortcutRef.current);
            globalRegistry.delete(lastShortcutRef.current);
            console.log(`✅ [Shortcut] Disabled OK: ${lastShortcutRef.current}`);
          } catch (err) {
            console.error(`❌ [Shortcut] Disable failed:`, err);
          }
        }
        setIsActive(false);
      };
      doUnregister();
      return;
    }

    // Not a keyboard shortcut (a mouse binding, or invalid). Release the keyboard combo this
    // hook held before: rebinding an action to a mouse button used to leave the old key combo
    // registered, still firing the action and still blocked for every other app.
    if (!isValidShortcut(shortcut)) {
      const prev = lastShortcutRef.current;
      if (prev) {
        lastShortcutRef.current = null;
        globalRegistry.delete(prev);
        void unregister(prev).catch(() => {});
      }
      setIsActive(false);
      return;
    }

    // Skip if already registered with same shortcut
    if (lastShortcutRef.current === shortcut && globalRegistry.get(shortcut)) {
      return;
    }

    const doRegister = async () => {
      try {
        // Unregister old shortcut if changed
        if (lastShortcutRef.current && lastShortcutRef.current !== shortcut) {
          try {
            await unregister(lastShortcutRef.current);
            globalRegistry.delete(lastShortcutRef.current);
          } catch {
            // Ignore
          }
        }

        // Skip if already globally registered
        if (globalRegistry.get(shortcut)) {
          lastShortcutRef.current = shortcut;
          setIsActive(true);
          return;
        }

        // Try to unregister if somehow still registered
        const alreadyReg = await isRegistered(shortcut).catch(() => false);
        if (alreadyReg) {
          await unregister(shortcut).catch(() => {});
        }

        const isMac = navigator.platform.toUpperCase().indexOf('MAC') >= 0;
        console.log(`🔑 [Shortcut] Registering: ${shortcut} on ${isMac ? 'macOS' : 'Windows'}`);
        
        await register(shortcut, (event) => {
          if (event.state === 'Pressed') {
            console.log(`⚡ [Shortcut] Triggered: ${shortcut}`);
            onTriggerRef.current();
          } else if (event.state === 'Released') {
            onReleaseRef.current?.();
          }
        });

        lastShortcutRef.current = shortcut;
        globalRegistry.set(shortcut, true);
        console.log(`✅ [Shortcut] Registered OK: ${shortcut}`);
        setIsActive(true);
        setError(null);
      } catch (err) {
        console.error(`❌ [Shortcut] FAILED: ${shortcut}`, err);
        setError(err as Error);
        setIsActive(false);
      }
    };

    doRegister();
    
    // NO cleanup - let shortcuts persist until explicitly changed
  }, [shortcut, enabled]);

  return { isActive, error };
}
