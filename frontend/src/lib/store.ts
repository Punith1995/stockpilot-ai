import { create } from "zustand";

/**
 * The admin token is saved in this browser's localStorage, so you enter it once.
 * This app is single-user; anyone with access to this browser can use the token.
 */
const KEY = "stockpilot.adminToken";

function readToken(): string {
  try { return window.localStorage.getItem(KEY) ?? ""; } catch { return ""; }
}

interface AdminState { adminToken: string; setAdminToken: (t: string) => void }

export const useAdmin = create<AdminState>((set) => ({
  adminToken: readToken(),
  setAdminToken: (adminToken) => {
    try {
      if (adminToken) window.localStorage.setItem(KEY, adminToken);
      else window.localStorage.removeItem(KEY);
    } catch { /* storage blocked: the token still works for this visit */ }
    set({ adminToken });
  },
}));
