/**
 * Zerodha Kite Connect session handling. READ-ONLY use: login, session exchange, status, logout.
 * No order placement exists in this codebase.
 *
 * Session backup: Render's free server forgets everything when it sleeps. After a login the app keeps an
 * encrypted copy of the day's session in your browser and sends it back after a restart. Only this
 * server can decrypt it (ENCRYPTION_KEY), restoring it needs the admin token, and it is refused after
 * the session's daily expiry.
 *
 * UNVERIFIED: the endpoint URLs and checksum rule below follow Kite Connect's public docs as
 * understood when this was written. The sandbox could not reach kite.trade docs, so they have
 * NOT been checked against the live service. Confirm them before relying on login.
 */
import { createHash } from "node:crypto";
import type { Env } from "../config/env.js";
import { decryptSecret, encryptSecret } from "../utils/crypto.js";
import { AppError } from "../utils/errors.js";
import { logger } from "../utils/logger.js";

const LOGIN_BASE = "https://kite.zerodha.com/connect/login";
const SESSION_URL = "https://api.kite.trade/session/token";

export class KiteService {
  private encryptedToken: string | null = null;
  private tokenSetAt: number | null = null;

  constructor(private env: Env) {}

  get configured(): boolean { return this.env.kiteConfigured; }

  loginUrl(): string {
    if (!this.env.kiteConfigured) throw new AppError(503, "BROKER_NOT_CONFIGURED", "KITE_API_KEY, KITE_API_SECRET and KITE_REDIRECT_URL must be set");
    return `${LOGIN_BASE}?v=3&api_key=${encodeURIComponent(this.env.KITE_API_KEY!)}`;
  }

  /** Exchanges the request_token from the redirect for an access token. Token is kept encrypted in memory only. */
  async exchange(requestToken: string): Promise<void> {
    if (!this.env.kiteConfigured) throw new AppError(503, "BROKER_NOT_CONFIGURED", "Kite is not configured");
    const apiKey = this.env.KITE_API_KEY!;
    const checksum = createHash("sha256").update(apiKey + requestToken + this.env.KITE_API_SECRET!).digest("hex");
    const body = new URLSearchParams({ api_key: apiKey, request_token: requestToken, checksum });
    let res: Response;
    try {
      res = await fetch(SESSION_URL, { method: "POST", headers: { "X-Kite-Version": "3", "Content-Type": "application/x-www-form-urlencoded" }, body, signal: AbortSignal.timeout(10_000) });
    } catch {
      throw new AppError(502, "BROKER_UNREACHABLE", "Could not reach Kite to exchange the session");
    }
    const json = (await res.json().catch(() => ({}))) as { data?: { access_token?: string } };
    if (!res.ok || !json.data?.access_token) {
      logger.warn({ status: res.status }, "kite session exchange failed");
      throw new AppError(502, "BROKER_SESSION_FAILED", "Kite rejected the session exchange");
    }
    this.encryptedToken = encryptSecret(json.data.access_token);
    this.tokenSetAt = Date.now();
  }

  accessToken(): string | null {
    return this.encryptedToken ? decryptSecret(this.encryptedToken) : null;
  }

  /** An encrypted copy of the current session for the browser to keep, or null when not logged in. */
  backup(): { blob: string; expiresAt: string } | null {
    if (!this.encryptedToken || !this.tokenSetAt) return null;
    // Without a fixed ENCRYPTION_KEY the key is random per process, so a backup could never be restored after a restart.
    if (!this.env.ENCRYPTION_KEY) return null;
    const expiresAt = approxKiteExpiry(this.tokenSetAt);
    return { blob: encryptSecret(JSON.stringify({ t: decryptSecret(this.encryptedToken), at: this.tokenSetAt, key: this.env.KITE_API_KEY ?? "" })), expiresAt };
  }

  /** Restores a session from a backup made by this server. Returns false when it is invalid or expired. */
  restore(blob: string, now = Date.now()): boolean {
    let data: { t?: unknown; at?: unknown; key?: unknown };
    try { data = JSON.parse(decryptSecret(blob)); } catch { return false; }
    if (typeof data.t !== "string" || typeof data.at !== "number" || data.key !== (this.env.KITE_API_KEY ?? "")) return false;
    if (now >= Date.parse(approxKiteExpiry(data.at))) return false;
    this.encryptedToken = encryptSecret(data.t);
    this.tokenSetAt = data.at;
    return true;
  }

  /** Call when Kite answers 403 for a data request: the session is no longer valid. */
  markExpired(): void { this.encryptedToken = null; this.tokenSetAt = null; }

  logout(): void { this.markExpired(); }

  status() {
    const key = this.env.KITE_API_KEY ?? "";
    return {
      configured: this.configured,
      connected: this.encryptedToken !== null,
      apiKeyMasked: key ? `••••${key.slice(-4)}` : null,
      tokenSetAt: this.tokenSetAt ? new Date(this.tokenSetAt).toISOString() : null,
      tokenExpiresAt: this.tokenSetAt ? approxKiteExpiry(this.tokenSetAt) : null,
      note: "The Kite session is kept in server memory and, encrypted, in your browser so it survives a server restart. It ends every morning; log in again each trading day.",
    };
  }
}

/** Kite sessions are believed to end at about 06:00 IST each day (not verified against the live service). */
export function approxKiteExpiry(setAt: number): string {
  const IST = 19_800_000, DAY = 86_400_000;
  const ist = setAt + IST;
  let six = Math.floor(ist / DAY) * DAY + 6 * 3_600_000;
  if (ist >= six) six += DAY;
  return new Date(six - IST).toISOString();
}
