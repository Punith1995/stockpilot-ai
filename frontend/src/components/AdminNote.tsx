import { Link } from "react-router-dom";
import { useAdmin } from "../lib/store";

export function useAdminToken(): string {
  return useAdmin((s) => s.adminToken);
}

/** Shown where an action needs the admin token. Reading works without it. */
export function AdminNote() {
  const token = useAdminToken();
  if (token) return null;
  return (
    <p className="mb-4 rounded-lg border border-gold/40 bg-gold/10 px-4 py-3 text-sm text-gold">
      Scans and changes need your admin token. <Link to="/settings" className="underline">Add it in Settings</Link>; it is saved in this browser.
    </p>
  );
}

export function errorText(e: unknown): string {
  return e instanceof Error ? e.message : "Something went wrong.";
}

export function ErrorLine({ error }: { error: unknown }) {
  if (!error) return null;
  return <p role="alert" className="text-sm text-down">{errorText(error)}</p>;
}
