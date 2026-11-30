import type { AuthKind, PortalSpec, University } from "@myclass/shared";
import { EclassHttp } from "../src/eclass/http.js";
import {
  detectSsoOutcome,
  findLoginPageSsoLink,
  parseAutoPostForm,
  parseCasLoginForm,
  parseIdentityXml,
  parseNativeLoginForm,
  type IdentityInfo,
} from "../src/eclass/parsers.js";
import { eclassRequestAudit } from "../src/eclass/request-audit.js";
import { withOrigin } from "../src/eclass/request-origin.js";
import { withMobileNext } from "../src/eclass/sso.js";
import { UNIVERSITIES } from "../src/eclass/universities.js";

/**
 * Registry health check: for every portal of every university, only public pages that eClass never
 * counts are read: midentity.php, main/login_form.php and the first SSO hop (the IdP's sign-in
 * page). Nothing is ever posted, nobody is signed in, no course page is opened.
 *
 *   npm run probe:universities            (table)
 *   npm run probe:universities -- --json  (machine-readable)
 *
 * Re-run it before releases: it flags drift between the registry and what the portals now say.
 */

const TIMEOUT_MS = 20_000;
const CONCURRENCY = 4;

interface Probe {
  uni: University;
  portal: PortalSpec;
  reachable: boolean;
  tls: string;
  version?: string;
  mobileApi?: boolean;
  identityAuth: string[];
  loginPageSso?: string;
  nativeForm: boolean;
  route?: AuthKind | "unknown";
  ssoHost?: string;
  formMatches?: boolean;
  formNote?: string;
  drift: string[];
}

function errorCode(err: unknown): string {
  const e = err as { cause?: { code?: string; message?: string }; code?: string; name?: string; message?: string };
  return e?.cause?.code ?? e?.code ?? (e?.name === "TimeoutError" || e?.name === "AbortError" ? "TIMEOUT" : e?.cause?.message ?? e?.message ?? "error");
}

const TLS_ERRORS = /CERT|SELF_SIGNED|UNABLE_TO_VERIFY|ERR_TLS|ALTNAME|DEPTH_ZERO/i;

/** Which route a landing page looks like, and whether its form is what that route's adapter posts. */
function classify(url: string, html: string): { route: AuthKind | "unknown"; matches: boolean; note: string } {
  const host = new URL(url).host;
  const form = parseCasLoginForm(html, url);
  const auto = parseAutoPostForm(html, url);
  const outcome = detectSsoOutcome(url, html);
  if (/auth\.hmu\.gr$/i.test(host)) return { route: "hmu-json", matches: true, note: "JSON sign-in app" };
  if (/\/realms\/[^/]+\//.test(url) || /id=["']kc-form-login/.test(html)) {
    const ok = Boolean(form?.passField && form.userField === "username" && /login-actions\/authenticate/.test(form.actionUrl));
    return { route: "keycloak", matches: ok, note: ok ? "#kc-form-login" : "no #kc-form-login" };
  }
  if (/\/idp\/profile\//.test(url)) {
    const casProfile = /\/idp\/profile\/cas\//.test(url) || /\/idp\/profile\/cas\//.test(form?.actionUrl ?? auto?.actionUrl ?? "");
    const route: AuthKind = casProfile ? "shib-cas" : "shib-saml";
    if (form?.passField) {
      const ok = form.userField === "j_username" && "_eventId_proceed" in form.fields;
      return { route, matches: ok, note: ok ? "j_username + _eventId_proceed" : `fields ${form.userField}/${form.passField}` };
    }
    if (auto && "_eventId_proceed" in auto.fields) return { route, matches: true, note: "localStorage pre-page, then the login form" };
    return { route, matches: false, note: "IdP page without a sign-in form" };
  }
  if (form?.passField && ("execution" in form.fields || /id=["']fm1/.test(html))) {
    const ok = form.userField === "username" && form.fields._eventId === "submit";
    return { route: "cas", matches: ok && outcome !== "sso_captcha", note: outcome === "sso_captcha" ? "CAPTCHA on the form" : "Apereo #fm1" };
  }
  if (form?.passField) return { route: "unknown", matches: false, note: `password form ${form.userField}/${form.passField}` };
  return { route: "unknown", matches: false, note: "no sign-in form" };
}

async function probePortal(uni: University, portal: PortalSpec): Promise<Probe> {
  const http = new EclassHttp();
  const signal = () => AbortSignal.timeout(TIMEOUT_MS);
  const base = portal.baseUrl;
  const p: Probe = { uni, portal, reachable: false, tls: "-", identityAuth: [], nativeForm: false, drift: [] };

  // 1. midentity.php
  let identity: IdentityInfo | undefined;
  try {
    const res = await http.getText(`${base}/modules/mobile/midentity.php`, { signal: signal() });
    p.reachable = true;
    p.tls = "ok";
    if (res.html.includes("<identity") || /^\s*NOTENABLED\s*$/.test(res.html)) {
      identity = parseIdentityXml(res.html, base);
      p.version = identity.version;
      p.mobileApi = !identity.notEnabled;
      p.identityAuth = identity.authUrls.map((a) => (a.url ? new URL(a.url).pathname.replace(/^.*\/(modules\/auth\/|secure\/)/, "$1") : `${a.title} (form)`));
    } else {
      p.identityAuth = [`HTTP ${res.status}, no identity`];
    }
  } catch (err) {
    const code = errorCode(err);
    p.tls = TLS_ERRORS.test(code) ? `FAIL ${code}` : "-";
    p.formNote = code;
    if (portal.status !== "unreachable") p.drift.push(`unreachable now (${code})`);
    return p;
  }

  // 2. login_form.php
  let fromLoginPage: string | undefined;
  try {
    const res = await http.getText(`${base}/main/login_form.php`, { signal: signal() });
    fromLoginPage = findLoginPageSsoLink(res.html, res.url, portal.auth);
    p.loginPageSso = fromLoginPage ? new URL(fromLoginPage).pathname.replace(/^.*\/(modules\/auth\/|secure\/)/, "$1") : undefined;
    p.nativeForm = Boolean(parseNativeLoginForm(res.html, res.url));
  } catch (err) {
    p.loginPageSso = `error ${errorCode(err)}`;
  }

  // 3. The first SSO hop (GET only, never a POST)
  const start =
    portal.auth === "native"
      ? undefined
      : (fromLoginPage ??
        (portal.auth === "keycloak"
          ? (identity?.authUrls.find((a) => /keycloak/.test(a.url ?? ""))?.url ?? identity?.casUrl)
          : (identity?.casUrl ?? identity?.ssoUrl)) ??
        portal.ssoStartUrl);
  if (start) {
    try {
      const res = await http.getText(withMobileNext(start, Boolean(p.mobileApi ?? portal.mobileApi)), { signal: signal() });
      p.ssoHost = new URL(res.url).host;
      const c = classify(res.url, res.html);
      p.route = c.route;
      p.formMatches = c.matches;
      p.formNote = c.note;
      // HMU: the public half of the JSON API says whether a reCAPTCHA is required (nothing is posted)
      if (c.route === "hmu-json") {
        const service = new URL(res.url).searchParams.get("service");
        if (service) {
          const init = await http.request(`https://${p.ssoHost}/cas/idp/login?service=${encodeURIComponent(service)}`, {
            headers: { Accept: "application/json" },
            signal: signal(),
          });
          const text = await init.text();
          p.formNote = `request_id API: HTTP ${init.status}, ${/captcha/i.test(text) ? "mentions a CAPTCHA" : "no CAPTCHA field"}`;
          p.formMatches = init.status < 400 && /request_?id/i.test(text);
        }
      }
    } catch (err) {
      const code = errorCode(err);
      p.ssoHost = `error ${code}`;
      if (TLS_ERRORS.test(code)) p.tls = `SSO FAIL ${code}`;
    }
  } else {
    p.route = p.nativeForm ? "native" : "unknown";
    p.formMatches = p.nativeForm;
    p.formNote = p.nativeForm ? "uname/pass form" : "no native form";
  }

  // Drift against the registry
  if (portal.status === "unreachable") p.drift.push("reachable now: give it a registry entry");
  if (p.version && portal.version !== "?" && p.version !== portal.version) p.drift.push(`version ${portal.version} -> ${p.version}`);
  if (p.mobileApi !== undefined && p.mobileApi !== portal.mobileApi) p.drift.push(`mobile API ${portal.mobileApi ? "on" : "off"} -> ${p.mobileApi ? "on" : "off"}`);
  if (p.route && p.route !== "unknown" && p.route !== portal.auth && !(portal.auth === "hmu-json" && p.route === "hmu-json")) {
    p.drift.push(`route ${portal.auth} -> ${p.route}`);
  }
  if (p.formMatches === false) p.drift.push(`form does not match the ${portal.auth} adapter (${p.formNote})`);
  return p;
}

async function main() {
  const json = process.argv.includes("--json");
  const jobs = UNIVERSITIES.flatMap((uni) => uni.portals.map((portal) => ({ uni, portal })));
  const results: Probe[] = new Array(jobs.length);
  let next = 0;
  await withOrigin("login", () =>
    Promise.all(
      Array.from({ length: CONCURRENCY }, async () => {
        while (next < jobs.length) {
          const i = next++;
          results[i] = await probePortal(jobs[i].uni, jobs[i].portal);
        }
      }),
    ),
  );

  const audit = eclassRequestAudit();
  if (json) {
    console.log(
      JSON.stringify(
        results.map(({ uni, portal, ...r }) => ({ university: uni.id, portal: portal.baseUrl, registry: { auth: portal.auth, version: portal.version, mobileApi: portal.mobileApi, status: portal.status }, ...r })),
        null,
        2,
      ),
    );
  } else {
    const rows = results.map((r) => [
      `${r.uni.id}/${r.portal.id}`,
      r.portal.label,
      r.reachable ? (r.version ?? "?") : "unreachable",
      r.reachable ? (r.route ?? "-") : "-",
      r.mobileApi === undefined ? "-" : r.mobileApi ? "on" : "off",
      r.tls,
      r.ssoHost ?? "-",
      r.formMatches === undefined ? "-" : r.formMatches ? "yes" : "NO",
      r.drift.length ? `DRIFT: ${r.drift.join("; ")}` : "",
    ]);
    const head = ["portal", "host", "version", "route", "mobile", "tls", "sso host", "form ok", "notes"];
    const widths = head.map((h, i) => Math.min(42, Math.max(h.length, ...rows.map((r) => r[i].length))));
    const line = (cols: string[]) => cols.map((c, i) => (i === cols.length - 1 ? c : c.padEnd(widths[i]))).join("  ");
    console.log(line(head));
    console.log(widths.map((w) => "-".repeat(w)).join("  "));
    for (const r of rows) console.log(line(r));
    const drifted = results.filter((r) => r.drift.length).length;
    console.log(`\n${results.length} portals, ${results.filter((r) => r.reachable).length} reachable, ${drifted} with drift.`);
  }
  console.log(
    `Requests sent: ${Object.values(audit.byOrigin).reduce((n, t) => n + (t?.sent ?? 0), 0)}, ` +
      `counted eClass visits: ${Object.values(audit.byOrigin).reduce((n, t) => n + (t?.counted ?? 0), 0)}, ` +
      `refused: ${Object.values(audit.byOrigin).reduce((n, t) => n + (t?.blocked ?? 0), 0)}.`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
