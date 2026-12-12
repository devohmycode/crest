// Sunrise and sunset for a place, computed on this PC (no service): the usual low-precision solar formulas, within a minute or two
// away from the poles. Pure.

const RAD = Math.PI / 180;
const DAY_MS = 86_400_000;
const J1970 = 2440588;
const J2000 = 2451545;
const J0 = 0.0009;
/** The sun's upper edge on the horizon, with refraction. */
const HORIZON = -0.833 * RAD;
const OBLIQUITY = 23.4397 * RAD;

const toDays = (ms: number) => ms / DAY_MS - 0.5 + J1970 - J2000;
const fromJulian = (j: number) => (j + 0.5 - J1970) * DAY_MS;

export interface SunDay {
  /** Instants in ms, null when the sun does not cross the horizon that day. */
  rise: number | null;
  set: number | null;
  /** Midnight sun or polar night: no crossing at all. */
  polar: "day" | "night" | null;
}

/** The sun on the day that holds `noon` (best the local noon of that day), at `lat`, `lon` in degrees. */
export function sunDay(noon: number, lat: number, lon: number): SunDay {
  const lw = -lon * RAD;
  const phi = lat * RAD;
  const d = toDays(noon);
  const n = Math.round(d - J0 - lw / (2 * Math.PI));
  const ds = J0 + lw / (2 * Math.PI) + n;
  const M = RAD * (357.5291 + 0.98560028 * ds);
  const C = RAD * (1.9148 * Math.sin(M) + 0.02 * Math.sin(2 * M) + 0.0003 * Math.sin(3 * M));
  const L = M + C + RAD * 102.9372 + Math.PI;
  const dec = Math.asin(Math.sin(OBLIQUITY) * Math.sin(L));
  const transit = J2000 + ds + 0.0053 * Math.sin(M) - 0.0069 * Math.sin(2 * L);
  const cosH = (Math.sin(HORIZON) - Math.sin(phi) * Math.sin(dec)) / (Math.cos(phi) * Math.cos(dec));
  if (cosH < -1) return { rise: null, set: null, polar: "day" };
  if (cosH > 1) return { rise: null, set: null, polar: "night" };
  const w = Math.acos(cosH);
  const set = J2000 + J0 + (w + lw) / (2 * Math.PI) + n + 0.0053 * Math.sin(M) - 0.0069 * Math.sin(2 * L);
  const rise = transit - (set - transit);
  return { rise: fromJulian(rise), set: fromJulian(set), polar: null };
}

/** A place as saved: finite, within the globe. */
export function validPlace(raw: unknown): { lat: number; lon: number; name: string } | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { lat, lon, name } = raw as Record<string, unknown>;
  if (typeof lat !== "number" || typeof lon !== "number" || !Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return { lat, lon, name: typeof name === "string" ? name.slice(0, 60) : "" };
}
