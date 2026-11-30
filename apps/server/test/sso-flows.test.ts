import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  APEREO_CAPTCHA,
  APEREO_ERROR,
  APEREO_LOGIN,
  eclass3LoginForm,
  eclass44LoginForm,
  identityXml,
  KEYCLOAK_ACTION,
  KEYCLOAK_ERROR,
  KEYCLOAK_LOGIN,
  KEYCLOAK_OTP,
  PORTFOLIO,
  samlPost,
  SHIB_CONSENT,
  SHIB_LOCALSTORAGE,
  shibError,
  shibLogin,
  SIGNED_OUT_HOME,
} from "./fixtures/sso-pages.js";

/*
 * Every sign-in route, end to end against fake portals and identity providers behind undici
 * (nothing leaves the machine, no real account): Apereo CAS, Shibboleth SAML, CAS on a Shibboleth
 * IdP, Keycloak, eClass' native web form, mlogin.php and HMU's JSON API. Also the refusals
 * (wrong password, consent, one-time code, CAPTCHA) and that no request reaches a counted page.
 */

interface Sent {
  url: string;
  method: string;
  body: string;
  contentType?: string;
}

const world = vi.hoisted(() => ({
  sent: [] as Array<{ url: string; method: string; body: string; contentType?: string }>,
  handler: (() => new Response("no handler", { status: 500 })) as (req: {
    url: URL;
    method: string;
    body: string;
  }) => Response,
}));

vi.mock("undici", async (importOriginal) => {
  const actual = await importOriginal<typeof import("undici")>();
  return {
    ...actual,
    fetch: async (input: string | URL, init?: { method?: string; body?: unknown; headers?: Record<string, string> }) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" ? init.body : "";
      world.sent.push({ url, method, body, contentType: init?.headers?.["Content-Type"] });
      return world.handler({ url: new URL(url), method, body });
    },
  };
});

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "myclass-sso-test-"));

type Sso = typeof import("../src/eclass/sso.js");
type Http = typeof import("../src/eclass/http.js");
type Origin = typeof import("../src/eclass/request-origin.js");
type Audit = typeof import("../src/eclass/request-audit.js");
type Unis = typeof import("../src/eclass/universities.js");
let sso: Sso;
let httpMod: Http;
let origin: Origin;
let audit: Audit;
let unis: Unis;

beforeAll(async () => {
  sso = await import("../src/eclass/sso.js");
  httpMod = await import("../src/eclass/http.js");
  origin = await import("../src/eclass/request-origin.js");
  audit = await import("../src/eclass/request-audit.js");
  unis = await import("../src/eclass/universities.js");
});

beforeEach(() => {
  world.sent.length = 0;
  sso.resetSsoCachesForTests();
  audit.resetEclassRequestAuditForTests();
  delete process.env.MYCLASS_HMU_BETA;
});

const html = (body: string, status = 200) => new Response(body, { status, headers: { "content-type": "text/html; charset=utf-8" } });
const xml = (body: string) => new Response(body, { headers: { "content-type": "text/xml; charset=utf-8" } });
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
const redirect = (location: string) => new Response(null, { status: 302, headers: { location } });

const NEXT = "next=/modules/mobile/mtoken.php";
const form = (s: Sent) => Object.fromEntries(new URLSearchParams(s.body));
const posts = (host: string) => world.sent.filter((r) => r.method === "POST" && new URL(r.url).host === host);
const requested = (needle: string) => world.sent.some((r) => r.url.includes(needle));

/** No request of the sign-in reached a page eClass counts, and none was refused on the way. */
function expectNoCountedOrRefused() {
  expect(world.sent.filter((r) => origin.eclassHitFor(r.url))).toEqual([]);
  expect(audit.eclassRequestAudit().recent.filter((e) => e.blocked)).toEqual([]);
}

/**
 * A fake eClass portal: midentity/login page as given, a session flag set by `signIn()`, the
 * portfolio and mtoken.php that answer accordingly.
 */
function portal(base: string, opts: { identity?: string; loginForm?: string; mobile?: boolean }) {
  const state = { signedIn: false };
  const b = new URL(base);
  const prefix = b.pathname.replace(/\/+$/, "");
  return {
    state,
    host: b.host,
    handle(u: URL, method: string, body: string): Response | undefined {
      if (u.host !== b.host) return undefined;
      const p = u.pathname.slice(prefix.length) || "/";
      if (p === "/modules/mobile/midentity.php") return opts.identity === undefined ? html("Not found", 404) : xml(opts.identity);
      if (p === "/main/login_form.php") return opts.loginForm === undefined ? html("Not found", 404) : html(opts.loginForm);
      if (p === "/main/portfolio.php") return html(state.signedIn ? PORTFOLIO : SIGNED_OUT_HOME);
      if (p === "/modules/mobile/mtoken.php") return state.signedIn ? redirect("eclass-token:student1|TOKEN123") : html("FAILED");
      if (p === "/" && u.searchParams.get("next")) return redirect(`${base}${u.searchParams.get("next")}`);
      if (p === "/" && method === "GET") return state.signedIn ? redirect(`${base}/main/portfolio.php`) : html(SIGNED_OUT_HOME);
      if (p === "/modules/mobile/mlogin.php" && method === "POST") {
        const f = Object.fromEntries(new URLSearchParams(body));
        if (f.token) {
          state.signedIn = f.token === "TOKEN55" || f.token === "TOKEN123";
          return redirect(`${base}/main/portfolio.php`);
        }
        if (opts.mobile === false) return html("NOTENABLED");
        return html(f.uname === "student1" && f.pass === "right-pass" ? "TOKEN55" : "FAILED");
      }
      if (p === "/" && method === "POST" && u.searchParams.get("login_page") === "1") {
        const f = Object.fromEntries(new URLSearchParams(body));
        state.signedIn = f.uname === "student1" && f.pass === "right-pass";
        return state.signedIn ? redirect(`${base}/main/portfolio.php`) : html(SIGNED_OUT_HOME);
      }
      return undefined;
    },
  };
}

const login = (base: string, password = "right-pass", spec?: Parameters<Sso["authenticatePortalSession"]>[4]) =>
  sso.authenticatePortalSession(new httpMod.EclassHttp(), base, "student1", password, spec);

/* ------------------------------------------------------------------ */

describe("Apereo CAS (UoA and the other CAS universities)", () => {
  const base = "https://eclass.uoa.gr";
  const setup = (idpPage = APEREO_LOGIN) => {
    const p = portal(base, {
      identity: identityXml("4.4.3", [{ title: "CAS", url: `${base}/modules/auth/cas.php?${NEXT}` }, { title: "eclass" }]),
      loginForm: eclass44LoginForm(base, "modules/auth/cas.php"),
    });
    world.handler = ({ url, method, body }) => {
      const own = p.handle(url, method, body);
      if (own) return own;
      if (url.pathname === "/modules/auth/cas.php") {
        if (url.searchParams.get("ticket") === "ST-1") {
          p.state.signedIn = true;
          return redirect(`${base}/?${NEXT}`);
        }
        return redirect(`https://sso.uoa.gr/login?service=${encodeURIComponent(url.toString())}`);
      }
      if (url.host === "sso.uoa.gr" && method === "GET") return html(idpPage);
      if (url.host === "sso.uoa.gr" && method === "POST") {
        const f = Object.fromEntries(new URLSearchParams(body));
        return f.password === "right-pass" ? redirect(`${base}/modules/auth/cas.php?${NEXT}&ticket=ST-1`) : html(APEREO_ERROR);
      }
      return html("Not found", 404);
    };
    return p;
  };

  it("signs in with the #fm1 form and comes back with a mobile token", async () => {
    setup();
    const res = await login(base);
    expect(res).toEqual({ displayName: "ΔΟΚΙΜΑΣΤΙΚΟΣ ΦΟΙΤΗΤΗΣ", mobileToken: "TOKEN123" });
    const [post] = posts("sso.uoa.gr");
    expect(post.url).toBe("https://sso.uoa.gr/login");
    expect(form(post)).toEqual({
      username: "student1",
      password: "right-pass",
      execution: "EXECUTION-TOKEN-1",
      _eventId: "submit",
      geolocation: "",
    });
    // The SSO starts where the login page's button points, with the mobile token as the next page
    expect(requested(`/modules/auth/cas.php?${NEXT}`)).toBe(true);
    expectNoCountedOrRefused();
  });

  it("a wrong password is one attempt and a clear error, never a loop", async () => {
    setup();
    await expect(login(base, "wrong")).rejects.toMatchObject({ code: "bad_credentials", message: sso.BAD_SSO_CREDENTIALS });
    expect(posts("sso.uoa.gr")).toHaveLength(1);
    expectNoCountedOrRefused();
  });

  it("stops at a CAPTCHA without sending the password", async () => {
    setup(APEREO_CAPTCHA);
    await expect(login(base)).rejects.toMatchObject({ code: "sso_captcha" });
    expect(posts("sso.uoa.gr")).toHaveLength(0);
  });

  it("does not ask for the mobile token where the mobile API is off (Panteion, UOWM)", async () => {
    const pb = "https://openeclass.panteion.gr";
    const p = portal(pb, { identity: "NOTENABLED", loginForm: eclass44LoginForm(pb, "modules/auth/cas.php"), mobile: false });
    world.handler = ({ url, method, body }) => {
      const own = p.handle(url, method, body);
      if (own) return own;
      if (url.pathname === "/modules/auth/cas.php") {
        if (url.searchParams.get("ticket")) {
          p.state.signedIn = true;
          return redirect(`${pb}/`);
        }
        return redirect(`https://sso.panteion.gr/login?service=${encodeURIComponent(url.toString())}`);
      }
      if (url.host === "sso.panteion.gr" && method === "GET") return html(APEREO_LOGIN);
      if (url.host === "sso.panteion.gr") return redirect(`${pb}/modules/auth/cas.php?ticket=ST-2`);
      return html("Not found", 404);
    };
    const res = await login(pb);
    expect(res.displayName).toBe("ΔΟΚΙΜΑΣΤΙΚΟΣ ΦΟΙΤΗΤΗΣ");
    expect(res.mobileToken).toBeUndefined();
    expect(world.sent.some((r) => r.url.includes("mtoken.php") || r.url.includes("mlogin.php"))).toBe(false);
    expectNoCountedOrRefused();
  });
});

describe("Shibboleth", () => {
  it("SAML (UPatras): localStorage page, j_username/j_password with _eventId_proceed, SAML post back", async () => {
    const base = "https://eclass.upatras.gr";
    const p = portal(base, {
      identity: identityXml("4.4.2", [{ title: "Shibboleth", url: `${base}/secure/?${NEXT}` }, { title: "eclass" }]),
      loginForm: eclass44LoginForm(base, "secure/"),
    });
    world.handler = ({ url, method, body }) => {
      const own = p.handle(url, method, body);
      if (own) return own;
      if (url.host === p.host && url.pathname === "/secure/") {
        return p.state.signedIn
          ? redirect(`${base}/modules/mobile/mtoken.php`)
          : redirect("https://idp.upnet.gr/idp/profile/SAML2/Redirect/SSO?SAMLRequest=REQ&RelayState=ss%3Amem%3Arelay1");
      }
      if (url.host === p.host && url.pathname === "/Shibboleth.sso/SAML2/POST" && method === "POST") {
        p.state.signedIn = form({ url: "", method, body }).SAMLResponse === "PHNhbWxwOlJlc3BvbnNlPg==";
        return redirect(`${base}/secure/?${NEXT}`);
      }
      if (url.host === "idp.upnet.gr") {
        const exec = url.searchParams.get("execution");
        if (method === "GET" && !exec) return redirect("/idp/profile/SAML2/Redirect/SSO?execution=e1s1");
        if (method === "GET" && exec === "e1s1") return html(SHIB_LOCALSTORAGE);
        if (method === "POST" && exec === "e1s1") return html(shibLogin("/idp/profile/SAML2/Redirect/SSO?execution=e1s2"));
        if (method === "POST" && exec === "e1s2") {
          return form({ url: "", method, body }).j_password === "right-pass"
            ? html(samlPost(`${base}/Shibboleth.sso/SAML2/POST`))
            : html(shibError("/idp/profile/SAML2/Redirect/SSO?execution=e1s3"));
        }
      }
      return html("Not found", 404);
    };

    const res = await login(base);
    expect(res).toEqual({ displayName: "ΔΟΚΙΜΑΣΤΙΚΟΣ ΦΟΙΤΗΤΗΣ", mobileToken: "TOKEN123" });
    const [lsPost, loginPost] = posts("idp.upnet.gr");
    expect(form(lsPost)._eventId_proceed).toBe("");
    expect(form(loginPost)).toEqual({ csrf_token: "_csrf2", j_username: "student1", j_password: "right-pass", _eventId_proceed: "" });
    // Unchecked boxes are never sent: consent is not revoked, and no `_eventId=submit` either
    expect(loginPost.body).not.toContain("_shib_idp_revokeConsent");
    expect(loginPost.body).not.toContain("_eventId=submit");
    expect(posts(p.host).find((r) => r.url.endsWith("/Shibboleth.sso/SAML2/POST"))).toBeTruthy();
    expectNoCountedOrRefused();

    // Wrong password: the error page, one attempt
    world.sent.length = 0;
    p.state.signedIn = false;
    sso.resetSsoCachesForTests();
    await expect(login(base, "wrong")).rejects.toMatchObject({ code: "bad_credentials" });
    expect(posts("idp.upnet.gr").filter((r) => form(r).j_password !== undefined)).toHaveLength(1);
  });

  it("CAS on a Shibboleth IdP (DUTH, TUC): cas.php -> /idp/profile/cas/login", async () => {
    const base = "https://eclass.duth.gr";
    const p = portal(base, {
      identity: identityXml("4.4.3", [{ title: "CAS", url: `${base}/modules/auth/cas.php?${NEXT}` }]),
      loginForm: eclass44LoginForm(base, "modules/auth/cas.php"),
    });
    world.handler = ({ url, method, body }) => {
      const own = p.handle(url, method, body);
      if (own) return own;
      if (url.host === p.host && url.pathname === "/modules/auth/cas.php") {
        if (url.searchParams.get("ticket") === "ST-9") {
          p.state.signedIn = true;
          return redirect(`${base}/?${NEXT}`);
        }
        return redirect(`https://idp.duth.gr/idp/profile/cas/login?service=${encodeURIComponent(url.toString())}`);
      }
      if (url.host === "idp.duth.gr") {
        const exec = url.searchParams.get("execution");
        if (method === "GET" && !exec) return redirect("/idp/profile/cas/login?execution=e1s1");
        if (method === "GET") return html(SHIB_LOCALSTORAGE.replace("/idp/profile/SAML2/Redirect/SSO", "/idp/profile/cas/login"));
        if (exec === "e1s1") return html(shibLogin("/idp/profile/cas/login?execution=e1s2"));
        if (exec === "e1s2") {
          const f = form({ url: "", method, body });
          return f.j_password === "right-pass" && "_eventId_proceed" in f
            ? redirect(`${base}/modules/auth/cas.php?${NEXT}&ticket=ST-9`)
            : html(shibError("/idp/profile/cas/login?execution=e1s3"));
        }
      }
      return html("Not found", 404);
    };
    const res = await login(base);
    expect(res.mobileToken).toBe("TOKEN123");
    expect(form(posts("idp.duth.gr")[1])).toMatchObject({ j_username: "student1", _eventId_proceed: "" });
    expectNoCountedOrRefused();
  });

  it("stops at an attribute-release consent page and never accepts it", async () => {
    const base = "https://eclass.upatras.gr";
    const p = portal(base, { identity: identityXml("4.4.2", [{ title: "Shibboleth", url: `${base}/secure/?${NEXT}` }]) });
    world.handler = ({ url, method, body }) => {
      const own = p.handle(url, method, body);
      if (own) return own;
      if (url.host === p.host && url.pathname === "/secure/") return redirect("https://idp.upnet.gr/idp/profile/SAML2/Redirect/SSO?execution=e1s2");
      if (url.host === "idp.upnet.gr" && method === "GET") return html(shibLogin("/idp/profile/SAML2/Redirect/SSO?execution=e1s2"));
      if (url.host === "idp.upnet.gr" && method === "POST") return html(SHIB_CONSENT);
      return html("Not found", 404);
    };
    await expect(login(base)).rejects.toMatchObject({ code: "sso_consent" });
    const idpPosts = posts("idp.upnet.gr");
    expect(idpPosts).toHaveLength(1);
    expect(idpPosts.some((r) => r.body.includes("_shib_idp_consentOptions"))).toBe(false);
    const err = (await login(base).catch((e: Error) => e)) as Error;
    expect(err.message).toContain("https://idp.upnet.gr");
  });
});

describe("Keycloak (HUA)", () => {
  const base = "https://eclass.hua.gr";
  const setup = (afterPost: "ok" | "error" | "otp" | "required-action") => {
    const p = portal(base, {
      // midentity.php still advertises /secure/; the login page's button is keycloak.php
      identity: identityXml("4.3.3", [{ title: "Shibboleth", url: `${base}/secure/?${NEXT}` }]),
      loginForm: eclass44LoginForm(base, "modules/auth/keycloak.php"),
    });
    world.handler = ({ url, method, body }) => {
      const own = p.handle(url, method, body);
      if (own) return own;
      if (url.host === p.host && url.pathname === "/modules/auth/keycloak.php") {
        if (url.searchParams.get("code") === "C1") {
          p.state.signedIn = true;
          return redirect(`${base}/`);
        }
        return redirect(
          `https://auth.hua.gr/realms/HUA/protocol/openid-connect/auth?client_id=eclass&redirect_uri=${encodeURIComponent(`${base}/modules/auth/keycloak.php`)}&state=S1`,
        );
      }
      if (url.host === p.host && url.pathname === "/secure/") return html("should not be used", 500);
      if (url.host === "auth.hua.gr" && method === "GET" && url.pathname.endsWith("/required-action")) return html(KEYCLOAK_OTP);
      if (url.host === "auth.hua.gr" && method === "GET") return html(KEYCLOAK_LOGIN);
      if (url.host === "auth.hua.gr" && method === "POST") {
        if (afterPost === "ok") return redirect(`${base}/modules/auth/keycloak.php?state=S1&code=C1`);
        if (afterPost === "otp") return html(KEYCLOAK_OTP);
        if (afterPost === "required-action") return redirect("https://auth.hua.gr/realms/HUA/login-actions/required-action?execution=CONFIGURE_TOTP");
        return html(KEYCLOAK_ERROR);
      }
      return html("Not found", 404);
    };
    return p;
  };

  it("posts #kc-form-login to its absolute action; the login page button beats midentity.php", async () => {
    setup("ok");
    const res = await login(base);
    expect(res.displayName).toBe("ΔΟΚΙΜΑΣΤΙΚΟΣ ΦΟΙΤΗΤΗΣ");
    const [post] = posts("auth.hua.gr");
    expect(post.url).toBe(KEYCLOAK_ACTION);
    expect(form(post)).toEqual({ username: "student1", password: "right-pass", credentialId: "", login: "Sign In" });
    expect(requested("/secure/")).toBe(false);
    expectNoCountedOrRefused();
  });

  it("wrong password, one-time code and required actions stop with a clear reason", async () => {
    setup("error");
    await expect(login(base, "wrong")).rejects.toMatchObject({ code: "bad_credentials" });
    expect(posts("auth.hua.gr")).toHaveLength(1);
    setup("otp");
    sso.resetSsoCachesForTests();
    await expect(login(base)).rejects.toMatchObject({ code: "sso_second_factor" });
    setup("required-action");
    sso.resetSsoCachesForTests();
    await expect(login(base)).rejects.toMatchObject({ code: "sso_second_factor" });
    // The one-time code form is never posted
    expect(world.sent.filter((r) => r.method === "POST" && r.body.includes("otp="))).toEqual([]);
  });
});

describe("eClass' own sign-in (UNIWA, Aegean, AUA)", () => {
  it("mlogin.php when the mobile API is on (Aegean)", async () => {
    const base = "https://eclass.aegean.gr";
    // Only the plain username/password method: midentity lists no <auth> at all
    const p = portal(base, { identity: identityXml("4.4.3", []) });
    world.handler = ({ url, method, body }) => p.handle(url, method, body) ?? html("Not found", 404);
    const res = await login(base);
    expect(res).toEqual({ displayName: "ΔΟΚΙΜΑΣΤΙΚΟΣ ΦΟΙΤΗΤΗΣ", mobileToken: "TOKEN55" });
    expect(form(posts(p.host)[0])).toEqual({ uname: "student1", pass: "right-pass" });
    expect(requested("cas.php")).toBe(false);
    expectNoCountedOrRefused();

    world.sent.length = 0;
    p.state.signedIn = false;
    await expect(login(base, "wrong")).rejects.toMatchObject({ code: "bad_credentials", message: sso.BAD_ECLASS_CREDENTIALS });
    // mlogin said FAILED: no second try through the web form
    expect(requested("login_page=1")).toBe(false);
  });

  it("the web form when the mobile API is off (POST /?login_page=1 with uname, pass, submit)", async () => {
    const base = "https://eclass.uniwa.gr";
    const p = portal(base, { identity: "NOTENABLED", loginForm: eclass44LoginForm(base, ""), mobile: false });
    world.handler = ({ url, method, body }) => p.handle(url, method, body) ?? html("Not found", 404);
    const spec = { ...unis.findUniversity("uniwa")!.portals[0], mobileApi: false };
    const res = await login(base, "right-pass", spec);
    expect(res.displayName).toBe("ΔΟΚΙΜΑΣΤΙΚΟΣ ΦΟΙΤΗΤΗΣ");
    const post = posts(p.host).find((r) => r.url.includes("login_page=1"))!;
    expect(post.url).toBe(`${base}/?login_page=1`);
    expect(form(post)).toEqual({ submit: "Είσοδος", uname: "student1", pass: "right-pass" });
    expect(requested("mlogin.php")).toBe(false);
    expectNoCountedOrRefused();

    world.sent.length = 0;
    p.state.signedIn = false;
    await expect(login(base, "wrong", spec)).rejects.toMatchObject({ code: "bad_credentials" });
  });

  it("falls back to the web form when mlogin.php answers NOTENABLED", async () => {
    const base = "https://eclass.uniwa.gr";
    const p = portal(base, { identity: identityXml("4.4.2", []), loginForm: eclass3LoginForm(base), mobile: false });
    world.handler = ({ url, method, body }) => p.handle(url, method, body) ?? html("Not found", 404);
    const res = await login(base);
    expect(res.displayName).toBe("ΔΟΚΙΜΑΣΤΙΚΟΣ ΦΟΙΤΗΤΗΣ");
    expect(requested("mlogin.php")).toBe(true);
    expect(form(posts(p.host).find((r) => r.url.includes("login_page=1"))!)).toMatchObject({ uname: "student1", submit: "Είσοδος" });
    expectNoCountedOrRefused();
  });

  it("works under a base path (AUA: oeclass.aua.gr/eclass)", async () => {
    const base = "https://oeclass.aua.gr/eclass";
    const p = portal(base, { identity: identityXml("4.4.3", []) });
    world.handler = ({ url, method, body }) => p.handle(url, method, body) ?? html("Not found", 404);
    const res = await login(base);
    expect(res.mobileToken).toBe("TOKEN55");
    expect(world.sent.every((r) => r.url.startsWith(`${base}/`))).toBe(true);
    expectNoCountedOrRefused();
  });
});

describe("HMU JSON sign-in (beta, behind MYCLASS_HMU_BETA=1)", () => {
  const base = "https://eclass.hmu.gr";
  const setup = (init: Record<string, unknown>, answer: Record<string, unknown>) => {
    const p = portal(base, { identity: identityXml("4.4.3", [{ title: "CAS", url: `${base}/modules/auth/cas.php?${NEXT}` }]) });
    world.handler = ({ url, method, body }) => {
      const own = p.handle(url, method, body);
      if (own) return own;
      if (url.host === p.host && url.pathname === "/modules/auth/cas.php") {
        if (url.searchParams.get("ticket") === "ST-H") {
          p.state.signedIn = true;
          return redirect(`${base}/?${NEXT}`);
        }
        return redirect(`https://auth.hmu.gr/cas/login?service=${encodeURIComponent(url.toString())}`);
      }
      if (url.host === "auth.hmu.gr" && url.pathname === "/cas/login") return html(`<app-root></app-root>`);
      if (url.host === "auth.hmu.gr" && url.pathname === "/cas/idp/login" && method === "GET") return json(init);
      if (url.host === "auth.hmu.gr" && url.pathname === "/cas/idp/login" && method === "POST") return json(answer);
      return html("Not found", 404);
    };
    return p;
  };

  it("is refused without the flag, before any request", async () => {
    setup({ request_id: "R1" }, {});
    await expect(login(base)).rejects.toMatchObject({ code: "sso_unsupported" });
    expect(world.sent).toEqual([]);
  });

  it("request_id, JSON credentials, then the CAS ticket back into cas.php", async () => {
    process.env.MYCLASS_HMU_BETA = "1";
    setup({ request_id: "R1" }, { redirect: `${base}/modules/auth/cas.php?${NEXT}&ticket=ST-H`, twoFactor: { is2Factor: false } });
    const res = await login(base);
    expect(res.mobileToken).toBe("TOKEN123");
    const post = posts("auth.hmu.gr")[0];
    expect(post.url).toBe("https://auth.hmu.gr/cas/idp/login?request_id=R1");
    expect(post.contentType).toBe("application/json");
    expect(JSON.parse(post.body)).toEqual({ username: "student1", password: "right-pass", recaptcha: "", rememberMe: false });
    expectNoCountedOrRefused();
  });

  it("stops at a second factor or a CAPTCHA demand", async () => {
    process.env.MYCLASS_HMU_BETA = "1";
    setup({ request_id: "R1" }, { twoFactor: { is2Factor: true, methods: ["totp", "sms", "viber"] } });
    await expect(login(base)).rejects.toMatchObject({ code: "sso_second_factor" });
    sso.resetSsoCachesForTests();
    setup({ request_id: "R1", recaptchaRequired: true }, {});
    await expect(login(base)).rejects.toMatchObject({ code: "sso_captcha" });
    expect(posts("auth.hmu.gr")).toHaveLength(1);
  });
});

describe("SSO start discovery", () => {
  it("uses the 3.x login page link, then midentity.php, then the registry", async () => {
    const base = "https://eclass.aspete.gr";
    const http = new httpMod.EclassHttp();
    const spec = unis.findUniversity("aspete")!.portals[0];
    world.handler = ({ url }) => (url.pathname === "/main/login_form.php" ? html(eclass3LoginForm(base)) : html("Not found", 404));
    expect(await sso.discoverSsoStart(http, spec, undefined)).toBe(`${base}/modules/auth/cas.php`);
    world.handler = () => html("Not found", 404);
    const identity = { authUrls: [{ title: "CAS", url: `${base}/modules/auth/cas.php?${NEXT}` }], casUrl: `${base}/modules/auth/cas.php?${NEXT}`, notEnabled: false };
    expect(await sso.discoverSsoStart(http, spec, identity)).toBe(`${base}/modules/auth/cas.php?${NEXT}`);
    expect(await sso.discoverSsoStart(http, spec, undefined)).toBe(spec.ssoStartUrl);
  });

  it("adds next= only with the mobile API on and only once", () => {
    expect(sso.withMobileNext("https://x.gr/modules/auth/cas.php", true)).toBe(`https://x.gr/modules/auth/cas.php?${NEXT}`);
    expect(sso.withMobileNext("https://x.gr/secure/", false)).toBe("https://x.gr/secure/");
    expect(sso.withMobileNext(`https://x.gr/modules/auth/cas.php?${NEXT}`, true)).toBe(`https://x.gr/modules/auth/cas.php?${NEXT}`);
  });
});
