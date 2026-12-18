import { createContext, useContext } from 'react';
import type { GuideMode } from '../shared/guides';

export const GuideContext = createContext<{
  mode: GuideMode;
  setEnabled: (enabled: boolean) => void;
}>({ mode: 'off', setEnabled: () => {} });

export const useGuides = () => useContext(GuideContext);
