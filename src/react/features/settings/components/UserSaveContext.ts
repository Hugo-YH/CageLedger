import { createContext, useContext, useEffect } from "react";

import type { ManagedUser } from "../../../api/contracts";

export type UserSavePayload = {
  id?: string;
  user: Partial<ManagedUser> & { password?: string };
  expectedUpdatedAt?: string;
};

export const UserSaveActionContext = createContext<(pendingId: string, payload: UserSavePayload) => Promise<void>>(() =>
  Promise.reject(new Error("UserSaveProvider is required")),
);
export const UserSaveStatusContext = createContext<string | null>(null);

export function useUserSaveAction() {
  return useContext(UserSaveActionContext);
}

export const UserDirtyContext = createContext<() => () => void>(() => () => undefined);

export function useDirtyAccount(dirty: boolean) {
  const register = useContext(UserDirtyContext);
  useEffect(() => {
    if (dirty) return register();
  }, [dirty, register]);
}
