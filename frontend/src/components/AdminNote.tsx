import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { useAdmin } from "../lib/store";

export function useAdminToken(): string {
  return useAdmin((s) => s.adminToken);
}

/** Shown on pages whose changes need the admin token. Reads come through without it. */
export function AdminNote() {
  const token = useAdminToken();
  if (token) return null;
  return (
    <div className="rounded-lg border border-amber/40 bg-amber/10 px-4 py-3 text-sm text-amber">
      Changes need the admin token. <Link to="/settings" className="underline">Add it in Settings</Link>. It is saved in this browser.
    </div>
  );
}

export function NotAvailable({ children = "Not available yet" }: { children?: ReactNode }) {
  return <span className="inline-flex items-center rounded-md bg-white/5 px-2 py-1 text-[11px] text-muted">{children}</span>;
}

export function errorText(e: unknown): string {
  return e instanceof Error ? e.message : "Something went wrong.";
}

export function ErrorLine({ error }: { error: unknown }) {
  if (!error) return null;
  return <p className="text-sm text-down">{errorText(error)}</p>;
}
