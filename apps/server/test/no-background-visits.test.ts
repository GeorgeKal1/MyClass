import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * End to end, with a fake Open eClass behind the HTTP layer (undici's fetch is replaced; nothing
 * leaves the machine): the poller, the app's Home/Inbox/Courses/Stats routes, sign-in, every other
 * route and every assistant tool run without the student asking for a course page, and must never
 * send a request eClass would count as a course visit. The student's own actions send exactly one.
 */

const fake = vi.hoisted(() => {
  const sent: Array<{ url: string; method: string }> = [];
  /** What forms were posted to eClass, as name -> values (messages). */
  const posted: Array<{ url: string; fields: Record<string, string[]> }> = [];
  const mode = { announcementsAnswerHtml: false };

  const html = (body: string, status = 200) =>
    new Response(body, { status, headers: { "content-type": "text/html; charset=utf-8" } });
  const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  const redirect = (location: string) => new Response(null, { status: 302, headers: { location } });

  const MY_COURSES = `
    <div class='col cardCourse1'><div class='card h-100'>
      <div class='card-header'><a href='https://thales.cs.unipi.gr/courses/TMC106/'>ΚΡΥΠΤΟΓΡΑΦΙΑ</a></div>
      <div class='card-body'><div class='card-text'><p>Κωδικός:</p><p>TMC106</p></div></div>
      <div class='card-footer'><button data-bs-toggle='modal' data-bs-target='#exampleModal34'>Απεγγραφή</button></div>
    </div></div>
    <div class='modal fade' id='exampleModal34'><form method='post' action='/main/unregcours.php?u=7651&amp;cid=34'></form></div>`;
  const DOCS = `
    <div><a href="/modules/document/index.php?course=TMC106&amp;download=ROOTREF"><i class="fa-download"></i></a></div>
    <table id="document_table"><tbody>
      <tr class="visible">
        <td class="checkbox_td"><input type="checkbox" isDir="0" filepath="/Guide.pdf" cbid="2"/></td>
        <td class="fileURL-th">
          <input type="hidden" value="/modules/document/index.php?course=TMC106&amp;download=FILEREF"/>
          <a class="fileModal" href="/modules/document/file.php/TMC106/Guide.pdf">Guide.pdf</a>
        </td>
        <td>420 KB</td><td>12-11-2026</td><td></td>
      </tr>
    </tbody></table>`;
  const ASSIGNMENTS = `
    <table id="assignment_table_TMC106"><tbody><tr>
      <td><a href="/modules/work/index.php?course=TMC106&amp;id=7">RSA Implementation</a></td>
      <td>27-11-2026 23:55</td><td></td><td>-</td>
    </tr></tbody></table>`;
  const CATALOG = `
    <ul><li class="list-group-item element">
      <input type="checkbox" name="selectCourse[]" value="329"/>
      <span class="TextBold">ΑΞΙΟΛΟΓΗΣΗ ΠΡΟΓΡΑΜΜΑΤΩΝ</span><small>(ΠΛΑ01)</small>
      <a href="/modules/auth/info_course.php?c=TMC134">Info</a>
    </li></ul>`;

  function respond(u: URL, method: string): Response {
    const p = u.pathname;
    const q = u.searchParams;
    if (p === "/modules/mobile/midentity.php") return html("not here", 404);
    if (p === "/modules/auth/cas.php") return redirect("/main/portfolio.php");
    if (p === "/main/portfolio.php") return html(`<h4 class="username-text">ΔΟΚΙΜΑΣΤΙΚΟΣ ΦΟΙΤΗΤΗΣ</h4>`);
    if (p === "/main/my_courses.php") {
      // A hit-free page that redirects to a counted one (to test that redirects are checked too)
      if (q.get("bounce") === "1") return redirect("/modules/work/index.php?course=TMC106");
      return html(MY_COURSES);
    }
    if (p === "/main/calendar_data.php") {
      return json({
        success: 1,
        result: [
          {
            id: "7",
            title: "ΚΡΥΠΤΟΓΡΑΦΙΑ: RSA Implementation",
            start: Date.now() + 5 * 86_400_000,
            event_type: "assignment",
            event_group: "deadline",
            course: "TMC106",
          },
        ],
      });
    }
    if (p === "/modules/announcements/myannouncements.php") {
      return json({
        aaData: [
          {
            "0": `<div class='table_td'><div class='table_td_header'>
                <a href='/modules/announcements/index.php?course=TMC106&an_id=901'>Διάλεξη</a></div>
                <small class='text-grey'>ΚΡΥΠΤΟΓΡΑΦΙΑ</small>
                <div class='table_td_body' data-id='901' data-course-code='TMC106'><p>Κανονικά</p></div></div>`,
            "1": "χθες - 7:47 μ.μ.",
          },
        ],
      });
    }
    if (p === "/modules/message/ajax_handler.php") {
      return json({
        aaData: [
          {
            DT_RowId: 43035,
            "0": `<strong><a href='inbox.php?mid=43035'>Ερωτηματολόγιο</a></strong>`,
            "1": `<a href='index.php?course=TMC106'>ΚΡΥΠΤΟΓΡΑΦΙΑ</a>`,
            "2": `<a href="/main/display_profile.php?id=99">ΔΙΔΑΣΚΩΝ</a>`,
            "3": `17-11-2026`,
          },
        ],
      });
    }
    if (p === "/modules/message/inbox.php") {
      // The message, then eClass' hidden reply and forward boxes (both post to message_submit.php)
      return html(`<div id="msg_area"><div class="card-body"><div>Γεια</div></div></div>
        <div id='replyBox' style='display:none;'><form method='post' action='message_submit.php' enctype='multipart/form-data'>
          <input type='hidden' name='token' value='tok-reply'>
          <input type='hidden' name='course' value='TMC106' />
          <select name='recipients[]' multiple='multiple' id='select-recipients'>
            <option value='99' selected>ΔΙΔΑΣΚΩΝ (prof)</option><option value='120'>ΣΥΜΦΟΙΤΗΤΗΣ (st1)</option>
          </select>
          <input type='text' name='message_title' value='Re: Ερωτηματολόγιο'>
          <textarea name='body'>&lt;div&gt;Γεια&lt;/div&gt;&lt;hr align='left' width='70%'&gt;&lt;br&gt;&lt;br&gt;</textarea>
          <input type='checkbox' name='mailing' value='1' checked />
          <button type='submit' name='submit' value='Καταχώρηση'>Καταχώρηση</button>
        </form></div>
        <div id='forwardBox' style='display:none;'><form method='post' action='message_submit.php'>
          <input type='hidden' name='token' value='tok-forward'><input type='hidden' name='keepAttachment' value='43035'>
          <select name='recipients[]' multiple><option value='120'>ΣΥΜΦΟΙΤΗΤΗΣ (st1)</option></select>
        </form></div>`);
    }
    if (p === "/modules/message/index.php") {
      // The compose page outside a course, with the menu of courses that take messages
      if (q.get("upload") === "1" && !q.get("course")) {
        return html(`<form class='form-horizontal' method='post' action='message_submit.php' enctype='multipart/form-data'>
          <select id='courseselect' class='form-select' name='course'><option value='-1'>Επιλογή</option><option value='TMC106'>ΚΡΥΠΤΟΓΡΑΦΙΑ</option></select>
          <select name='recipients[]' multiple='multiple' id='select-recipients'></select>
          <input type='text' name='message_title' id='message_title_id'>
          <textarea name='body' id='body'></textarea>
          <input id='send_mail_id' type='checkbox' name='mailing' value='1' checked />
          <input type='submit' class='submitAdminBtn' name='submit' value='Αποστολή'>
          <input type='hidden' name='token' value='tok-compose'>
        </form>`);
      }
      return html(`<div class='alert alert-success'><span>Το μήνυμά σας στάλθηκε.</span></div>`);
    }
    if (p === "/modules/message/load_recipients.php" && method === "POST") {
      return json({ "_5": "Ομάδα 1", "99": "ΔΙΔΑΣΚΩΝ (prof)", "120": "ΣΥΜΦΟΙΤΗΤΗΣ &amp; Co (st1)" });
    }
    if (p === "/modules/message/message_submit.php" && method === "POST") return redirect("/modules/message/index.php");
    if (p === "/modules/auth/courses.php") return html(CATALOG);
    if (p === "/modules/auth/course_submit.php") return html("registered");
    if (p === "/modules/usage/index.php") return html(`<script>var user = 7651;</script>`);
    if (p === "/modules/usage/results.php") return json([["2026-11-16", "ΚΡΥΠΤΟΓΡΑΦΙΑ", "Εργασίες", "2", "1800"]]);
    // Course pages (counted by eClass)
    if (p === "/modules/document/index.php") return html(DOCS);
    if (p.startsWith("/modules/document/file.php/")) {
      return new Response(new Uint8Array([37, 80, 68, 70]), {
        headers: { "content-type": "application/pdf", "content-disposition": 'attachment; filename="Guide.pdf"' },
      });
    }
    if (p === "/modules/work/index.php") return html(q.get("id") ? `<div class="description">Υλοποίηση RSA</div>` : ASSIGNMENTS);
    if (p === "/modules/announcements/rss.php") {
      return new Response(`<?xml version="1.0"?><rss><channel></channel></rss>`, { headers: { "content-type": "application/xml" } });
    }
    if (p === "/modules/announcements/index.php" && method === "POST") {
      return mode.announcementsAnswerHtml ? html(`<html><body>Ανακοινώσεις</body></html>`) : json({ aaData: [] });
    }
    if (p === "/courses/TMC106/") return html(`<a href="/modules/document/index.php?course=TMC106">Έγγραφα</a>`);
    return html("Not found", 404);
  }

  return { sent, posted, mode, respond };
});

vi.mock("undici", async (importOriginal) => {
  const actual = await importOriginal<typeof import("undici")>();
  return {
    ...actual,
    fetch: async (input: string | URL, init?: { method?: string; body?: unknown }) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      fake.sent.push({ url, method });
      if (method === "POST" && init?.body instanceof actual.FormData) {
        const fields: Record<string, string[]> = {};
        for (const [k, v] of init.body.entries()) (fields[k] ??= []).push(String(v));
        fake.posted.push({ url, fields });
      }
      return fake.respond(new URL(url), method);
    },
  };
});

// A throwaway data folder, no AI key, and no other network at all (Gemini, push)
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "myclass-visits-test-"));
process.env.GEMINI_API_KEY = "";
vi.stubGlobal("fetch", async (u: unknown) => {
  throw new Error(`network is off in tests (${String(u)})`);
});

type Index = typeof import("../src/index.js");
type Store = typeof import("../src/store.js");
type Poller = typeof import("../src/poller.js");
type Ai = typeof import("../src/ai.js");
type Connector = typeof import("../src/eclass/connector.js");
type Http = typeof import("../src/eclass/http.js");
type Origin = typeof import("../src/eclass/request-origin.js");
type Audit = typeof import("../src/eclass/request-audit.js");
let app: Index["app"];
let store: Store;
let poller: Poller;
let ai: Ai;
let connector: Connector;
let http: Http;
let origin: Origin;
let audit: Audit;

const USER_ID = "visits-test-user";
const SID = "visits-test-session";

beforeAll(async () => {
  ({ app } = await import("../src/index.js"));
  store = await import("../src/store.js");
  poller = await import("../src/poller.js");
  ai = await import("../src/ai.js");
  connector = await import("../src/eclass/connector.js");
  http = await import("../src/eclass/http.js");
  origin = await import("../src/eclass/request-origin.js");
  audit = await import("../src/eclass/request-audit.js");

  const u = store.newUser(USER_ID, "unipi", "p22999");
  store.users.upsert(u);
  store.sessions.create(SID, USER_ID);
  connector.setTransientCredentials(USER_ID, "not-a-real-password");
});

beforeEach(() => {
  fake.sent.length = 0;
  fake.posted.length = 0;
  fake.mode.announcementsAnswerHtml = false;
});

const user = () => store.users.get(USER_ID)!;
const call = (p: string, init: RequestInit = {}) =>
  app.request(p, { ...init, headers: { Cookie: `myclass_sid=${SID}`, "Content-Type": "application/json", "X-Myclass-Client": "240", ...(init.headers ?? {}) } });
const counted = () => fake.sent.filter((r) => origin.eclassHitFor(r.url));
const blockedSince = (before: number) => audit.eclassRequestAudit().recent.filter((e) => e.blocked).length - before;
const blockedNow = () => audit.eclassRequestAudit().recent.filter((e) => e.blocked).length;

describe("nothing but the student opens a page eClass counts", () => {
  it("the background check reads only hit-free pages, and none of them is refused", async () => {
    const before = blockedNow();
    await poller.pollUserNow(user());
    expect(fake.sent.length).toBeGreaterThan(0);
    expect(counted()).toEqual([]);
    expect(blockedSince(before)).toBe(0);
    expect(user().lastPollError).toBeUndefined();
    // the calendar feed, never a course's assignment page
    expect(fake.sent.some((r) => r.url.includes("/main/calendar_data.php"))).toBe(true);
  });

  it("overlapping checks share one run", async () => {
    const a = poller.pollUserNow(user());
    const b = poller.pollUserNow(user());
    expect(a).toBe(b);
    await a;
  });

  it("signing in, opening the app (Home, Courses, Inbox, Stats, catalog) and every other route", async () => {
    const before = blockedNow();
    const login = await call("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username: "p22999", password: "not-a-real-password", remember: true }),
    });
    expect(login.status).toBe(200);
    const cookie = login.headers.get("set-cookie") ?? "";
    expect(cookie).toContain("myclass_sid=");
    // login starts a background check: let it finish inside this test
    await poller.pollUserNow(user());

    const routes: Array<[string, RequestInit?]> = [
      ["/api/health"],
      ["/api/me"],
      ["/api/courses"],
      ["/api/announcements"],
      ["/api/messages"],
      ["/api/messages/43035"],
      ["/api/assignments"],
      ["/api/notifications"],
      ["/api/notifications/poll", { method: "POST" }],
      ["/api/catalog"],
      ["/api/catalog?department=ds"],
      ["/api/stats"],
      ["/api/stats?fresh=1"],
      ["/api/widget/deadlines"],
      ["/api/chat/history"],
      ["/api/debug/eclass-requests"],
      ["/api/settings", { method: "PATCH", body: JSON.stringify({ language: "el" }) }],
      ["/api/courses/TMC106/meta", { method: "PATCH", body: JSON.stringify({ archived: false }) }],
      ["/api/courses/enroll", { method: "POST", body: JSON.stringify({ course: "TMC134" }) }],
      ["/api/calendar/feed", { method: "POST" }],
    ];
    for (const [p, init] of routes) {
      const res = await call(p, init);
      expect(res.status, p).toBeLessThan(500);
    }
    expect(counted()).toEqual([]);
    expect(blockedSince(before)).toBe(0);
  });

  it("the assistant's tools never open a course page", async () => {
    const tools: Array<[string, Record<string, unknown>]> = [
      ["list_courses", {}],
      ["search_catalog", { query: "ΑΞΙΟΛΟΓΗΣΗ" }],
      ["get_announcements", {}],
      ["get_announcements", { courseCode: "TMC106" }],
      ["get_messages", {}],
      ["read_message", { id: "43035" }],
      ["get_deadlines", {}],
      ["get_deadlines", { courseCode: "TMC106" }],
      ["list_documents", { courseCode: "TMC999" }],
      ["read_document", { courseCode: "TMC999", path: "/x.pdf", question: "τι λέει;" }],
      ["get_assignment_details", { courseCode: "TMC999", assignmentId: "TMC999:3" }],
    ];
    for (const [name, args] of tools) {
      await ai.runReadOnlyTool(user(), name, args).catch((err: Error) => ({ error: err.message }));
    }
    expect(fake.sent.length).toBeGreaterThan(0);
    expect(counted()).toEqual([]);

    // Course pages the student never opened are refused before any request, with a message the model can relay
    const docs = await ai.runReadOnlyTool(user(), "list_documents", { courseCode: "TMC999" }).catch((e: Error) => e);
    expect(String(docs)).toMatch(/not been opened in myClass/);
    const asg = await ai
      .runReadOnlyTool(user(), "get_assignment_details", { courseCode: "TMC999", assignmentId: "3" })
      .catch((e: Error) => e);
    expect(String(asg)).toMatch(/not been opened in myClass/);
    await expect(
      origin.withOrigin("agent", () => connector.getConnectorForUser(user()).downloadFile("TMC999", "/x.pdf")),
    ).rejects.toBeInstanceOf(connector.NotOpenedByStudentError);
  });

  it("refuses counted pages for every origin but the student's, also through redirects and POSTs", async () => {
    const client = new http.EclassHttp();
    // No origin at all: fail closed
    await expect(client.request("https://eclass.unipi.gr/modules/work/index.php?course=TMC106")).rejects.toBeInstanceOf(
      http.CountedVisitBlockedError,
    );
    for (const o of ["background", "agent", "unknown", "login", "stats"] as const) {
      await expect(
        origin.withOrigin(o, () => client.request("https://thales.cs.unipi.gr/main/my_courses.php?bounce=1")),
      ).rejects.toBeInstanceOf(http.CountedVisitBlockedError);
      await expect(
        origin.withOrigin(o, () =>
          client.request("https://thales.cs.unipi.gr/modules/announcements/index.php?course=TMC106", {
            method: "POST",
            form: { start: "0" },
          }),
        ),
      ).rejects.toBeInstanceOf(http.CountedVisitBlockedError);
      await expect(
        origin.withOrigin(o, () => client.request("https://lefkippos.ds.unipi.gr/modules/document/file.php/X1/a.pdf")),
      ).rejects.toBeInstanceOf(http.CountedVisitBlockedError);
    }
    // Only the hit-free first hop of each redirect ever left
    expect(counted()).toEqual([]);
    expect(fake.sent.every((r) => r.url.endsWith("/main/my_courses.php?bounce=1"))).toBe(true);
  });

  it("the student's own actions cost one counted visit each, and the assistant reuses them", async () => {
    const one = async (p: string, expected: RegExp) => {
      fake.sent.length = 0;
      const res = await call(p);
      expect(res.status, p).toBe(200);
      await res.arrayBuffer();
      expect(counted().map((r) => r.url), p).toHaveLength(1);
      expect(counted()[0].url, p).toMatch(expected);
    };

    await one("/api/courses/TMC106/documents", /\/modules\/document\/index\.php\?course=TMC106/);
    // The download uses the address from that listing: the file itself, no second Documents page
    await one(
      `/api/courses/TMC106/documents/file?path=${encodeURIComponent("/Guide.pdf")}`,
      /\/modules\/document\/(?:index\.php\?course=TMC106&download=FILEREF|file\.php\/TMC106\/)/,
    );
    // One assignment page, not the assignment list as well
    await one("/api/assignments/TMC106/7", /\/modules\/work\/index\.php\?course=TMC106&id=7/);
    await one("/api/assignments?course=TMC106", /\/modules\/work\/index\.php\?course=TMC106$/);
    await one("/api/courses/TMC106/tools", /\/courses\/TMC106\/$/);
    // The RSS feed is hit-free; it is empty here, so the announcements page is read once
    await one("/api/announcements?course=TMC106", /\/modules\/announcements\/index\.php\?course=TMC106/);

    // The assistant now sees what the student opened, without asking eClass again
    fake.sent.length = 0;
    const listing = (await ai.runReadOnlyTool(user(), "list_documents", { courseCode: "TMC106" })) as Array<{ name: string }>;
    expect(listing.map((n) => n.name)).toEqual(["Guide.pdf"]);
    const detail = (await ai.runReadOnlyTool(user(), "get_assignment_details", {
      courseCode: "TMC106",
      assignmentId: "TMC106:7",
    })) as { title: string };
    expect(detail.title).toBe("RSA Implementation");
    const file = await origin.withOrigin("agent", () =>
      connector.getConnectorForUser(user()).downloadFile("TMC106", "/Guide.pdf"),
    );
    expect(file.filename).toBe("Guide.pdf");
    expect(fake.sent).toEqual([]);
  });

  it("the file preview reuses the copy the student just opened, and only it may be framed", async () => {
    fake.sent.length = 0;
    const p = `/api/courses/TMC106/documents/file?path=${encodeURIComponent("/Guide.pdf")}`;
    const inline = await call(`${p}&inline=1`);
    expect(inline.status).toBe(200);
    await inline.arrayBuffer();
    expect(inline.headers.get("content-disposition")).toMatch(/^inline;/);
    expect(inline.headers.get("content-type")).toBe("application/pdf");
    expect(inline.headers.get("x-frame-options")).toBe("SAMEORIGIN");
    expect(inline.headers.get("content-security-policy")).toContain("frame-ancestors 'self'");
    expect(inline.headers.get("content-security-policy")).not.toContain("script-src");
    // Opened a moment ago: no second visit on eClass
    expect(counted()).toEqual([]);

    const download = await call(p);
    await download.arrayBuffer();
    expect(download.headers.get("content-disposition")).toMatch(/^attachment;/);
    expect(download.headers.get("x-frame-options")).toBe("DENY");

    // A PDF has no text preview: the app shows it in the frame instead
    const text = await call(`/api/courses/TMC106/documents/preview?path=${encodeURIComponent("/Guide.pdf")}`);
    expect(await text.json()).toMatchObject({ kind: "unsupported", name: "Guide.pdf" });
  });

  it("the AI file search reuses folders opened earlier and asks eClass for nothing new", async () => {
    // TMC106's top folder was listed in the test above: the search walks it from memory
    fake.sent.length = 0;
    const tree = await origin.withOrigin("interactive", () =>
      connector.getConnectorForUser(user()).listDocumentTree("TMC106"),
    );
    expect(tree.files.map((f) => f.name)).toContain("Guide.pdf");
    expect(tree.files.find((f) => f.name === "Guide.pdf")?.folder).toBe("");
    expect(tree.opened).toBe(0);
    expect(counted()).toEqual([]);
    // No AI key in tests: a clear message, not a crash
    const res = await call("/api/courses/TMC106/documents/search", { method: "POST", body: JSON.stringify({ query: "οδηγός" }) });
    expect(res.status).toBe(422);
    expect(counted()).toEqual([]);
  });

  it("starred files are kept in the account settings, without asking eClass anything", async () => {
    fake.sent.length = 0;
    const starredFiles = [
      { courseCode: "TMC106", path: "/Guide.pdf", name: "Guide.pdf", folder: "", size: 1200, at: "2026-11-21T20:00:00.000Z" },
    ];
    const res = await call("/api/settings", { method: "PATCH", body: JSON.stringify({ starredFiles }) });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { me: { settings: { starredFiles?: unknown[] } } };
    expect(body.me.settings.starredFiles).toEqual(starredFiles);
    expect(user().settings.starredFiles).toEqual(starredFiles);
    // Something that is not a file entry is refused
    const bad = await call("/api/settings", { method: "PATCH", body: JSON.stringify({ starredFiles: [{ path: 1 }] }) });
    expect(bad.status).toBe(400);
    expect(fake.sent).toEqual([]);
  });

  it("a course's own assignment page marks each assignment's hand-in state as known", async () => {
    const res = await call("/api/assignments?course=TMC106");
    const body = (await res.json()) as { assignments: Array<{ submissionKnown?: boolean }> };
    expect(body.assignments.length).toBeGreaterThan(0);
    expect(body.assignments.every((a) => a.submissionKnown === true)).toBe(true);
  });

  it("does not retry a counted page that answers with HTML", async () => {
    fake.mode.announcementsAnswerHtml = true;
    const res = await call("/api/announcements?course=TMC106");
    await res.arrayBuffer();
    expect(counted()).toHaveLength(1);
    // no re-login either
    expect(fake.sent.some((r) => r.url.includes("/modules/auth/cas.php"))).toBe(false);
  });

  it("the audit shows the student's counted visits only, and zero from anything else", async () => {
    const res = await call("/api/debug/eclass-requests");
    const body = (await res.json()) as ReturnType<Audit["eclassRequestAudit"]>;
    expect(body.countedNotByStudent).toBe(0);
    expect(body.byOrigin.interactive?.counted).toBeGreaterThan(0);
    expect(body.byOrigin.background?.counted ?? 0).toBe(0);
    expect(body.byOrigin.agent?.counted ?? 0).toBe(0);
    expect(body.byOrigin.unknown?.counted ?? 0).toBe(0);
    expect(body.recent.every((e) => e.owner === USER_ID)).toBe(true);
    // never a query string (CAS tickets, tokens)
    expect(body.recent.every((e) => !e.path.includes("?"))).toBe(true);
    expect(audit.eclassRequestAudit().countedNotByStudent).toBe(0);
  });
});

describe("tabs running the old app code", () => {
  it("get 426 on every route that opens a counted course page, and send nothing to eClass", async () => {
    for (const p of [
      "/api/announcements?course=TMC101",
      "/api/assignments?course=TMC101",
      "/api/assignments/TMC101/1",
      "/api/courses/TMC101/tools",
      "/api/courses/TMC101/documents",
      "/api/courses/TMC101/documents/preview?path=%2Fa.docx",
      "/api/courses/TMC101/documents/search",
    ]) {
      const res = await app.request(p, { headers: { Cookie: `myclass_sid=${SID}` } });
      expect(res.status, p).toBe(426);
    }
    expect(fake.sent.length).toBe(0);
  });
});
describe("writing messages through eClass", () => {
  it("lists who the student may write to in a course without visiting the course", async () => {
    const res = await call("/api/messages/recipients?course=TMC106");
    expect(res.status).toBe(200);
    const { recipients } = (await res.json()) as { recipients: Array<{ id: string; name: string; group?: boolean }> };
    // people first, by name, then groups
    expect(recipients).toEqual([
      { id: "99", name: "ΔΙΔΑΣΚΩΝ (prof)" },
      { id: "120", name: "ΣΥΜΦΟΙΤΗΤΗΣ & Co (st1)" },
      { id: "_5", name: "Ομάδα 1", group: true },
    ]);
    expect(counted()).toEqual([]);
    expect(fake.sent.every((r) => !new URL(r.url).searchParams.has("course"))).toBe(true);
  });

  it("sends a new message with eClass' own form fields, still without a course visit", async () => {
    const res = await call("/api/messages", {
      method: "POST",
      body: JSON.stringify({ courseCode: "TMC106", recipients: ["99"], subject: "Ερώτηση", body: "Καλησπέρα,\nτι ισχύει για <b>το project</b>;" }),
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { result: { ok: boolean; message: string } }).result).toEqual({ ok: true, message: "Το μήνυμά σας στάλθηκε." });
    const submit = fake.posted.find((p) => p.url.endsWith("/modules/message/message_submit.php"));
    expect(submit?.fields).toMatchObject({
      token: ["tok-compose"],
      course: ["TMC106"],
      "recipients[]": ["99"],
      message_title: ["Ερώτηση"],
      body: ["<p>Καλησπέρα,<br>τι ισχύει για &lt;b&gt;το project&lt;/b&gt;;</p>"],
      mailing: ["1"],
      submit: ["Αποστολή"],
    });
    expect(counted()).toEqual([]);
  });

  it("refuses a recipient eClass does not offer, and sends nothing", async () => {
    const res = await call("/api/messages", {
      method: "POST",
      body: JSON.stringify({ courseCode: "TMC106", recipients: ["4242"], subject: "x", body: "y", mailing: false }),
    });
    expect(res.status).toBe(422);
    expect(fake.posted.some((p) => p.url.includes("message_submit.php"))).toBe(false);
  });

  it("answers a message through its reply box: to the sender, Re: subject, the message quoted below", async () => {
    const res = await call("/api/messages/43035/reply", { method: "POST", body: JSON.stringify({ body: "Ευχαριστώ!", mailing: false }) });
    expect(res.status).toBe(200);
    const submit = fake.posted.find((p) => p.url.endsWith("/modules/message/message_submit.php"));
    expect(submit?.fields).toMatchObject({
      token: ["tok-reply"],
      course: ["TMC106"],
      "recipients[]": ["99"],
      message_title: ["Re: Ερωτηματολόγιο"],
      body: ["<p>Ευχαριστώ!</p><br><hr align='left' width='70%'><div>Γεια</div>"],
      submit: ["Καταχώρηση"],
    });
    expect(submit?.fields.mailing).toBeUndefined();
    expect(counted()).toEqual([]);
  });

  it("never sends a message on its own: the assistant and the background check are refused", async () => {
    for (const who of ["agent", "background"] as const) {
      await expect(
        origin.withOrigin(who, () =>
          connector.getConnectorForUser(user()).sendMessage({ courseCode: "TMC106", recipients: ["99"], subject: "x", text: "y", mailing: false }),
        ),
      ).rejects.toThrow();
    }
    expect(fake.posted.some((p) => p.url.includes("message_submit.php"))).toBe(false);
  });
});
