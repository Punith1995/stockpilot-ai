/**
 * Keeps the day's Kite login across server restarts (Render's free server forgets it when it sleeps).
 * The server hands over an encrypted copy that only it can read; this browser stores it and sends it
 * back when the server has lost the session. The copy stops working at the session's daily expiry.
 */
import { api } from "./api";
import type { BrokerStatus } from "../types";

const KEY = "stockpilot.kiteSession";
interface Saved { blob: string; expiresAt: string }

const read = (): Saved | null => {
  try { const t = window.localStorage.getItem(KEY); return t ? (JSON.parse(t) as Saved) : null; } catch { return null; }
};
const write = (s: Saved | null) => {
  try { if (s) window.localStorage.setItem(KEY, JSON.stringify(s)); else window.localStorage.removeItem(KEY); } catch { /* storage blocked */ }
};

/** Call whenever the Kite status is known. Returns true if it restored a lost session. */
export async function syncKiteSession(status: BrokerStatus, adminToken: string): Promise<boolean> {
  if (!adminToken) return false;
  if (status.connected) {
    const saved = read();
    if (!saved || saved.expiresAt !== status.tokenExpiresAt) {
      const b = await api<Saved | null>("/broker/session-backup", { adminToken }).catch(() => null);
      if (b?.blob) write(b);
    }
    return false;
  }
  const saved = read();
  if (!saved) return false;
  if (Date.parse(saved.expiresAt) <= Date.now()) { write(null); return false; }
  const r = await api<{ restored: boolean }>("/broker/session-restore", { body: { blob: saved.blob }, adminToken }).catch(() => ({ restored: false }));
  if (!r.restored) write(null);
  return r.restored;
}

export const forgetKiteSession = () => write(null);
