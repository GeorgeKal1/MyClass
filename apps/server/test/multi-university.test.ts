import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import {
  detectSsoOutcome,
  findLoginPageSsoLink,
  isLoggedOutPage,
  parseCasLoginForm,
  parseFacultyList,
  parseIdentityXml,
  parseNativeLoginForm,
} from "../src/eclass/parsers.js";
import { eclassRequestPolicy } from "../src/eclass/request-origin.js";
import {
  findUniversity,
  getUniversity,
  portalForUrl,
  portalKey,
  universitySummaries,
  UNIVERSITIES,
} from "../src/eclass/universities.js";
import {
  APEREO_ERROR,
  APEREO_LOGIN,
  eclass3LoginForm,
  eclass44LoginForm,
  identityXml,
  KEYCLOAK_ERROR,
  KEYCLOAK_LOGIN,
  KEYCLOAK_OTP,
  SHIB_CONSENT,
  shibError,
  shibLogin,
} from "./fixtures/sso-pages.js";

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "myclass-multi-uni-test-"));

const NEXT = "next=/modules/mobile/mtoken.php";

describe("midentity.php for every sign-in route", () => {
  const base = "https://eclass.example.gr";
  it("Apereo CAS", () => {
    const id = parseIdentityXml(identityXml("4.4.3", [{ title: "Σύνδεση με CAS", url: `${base}/modules/auth/cas.php?${NEXT}` }, { title: "eclass" }]), base);
    expect(id).toMatchObject({ version: "4.4.3", casUrl: `${base}/modules/auth/cas.php?${NEXT}`, ssoUrl: `${base}/modules/auth/cas.php?${NEXT}`, notEnabled: false });
  });
  it("Shibboleth (and Keycloak portals, which midentity.php also lists as secure/)", () => {
    const id = parseIdentityXml(identityXml("4.4.2", [{ title: "UpnetID", url: `${base}/secure/?${NEXT}` }]), base);
    expect(id.casUrl).toBeUndefined();
    expect(id.ssoUrl).toBe(`${base}/secure/?${NEXT}`);
  });
  it("only eClass' own form: no <auth url> at all", () => {
    const id = parseIdentityXml(identityXml("4.4.3", []), base);
    expect(id).toMatchObject({ version: "4.4.3", ssoUrl: undefined, authUrls: [], notEnabled: false });
  });
  it("NOTENABLED", () => {
    expect(parseIdentityXml("NOTENABLED", base)).toEqual({ authUrls: [], notEnabled: true });
    expect(parseIdentityXml("  NOTENABLED\n", base).notEnabled).toBe(true);
  });
  it("social sign-ins are not the university's SSO", () => {
    const id = parseIdentityXml(identityXml("4.4.3", [{ title: "Google", url: `${base}/index.php?provider=google&${NEXT}` }, { title: "CAS", url: `${base}/modules/auth/cas.php?${NEXT}` }]), base);
    expect(id.ssoUrl).toBe(`${base}/modules/auth/cas.php?${NEXT}`);
  });
  it("3.x versions", () => {
    expect(parseIdentityXml(identityXml("3.16.1", [{ title: "CAS", url: `${base}/modules/auth/cas.php?${NEXT}` }]), base).version).toBe("3.16.1");
  });
});

describe("login page SSO button", () => {
  const base = "https://eclass.example.gr";
  it("4.x .sso-btn, social buttons skipped", () => {
    expect(findLoginPageSsoLink(eclass44LoginForm(base, "modules/auth/keycloak.php"), `${base}/main/login_form.php`, "keycloak")).toBe(
      `${base}/modules/auth/keycloak.php`,
    );
    expect(findLoginPageSsoLink(eclass44LoginForm(base, ""), `${base}/main/login_form.php`, "cas")).toBeUndefined();
  });
  it("3.x cas.php link", () => {
    expect(findLoginPageSsoLink(eclass3LoginForm(base), `${base}/main/login_form.php`, "cas")).toBe(`${base}/modules/auth/cas.php`);
  });
  it("the button of the portal's own route wins when several are offered", () => {
    const page = `${eclass44LoginForm(base, "secure/")}<a class="sso-btn" href="${base}/modules/auth/cas.php">CAS</a>`;
    expect(findLoginPageSsoLink(page, `${base}/main/login_form.php`, "cas")).toBe(`${base}/modules/auth/cas.php`);
    expect(findLoginPageSsoLink(page, `${base}/main/login_form.php`, "shib-saml")).toBe(`${base}/secure/`);
  });
});

describe("sign-in forms", () => {
  it("Apereo keeps its hidden _eventId and sends no button", () => {
    const f = parseCasLoginForm(APEREO_LOGIN, "https://sso.uoa.gr/login?service=x")!;
    expect(f).toMatchObject({ actionUrl: "https://sso.uoa.gr/login", userField: "username", passField: "password" });
    expect(f.fields).toEqual({ execution: "EXECUTION-TOKEN-1", _eventId: "submit", geolocation: "" });
  });
  it("Shibboleth sends the pressed button _eventId_proceed and no _eventId=submit", () => {
    const f = parseCasLoginForm(shibLogin("/idp/profile/cas/login?execution=e1s2"), "https://idp.duth.gr/idp/profile/cas/login?execution=e1s2")!;
    expect(f).toMatchObject({ actionUrl: "https://idp.duth.gr/idp/profile/cas/login?execution=e1s2", userField: "j_username", passField: "j_password" });
    expect(f.fields).toEqual({ csrf_token: "_csrf2", _eventId_proceed: "" });
  });
  it("Keycloak posts to its absolute action, without _eventId", () => {
    const f = parseCasLoginForm(KEYCLOAK_LOGIN, "https://auth.hua.gr/realms/HUA/protocol/openid-connect/auth?x=1")!;
    expect(f.actionUrl).toMatch(/^https:\/\/auth\.hua\.gr\/realms\/HUA\/login-actions\/authenticate\?session_code=SC1&execution=EX1/);
    expect(f.fields).toEqual({ credentialId: "", login: "Sign In" });
  });
  it("eClass native form, 4.x and 3.x", () => {
    expect(parseNativeLoginForm(eclass44LoginForm("https://e.gr", ""), "https://e.gr/main/login_form.php")).toEqual({
      actionUrl: "https://e.gr/?login_page=1",
      fields: { submit: "Είσοδος" },
      userField: "uname",
      passField: "pass",
    });
    expect(parseNativeLoginForm(eclass3LoginForm("https://e.gr"), "https://e.gr/main/login_form.php")?.fields).toEqual({ submit: "Είσοδος" });
  });
});

describe("refusals", () => {
  it("wrong password on every IdP", () => {
    expect(detectSsoOutcome("https://sso.uoa.gr/login", APEREO_ERROR)).toBe("bad_credentials");
    expect(detectSsoOutcome("https://idp.upnet.gr/idp/profile/SAML2/Redirect/SSO?execution=e1s3", shibError("x"))).toBe("bad_credentials");
    expect(detectSsoOutcome("https://auth.hua.gr/realms/HUA/login-actions/authenticate", KEYCLOAK_ERROR)).toBe("bad_credentials");
  });
  it("consent, one-time codes and required actions", () => {
    expect(detectSsoOutcome("https://idp.upnet.gr/idp/profile/SAML2/Redirect/SSO?execution=e1s4", SHIB_CONSENT)).toBe("sso_consent");
    expect(detectSsoOutcome("https://auth.hua.gr/realms/HUA/login-actions/authenticate", KEYCLOAK_OTP)).toBe("sso_second_factor");
    expect(detectSsoOutcome("https://auth.hua.gr/realms/HUA/login-actions/required-action?execution=UPDATE_PASSWORD", "<html></html>")).toBe(
      "sso_second_factor",
    );
  });
  it("CAPTCHA widgets", () => {
    expect(detectSsoOutcome("https://sso.x.gr/login", `<form id="fm1"><div class="g-recaptcha" data-sitekey="k"></div></form>`)).toBe("sso_captcha");
    expect(detectSsoOutcome("https://sso.x.gr/login", `<div class="h-captcha" data-sitekey="k"></div>`)).toBe("sso_captcha");
  });
  it("clean login pages are not refused (Shibboleth's revoke-consent box is not a consent page)", () => {
    expect(detectSsoOutcome("https://sso.uoa.gr/login", APEREO_LOGIN)).toBeNull();
    expect(detectSsoOutcome("https://idp.upnet.gr/idp/profile/SAML2/Redirect/SSO", shibLogin("x"))).toBeNull();
    expect(detectSsoOutcome("https://auth.hua.gr/realms/HUA/protocol/openid-connect/auth", KEYCLOAK_LOGIN)).toBeNull();
  });
});

describe("isLoggedOutPage for every IdP", () => {
  const cases: Array<[string, string, boolean]> = [
    ["https://sso.uoa.gr/login?service=x", APEREO_LOGIN, true],
    ["https://idp.upnet.gr/idp/profile/SAML2/Redirect/SSO?execution=e1s2", shibLogin("x"), true],
    ["https://idp.duth.gr/idp/profile/cas/login?service=x", shibLogin("x"), true],
    ["https://www.eclass.tuc.gr/Shibboleth.sso/Login", "", true],
    ["https://auth.hua.gr/realms/HUA/protocol/openid-connect/auth?client_id=eclass", KEYCLOAK_LOGIN, true],
    ["https://auth.hua.gr/realms/HUA/login-actions/authenticate?session_code=x", KEYCLOAK_ERROR, true],
    ["https://auth.hmu.gr/cas/login?service=x", "<app-root></app-root>", true],
    ["https://eclass.uniwa.gr/main/login_form.php", eclass44LoginForm("https://eclass.uniwa.gr", ""), true],
    // 3.x home page: the sign-in box posts to ?login_page=1
    ["https://opencourses.ionio.gr/", `<form action="https://opencourses.ionio.gr/?login_page=1" method="post"><input name="uname"><input name="pass" type="password"></form>`, true],
    ["https://eclass.uoa.gr/main/portfolio.php", `<h4 class="username-text">ΦΟΙΤΗΤΗΣ</h4>`, false],
    // Hidden guest-access inputs on catalog pages are not a sign-in form
    ["https://eclass.uoa.gr/modules/auth/courses.php?fc=5", `<input type='hidden' name='uname' value='guest'><input type='hidden' name='pass' value=''>`, false],
  ];
  it.each(cases)("%s", (url, html, expected) => {
    expect(isLoggedOutPage(url, html)).toBe(expected);
  });
});

describe("two portals on one host stay apart (keyed by base URL)", () => {
  const eclass = "https://oeclass.aua.gr/eclass";
  const other = "https://oeclass.aua.gr/openeclass";

  it("different keys, and every path-less portal keeps its bare host", () => {
    expect(portalKey(eclass)).toBe("oeclass.aua.gr/eclass");
    expect(portalKey(other)).toBe("oeclass.aua.gr/openeclass");
    expect(portalKey("https://eclass.unipi.gr")).toBe("eclass.unipi.gr");
    expect(portalKey("https://thales.cs.unipi.gr/")).toBe("thales.cs.unipi.gr");
  });

  it("a URL belongs to the portal whose base path it is under", () => {
    expect(portalForUrl(`${eclass}/main/portfolio.php`)?.uni.id).toBe("aua");
    expect(portalForUrl(`${other}/main/portfolio.php`)).toBeUndefined();
    expect(portalForUrl("https://oeclass.aua.gr/")).toBeUndefined();
    expect(portalForUrl("https://eclass.unipi.gr/main/portfolio.php")?.portal.id).toBe("central");
  });

  it("background requests: the registry portal's hit-free pages pass under its base path, the rest fail closed", () => {
    expect(eclassRequestPolicy(`${eclass}/main/portfolio.php`, "background").allow).toBe(true);
    expect(eclassRequestPolicy(`${eclass}/main/calendar_data.php?from=1&to=2`, "background").allow).toBe(true);
    expect(eclassRequestPolicy(`${eclass}/modules/auth/courses.php?fc=3`, "background").allow).toBe(true);
    expect(eclassRequestPolicy(`${eclass}/modules/work/index.php?course=AUA101`, "background")).toMatchObject({ allow: false, counted: { courseCode: "AUA101", moduleId: 5 } });
    expect(eclassRequestPolicy(`${eclass}/courses/AUA101/`, "background").allow).toBe(false);
    // The OpenCourses instance next to it is not a registry portal: its prefixed pages match nothing
    expect(eclassRequestPolicy(`${other}/main/portfolio.php`, "background").allow).toBe(false);
  });

  it("the hit ledger keeps them apart", async () => {
    const store = await import("../src/store.js");
    const { noteEclassResponse, backgroundHitsFor, resetTimelinesForTests } = await import("../src/eclass/hit-ledger.js");
    resetTimelinesForTests();
    const u = store.newUser("two-portals", "aua", "student1");
    store.users.upsert(u);
    const at = new Date("2026-11-20T10:00:00Z");
    noteEclassResponse(u, portalKey(eclass), `${eclass}/modules/work/index.php?course=AUA101`, "background", at);
    noteEclassResponse(u, portalKey(other), `${other}/modules/document/index.php?course=AUA101`, "background", at);
    const a = backgroundHitsFor(store.users.get(u.id)!, portalKey(eclass), "2026-11-01", "2026-11-30");
    const b = backgroundHitsFor(store.users.get(u.id)!, portalKey(other), "2026-11-01", "2026-11-30");
    expect(a.map((h) => [h.moduleId, h.hits])).toEqual([[5, 1]]);
    expect(b.map((h) => [h.moduleId, h.hits])).toEqual([[3, 1]]);
  });
});

describe("registry", () => {
  it("one entry per university, UniPi first with its four portals", () => {
    expect(UNIVERSITIES[0].id).toBe("unipi");
    expect(UNIVERSITIES[0].portals.map((p) => p.baseUrl)).toEqual([
      "https://eclass.unipi.gr",
      "https://thales.cs.unipi.gr",
      "https://aristarchus.ds.unipi.gr",
      "https://lefkippos.ds.unipi.gr",
    ]);
    expect(new Set(UNIVERSITIES.map((u) => u.id)).size).toBe(UNIVERSITIES.length);
    for (const u of UNIVERSITIES) {
      expect(u.portals.length, u.id).toBeGreaterThan(0);
      expect(u.eclassUrl, u.id).toBe(u.portals[0].baseUrl);
      for (const p of u.portals) expect(p.baseUrl, u.id).toMatch(/^https:\/\/[^/]+(\/[^/]+)*[^/]$/);
    }
  });

  it("unknown or missing ids are the University of Piraeus; unreachable ones are not offered", () => {
    expect(getUniversity(undefined).id).toBe("unipi");
    expect(getUniversity("nope").id).toBe("unipi");
    expect(findUniversity("nope")).toBeUndefined();
    const offered = universitySummaries().map((u) => u.id);
    expect(offered).toContain("uoa");
    expect(offered).not.toContain("auth");
    expect(offered).toContain("uth");
    expect(offered).not.toContain("ntua");
    expect(universitySummaries().find((u) => u.id === "hmu")?.unsupportedReason).toBeTruthy();
  });

  it("the faculty list of 4.x and 3.x", () => {
    const v4 = `<ul class='list-group list-group-flush'>
      <li class='list-group-item element category-element'><div class='table_td_header'><div><a class='TextBold d-flex gap-3' href='courses.php?fc=12'><div><i class='fa-solid fa-folder-tree'></i></div> Σχολή Θετικών Επιστημών</a><span>(ΣΘΕ)</span></div><div class='vsmall-text text-end'>120&nbsp;μαθήματα</div></div></li>
      <li class='list-group-item element category-element'><div class='table_td_header'><div><a class='TextBold d-flex gap-3' href='courses.php?fc=40'> Σχολή Οικονομικών Επιστημών</a></div></div></li></ul>`;
    expect(parseFacultyList(v4)).toEqual([
      { fc: 12, name: "Σχολή Θετικών Επιστημών", code: "ΣΘΕ" },
      { fc: 40, name: "Σχολή Οικονομικών Επιστημών" },
    ]);
    const v3 = `<div class='list-group'><a href='#' class='list-group-item list-header'><b>Σχολή</b></a>
      <li class='list-group-item'><div class='table_td_header'><a href='opencourses.php?fc=2'>Τμήμα Πληροφορικής</a>&nbsp;(ΠΛΗ)<small>&nbsp;-&nbsp;45&nbsp;μαθήματα</small></div></li></div>`;
    expect(parseFacultyList(v3)).toEqual([{ fc: 2, name: "Τμήμα Πληροφορικής" }]);
  });
});

describe("generic profile", () => {
  let profileFor: typeof import("../src/eclass/profiles/index.js").profileFor;
  let store: typeof import("../src/store.js");
  beforeAll(async () => {
    ({ profileFor } = await import("../src/eclass/profiles/index.js"));
    store = await import("../src/store.js");
  });

  it("asks for a department instead of guessing from the username", () => {
    const p = profileFor("uoa");
    const u = store.newUser("uoa-1", "uoa", "p24001");
    expect(p.detectDepartment("p24001")).toBeUndefined();
    expect(p.userDepartmentId(u)).toBe("");
    expect(p.needsDepartment(u)).toBe(true);
    expect(p.portalsForUser("p24001")).toEqual(["https://eclass.uoa.gr"]);
    u.settings.faculty = { universityId: "uoa", portalId: "main", fc: 57, name: "Τμήμα Πληροφορικής", path: ["Σχολή Θετικών Επιστημών"] };
    expect(p.userDepartmentId(u)).toBe("main:57");
    expect(p.needsDepartment(u)).toBe(false);
    expect(p.isDepartmentId("main:57")).toBe(true);
    expect(p.isDepartmentId("cs-ug")).toBe(false);
    // A choice made at another university does not count here
    u.settings.faculty = { universityId: "aueb", portalId: "main", fc: 3, name: "x" };
    expect(p.needsDepartment(u)).toBe(true);
  });

  it("semesters: title first, then catalog folders (nearest first), else ungrouped", () => {
    const p = profileFor("uoa");
    expect(p.semesterFor("X1", "Ανάλυση Ι (1ο εξάμηνο)", ["Β' Εξάμηνο"]).semesterIndex).toBe(1);
    expect(p.semesterFor("X2", "Ανάλυση ΙΙ", ["Β' Εξάμηνο", "Τμήμα Μαθηματικών"]).semesterIndex).toBe(2);
    expect(p.semesterFor("X3", "Θερμοδυναμική", ["Semester 3"]).semesterIndex).toBe(3);
    expect(p.semesterFor("X4", "Ρομποτική", ["Μαθήματα Επιλογής", "Προπτυχιακό"]).semesterIndex).toBe(10);
    expect(p.semesterFor("X5", "Σύστημα", ["9ο Εξάμηνο"])).toMatchObject({ semesterIndex: 9, semester: "Θ' Εξάμηνο" });
    expect(p.semesterFor("X6", "Θέμα", [], { postgraduate: true }).semesterIndex).toBe(11);
    expect(p.semesterFor("X7", "Θέμα", ["Τμήμα Μαθηματικών"])).toEqual({ semester: undefined, semesterIndex: undefined, semesterFolder: undefined });
  });

  it("the assistant names the actual university and portal", () => {
    const u = store.newUser("upatras-1", "upatras", "up1000000");
    const text = profileFor("upatras").assistant(u);
    expect(text.intro).toContain("University of Patras (Πανεπιστήμιο Πατρών)");
    expect(text.portalsLine).toContain("eclass.upatras.gr");
    expect(text.catalogTool).not.toMatch(/Piraeus/);
  });

  it("UniPi's assistant text is unchanged", () => {
    const u = store.newUser("unipi-1", "unipi", "p24001");
    const text = profileFor("unipi").assistant(u);
    expect(text.intro).toBe(
      "You are myClass, the study assistant inside an app that brings a University of Piraeus (Πανεπιστήμιο Πειραιώς) student's Open eClass into one place.",
    );
    expect(text.departmentSuffix).toBe(", Department of Informatics — Undergraduate (Semesters 1–8) / Τμήμα Πληροφορικής — Προπτυχιακό (Α' – Η' Εξάμηνο) (department id cs-ug)");
    expect(text.portalsLine).toBe(
      "- eClass portals: eclass.unipi.gr (all departments), thales.cs.unipi.gr (Informatics), aristarchus.ds.unipi.gr (Digital Systems undergraduate) and lefkippos.ds.unipi.gr (Digital Systems MSc).",
    );
  });
});
