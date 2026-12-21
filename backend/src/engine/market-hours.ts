import { istParts } from "../domain/candles.js";

/** True from 9:15 to 15:30 IST on weekdays. Holidays are not known here, so a holiday counts as open. */
export function marketOpen(now = Date.now()): boolean {
  const p = istParts(now);
  return p.weekday >= 1 && p.weekday <= 5 && p.minutes >= 555 && p.minutes < 930;
}
