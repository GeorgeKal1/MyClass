import type { University } from "@myclass/shared";
import { getUniversity } from "../universities.js";
import { genericProfile, type GenericProfileOptions } from "./generic.js";
import type { UniversityProfile } from "./types.js";
import { unipiProfile } from "./unipi.js";

export type { CatalogContext, CatalogRow, SemesterContext, SemesterFields, UniversityProfile } from "./types.js";
export { parseDepartmentId } from "./generic.js";

const cache = new Map<string, UniversityProfile>();

/**
 * Per-university options of the generic profile.
 * University of the Aegean: Tourism usernames start with the department's eClass code ("tourem…",
 * folder "(TOUREM)"); the other departments' codes (ICSD, DPSD, SAS, MATH, GEO, ENV, CT, SOC, SA,
 * FNS, MAR, TMS; listfaculties.php, 2026-11-27) match the same way. Five departments are coded in
 * Greek initials on eClass; the aliases below take their usernames from the departments' web
 * domains (ba., fme., stt., pre., psed.aegean.gr), not yet confirmed with a real username.
 */
const GENERIC_OPTIONS: Record<string, GenericProfileOptions> = {
  aegean: {
    usernameCodeAliases: { ba: "TDE", fme: "TMOD", stt: "TNEY", pre: "TPDE", psed: "TEPAES" },
  },
};

/** The profile of a university (by id or registry entry). Unknown ids are the University of Piraeus. */
export function profileFor(uni: string | University | undefined): UniversityProfile {
  const u = typeof uni === "object" ? uni : getUniversity(uni);
  if (u.id === "unipi") return unipiProfile;
  let p = cache.get(u.id);
  if (!p) {
    p = genericProfile(u, GENERIC_OPTIONS[u.id]);
    cache.set(u.id, p);
  }
  return p;
}
