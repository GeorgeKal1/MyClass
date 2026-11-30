import type { PortalSpec, University, UniversitySummary } from "@myclass/shared";

/**
 * Greek universities that run Open eClass, one entry per university, each with its portals.
 * Checked 2026-11-24 with public pages only (midentity.php, login_form.php, listfaculties.php and
 * the first SSO hop); `npm run probe:universities` re-checks every entry and flags drift.
 * Re-checked 2026-11-28, with a certificate-log sweep (crt.sh) of every university's domain for
 * Open eClass hosts. Left out on purpose: mirrors (eclass-b.uoa.gr), lifelong-learning and
 * teaching-support instances (KEDIVIM, CTL, greekcourses), OpenCourses-only portals, the old TEI
 * archives (eclass.teiwm.gr 3.10.2, eclass.teiep.gr), lab instances and the Naval Academy.
 *
 * - The first portal is the primary one: it must accept the sign-in for login to succeed.
 * - `status` is the connector's maturity (see ConnectorStatus). Only the University of Piraeus has
 *   been signed in to with a real student account; the others match the live login pages.
 * - AUTH and NTUA refused connections from outside and are not offered until the probe reaches
 *   them (UTH answered again on 2026-11-24).
 */

const portal = (p: Omit<PortalSpec, "label"> & { label?: string }): PortalSpec => ({
  ...p,
  baseUrl: p.baseUrl.replace(/\/+$/, ""),
  label: p.label ?? new URL(p.baseUrl).host,
});

const cas = (baseUrl: string) => `${baseUrl.replace(/\/+$/, "")}/modules/auth/cas.php`;

const INSTITUTIONAL = (el: string, en: string) => ({
  el: `Ιδρυματικός λογαριασμός ${el}`,
  en: `${en} institutional account`,
});

/**
 * University of Piraeus: every department signs in through sso.unipi.gr (CAS) on eclass.unipi.gr;
 * Informatics also uses thales.cs.unipi.gr, Digital Systems aristarchus.ds.unipi.gr (undergraduate)
 * and lefkippos.ds.unipi.gr (MSc). Which of them a student uses comes from their username.
 */
export const UNIPI: University = {
  id: "unipi",
  name: "Πανεπιστήμιο Πειραιώς",
  nameEn: "University of Piraeus",
  shortName: "ΠΑΠΕΙ",
  shortNameEn: "UniPi",
  eclassUrl: "https://eclass.unipi.gr",
  auth: "cas",
  status: "verified",
  signInHint: INSTITUTIONAL("(sso.unipi.gr)", "UniPi (sso.unipi.gr)"),
  portals: [
    portal({ id: "central", baseUrl: "https://eclass.unipi.gr", auth: "cas", ssoStartUrl: cas("https://eclass.unipi.gr"), mobileApi: true, version: "4.2.1", status: "verified" }),
    portal({ id: "thales", baseUrl: "https://thales.cs.unipi.gr", auth: "cas", ssoStartUrl: cas("https://thales.cs.unipi.gr"), mobileApi: true, version: "4.4.3", status: "verified" }),
    portal({ id: "aristarchus", baseUrl: "https://aristarchus.ds.unipi.gr", auth: "cas", ssoStartUrl: cas("https://aristarchus.ds.unipi.gr"), mobileApi: true, version: "4.3.3", status: "verified" }),
    portal({ id: "lefkippos", baseUrl: "https://lefkippos.ds.unipi.gr", auth: "cas", ssoStartUrl: cas("https://lefkippos.ds.unipi.gr"), mobileApi: true, version: "4.3.3", status: "verified" }),
  ],
};

/** A university with one Open eClass portal. */
function single(
  u: Omit<University, "portals" | "eclassUrl" | "auth" | "status">,
  p: Omit<PortalSpec, "id" | "label"> & { id?: string; label?: string },
): University {
  const spec = portal({ id: "main", ...p });
  return { ...u, eclassUrl: spec.baseUrl, auth: spec.auth, status: spec.status, portals: [spec] };
}

export const UNIVERSITIES: University[] = [
  UNIPI,

  /* Apereo CAS, like UniPi */
  single(
    { id: "uoa", name: "Εθνικό και Καποδιστριακό Πανεπιστήμιο Αθηνών", nameEn: "National and Kapodistrian University of Athens", shortName: "ΕΚΠΑ", shortNameEn: "UoA", signInHint: INSTITUTIONAL("ΕΚΠΑ (sso.uoa.gr)", "UoA (sso.uoa.gr)") },
    { baseUrl: "https://eclass.uoa.gr", auth: "cas", ssoStartUrl: cas("https://eclass.uoa.gr"), mobileApi: true, version: "4.4.3", status: "beta" },
  ),
  single(
    { id: "aueb", name: "Οικονομικό Πανεπιστήμιο Αθηνών", nameEn: "Athens University of Economics and Business", shortName: "ΟΠΑ", shortNameEn: "AUEB", signInHint: INSTITUTIONAL("ΟΠΑ (sso.aueb.gr)", "AUEB (sso.aueb.gr)") },
    { baseUrl: "https://eclass.aueb.gr", auth: "cas", ssoStartUrl: cas("https://eclass.aueb.gr"), mobileApi: true, version: "4.4.2", status: "beta" },
  ),
  single(
    { id: "panteion", name: "Πάντειο Πανεπιστήμιο Κοινωνικών και Πολιτικών Επιστημών", nameEn: "Panteion University", shortName: "Πάντειο", shortNameEn: "Panteion", signInHint: INSTITUTIONAL("Παντείου (sso.panteion.gr)", "Panteion (sso.panteion.gr)") },
    { baseUrl: "https://openeclass.panteion.gr", auth: "cas", ssoStartUrl: cas("https://openeclass.panteion.gr"), mobileApi: false, version: "4.4.2", status: "beta" },
  ),
  single(
    { id: "uom", name: "Πανεπιστήμιο Μακεδονίας", nameEn: "University of Macedonia", shortName: "ΠΑΜΑΚ", shortNameEn: "UoM", signInHint: INSTITUTIONAL("ΠΑΜΑΚ (sso.uom.gr)", "UoM (sso.uom.gr)") },
    { baseUrl: "https://openeclass.uom.gr", auth: "cas", ssoStartUrl: cas("https://openeclass.uom.gr"), mobileApi: true, version: "4.4.3", status: "beta" },
  ),
  single(
    { id: "uoi", name: "Πανεπιστήμιο Ιωαννίνων", nameEn: "University of Ioannina", shortName: "ΠΙ", shortNameEn: "UoI", signInHint: INSTITUTIONAL("ΠΙ (sso.uoi.gr)", "UoI (sso.uoi.gr)") },
    { baseUrl: "https://eclass.uoi.gr", auth: "cas", ssoStartUrl: cas("https://eclass.uoi.gr"), mobileApi: true, version: "4.4.1", status: "beta" },
  ),
  single(
    { id: "uop", name: "Πανεπιστήμιο Πελοποννήσου", nameEn: "University of the Peloponnese", shortName: "ΠΑΠΕΛ", shortNameEn: "UoP", signInHint: INSTITUTIONAL("ΠΑΠΕΛ (sso.uop.gr)", "UoP (sso.uop.gr)") },
    { baseUrl: "https://eclass.uop.gr", auth: "cas", ssoStartUrl: cas("https://eclass.uop.gr"), mobileApi: true, version: "4.2.1", status: "beta" },
  ),
  single(
    { id: "uowm", name: "Πανεπιστήμιο Δυτικής Μακεδονίας", nameEn: "University of Western Macedonia", shortName: "ΠΔΜ", shortNameEn: "UOWM", signInHint: INSTITUTIONAL("ΠΔΜ (sso.uowm.gr)", "UOWM (sso.uowm.gr)") },
    { baseUrl: "https://eclass.uowm.gr", auth: "cas", ssoStartUrl: cas("https://eclass.uowm.gr"), mobileApi: false, version: "4.4.3", status: "beta" },
  ),
  single(
    { id: "asfa", name: "Ανωτάτη Σχολή Καλών Τεχνών", nameEn: "Athens School of Fine Arts", shortName: "ΑΣΚΤ", shortNameEn: "ASFA", signInHint: INSTITUTIONAL("ΑΣΚΤ (sso.asfa.gr)", "ASFA (sso.asfa.gr)") },
    { baseUrl: "https://eclass.asfa.gr", auth: "cas", ssoStartUrl: cas("https://eclass.asfa.gr"), mobileApi: true, version: "4.4.2", status: "beta" },
  ),

  /* Native eClass form (LDAP-backed or local accounts) */
  single(
    { id: "uniwa", name: "Πανεπιστήμιο Δυτικής Αττικής", nameEn: "University of West Attica", shortName: "ΠΑΔΑ", shortNameEn: "UNIWA", signInHint: INSTITUTIONAL("ΠΑΔΑ", "UNIWA") },
    { baseUrl: "https://eclass.uniwa.gr", auth: "native", mobileApi: true, version: "4.4.2", status: "beta" },
  ),
  single(
    { id: "aegean", name: "Πανεπιστήμιο Αιγαίου", nameEn: "University of the Aegean", shortName: "Αιγαίου", shortNameEn: "Aegean", signInHint: { el: "Λογαριασμός eClass του Πανεπιστημίου Αιγαίου", en: "University of the Aegean eClass account" } },
    { baseUrl: "https://eclass.aegean.gr", auth: "native", mobileApi: true, version: "4.4.3", status: "beta" },
  ),
  single(
    // /openeclass/ on the same host is a separate OpenCourses instance; the host root is a web server default page
    { id: "aua", name: "Γεωπονικό Πανεπιστήμιο Αθηνών", nameEn: "Agricultural University of Athens", shortName: "ΓΠΑ", shortNameEn: "AUA", signInHint: { el: "Λογαριασμός eClass του ΓΠΑ", en: "AUA eClass account" } },
    { baseUrl: "https://oeclass.aua.gr/eclass", label: "oeclass.aua.gr/eclass", auth: "native", mobileApi: true, version: "4.4.3", status: "beta" },
  ),

  /* Shibboleth */
  single(
    { id: "upatras", name: "Πανεπιστήμιο Πατρών", nameEn: "University of Patras", shortName: "ΠΠ", shortNameEn: "UPatras", signInHint: { el: "UpnetID (λογαριασμός upnet)", en: "UpnetID (upnet account)" } },
    { baseUrl: "https://eclass.upatras.gr", auth: "shib-saml", ssoStartUrl: "https://eclass.upatras.gr/secure/", mobileApi: true, version: "4.4.2", status: "beta" },
  ),
  single(
    { id: "duth", name: "Δημοκρίτειο Πανεπιστήμιο Θράκης", nameEn: "Democritus University of Thrace", shortName: "ΔΠΘ", shortNameEn: "DUTH", signInHint: INSTITUTIONAL("ΔΠΘ (idp.duth.gr)", "DUTH (idp.duth.gr)") },
    { baseUrl: "https://eclass.duth.gr", auth: "shib-cas", ssoStartUrl: cas("https://eclass.duth.gr"), mobileApi: true, version: "4.4.3", status: "beta" },
  ),
  single(
    // www is required: the bare host redirects to / and drops the path
    { id: "tuc", name: "Πολυτεχνείο Κρήτης", nameEn: "Technical University of Crete", shortName: "Πολυτεχνείο Κρήτης", shortNameEn: "TUC", signInHint: INSTITUTIONAL("Πολυτεχνείου Κρήτης (idp.tuc.gr)", "TUC (idp.tuc.gr)") },
    { baseUrl: "https://www.eclass.tuc.gr", auth: "shib-cas", ssoStartUrl: cas("https://www.eclass.tuc.gr"), mobileApi: true, version: "4.4.3", status: "beta" },
  ),

  /* Keycloak */
  single(
    // midentity.php still advertises /secure/ (Shibboleth); the login page's button is keycloak.php
    { id: "hua", name: "Χαροκόπειο Πανεπιστήμιο", nameEn: "Harokopio University", shortName: "ΧΠ", shortNameEn: "HUA", signInHint: INSTITUTIONAL("Χαροκοπείου (auth.hua.gr)", "HUA (auth.hua.gr)") },
    { baseUrl: "https://eclass.hua.gr", auth: "keycloak", ssoStartUrl: "https://eclass.hua.gr/modules/auth/keycloak.php", mobileApi: true, version: "4.3.3", status: "beta" },
  ),

  /* Open eClass 3.x */
  single(
    { id: "ionio", name: "Ιόνιο Πανεπιστήμιο", nameEn: "Ionian University", shortName: "Ιόνιο", shortNameEn: "Ionian", signInHint: INSTITUTIONAL("Ιονίου (sso.ionio.gr)", "Ionian (sso.ionio.gr)") },
    { baseUrl: "https://opencourses.ionio.gr", auth: "cas", ssoStartUrl: cas("https://opencourses.ionio.gr"), mobileApi: true, version: "3.16.1", status: "beta" },
  ),
  single(
    // The login page's cas.php lands on a Keycloak form at sso.aspete.gr (CAS protocol served by
    // Keycloak, probe 2026-11-24): the start is cas.php, the form is #kc-form-login
    { id: "aspete", name: "Ανώτατη Σχολή Παιδαγωγικής και Τεχνολογικής Εκπαίδευσης", nameEn: "School of Pedagogical and Technological Education", shortName: "ΑΣΠΑΙΤΕ", shortNameEn: "ASPETE", signInHint: { el: "Ακαδημαϊκή ταυτότητα (academic id) ή λογαριασμός eClass", en: "Academic ID or eClass account" } },
    { baseUrl: "https://eclass.aspete.gr", auth: "keycloak", ssoStartUrl: cas("https://eclass.aspete.gr"), mobileApi: true, version: "3.16.4", status: "beta" },
  ),

  /* Custom JSON SSO with reCAPTCHA and optional 2FA */
  single(
    { id: "hmu", name: "Ελληνικό Μεσογειακό Πανεπιστήμιο", nameEn: "Hellenic Mediterranean University", shortName: "ΕΛΜΕΠΑ", shortNameEn: "HMU", signInHint: INSTITUTIONAL("ΕΛΜΕΠΑ (auth.hmu.gr)", "HMU (auth.hmu.gr)") },
    { baseUrl: "https://eclass.hmu.gr", auth: "hmu-json", ssoStartUrl: cas("https://eclass.hmu.gr"), mobileApi: true, version: "4.4.3", status: "beta" },
  ),

  single(
    // Refused connections from outside before; reachable again on 2026-11-24 (probe): Open eClass
    // 3.16.3, only eClass' own form (students register with their institutional account)
    { id: "uth", name: "Πανεπιστήμιο Θεσσαλίας", nameEn: "University of Thessaly", shortName: "ΠΘ", shortNameEn: "UTH", signInHint: { el: "Λογαριασμός eClass του ΠΘ", en: "UTH eClass account" } },
    { baseUrl: "https://eclass.uth.gr", auth: "native", mobileApi: true, version: "3.16.3", status: "beta" },
  ),
  single(
    // Found 2026-11-28 (crt.sh): the School of Education's own eClass (Primary and Preschool Education).
    // The rest of the university teaches on Moodle (elearn.uoc.gr). Native form backed by the
    // university's LDAP: students register on the portal once with their university account. It hides
    // its course menu, so listfaculties.php goes home (see facultyTree).
    { id: "uoc", name: "Πανεπιστήμιο Κρήτης", nameEn: "University of Crete", shortName: "ΠΚ", shortNameEn: "UoC", signInHint: { el: "Λογαριασμός eClass της Σχολής Επιστημών Αγωγής (eclass.edc.uoc.gr)", en: "School of Education eClass account (eclass.edc.uoc.gr)" } },
    { baseUrl: "https://eclass.edc.uoc.gr", label: "eclass.edc.uoc.gr", auth: "native", mobileApi: true, version: "4.4.1", status: "beta" },
  ),

  /* Refused connections from outside (2026-11-24) */
  single(
    // AUTH's main LMS is Moodle (elearning.auth.gr)
    { id: "auth", name: "Αριστοτέλειο Πανεπιστήμιο Θεσσαλονίκης", nameEn: "Aristotle University of Thessaloniki", shortName: "ΑΠΘ", shortNameEn: "AUTH" },
    { baseUrl: "https://eclass.auth.gr", auth: "cas", mobileApi: true, version: "?", status: "unreachable" },
  ),
  single(
    { id: "ntua", name: "Εθνικό Μετσόβιο Πολυτεχνείο", nameEn: "National Technical University of Athens", shortName: "ΕΜΠ", shortNameEn: "NTUA" },
    { baseUrl: "https://mycourses.ntua.gr", auth: "cas", mobileApi: true, version: "?", status: "unreachable" },
  ),
];

/** HMU's sign-in can demand a reCAPTCHA and a second factor; its adapter only runs with this flag. */
export function hmuBetaEnabled(): boolean {
  return process.env.MYCLASS_HMU_BETA === "1";
}

const HMU_UNSUPPORTED = {
  el: "Η σύνδεση του ΕΛΜΕΠΑ μπορεί να ζητήσει CAPTCHA ή κωδικό δεύτερου βήματος, που το myClass δεν μπορεί να συμπληρώσει. Δεν υποστηρίζεται ακόμα.",
  en: "HMU's sign-in can ask for a CAPTCHA or a second-step code, which myClass cannot fill in. Not supported yet.",
};

/** Why signing in to `uni` is not offered right now, if it is not. */
export function unsupportedReason(uni: University): { el: string; en: string } | undefined {
  if (uni.unsupportedReason) return uni.unsupportedReason;
  if (uni.status === "unreachable") {
    return { el: "Το eClass του ιδρύματος δεν απαντά εκτός του δικτύου του.", en: "This university's eClass does not answer from outside its network." };
  }
  if (uni.auth === "hmu-json" && !hmuBetaEnabled()) return HMU_UNSUPPORTED;
  return undefined;
}

/** The registry entry of `id`. Records from before the registry carry no id: they are UniPi's. */
export function getUniversity(id?: string): University {
  return (id && UNIVERSITIES.find((u) => u.id === id)) || UNIPI;
}

/** The registry entry of `id`, or undefined when there is none (unlike getUniversity, no fallback). */
export function findUniversity(id: string): University | undefined {
  return UNIVERSITIES.find((u) => u.id === id);
}

/** The universities the login picker offers (unreachable ones are left out). */
export function universitySummaries(): UniversitySummary[] {
  return UNIVERSITIES.filter((u) => u.status !== "unreachable").map((u) => ({
    id: u.id,
    name: u.name,
    nameEn: u.nameEn,
    shortName: u.shortName,
    shortNameEn: u.shortNameEn,
    status: u.status,
    signInHint: u.signInHint,
    unsupportedReason: unsupportedReason(u),
    hosts: u.portals.map((p) => p.label),
  }));
}

/* ------------------------------------------------------------------ */
/* Portals, keyed by base URL                                          */
/* ------------------------------------------------------------------ */

const ALL_PORTALS: Array<{ uni: University; portal: PortalSpec }> = UNIVERSITIES.flatMap((uni) =>
  uni.portals.map((p) => ({ uni, portal: p })),
);

const pathOf = (u: URL) => u.pathname.replace(/\/+$/, "");

/**
 * The registry portal a URL belongs to (longest base first, so two portals on one host, such as
 * oeclass.aua.gr/eclass and oeclass.aua.gr/openeclass, never get mixed up).
 */
export function portalForUrl(url: string): { uni: University; portal: PortalSpec } | undefined {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return undefined;
  }
  let best: { uni: University; portal: PortalSpec } | undefined;
  for (const entry of ALL_PORTALS) {
    const base = new URL(entry.portal.baseUrl);
    if (base.host.toLowerCase() !== u.host.toLowerCase()) continue;
    const prefix = pathOf(base);
    if (prefix && u.pathname !== prefix && !u.pathname.startsWith(`${prefix}/`)) continue;
    if (!best || prefix.length > pathOf(new URL(best.portal.baseUrl)).length) best = entry;
  }
  return best;
}

/** The registry portal whose base URL is exactly `baseUrl`. */
export function portalByBase(baseUrl: string): { uni: University; portal: PortalSpec } | undefined {
  const want = baseUrl.replace(/\/+$/, "").toLowerCase();
  return ALL_PORTALS.find((e) => e.portal.baseUrl.toLowerCase() === want);
}

/**
 * The key a portal's data is stored under (hit ledger, course titles, `Course.portal`, warnings):
 * its host, plus the base path for portals that live under one ("oeclass.aua.gr/eclass").
 * Every portal without a path keys to its bare host, as before.
 */
export function portalKey(baseUrl: string): string {
  try {
    const u = new URL(baseUrl);
    return `${u.host}${pathOf(u)}`;
  } catch {
    return baseUrl;
  }
}

/** Lower-case hostnames of every registry portal. */
export function registryHostnames(): Set<string> {
  return new Set(ALL_PORTALS.map((e) => new URL(e.portal.baseUrl).hostname.toLowerCase()));
}
