import type { PortalSpec } from "@myclass/shared";
import type { EclassHttp, HttpResponse } from "./http.js";
import {
  detectSsoOutcome,
  findLoginPageSsoLink,
  isFirewallBlock,
  isLoggedOutPage,
  parseAutoPostForm,
  parseCasLoginForm,
  parseIdentityXml,
  parseNativeLoginForm,
  parseUserDisplayName,
  type IdentityInfo,
  type SsoOutcome,
} from "./parsers.js";
import { withOrigin } from "./request-origin.js";
import { hmuBetaEnabled, portalByBase } from "./universities.js";

/*
 * Signing in to one Open eClass portal, whatever the university uses:
 * - Apereo CAS (UniPi and most universities): cas.php -> sso.<uni>.gr #fm1 -> back with a ticket
 * - Shibboleth SAML (UPatras): /secure/ -> IdP (localStorage pre-page, j_username/j_password,
 *   `_eventId_proceed`) -> SAMLResponse auto-post back to the SP
 * - CAS on a Shibboleth IdP (DUTH, TUC): cas.php -> /idp/profile/cas/login, same IdP form
 * - Keycloak (HUA): keycloak.php -> #kc-form-login (absolute action) -> back with a code
 * - native: eClass' own form (mlogin.php when the mobile API is on, else the web form)
 * - HMU's JSON API (beta, behind MYCLASS_HMU_BETA=1)
 *
 * CAPTCHAs, one-time codes and consent / terms pages are never answered or skipped: the sign-in
 * stops with a clear message instead (SsoRefusedError).
 */

export type SsoRefusal = SsoOutcome | "sso_unsupported";

/** The sign-in stopped at something myClass must not or cannot do on the student's behalf. */
export class SsoRefusedError extends Error {
  constructor(
    readonly code: SsoRefusal,
    message: string,
  ) {
    super(message);
    this.name = "SsoRefusedError";
  }
}

export class FirewallError extends Error {
  constructor(host: string) {
    super(`The university firewall of ${host} blocked the request. Try again in a few minutes.`);
  }
}

/** Kept word for word from the original CAS flow. */
export const BAD_SSO_CREDENTIALS = "Invalid username or password (check your university SSO credentials)";
export const BAD_ECLASS_CREDENTIALS = "Wrong username or password (check the eClass account of your university)";

function refusal(code: SsoRefusal, host: string): SsoRefusedError {
  switch (code) {
    case "bad_credentials":
      return new SsoRefusedError(code, BAD_SSO_CREDENTIALS);
    case "sso_consent":
      return new SsoRefusedError(
        code,
        `The sign-in at ${host} asks you to accept what is shared with eClass (or its terms). ` +
          `Sign in once at https://${host} in a browser and answer it yourself, then try again here. myClass never accepts it for you.`,
      );
    case "sso_second_factor":
      return new SsoRefusedError(
        code,
        `This university's sign-in (${host}) needs a one-time code or another extra step that myClass cannot handle.`,
      );
    case "sso_captcha":
      return new SsoRefusedError(code, `This university's sign-in (${host}) needs a CAPTCHA that myClass cannot handle.`);
    default:
      return new SsoRefusedError(code, `myClass cannot sign in to ${host} yet.`);
  }
}

const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

/** True for a page of the eClass portal itself (not an IdP), base path included. */
function onPortal(url: string, base: string): boolean {
  try {
    const u = new URL(url);
    const b = new URL(base);
    const prefix = b.pathname.replace(/\/+$/, "");
    return u.host === b.host && (!prefix || u.pathname === prefix || u.pathname.startsWith(`${prefix}/`));
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ */
/* What each portal offers (cached)                                    */
/* ------------------------------------------------------------------ */

const DAY_MS = 24 * 60 * 60 * 1000;
interface PortalInfo {
  at: number;
  identity?: IdentityInfo;
  ssoStart?: string;
}
const portalInfo = new Map<string, PortalInfo>();

/** Only for tests. */
export function resetSsoCachesForTests() {
  portalInfo.clear();
}

/** The registry's view of a portal; unknown portals are treated like UniPi's (CAS, mobile API on). */
export function portalSpecFor(base: string): PortalSpec {
  return (
    portalByBase(base)?.portal ?? {
      id: "main",
      baseUrl: base,
      label: hostOf(base),
      auth: "cas",
      mobileApi: true,
      version: "?",
      status: "untested",
    }
  );
}

async function readIdentity(http: EclassHttp, base: string): Promise<IdentityInfo | undefined> {
  try {
    const res = await http.getText(`${base}/modules/mobile/midentity.php`);
    if (res.html.includes("<identity") || /^\s*NOTENABLED\s*$/.test(res.html)) return parseIdentityXml(res.html, base);
  } catch {
    /* no mobile identity: use the defaults */
  }
  return undefined;
}

/** The Open eClass release and mobile-API state of a portal, as midentity.php last said (if known). */
export function knownPortalInfo(base: string): { version?: string; mobileApi?: boolean } {
  const info = portalInfo.get(base.replace(/\/+$/, ""));
  if (!info?.identity) return {};
  return { version: info.identity.version, mobileApi: !info.identity.notEnabled };
}

/** A release as a comparable number: major + minor / 100 (`4.4.3` -> 4.04, `3.16.1` -> 3.16). */
export function releaseNumber(version: string | undefined): number | undefined {
  const m = version?.match(/^(\d+)\.(\d+)/);
  return m ? Number(m[1]) + Number(m[2]) / 100 : undefined;
}

/** A portal's release (see releaseNumber), from midentity.php when seen, else the registry. */
export function portalRelease(base: string): number | undefined {
  return releaseNumber(knownPortalInfo(base).version) ?? releaseNumber(portalSpecFor(base).version);
}

/**
 * Where the SSO sign-in starts, most specific first: the login page's button (4.x `.sso-btn`, 3.x
 * cas.php link), any `<auth url>` of midentity.php, the registry's `ssoStartUrl`, then cas.php.
 */
export async function discoverSsoStart(
  http: EclassHttp,
  spec: PortalSpec,
  identity: IdentityInfo | undefined,
): Promise<string | undefined> {
  const base = spec.baseUrl;
  let fromLoginPage: string | undefined;
  try {
    const page = await http.getText(`${base}/main/login_form.php`);
    if (page.status < 400 && onPortal(page.url, base)) fromLoginPage = findLoginPageSsoLink(page.html, page.url, spec.auth);
  } catch {
    /* no login page: try the next source */
  }
  // Keycloak portals: keycloak.php, or cas.php where Keycloak serves the CAS protocol (ASPETE);
  // never the secure/ that older midentity.php still lists for them (HUA)
  const fromIdentity =
    spec.auth === "keycloak"
      ? (identity?.authUrls.find((a) => /keycloak\.php/i.test(a.url || ""))?.url ?? identity?.casUrl)
      : spec.auth === "shib-saml"
        ? (identity?.authUrls.find((a) => /\/secure\//i.test(a.url || ""))?.url ?? identity?.ssoUrl)
        : (identity?.casUrl ?? identity?.ssoUrl);
  return fromLoginPage ?? fromIdentity ?? spec.ssoStartUrl ?? `${base}/modules/auth/cas.php`;
}

/** Adds `next=/modules/mobile/mtoken.php` (a mobile-API token at the end) when the portal has the API on. */
export function withMobileNext(url: string, mobileApi: boolean): string {
  if (!mobileApi || /[?&]next=/.test(url)) return url;
  return `${url}${url.includes("?") ? "&" : "?"}next=/modules/mobile/mtoken.php`;
}

/* ------------------------------------------------------------------ */
/* The sign-in                                                         */
/* ------------------------------------------------------------------ */

export interface PortalLoginResult {
  displayName?: string;
  mobileToken?: string;
}

/**
 * Authenticates one Open eClass portal (`baseUrl`) into the provided cookie jar through the
 * university's SSO, falling back to eClass' native login. Throws unless the portal ends up with
 * an active session. Every request runs as "login" (hit-free pages only).
 */
export function authenticatePortalSession(
  http: EclassHttp,
  baseUrl: string,
  username: string,
  password: string,
  spec?: PortalSpec,
): Promise<PortalLoginResult> {
  const base = baseUrl.replace(/\/$/, "");
  return withOrigin("login", () => authenticateNow(http, base, username, password, spec ?? portalSpecFor(base)));
}

async function authenticateNow(
  http: EclassHttp,
  base: string,
  username: string,
  password: string,
  spec: PortalSpec,
): Promise<PortalLoginResult> {
  const host = hostOf(base);
  if (spec.auth === "hmu-json" && !hmuBetaEnabled()) throw refusal("sso_unsupported", host);

  let info = portalInfo.get(base);
  if (!info || Date.now() - info.at > DAY_MS) {
    info = { at: Date.now(), identity: await readIdentity(http, base) };
    portalInfo.set(base, info);
  }
  const identity = info.identity;
  const mobileApi = spec.mobileApi && !identity?.notEnabled;

  let mobileToken: string | undefined;
  const takeToken = (loc?: string) => {
    if (loc?.startsWith("eclass-token:")) {
      mobileToken = decodeURIComponent(loc).split("|")[1];
      return true;
    }
    return false;
  };

  // An identity that lists only the plain username/password method has no <auth url> at all (no SSO)
  const hasSso = spec.auth !== "native" && (!identity || identity.notEnabled || identity.authUrls.some((a) => a.url));
  let ssoAccepted = false;

  if (hasSso && spec.auth === "hmu-json") {
    const res = await hmuLogin(http, base, username, password, mobileApi, takeToken);
    ssoAccepted = res;
  } else if (hasSso) {
    info.ssoStart ??= await discoverSsoStart(http, spec, identity);
    let page: HttpResponse = await http.request(withMobileNext(info.ssoStart!, mobileApi));
    let html = takeToken(page.unfollowedLocation) ? "" : await page.text();
    let credentialsSent = false;

    // Walk the SSO flow: login form -> (optional SAML / proceed auto-post forms) -> back to eClass
    for (let hop = 0; hop < 8 && !mobileToken; hop++) {
      if (isFirewallBlock(page.status, html)) throw new FirewallError(hostOf(page.url));
      const onIdp = !onPortal(page.url, base);
      if (onIdp) {
        const outcome = detectSsoOutcome(page.url, html);
        // A wrong password re-shows the form with an error; anything else is never answered for the student
        if (outcome && (outcome !== "bad_credentials" || credentialsSent)) throw refusal(outcome, hostOf(page.url));
      }
      const loginForm = parseCasLoginForm(html, page.url);
      if (loginForm?.passField && !/\/modules\/|login_form\.php/.test(new URL(page.url).pathname)) {
        if (credentialsSent) throw refusal("bad_credentials", hostOf(page.url));
        credentialsSent = true;
        page = await http.request(loginForm.actionUrl, {
          method: "POST",
          form: {
            ...loginForm.fields,
            [loginForm.userField ?? "username"]: username,
            [loginForm.passField]: password,
          },
          headers: { Referer: page.url, Origin: new URL(page.url).origin },
        });
        html = takeToken(page.unfollowedLocation) ? "" : await page.text();
        continue;
      }
      const autoForm = parseAutoPostForm(html, page.url);
      if (autoForm) {
        page = await http.request(autoForm.actionUrl, {
          method: "POST",
          form: autoForm.fields,
          headers: { Referer: page.url },
        });
        html = takeToken(page.unfollowedLocation) ? "" : await page.text();
        continue;
      }
      break;
    }
    ssoAccepted = credentialsSent || Boolean(mobileToken);
  }

  // Step 2: make sure the regular web session is active (needed for every HTML page we scrape)
  let portfolio = await http.getText(`${base}/main/portfolio.php`);
  if (isFirewallBlock(portfolio.status, portfolio.html)) throw new FirewallError(host);

  if (isLoggedOutPage(portfolio.url, portfolio.html) && mobileToken) {
    await http.request(
      `${base}/modules/mobile/mlogin.php?redirect=${encodeURIComponent(`${base}/main/portfolio.php`)}`,
      { method: "POST", form: { token: mobileToken } },
    );
    portfolio = await http.getText(`${base}/main/portfolio.php`);
  }

  let nativeRefused = false;
  let mobileNotEnabled = !mobileApi;
  if (isLoggedOutPage(portfolio.url, portfolio.html) && mobileApi) {
    // Native eClass account (no SSO, or SSO account linked to a local one)
    const mlogin = await http.request(`${base}/modules/mobile/mlogin.php`, {
      method: "POST",
      form: { uname: username, pass: password },
    });
    const tokenText = (await mlogin.text()).trim();
    if (tokenText === "FAILED") nativeRefused = true;
    if (tokenText === "NOTENABLED") mobileNotEnabled = true;
    if (tokenText && !/^(FAILED|USERNOTACTIVE|NOTENABLED|EXPIRED)$/.test(tokenText) && tokenText.length < 200) {
      mobileToken = tokenText;
      await http.request(
        `${base}/modules/mobile/mlogin.php?redirect=${encodeURIComponent(`${base}/main/portfolio.php`)}`,
        { method: "POST", form: { token: mobileToken } },
      );
      portfolio = await http.getText(`${base}/main/portfolio.php`);
    }
  }

  // Portals with the mobile API off (Panteion, UOWM, …): eClass' own web form instead of mlogin.php
  if (isLoggedOutPage(portfolio.url, portfolio.html) && mobileNotEnabled && !nativeRefused) {
    const after = await nativeWebLogin(http, base, username, password);
    if (after) portfolio = after;
  }

  if (isLoggedOutPage(portfolio.url, portfolio.html)) {
    if (spec.auth === "native" || (!ssoAccepted && (nativeRefused || mobileNotEnabled))) {
      throw new SsoRefusedError("bad_credentials", BAD_ECLASS_CREDENTIALS);
    }
    throw new Error(
      `Signed in to the university SSO, but ${host} did not open an eClass session. ` +
        `Log in once at https://${host} in a browser (to accept the terms / create your eClass account), then try again.`,
    );
  }

  if (mobileToken) http.tokens[base] = mobileToken;
  return { displayName: parseUserDisplayName(portfolio.html), mobileToken };
}

/**
 * eClass' own sign-in form: GET main/login_form.php, then POST `${base}/?login_page=1` with
 * uname, pass, submit and the form's hidden fields. Returns the portfolio page afterwards.
 */
async function nativeWebLogin(
  http: EclassHttp,
  base: string,
  username: string,
  password: string,
): Promise<{ url: string; html: string; status: number; hops: string[] } | undefined> {
  const page = await http.getText(`${base}/main/login_form.php`);
  const form = parseNativeLoginForm(page.html, page.url);
  // The form must post back to this portal; anything else is not eClass' own form
  const action = form && onPortal(form.actionUrl, base) ? form.actionUrl : `${base}/?login_page=1`;
  await http.request(action, {
    method: "POST",
    form: { ...(form?.fields ?? { submit: "" }), uname: username, pass: password },
    headers: { Referer: page.url, Origin: new URL(base).origin },
  });
  return http.getText(`${base}/main/portfolio.php`);
}

/* ------------------------------------------------------------------ */
/* Hellenic Mediterranean University (beta, behind a flag)             */
/* ------------------------------------------------------------------ */

/**
 * auth.hmu.gr is an Angular app without an HTML form: GET /cas/idp/login?service=… returns a
 * request id, POST /cas/idp/login?request_id=… takes the credentials as JSON and answers with the
 * CAS redirect (ticket) back into cas.php. It may demand a reCAPTCHA or a second factor: then the
 * sign-in stops. Returns whether the credentials were accepted.
 */
async function hmuLogin(
  http: EclassHttp,
  base: string,
  username: string,
  password: string,
  mobileApi: boolean,
  takeToken: (loc?: string) => boolean,
): Promise<boolean> {
  const start = await http.request(withMobileNext(`${base}/modules/auth/cas.php`, mobileApi));
  if (takeToken(start.unfollowedLocation)) return true;
  await start.raw.body?.cancel();
  const loginUrl = new URL(start.url);
  // Already signed in: eClass answered itself
  if (onPortal(start.url, base)) return true;
  const service = loginUrl.searchParams.get("service");
  if (!service) throw refusal("sso_unsupported", loginUrl.host);

  const init = await http.request(`${loginUrl.origin}/cas/idp/login?service=${encodeURIComponent(service)}`, {
    headers: { Accept: "application/json" },
  });
  let initBody: Record<string, unknown>;
  try {
    initBody = JSON.parse(await init.text()) as Record<string, unknown>;
  } catch {
    throw refusal("sso_unsupported", loginUrl.host);
  }
  if (demandsCaptcha(initBody)) throw refusal("sso_captcha", loginUrl.host);
  const requestId = initBody.request_id ?? initBody.requestId;
  if (typeof requestId !== "string" && typeof requestId !== "number") throw refusal("sso_unsupported", loginUrl.host);

  const res = await http.request(`${loginUrl.origin}/cas/idp/login?request_id=${encodeURIComponent(String(requestId))}`, {
    method: "POST",
    json: { username, password, recaptcha: "", rememberMe: false },
    headers: { Accept: "application/json", Referer: loginUrl.toString(), Origin: loginUrl.origin },
  });
  let body: Record<string, unknown> = {};
  try {
    body = JSON.parse(await res.text()) as Record<string, unknown>;
  } catch {
    /* not JSON: treated as a refusal below */
  }
  const twoFactor = body.twoFactor as { is2Factor?: boolean } | undefined;
  if (twoFactor?.is2Factor) throw refusal("sso_second_factor", loginUrl.host);
  if (demandsCaptcha(body)) throw refusal("sso_captcha", loginUrl.host);
  const redirect = typeof body.redirect === "string" ? body.redirect : undefined;
  if (!redirect) throw refusal("bad_credentials", loginUrl.host);
  const back = await http.request(new URL(redirect, loginUrl).toString());
  takeToken(back.unfollowedLocation);
  await back.raw.body?.cancel().catch(() => undefined);
  return true;
}

function demandsCaptcha(body: Record<string, unknown>): boolean {
  const text = JSON.stringify(body).toLowerCase();
  return /"(?:recaptcha|captcha)(?:required|_required|enabled)?"\s*:\s*true/.test(text) || /recaptcha (?:is )?required|invalid recaptcha|captcha/i.test(String(body.error ?? body.message ?? ""));
}
