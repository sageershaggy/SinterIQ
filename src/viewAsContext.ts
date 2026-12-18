import { createContext, useContext } from 'react';
import type { Account, User } from '../shared/types';
import { VIEW_AS_READ_ONLY_TIP, type ViewAsTarget } from '../shared/view-as';

export interface ViewAsContextValue {
  /** Signed-in account from `/api/auth/me` (never changed by View as). */
  realUser: User;
  /** Currently viewed person, or null when in the signed-in user's own view. */
  viewAs: ViewAsTarget | null;
  /** True while the Manager is viewing IMT as someone else. */
  readOnly: boolean;
  /** Identity used for display (nav, lists, greeting, account chip). */
  effectiveUser: User;
  /** Tooltip for write controls disabled while viewing as someone else. */
  readOnlyTip: string;
  /** Active BDA and Sales accounts available to view as (Manager only; empty otherwise). */
  people: Account[];
  /** True while a start/switch/end request is in flight. */
  switching: boolean;
  startViewAs: (accountId: number) => Promise<void>;
  endViewAs: () => Promise<void>;
}

const defaultUser: User = { id: 0, username: '', name: '', role: 'researcher' };

export const ViewAsContext = createContext<ViewAsContextValue>({
  realUser: defaultUser,
  viewAs: null,
  readOnly: false,
  effectiveUser: defaultUser,
  readOnlyTip: VIEW_AS_READ_ONLY_TIP,
  people: [],
  switching: false,
  startViewAs: async () => {},
  endViewAs: async () => {},
});

export function useViewAs(): ViewAsContextValue {
  return useContext(ViewAsContext);
}
