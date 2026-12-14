import { useEffect, useRef, useState } from 'react';
import { api } from './api';
import type { SetupState } from '../shared/onboarding';

export const setupPath = '/workspace/onboarding';

export function useOnboarding(enabled: boolean, refresh: number, view: string) {
  const [state, setState] = useState<SetupState>();
  const [error, setError] = useState('');
  const [version, setVersion] = useState(0);
  const prompted = useRef(false);
  useEffect(() => {
    if (!enabled) {
      setState(undefined);
      return;
    }
    let current = true;
    api<SetupState>(setupPath)
      .then((data) => {
        if (!current) return;
        setState(data);
        setError('');
        if (!prompted.current) {
          prompted.current = true;
          if (data.auto_open && !window.location.hash) window.location.replace('#welcome');
        }
      })
      .catch((e) => {
        if (current) setError(e.message);
      });
    return () => {
      current = false;
    };
  }, [enabled, refresh, version, view]);
  return { state: enabled ? state : undefined, error, recheck: () => setVersion((v) => v + 1) };
}
