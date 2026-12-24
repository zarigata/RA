/** Single source of truth for RA version string.
 *  Stardate scheme: (year−2000)·1000 + dayOfYear/365.25·1000, fixed 1 decimal.
 *  Monotonic and sortable across years (even leap-year day 366 stays under the
 *  next Jan 1). Computed in UTC so the value is deterministic.
 *
 *  Entry bounds (W1-m, 2026-12-24; PROVISIONAL): junk input raw-threw
 *  (null/string/hostile object) or rendered "NaN" (invalid Date) and a
 *  fake Date-like coerced — a version string must never be NaN/throw in
 *  CLI/manifest/User-Agent paths, so non-Date/invalid input falls back
 *  to today; real Dates are byte-identical. */
export function stardate(date: Date): string {
  const d =
    date instanceof Date && Number.isFinite(date.getTime()) ? date : new Date();
  const year = d.getUTCFullYear();
  const dayOfYear =
    Math.floor((Date.UTC(year, d.getUTCMonth(), d.getUTCDate()) - Date.UTC(year, 0, 1)) / 86_400_000) + 1;
  return ((year - 2000) * 1000 + (dayOfYear / 365.25) * 1000).toFixed(1);
}

/** Version shown by CLI/TUI — stardate of the day RA was launched. */
export const RA_VERSION = stardate(new Date());
