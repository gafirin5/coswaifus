/*
 * Canonical environment variable resolution for Coswaifus Archive.
 *
 * Every setting that historically used an `UMBRA_*` prefix now has a canonical
 * `COSWAIFUS_*` name. When both are set the canonical name wins; `UMBRA_*`
 * remains supported as a legacy fallback. A few settings also had unprefixed
 * legacy names (R2_*, S3_*, SUPABASE_*, PUBLIC_URL) which are accepted after
 * the UMBRA_* fallback.
 */

export function readEnvEntry(env, name, legacyRaw = []) {
  const source = env && typeof env === "object" ? env : {};
  const keys = [`COSWAIFUS_${name}`, `UMBRA_${name}`, ...legacyRaw];
  for (const key of keys) {
    const value = source[key];
    if (typeof value === "string" && value.trim() !== "") {
      return { key, value };
    }
  }
  return { key: keys[0], value: undefined };
}

export function readEnv(env, name, legacyRaw = []) {
  return readEnvEntry(env, name, legacyRaw).value;
}

export function readEnvList(env, name, legacyRaw = []) {
  return readEnvEntry(env, name, legacyRaw).value;
}
