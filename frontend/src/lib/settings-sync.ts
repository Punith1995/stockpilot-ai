/**
 * Keeps your settings across server restarts. The free Render server forgets everything when it
 * sleeps, so after every change this browser keeps a copy of the exported settings, and puts them
 * back when it finds the server on its defaults again.
 */
import { api } from "./api";
import type { SettingsResponse } from "../types";

const KEY = "stockpilot.settings.v2";

export async function rememberSettings(): Promise<void> {
  try {
    const file = await api<unknown>("/engine/settings/export");
    window.localStorage.setItem(KEY, JSON.stringify(file));
  } catch { /* offline or storage blocked: nothing to keep */ }
}

export function forgetSettings(): void {
  try { window.localStorage.removeItem(KEY); } catch { /* ignore */ }
}

export function hasSavedSettings(): boolean {
  try { return window.localStorage.getItem(KEY) != null; } catch { return false; }
}

/** Returns true when it restored saved settings to a server that had restarted. */
export async function syncSettings(server: SettingsResponse, adminToken: string): Promise<boolean> {
  if (!adminToken || server.edited) return false;
  let saved: unknown = null;
  try { const t = window.localStorage.getItem(KEY); saved = t ? JSON.parse(t) : null; } catch { return false; }
  if (!saved) return false;
  try {
    await api("/engine/settings/import", { body: saved, adminToken });
    return true;
  } catch {
    return false; // e.g. an older file: leave the server as it is
  }
}
