/** Name and preferences the user types in Profile and Settings. Kept in this browser only. */
const KEY = "algotrade.profile";
export interface Profile { name: string; displayName: string; phone: string; experience: string; style: string }
export const DEFAULT_PROFILE: Profile = { name: "Punith", displayName: "punith", phone: "", experience: "Intermediate (2–5 years)", style: "Swing trading" };

export function loadProfile(): Profile {
  try {
    const raw = window.localStorage.getItem(KEY);
    return raw ? { ...DEFAULT_PROFILE, ...(JSON.parse(raw) as Partial<Profile>) } : DEFAULT_PROFILE;
  } catch {
    return DEFAULT_PROFILE;
  }
}

export function saveProfile(p: Profile): void {
  try { window.localStorage.setItem(KEY, JSON.stringify(p)); } catch { /* storage blocked: the form still works for this visit */ }
}

export function profileName(): string {
  return loadProfile().name || "Trader";
}
