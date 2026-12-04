import "./tz.js"; // must stay the first import: Greek local time for every date below
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import fs from "node:fs";
import path from "node:path";
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { stream, streamSSE } from "hono/streaming";
import archiver from "archiver";
import { PassThrough } from "node:stream";
import { ZodError } from "zod";
import {
  ActionDecision,
  ChatRequest,
  ChatThreadCreate,
  ChatThreadPatch,
  ChatUploadRequest,
  CourseMetaPatch,
  DocumentAskRequest,
  DocumentSearchRequest,
  DocumentSummaryRequest,
  LoginRequest,
  MessageReply,
  MessageSend,
  NOTE_ID,
  NOTE_LIMITS,
  NoteAiRequest,
  NotePatch,
  SettingsPatch,
  StudyRequest,
  TriageRequest,
  type ChatMessage,
  type DocumentSearchResponse,
  type FacultyChoice,
  type Me,
  type MyStats,
  type Note,
} from "@myclass/shared";
import {
  askAboutDocument,
  executeConfirmedAction,
  generateStudyMaterial,
  noteAssist,
  runAssistantTurn,
  searchCourseDocuments,
  summarizeCourseDocument,
  triageAnnouncements,
  checkServerGeminiKey,
  learnStyle,
  nameOldChatsSoon,
} from "./ai.js";
import {
  buildDeadlinesIcs,
  hasAssignmentId,
  markDeadlineSubmitted,
  reconcileAssignmentIds,
  rememberDeadlines,
  widgetData,
  withKnownSubmission,
} from "./deadlines.js";
import { prepareDocumentForAi } from "./doctext.js";
import {
  ChatInputError,
  createThread,
  deleteThread,
  findThread,
  forget,
  forgetStyle,
  fullThread,
  memoryOf,
  patchThread,
  resolveFiles,
  saveUpload,
  searchThreadIds,
  styleOf,
  summaryOf,
  threadList,
} from "./chat.js";
import { AiQuotaError, quotaFor } from "./quota.js";
import { encrypt, randomId, sha256 } from "./crypto.js";
import {
  CoursePasswordError,
  MessageError,
  forgetUserSession,
  getConnectorForUser,
  invalidateUserCatalogCache,
  performEclassLogin,
  setTransientCredentials,
} from "./eclass/connector.js";
import { profileFor } from "./eclass/profiles/index.js";
import { SsoRefusedError } from "./eclass/sso.js";
import { eclassRequestAudit } from "./eclass/request-audit.js";
import { withOrigin } from "./eclass/request-origin.js";
import { hasPastAcademicYearTag, SEMESTERS } from "./eclass/unipi-curriculum.js";
import { findUniversity, getUniversity, universitySummaries, unsupportedReason } from "./eclass/universities.js";
import { env, publicUrl } from "./env.js";
import {
  emitNotification,
  pollUserNow,
  initVapid,
  startBackgroundPoller,
  subscribeNotifications,
  vapidKeys,
} from "./poller.js";
import { initStore, newUser, sessions, storeBackend, users, type PushSub, type UserRecord } from "./store.js";
import { markMessageRead } from "./read-state.js";

const SESSION_COOKIE = "myclass_sid";

type Variables = {
  user: UserRecord;
  /** The response set its own framing and CSP headers (a file shown in the app's preview frame). */
  framable?: boolean;
};

const app = new Hono<{ Variables: Variables }>();

// Content Security Policy: scripts only from this origin, so injected HTML cannot run code.
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  // 'wasm-unsafe-eval': the PDF viewer's image decoders (JPEG 2000 scans, colour profiles) are
  // WebAssembly. It allows compiling WebAssembly only; JavaScript eval stays blocked
  "script-src 'self' 'wasm-unsafe-eval'",
  // Amulya and Synonym: Fontshare's stylesheet and the font files it points to
  "style-src 'self' 'unsafe-inline' https://api.fontshare.com",
  "font-src 'self' https://cdn.fontshare.com data:",
  "img-src 'self' data: blob: https:",
  // File previews: the file is fetched, then shown from a blob: address in a frame / player
  "frame-src 'self' blob:",
  "media-src 'self' blob:",
  "connect-src 'self'",
  "worker-src 'self'",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

// Security headers for every response (API and web app)
app.use("*", async (c, next) => {
  await next();
  c.header("X-Content-Type-Options", "nosniff");
  c.header("Referrer-Policy", "no-referrer");
  if (!c.get("framable")) {
    c.header("X-Frame-Options", "DENY");
    c.header("Content-Security-Policy", CONTENT_SECURITY_POLICY);
  }
  if (env.secureCookies) {
    c.header("Strict-Transport-Security", "max-age=15552000; includeSubDomains");
  }
});

// Only the app's own web origin may make credentialed cross-origin requests.
const allowedOrigins = new Set([env.webOrigin, publicUrl]);
app.use(
  "/api/*",
  cors({
    origin: (origin) => (allowedOrigins.has(origin) ? origin : null),
    credentials: true,
  }),
);

// Brute-force rate limiter for login attempts (max 10 failed attempts per 5 minutes per account)
const failedLoginMap = new Map<string, { count: number; resetAt: number }>();

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function toMe(u: UserRecord): Me {
  const uni = getUniversity(u.universityId);
  const profile = profileFor(uni);
  const deptId = profile.userDepartmentId(u);
  return {
    id: u.id,
    universityId: uni.id,
    universityName: uni.name,
    universityNameEn: uni.nameEn,
    departmentId: deptId || undefined,
    departmentName: deptId ? profile.departmentName(u, deptId) : undefined,
    needsDepartment: profile.needsDepartment(u) || undefined,
    username: u.username,
    displayName: u.displayName || u.username,
    rememberCredentials: u.remember,
    settings: u.settings,
    ai: {
      hasApiKey: Boolean(u.ai.encApiKey),
      serverKeyAvailable: Boolean(env.gemini.apiKey),
      quota: quotaFor(u),
    },
    calendarFeedUrl: u.calendarToken ? `${publicUrl}/api/calendar/${u.calendarToken}.ics` : undefined,
  };
}

/** Last department detection per user, so a university whose usernames name nothing is not asked again soon. */
const departmentDetectedAt = new Map<string, number>();
const DEPARTMENT_DETECT_RETRY_MS = 6 * 60 * 60 * 1000;

/**
 * Universities other than UniPi: when the student has no department yet and their username names
 * one (Aegean "tourem…" -> the TOUREM folder), save it as theirs; they can change it any time.
 * Waits at most `waitMs`; a slower answer is still saved for the next request.
 */
async function detectDepartmentOnce(u: UserRecord, waitMs = 6000): Promise<void> {
  const profile = profileFor(u.universityId);
  if (!profile.needsDepartment(u) || profile.departmentCodesForUsername(u.username).length === 0) return;
  const last = departmentDetectedAt.get(u.id);
  if (last && Date.now() - last < DEPARTMENT_DETECT_RETRY_MS) return;
  departmentDetectedAt.set(u.id, Date.now());
  const universityId = getUniversity(u.universityId).id;
  const work = getConnectorForUser(u)
    .detectFaculty()
    .then((found) => {
      const rec = users.get(u.id);
      if (!found || !rec || !profileFor(rec.universityId).needsDepartment(rec)) return;
      users.update(u.id, (r) => {
        r.settings = {
          ...r.settings,
          faculty: { universityId, ...found, detected: true },
          departmentId: `${found.portalId}:${found.fc}`,
        };
      });
      invalidateUserCatalogCache(u.id);
    })
    .catch((err) => console.warn(`[department] ${(err as Error).message}`));
  await Promise.race([work, new Promise((resolve) => setTimeout(resolve, waitMs))]);
}

function getAuthedUser(c: Context): UserRecord | null {
  const sid = getCookie(c, SESSION_COOKIE);
  if (!sid) return null;
  const sess = sessions.get(sid);
  if (!sess) return null;
  return users.get(sess.userId) ?? null;
}

function requireUser(c: Context): UserRecord {
  const u = getAuthedUser(c);
  if (!u) {
    throw new HttpError(401, "Unauthorized");
  }
  return u;
}

class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    /** Machine-readable reason the app can act on ("bad_credentials", "sso_consent", …). */
    public code?: string,
  ) {
    super(message);
  }
}

/**
 * The student asked for exactly this page in the app (opened a course's documents, an assignment,
 * a file): the only kind of request allowed to open a page eClass logs as a course visit, and it is
 * their own visit. Every other route runs with no origin, which the HTTP client treats like a
 * background check (hit-free eClass pages only).
 */
const asStudent = <T>(fn: () => Promise<T>): Promise<T> => withOrigin("interactive", fn);

/**
 * Routes that open a counted eClass page for the student. An app tab opened before v2.4.0 still runs
 * the old code (re-fetching in loops, restoring course pages), so these routes only answer clients that
 * identify themselves as the current build. Older tabs get a 426 and must be reloaded; they can no
 * longer add hits to the student's eClass usage log.
 */
export const CLIENT_HEADER = "x-myclass-client";
export const MIN_CLIENT_BUILD = 240;
const countedFetchPaths = [
  "/api/announcements",
  "/api/assignments",
  "/api/assignments/*",
  "/api/courses/:code/tools",
  "/api/messages/recipients",
  "/api/courses/:code/documents",
  "/api/courses/:code/documents/summary",
  "/api/courses/:code/documents/study",
  "/api/courses/:code/documents/preview",
  "/api/courses/:code/documents/search",
  "/api/courses/:code/documents/ask",
  "/api/notes/ai",
];
const requireCurrentClient: MiddlewareHandler = async (c, next) => {
  const isFeed = c.req.path === "/api/announcements" || c.req.path === "/api/assignments";
  if (isFeed && !c.req.query("course")) return next(); // hit-free feeds: no course page involved
  const build = Number(c.req.header(CLIENT_HEADER) ?? 0);
  if (!(build >= MIN_CLIENT_BUILD)) {
    return c.json({ error: "Η εφαρμογή χρειάζεται ανανέωση. Φόρτωσε ξανά τη σελίδα.", code: "client_outdated" }, 426);
  }
  return next();
};
for (const p of countedFetchPaths) app.use(p, requireCurrentClient);

app.onError((err, c) => {
  if (err instanceof HttpError) {
    return c.json(err.code ? { error: err.message, code: err.code } : { error: err.message }, err.status as 400);
  }
  if (err instanceof MessageError) return c.json({ error: err.message }, 422);
  if (err instanceof CoursePasswordError) {
    // The app asks for the course's registration code and tries again
    return c.json({ error: err.message, code: `password_${err.reason}` }, 409);
  }
  if (err instanceof AiQuotaError) {
    return c.json({ error: err.message, resetAt: err.resetAt }, 429);
  }
  if (err instanceof ZodError) {
    return c.json({ error: "Invalid request" }, 400);
  }
  if (err instanceof SyntaxError) {
    return c.json({ error: "Invalid JSON body" }, 400);
  }
  console.error("[api error]", err);
  return c.json({ error: err.message || "Internal server error" }, 500);
});

/* ------------------------------------------------------------------ */
/* Public / Auth routes                                                */
/* ------------------------------------------------------------------ */

// For uptime pingers: never touches the store, Supabase or eClass
app.get("/api/health", (c) => c.json({ ok: true, time: new Date().toISOString() }));

// The login picker: every university myClass can sign in to (public, no eClass request)
app.get("/api/universities", (c) => c.json({ universities: universitySummaries() }));

app.post("/api/auth/login", async (c) => {
  const body = LoginRequest.parse(await c.req.json());
  const uni = findUniversity(body.universityId);
  if (!uni) throw new HttpError(400, "Unknown university", "unknown_university");
  const unsupported = unsupportedReason(uni);
  if (unsupported) throw new HttpError(400, unsupported.en, "university_unsupported");

  // Per university: the same username at two universities is two different students
  const rateKey = `${uni.id}:${body.username.trim().toLowerCase()}`;
  const now = Date.now();
  const attempt = failedLoginMap.get(rateKey);
  if (attempt && attempt.resetAt > now && attempt.count >= 10) {
    throw new HttpError(429, "Too many failed login attempts. Please wait 5 minutes and try again.");
  }

  const userId = sha256(`${uni.id}:${body.username.trim().toLowerCase()}`).slice(0, 24);
  const existing = users.get(userId) ?? newUser(userId, uni.id, body.username.trim());
  existing.universityId = uni.id;
  existing.username = body.username.trim();
  existing.remember = body.remember;

  try {
    const { http, displayName } = await performEclassLogin(uni, existing.username, body.password, userId);
    failedLoginMap.delete(rateKey);
    existing.displayName = displayName || existing.username;
    const serialized = http.serialize();
    setTransientCredentials(userId, body.password, serialized);
    if (body.remember) {
      existing.encPassword = encrypt(body.password);
      existing.encSession = encrypt(serialized);
    } else {
      existing.encPassword = undefined;
      existing.encSession = undefined;
    }
  } catch (err) {
    const prev = failedLoginMap.get(rateKey);
    const count = prev && prev.resetAt > now ? prev.count + 1 : 1;
    failedLoginMap.set(rateKey, { count, resetAt: now + 5 * 60 * 1000 });
    console.error(`[login error]`, (err as Error).message || err);
    // SSO refusals (wrong password, consent, second factor, CAPTCHA) carry a code the app shows a hint for
    const code = err instanceof SsoRefusedError ? err.code : undefined;
    throw new HttpError(401, (err as Error).message || "Authentication failed", code);
  }

  users.upsert(existing);
  // A new eClass session (and possibly other portals): recount the stats on the next visit
  statsCache.delete(userId);

  const sid = randomId(24);
  sessions.create(sid, userId);
  setCookie(c, SESSION_COOKIE, sid, {
    httpOnly: true,
    sameSite: "Lax",
    secure: env.secureCookies,
    path: "/",
    maxAge: 60 * 60 * 24 * 30,
  });

  // Prime initial notification state in the background
  void pollUserNow(existing);

  await detectDepartmentOnce(existing);
  return c.json({ me: toMe(users.get(userId) ?? existing) });
});

app.post("/api/auth/logout", (c) => {
  const sid = getCookie(c, SESSION_COOKIE);
  if (sid) sessions.delete(sid);
  deleteCookie(c, SESSION_COOKIE, { path: "/" });
  return c.json({ ok: true });
});

app.delete("/api/auth/account", (c) => {
  const u = requireUser(c);
  forgetUserSession(u.id);
  statsCache.delete(u.id);
  users.delete(u.id);
  deleteCookie(c, SESSION_COOKIE, { path: "/" });
  return c.json({ ok: true });
});

app.get("/api/me", async (c) => {
  const u = getAuthedUser(c);
  if (!u) return c.json({ me: null });
  await detectDepartmentOnce(u);
  return c.json({ me: toMe(users.get(u.id) ?? u) });
});

/* ------------------------------------------------------------------ */
/* Settings & AI configuration                                         */
/* ------------------------------------------------------------------ */

app.patch("/api/settings", async (c) => {
  const u = requireUser(c);
  const { faculty, ...patch } = SettingsPatch.parse(await c.req.json());
  const uni = getUniversity(u.universityId);
  const profile = profileFor(uni);
  if (patch.departmentId && !profile.isDepartmentId(patch.departmentId)) {
    throw new HttpError(400, "Unknown department");
  }
  // Other universities: the department comes from the portal's faculty tree, as a whole choice
  let facultyChoice: FacultyChoice | undefined;
  if (faculty) {
    if (uni.id === "unipi" || !uni.portals.some((p) => p.id === faculty.portalId)) {
      throw new HttpError(400, "Unknown department");
    }
    facultyChoice = { universityId: uni.id, ...faculty };
    patch.departmentId = `${faculty.portalId}:${faculty.fc}`;
  } else if (patch.departmentId && uni.id !== "unipi" && patch.departmentId !== profile.userDepartmentId(u)) {
    // The department menus of Courses and Settings send the id alone: its name comes from the portal
    const found = await getConnectorForUser(u).facultyById(patch.departmentId);
    if (!found) throw new HttpError(400, "Unknown department");
    facultyChoice = { universityId: uni.id, ...found };
  }
  users.update(u.id, (rec) => {
    rec.settings = {
      ...rec.settings,
      ...patch,
      ...(facultyChoice ? { faculty: facultyChoice } : {}),
      notify: { ...rec.settings.notify, ...(patch.notify ?? {}) },
      accessibility: { ...rec.settings.accessibility, ...(patch.accessibility ?? {}) },
      downloads: { ...rec.settings.downloads, ...(patch.downloads ?? {}) },
      ai: { ...rec.settings.ai, ...(patch.ai ?? {}) },
    };
  });
  if (facultyChoice) invalidateUserCatalogCache(u.id);
  return c.json({ me: toMe(users.get(u.id)!) });
});

app.post("/api/ai/apikey", async (c) => {
  const u = requireUser(c);
  const { apiKey } = (await c.req.json()) as { apiKey?: string };
  if (!apiKey || apiKey.trim().length < 10) {
    throw new HttpError(400, "Please provide a valid Gemini API key");
  }
  users.update(u.id, (rec) => {
    rec.ai.encApiKey = encrypt(apiKey.trim());
    rec.settings.ai.mode = "apiKey";
  });
  return c.json({ me: toMe(users.get(u.id)!) });
});

app.delete("/api/ai/apikey", (c) => {
  const u = requireUser(c);
  users.update(u.id, (rec) => {
    rec.ai.encApiKey = undefined;
    rec.settings.ai.mode = "server";
  });
  return c.json({ me: toMe(users.get(u.id)!) });
});

/* ------------------------------------------------------------------ */
/* Courses, Catalog, Announcements, Messages, Assignments              */
/* ------------------------------------------------------------------ */

app.get("/api/courses", async (c) => {
  const u = requireUser(c);
  const connector = getConnectorForUser(u);
  const { courses: list, warnings } = await connector.listCoursesDetailed();
  const enriched = list.map((course) => ({
    ...course,
    semester: u.courseMeta[course.code]?.semester ?? course.semester,
    archived: u.courseMeta[course.code]?.archived ?? false,
  }));
  return c.json({ courses: enriched, warnings });
});

app.patch("/api/courses/:code/meta", async (c) => {
  const u = requireUser(c);
  const code = c.req.param("code");
  const patch = CourseMetaPatch.parse(await c.req.json());
  users.update(u.id, (rec) => {
    rec.courseMeta[code] = { ...rec.courseMeta[code], ...patch };
  });
  return c.json({ ok: true, meta: users.get(u.id)!.courseMeta[code] });
});

/**
 * Usage stats change slowly and cost eClass a year-long query, so they are kept for 15 minutes.
 * Background checks keep landing in eClass' log and in the hit ledger together, so a cached
 * result stays consistent; it is dropped on login and account deletion, and `?fresh=1` skips it.
 */
const statsCache = new Map<string, { at: number; stats: MyStats }>();
const STATS_TTL_MS = 15 * 60 * 1000;

app.get("/api/stats", async (c) => {
  const u = requireUser(c);
  const cached = statsCache.get(u.id);
  if (cached && Date.now() - cached.at < STATS_TTL_MS && c.req.query("fresh") !== "1") {
    return c.json({ stats: cached.stats });
  }
  const stats = await getConnectorForUser(u).getMyStats();
  if (!stats.warnings) statsCache.set(u.id, { at: Date.now(), stats });
  return c.json({ stats });
});

app.get("/api/catalog", async (c) => {
  const u = requireUser(c);
  const q = c.req.query("q") || undefined;
  const department = c.req.query("department") || undefined;
  const connector = getConnectorForUser(u);
  const departments = await connector.listDepartments();
  const profile = profileFor(u.universityId);
  const activeDepartment = department && profile.isDepartmentId(department) ? department : connector.defaultDepartmentId();
  const catalog = await connector.listCatalog(q, activeDepartment);
  return c.json({ catalog, departments, activeDepartment });
});

/**
 * The live faculty tree of one of the student's portals, for picking a department (universities
 * other than UniPi). Reads only the public, hit-free catalog pages; cached per portal for 24 h.
 */
app.get("/api/faculties", async (c) => {
  const u = requireUser(c);
  const uni = getUniversity(u.universityId);
  const portal = uni.portals.find((p) => p.id === (c.req.query("portal") || uni.portals[0].id));
  if (!portal || portal.status === "unreachable") throw new HttpError(400, "Unknown portal");
  const fcRaw = c.req.query("fc");
  const fc = fcRaw !== undefined && fcRaw !== "" ? Number(fcRaw) : undefined;
  if (fc !== undefined && !(Number.isInteger(fc) && fc >= 0)) throw new HttpError(400, "Invalid faculty");
  const connector = getConnectorForUser(u);
  const tree = await connector.facultyTree(portal.id, fc);
  // The top level also offers the department the username names, as the first choice
  const found = fc === undefined ? await connector.detectFaculty().catch(() => undefined) : undefined;
  const suggested = found && found.portalId === portal.id ? found : undefined;
  return c.json({
    tree,
    portals: uni.portals.filter((p) => p.status !== "unreachable").map((p) => ({ id: p.id, label: p.label })),
    ...(suggested ? { suggested } : {}),
  });
});

app.post("/api/courses/enroll", async (c) => {
  const u = requireUser(c);
  const { course, password, department } = (await c.req.json()) as { course: string; password?: string; department?: string };
  const connector = getConnectorForUser(u);
  const enrolled = await connector.enrollCourse(
    course,
    typeof password === "string" ? password.slice(0, 200) : undefined,
    typeof department === "string" && department ? department.slice(0, 40) : undefined,
  );
  return c.json({ course: enrolled });
});

app.post("/api/courses/:code/unenroll", async (c) => {
  const u = requireUser(c);
  const code = c.req.param("code");
  const connector = getConnectorForUser(u);
  const removed = await connector.unenrollCourse(code);
  return c.json({ course: removed });
});

app.get("/api/announcements", async (c) => {
  const u = requireUser(c);
  const courseCode = c.req.query("course") || undefined;
  const connector = getConnectorForUser(u);
  // With a course: the student opened that course's Announcements tab. Without: "my announcements" (hit-free).
  const announcements = courseCode
    ? await asStudent(() => connector.getAnnouncements(courseCode))
    : await connector.getAnnouncements();
  return c.json({ announcements });
});

/** "Action needed" / "FYI" for the student's current announcements (cached per announcement). */
app.post("/api/announcements/triage", async (c) => {
  const u = requireUser(c);
  // The app sends the announcements it already loaded, so eClass is not asked twice
  const { items } = TriageRequest.parse(await c.req.json());
  const triage = await triageAnnouncements(
    u,
    items.map((a) => ({ ...a, contentHtml: "" })),
  );
  return c.json({ triage });
});

app.get("/api/messages", async (c) => {
  const u = requireUser(c);
  const connector = getConnectorForUser(u);
  const opened = new Set(u.readMessages ?? []);
  const messages = (await connector.getMessages()).map((m) => (opened.has(m.id) && !m.read ? { ...m, read: true } : m));
  return c.json({ messages });
});

/** Who the student may write to in a course (their own action: the "New message" window). */
app.get("/api/messages/recipients", async (c) => {
  const u = requireUser(c);
  const course = (c.req.query("course") ?? "").trim();
  if (!course) throw new HttpError(400, "Choose a course");
  const recipients = await asStudent(() => getConnectorForUser(u).messageRecipients(course));
  return c.json({ recipients });
});

/** A new message, written in myClass and sent through eClass (the student pressed Send). */
app.post("/api/messages", async (c) => {
  const u = requireUser(c);
  const input = MessageSend.parse(await c.req.json());
  const result = await asStudent(() =>
    getConnectorForUser(u).sendMessage({ ...input, text: input.body }),
  );
  if (!result.ok) throw new HttpError(422, result.message);
  return c.json({ result });
});

/** An answer to a message of the inbox, sent through its own reply box on eClass. */
app.post("/api/messages/:id/reply", async (c) => {
  const u = requireUser(c);
  const input = MessageReply.parse(await c.req.json());
  const result = await asStudent(() =>
    getConnectorForUser(u).replyToMessage(c.req.param("id"), { text: input.body, mailing: input.mailing }),
  );
  if (!result.ok) throw new HttpError(422, result.message);
  return c.json({ result });
});

app.get("/api/messages/:id", async (c) => {
  const u = requireUser(c);
  const id = c.req.param("id");
  const connector = getConnectorForUser(u);
  const message = await connector.getMessage(id);
  if (!message) throw new HttpError(404, "Message not found");
  // Opened here = read: remember it (eClass may still list it as new) and clear its notification
  users.update(u.id, (rec) => markMessageRead(rec, message));
  return c.json({ message, notifications: users.get(u.id)!.notifications });
});

app.get("/api/assignments", async (c) => {
  const u = requireUser(c);
  const courseCode = c.req.query("course") || undefined;
  const connector = getConnectorForUser(u);
  if (courseCode) {
    // The student opened this course's assignments: its own page (one visit, theirs) also says what was handed in
    const known = new Map((u.deadlines ?? []).map((d) => [d.id.toUpperCase(), d]));
    let rows = await asStudent(() => connector.getAssignments(courseCode));
    // Rows without a link (not open for submissions yet) have no id on the page: take the calendar
    // feed's, from what Home loaded or, failing that, from the feed itself (not a course visit)
    if (!rows.every(hasAssignmentId)) {
      rows = reconcileAssignmentIds(rows, u.deadlines ?? []);
      if (!rows.every(hasAssignmentId)) rows = reconcileAssignmentIds(rows, await connector.getDeadlines().catch(() => []));
    }
    // The calendar feed's deadline (exact, in ms) wins over the date read off the course page;
    // the course page only adds what was handed in
    const assignments = rows.map((a) => ({
      ...a,
      deadline: known.get(a.id.toUpperCase())?.deadline ?? a.deadline,
    }));
    rememberDeadlines(u, assignments, courseCode);
    // Read from the course's own page, so the hand-in state of each one is known (Home shows it as checked)
    return c.json({ assignments: assignments.map((a) => ({ ...a, submissionKnown: true })) });
  }
  // Home, calendar, widget: every course at once, from the calendar feed, which eClass does not count
  // as a visit to any course (opening each course's assignment page would log a visit per course)
  const assignments = withKnownSubmission(u, await connector.getDeadlines());
  rememberDeadlines(u, assignments);
  return c.json({ assignments });
});

app.get("/api/courses/:code/tools", async (c) => {
  const u = requireUser(c);
  // The student opened the course's Info tab: the course home page lists its tools
  const tools = await asStudent(() => getConnectorForUser(u).getCourseTools(c.req.param("code")));
  return c.json({ tools });
});

app.get("/api/assignments/:code/:id", async (c) => {
  const u = requireUser(c);
  const detail = await asStudent(() =>
    getConnectorForUser(u).getAssignmentDetail(c.req.param("code"), c.req.param("id")),
  );
  // The detail page says whether it was handed in: Home and reminders learn it without another visit
  if (detail.submitted) markDeadlineSubmitted(u, c.req.param("code"), c.req.param("id"));
  return c.json({ assignment: detail });
});

const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

app.post(
  "/api/assignments/:code/:id/submit",
  bodyLimit({
    maxSize: MAX_UPLOAD_BYTES + 1024 * 1024,
    onError: (c) => c.json({ error: "The files are too large (max 50 MB in total)." }, 413),
  }),
  async (c) => {
    const u = requireUser(c);
    const body = await c.req.parseBody({ all: true });
    const rawFiles = ([] as unknown[]).concat(body["files"] ?? []);
    const files: Array<{ name: string; type: string; data: Buffer }> = [];
    let total = 0;
    for (const f of rawFiles) {
      if (typeof f === "string" || !f || typeof (f as File).arrayBuffer !== "function") continue;
      const file = f as File;
      const data = Buffer.from(await file.arrayBuffer());
      total += data.length;
      files.push({ name: file.name || "file", type: file.type, data });
    }
    if (total > MAX_UPLOAD_BYTES) throw new HttpError(413, "The files are too large (max 50 MB in total).");
    const text = typeof body["text"] === "string" ? body["text"].slice(0, 100_000) : undefined;
    const comments = typeof body["comments"] === "string" ? body["comments"].slice(0, 5000) : undefined;
    const result = await asStudent(() =>
      getConnectorForUser(u).submitAssignment(c.req.param("code"), c.req.param("id"), { files, text, comments }),
    );
    if (!result.ok) throw new HttpError(422, result.message);
    markDeadlineSubmitted(u, c.req.param("code"), c.req.param("id"));
    void pollUserNow(u);
    return c.json({ result });
  },
);

/** Streams a file from the course's own eClass portal (assignment attachments, etc.). */
app.get("/api/courses/:code/proxy", async (c) => {
  const u = requireUser(c);
  const url = c.req.query("url") || "";
  // The student clicked this attachment
  const file = await asStudent(() => getConnectorForUser(u).downloadPortalUrl(c.req.param("code"), url)).catch(
    (err: Error) => {
      throw new HttpError(400, err.message);
    },
  );
  // `inline=1`: the app's own viewer (a PDF, picture or video), the same rules as course files
  const inlineType = c.req.query("inline") === "1" ? previewableMime(file.filename, file.contentType, file.body) : null;
  c.header("Content-Type", inlineType ?? file.contentType);
  c.header("Content-Disposition", `${inlineType ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(file.filename)}`);
  if (inlineType) {
    c.header("Content-Security-Policy", "default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'self'");
    c.header("Cache-Control", "private, max-age=600");
  }
  return c.body(new Uint8Array(file.body));
});

/* ------------------------------------------------------------------ */
/* Documents & Bulk ZIP Downloads                                      */
/* ------------------------------------------------------------------ */

app.post("/api/courses/:code/documents/summary", async (c) => {
  const u = requireUser(c);
  const { path: docPath, refresh } = DocumentSummaryRequest.parse(await c.req.json());
  try {
    // The student pressed "AI summary" on this file
    const res = await asStudent(() =>
      summarizeCourseDocument(u, c.req.param("code"), docPath, { refresh, countQuota: true }),
    );
    return c.json({
      summary: {
        path: docPath,
        name: res.name,
        summary: res.summary,
        createdAt: new Date().toISOString(),
        cached: res.cached,
      },
    });
  } catch (err) {
    if (err instanceof AiQuotaError) throw err;
    throw new HttpError(422, (err as Error).message);
  }
});

/** "Ask AI" beside a file's preview: one question about that file, with the chat so far. */
app.post("/api/courses/:code/documents/ask", async (c) => {
  const u = requireUser(c);
  const { path: docPath, question, history } = DocumentAskRequest.parse(await c.req.json());
  try {
    // The student asked about this file: reading it is their visit
    const text = await asStudent(() => askAboutDocument(u, c.req.param("code"), docPath, question, history));
    return c.json({ text });
  } catch (err) {
    if (err instanceof AiQuotaError) throw err;
    throw new HttpError(422, (err as Error).message);
  }
});

/** AI file search: the student typed what they are looking for in this course's files. */
app.post("/api/courses/:code/documents/search", async (c) => {
  const u = requireUser(c);
  const code = c.req.param("code");
  const { query } = DocumentSearchRequest.parse(await c.req.json());
  // The student pressed search: folders not opened in the last hours are opened now, one visit each
  const tree = await asStudent(() => getConnectorForUser(u).listDocumentTree(code));
  let hits: Awaited<ReturnType<typeof searchCourseDocuments>>;
  try {
    hits = await searchCourseDocuments(u, code, query, tree.files);
  } catch (err) {
    if (err instanceof AiQuotaError) throw err;
    throw new HttpError(422, (err as Error).message);
  }
  const byPath = new Map(tree.files.map((f) => [f.path, f]));
  const body: DocumentSearchResponse = {
    results: hits.flatMap((h) => {
      const node = byPath.get(h.path);
      return node ? [{ node, why: h.why }] : [];
    }),
    searchedFiles: tree.files.length,
    searchedFolders: tree.folders,
    truncated: tree.truncated,
  };
  return c.json(body);
});

app.post("/api/courses/:code/documents/study", async (c) => {
  const u = requireUser(c);
  const { path: docPath, kind, refresh } = StudyRequest.parse(await c.req.json());
  try {
    const material = await asStudent(() => generateStudyMaterial(u, c.req.param("code"), docPath, kind, { refresh }));
    return c.json({ material, me: toMe(users.get(u.id)!) });
  } catch (err) {
    if (err instanceof AiQuotaError) throw err;
    throw new HttpError(422, (err as Error).message);
  }
});

app.get("/api/courses/:code/documents", async (c) => {
  const u = requireUser(c);
  const code = c.req.param("code");
  const dir = c.req.query("dir") || "/";
  const connector = getConnectorForUser(u);
  // The student opened this course's Documents (or a folder in it)
  const nodes = await asStudent(() => connector.listDocuments(code, dir));
  return c.json({ nodes, dir });
});

app.get("/api/courses/:code/documents/file", async (c) => {
  const u = requireUser(c);
  const code = c.req.param("code");
  const filePath = c.req.query("path") || "/";
  const connector = getConnectorForUser(u);
  // `inline=1`: the in-app preview. A copy opened in the last hours will do (no second visit on eClass)
  const wantsInline = c.req.query("inline") === "1";
  const file = await asStudent(() => connector.downloadFile(code, filePath, { reuseOpened: wantsInline }));
  const inlineType = wantsInline ? previewableMime(file.filename, file.contentType, file.body) : null;

  c.header("Content-Type", inlineType ?? file.contentType);
  c.header(
    "Content-Disposition",
    `${inlineType ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(file.filename)}`,
  );
  if (inlineType) {
    // Shown in the app's own preview frame: same-origin framing only, and the file itself may run nothing
    c.set("framable", true);
    c.header("X-Frame-Options", "SAMEORIGIN");
    c.header("Content-Security-Policy", "default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'self'");
    c.header("Cache-Control", "private, max-age=600");
  }

  if (Buffer.isBuffer(file.body)) {
    return c.body(new Uint8Array(file.body));
  }
  return stream(c, async (s) => {
    for await (const chunk of file.body as AsyncIterable<Uint8Array>) {
      await s.write(chunk);
    }
  });
});

/**
 * Files the browser can show by itself in the preview frame. HTML, SVG and anything scriptable are
 * never served inline: they would run on this origin. A PDF eClass sends with no type and a name
 * without ".pdf" is known by its first bytes.
 */
function previewableMime(filename: string, contentType: string, body?: unknown): string | null {
  const ext = (filename.split(".").pop() || "").toLowerCase();
  const byExt: Record<string, string> = {
    pdf: "application/pdf",
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    gif: "image/gif",
    webp: "image/webp",
    mp4: "video/mp4",
    webm: "video/webm",
    mp3: "audio/mpeg",
    wav: "audio/wav",
    ogg: "audio/ogg",
    m4a: "audio/mp4",
  };
  if (byExt[ext]) return byExt[ext];
  const ct = contentType.split(";")[0].trim().toLowerCase();
  if (Object.values(byExt).includes(ct)) return ct;
  return Buffer.isBuffer(body) && body.subarray(0, 5).toString("latin1") === "%PDF-" ? "application/pdf" : null;
}

/** Text of a Word / PowerPoint / Excel / plain-text file for the in-app preview. */
app.get("/api/courses/:code/documents/preview", async (c) => {
  const u = requireUser(c);
  const code = c.req.param("code");
  const filePath = c.req.query("path");
  if (!filePath) throw new HttpError(400, "Missing path");
  // The student clicked the file's name; a copy opened in the last hours is reused
  const file = await asStudent(() => getConnectorForUser(u).downloadFile(code, filePath, { reuseOpened: true }));
  const chunks: Buffer[] = [];
  if (Buffer.isBuffer(file.body)) chunks.push(file.body);
  else for await (const chunk of file.body as AsyncIterable<Uint8Array>) chunks.push(Buffer.from(chunk));
  const prepared = prepareDocumentForAi(file.filename, file.contentType, Buffer.concat(chunks), u.settings.language);
  if (prepared.kind === "text") return c.json({ kind: "text", name: file.filename, text: prepared.text });
  return c.json({
    kind: "unsupported",
    name: file.filename,
    reason:
      prepared.kind === "unsupported"
        ? prepared.reason
        : u.settings.language === "el"
          ? "Αυτό το αρχείο δεν έχει προεπισκόπηση."
          : "This file has no preview.",
  });
});

app.get("/api/courses/:code/documents/zip", async (c) => {
  const u = requireUser(c);
  const code = c.req.param("code");
  const connector = getConnectorForUser(u);
  // The student pressed "download the course's files" (the zip keeps working inside this origin)
  const { filename, stream: zipStream } = await asStudent(() => connector.streamCourseZip(code));

  c.header("Content-Type", "application/zip");
  c.header("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`);
  return stream(c, async (s) => {
    for await (const chunk of zipStream as AsyncIterable<Uint8Array>) {
      await s.write(chunk);
    }
  });
});

/**
 * Bulk ZIP download endpoint:
 * - Default: downloads all enrolled courses grouped into semester folders (`Α_εξάμηνο/...`, `Ε_Εξάμηνο/...`)
 * - `?semester=1..8`: downloads all courses of that semester folder (`Α_εξάμηνο.zip`)
 */
app.get("/api/documents/zip-all", async (c) => {
  const u = requireUser(c);
  const semParam = c.req.query("semester");
  const scope = c.req.query("scope"); // "enrolled" (default) or "catalog"
  const connector = getConnectorForUser(u);

  const sourceList =
    scope === "catalog" || semParam
      ? await connector.listCatalog()
      : (await connector.listCourses()).filter((cr) => !u.courseMeta[cr.code]?.archived);

  const filtered = semParam
    ? sourceList.filter(
        (cr) =>
          String(cr.semesterIndex) === semParam ||
          cr.semesterFolder?.toLowerCase() === semParam.toLowerCase() ||
          cr.semester?.toLowerCase() === semParam.toLowerCase(),
      )
    : sourceList;

  const semMeta = semParam ? SEMESTERS[Number(semParam)] : undefined;
  const zipFilename = semMeta ? `${semMeta.folder}.zip` : "myClass-all-semesters.zip";

  const archive = archiver("zip", { zlib: { level: 6 } });
  const pass = new PassThrough();
  archive.pipe(pass);

  // The student pressed "download everything": each course's Documents page and files are their own
  // visits (eClass logs them like downloading on eClass would). Started inside that origin.
  void asStudent(async () => {
    try {
      for (const course of filtered) {
        const semFolder = (course.semesterFolder || "Εξάμηνο").replace(/[\\/:*?"<>|]/g, "_");
        const courseFolder = `${course.publicCode ?? course.code} - ${course.title}`.replace(
          /[\\/:*?"<>|]/g,
          "_",
        );
        try {
          const { stream: courseZip } = await connector.streamCourseZip(course.code);
          archive.append(courseZip, {
            name: `${semFolder}/${courseFolder}/${course.code}-documents.zip`,
          });
        } catch {
          /* skip courses with inaccessible document areas */
        }
      }
      await archive.finalize();
    } catch (err) {
      pass.destroy(err as Error);
    }
  });

  c.header("Content-Type", "application/zip");
  c.header("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(zipFilename)}`);
  return stream(c, async (s) => {
    for await (const chunk of pass as AsyncIterable<Uint8Array>) {
      await s.write(chunk);
    }
  });
});

/* ------------------------------------------------------------------ */
/* Notifications + Web Push + SSE                                      */
/* ------------------------------------------------------------------ */

function isTestNotification(n: { id?: string; title?: string; body?: string }): boolean {
  if (n.id?.startsWith("test-")) return true;
  const text = `${n.title ?? ""} ${n.body ?? ""}`;
  return /δοκιμαστικ[ηή]\s+ειδοπο[ιί]ηση|έλεγχος\s+ειδοποι[ηή]σεων|test\s+notification|notification\s+check/i.test(
    text,
  );
}

app.get("/api/notifications", (c) => {
  const u = requireUser(c);
  // Automatically clean out legacy stuck test notifications, read test notifications, or past-year notifications
  const cleaned = u.notifications.filter((n) => {
    if (hasPastAcademicYearTag(`${n.title} ${n.body}`)) return false;
    if (isTestNotification(n) && (n.read || !n.id.startsWith("test-"))) return false;
    return true;
  });
  if (cleaned.length !== u.notifications.length) {
    users.update(u.id, (rec) => {
      rec.notifications = cleaned;
    });
  }
  return c.json({
    notifications: cleaned,
    lastPollAt: u.lastPollAt,
    lastPollError: u.lastPollError,
  });
});

app.post("/api/notifications/poll", async (c) => {
  const u = requireUser(c);
  const created = await pollUserNow(u);
  const fresh = users.get(u.id)!;
  return c.json({
    createdCount: created.length,
    notifications: fresh.notifications,
    lastPollAt: fresh.lastPollAt,
  });
});

app.post("/api/notifications/read-all", (c) => {
  const u = requireUser(c);
  users.update(u.id, (rec) => {
    rec.notifications = [];
  });
  return c.json({ ok: true, notifications: [] });
});

app.post("/api/notifications/:id/open", (c) => {
  const u = requireUser(c);
  const id = c.req.param("id");
  users.update(u.id, (rec) => {
    rec.notifications = rec.notifications.filter((n) => n.id !== id);
  });
  return c.json({ ok: true, notifications: users.get(u.id)!.notifications });
});

app.post("/api/notifications/test", async (c) => {
  const u = requireUser(c);
  const item = {
    id: `test-${randomId(6)}`,
    kind: "announcement" as const,
    title: u.settings.language === "el" ? "myClass: Δοκιμαστική ειδοποίηση" : "myClass: Test notification",
    body:
      u.settings.language === "el"
        ? "Οι ειδοποιήσεις σε αυτή τη συσκευή λειτουργούν."
        : "Notifications on this device are working.",
    date: new Date().toISOString(),
    read: false,
    route: "/",
  };
  await emitNotification(u, item);
  return c.json({ notification: item });
});

app.get("/api/notifications/vapid-public-key", (c) =>
  c.json({ publicKey: vapidKeys.publicKey }),
);

app.post("/api/notifications/subscribe", async (c) => {
  const u = requireUser(c);
  const sub = (await c.req.json()) as PushSub;
  if (!sub?.endpoint || !sub?.keys?.p256dh || !sub?.keys?.auth) {
    throw new HttpError(400, "Invalid push subscription");
  }
  users.update(u.id, (rec) => {
    if (!rec.pushSubscriptions.some((s) => s.endpoint === sub.endpoint)) {
      rec.pushSubscriptions.push(sub);
    }
    rec.settings.notify.push = true;
  });
  return c.json({ ok: true, me: toMe(users.get(u.id)!) });
});

/* ------------------------------------------------------------------ */
/* Calendar feed + home-screen widget                                  */
/* ------------------------------------------------------------------ */

/** Turns on (or renews: the old link stops working) the private deadlines feed. */
app.post("/api/calendar/feed", (c) => {
  const u = requireUser(c);
  users.update(u.id, (rec) => {
    rec.calendarToken = randomId(24);
  });
  return c.json({ me: toMe(users.get(u.id)!) });
});

app.delete("/api/calendar/feed", (c) => {
  const u = requireUser(c);
  users.update(u.id, (rec) => {
    rec.calendarToken = undefined;
  });
  return c.json({ me: toMe(users.get(u.id)!) });
});

/** Read by calendar apps without a cookie: the secret token in the path is the only key. */
app.get("/api/calendar/:file", (c) => {
  const token = c.req.param("file").replace(/\.ics$/, "");
  const owner = token.length >= 20 ? users.all().find((x) => x.calendarToken === token) : undefined;
  if (!owner) return c.text("Not found", 404);
  c.header("Content-Type", "text/calendar; charset=utf-8");
  c.header("Cache-Control", "private, max-age=900");
  return c.body(buildDeadlinesIcs(users.get(owner.id)!, publicUrl));
});

/**
 * Every request this server process sent to eClass for the signed-in student (and every one it
 * refused), with why it was made. `countedNotByStudent` must stay 0: no counted eClass visit that
 * the student did not ask for themselves. Host, path and course only; no query strings or bodies.
 */
app.get("/api/debug/eclass-requests", (c) => {
  const u = requireUser(c);
  c.header("Cache-Control", "no-store");
  return c.json(eclassRequestAudit(u.id));
});

/** Data for the Windows Widgets board card (template in /widgets/deadlines.json). */
app.get("/api/widget/deadlines", (c) => {
  c.header("Cache-Control", "no-store");
  return c.json(widgetData(getAuthedUser(c)));
});

app.get("/api/notifications/stream", (c) => {
  const u = requireUser(c);
  return streamSSE(c, async (sse) => {
    const unsub = subscribeNotifications(u.id, (item) => {
      void sse.writeSSE({ event: "notification", data: JSON.stringify(item) });
    });
    await sse.writeSSE({ event: "ready", data: "ok" });
    try {
      while (true) {
        await sse.sleep(25_000);
        await sse.writeSSE({ event: "ping", data: String(Date.now()) });
      }
    } finally {
      unsub();
    }
  });
});

/* ------------------------------------------------------------------ */
/* AI Assistant chat + confirmation actions                            */
/* ------------------------------------------------------------------ */

/** Chats, newest first, and what the assistant keeps about the student. */
app.get("/api/chat/threads", (c) => {
  const u = requireUser(c);
  // Chats from before they were named get a title in the background; `naming` asks the app to look again
  const naming = nameOldChatsSoon(u);
  // Students with earlier chats get their way of writing learned without waiting for a new message
  void learnStyle(u);
  return c.json({ threads: threadList(u), memory: memoryOf(u), style: styleOf(u) ?? null, naming });
});

/** The chats with a message containing the words (the list's search looks inside chats too). */
app.get("/api/chat/search", (c) => {
  const u = requireUser(c);
  const q = (c.req.query("q") ?? "").slice(0, 200);
  return c.json({ ids: searchThreadIds(u, q) });
});

/** Forgets how the student writes (the assistant learns it again from new messages). */
app.delete("/api/chat/style", (c) => {
  const u = requireUser(c);
  forgetStyle(u);
  return c.json({ ok: true });
});

const chatInput = <T>(fn: () => T): T => {
  try {
    return fn();
  } catch (err) {
    if (err instanceof ChatInputError) throw new HttpError(422, err.message);
    throw err;
  }
};

/** A new chat, with files attached before its first question. */
app.post("/api/chat/threads", async (c) => {
  const u = requireUser(c);
  const { files } = ChatThreadCreate.parse(await c.req.json().catch(() => ({})));
  const t = chatInput(() => createThread(u, "", resolveFiles(u, files ?? [])));
  return c.json({ thread: summaryOf(t) });
});

app.get("/api/chat/threads/:id", (c) => {
  const u = requireUser(c);
  const t = findThread(u, c.req.param("id"));
  if (!t) throw new HttpError(404, u.settings.language === "el" ? "Η συζήτηση δεν βρέθηκε." : "Chat not found");
  return c.json({ thread: fullThread(t) });
});

/** Renames a chat, or changes the files attached to it. */
app.patch("/api/chat/threads/:id", async (c) => {
  const u = requireUser(c);
  const id = c.req.param("id");
  const patch = ChatThreadPatch.parse(await c.req.json());
  const cur = findThread(u, id);
  if (!cur) throw new HttpError(404, u.settings.language === "el" ? "Η συζήτηση δεν βρέθηκε." : "Chat not found");
  const files = patch.files ? chatInput(() => resolveFiles(u, patch.files!, cur.files)) : undefined;
  const t = patchThread(u, id, { title: patch.title, files });
  return c.json({ thread: summaryOf(t!) });
});

app.delete("/api/chat/threads/:id", (c) => {
  const u = requireUser(c);
  deleteThread(u, c.req.param("id"));
  return c.json({ ok: true });
});

/** A file from the student's device for a chat: its text is kept with the account. */
app.post(
  "/api/chat/uploads",
  bodyLimit({
    maxSize: 12_000_000,
    onError: (c) => c.json({ error: "This file is too large.", code: "file_too_large" }, 413),
  }),
  async (c) => {
    const u = requireUser(c);
    const req = ChatUploadRequest.parse(await c.req.json());
    const file = chatInput(() => saveUpload(u, req.name, req.text, req.dataBase64));
    return c.json({ file });
  },
);

/** Forgets one fact the assistant keeps (or all of them). */
app.delete("/api/chat/memory/:id", (c) => {
  const u = requireUser(c);
  forget(u, c.req.param("id"));
  return c.json({ memory: memoryOf(u) });
});

app.delete("/api/chat/memory", (c) => {
  const u = requireUser(c);
  forget(u, null);
  forgetStyle(u);
  return c.json({ memory: [] });
});

/** Older app versions: the most recent chat, and "clear" deletes every chat. */
app.get("/api/chat/history", (c) => {
  const u = requireUser(c);
  const latest = threadList(u)[0];
  return c.json({ messages: latest ? findThread(u, latest.id)!.messages : [] });
});

app.delete("/api/chat/history", (c) => {
  const u = requireUser(c);
  users.update(u.id, (rec) => {
    rec.chat.messages = [];
    rec.chat.threads = [];
    rec.chat.uploads = {};
    rec.chat.history = [];
    rec.chat.pending = {};
  });
  return c.json({ ok: true });
});

app.post("/api/chat", async (c) => {
  const u = requireUser(c);
  const { message, threadId } = ChatRequest.parse(await c.req.json());

  return streamSSE(c, async (sse) => {
    let writeChain = Promise.resolve();
    try {
      await runAssistantTurn(
        u,
        message,
        (ev) => {
          writeChain = writeChain.then(() => sse.writeSSE({ event: ev.type, data: JSON.stringify(ev) }));
        },
        threadId,
      );
      await writeChain;
    } catch (err) {
      await writeChain;
      await sse.writeSSE({
        event: "error",
        data: JSON.stringify({ type: "error", error: (err as Error).message }),
      });
    }
  });
});

app.post("/api/chat/action", async (c) => {
  const u = requireUser(c);
  const { actionId, decision } = ActionDecision.parse(await c.req.json());
  const pendingEntry = u.chat.pending[actionId];
  if (!pendingEntry) throw new HttpError(404, "Pending action not found or already resolved");

  const { action } = pendingEntry;
  if (decision === "cancel") {
    action.status = "cancelled";
    action.result =
      u.settings.language === "el" ? "Η ενέργεια ακυρώθηκε από τον χρήστη." : "Action cancelled by user.";
  } else {
    try {
      const resultText = await executeConfirmedAction(u, action);
      action.status = "done";
      action.result = resultText;
    } catch (err) {
      action.status = "failed";
      action.result = (err as Error).message;
    }
  }

  let updatedMsg: ChatMessage | undefined;
  users.update(u.id, (rec) => {
    delete rec.chat.pending[actionId];
    for (const m of [...rec.chat.messages, ...(rec.chat.threads ?? []).flatMap((t) => t.messages)]) {
      if (m.action?.id === actionId) {
        m.action = { ...action };
        updatedMsg = m;
      }
    }
  });

  return c.json({ action, message: updatedMsg });
});

/* ------------------------------------------------------------------ */
/* Notes (kept with the account, so they follow the student between    */
/* devices). None of these routes asks eClass anything, except the AI  */
/* route when the note's own course file is read.                      */
/* ------------------------------------------------------------------ */

/** `since`: only notes changed from then on, plus every note id (to drop the ones deleted elsewhere). */
app.get("/api/notes", (c) => {
  const u = requireUser(c);
  const all = u.notes ?? [];
  const since = Date.parse(c.req.query("since") ?? "");
  const notes = Number.isFinite(since) ? all.filter((n) => Date.parse(n.updatedAt) >= since) : all;
  return c.json({ notes, ids: all.map((n) => n.id), now: new Date().toISOString() });
});

app.put(
  "/api/notes/:id",
  bodyLimit({
    maxSize: 1_500_000,
    onError: (c) => c.json({ error: "This note is too large to save.", code: "note_too_large" }, 413),
  }),
  async (c) => {
    const u = requireUser(c);
    const id = c.req.param("id");
    if (!NOTE_ID.test(id)) throw new HttpError(400, "Invalid note id");
    const patch = NotePatch.parse(await c.req.json());
    const el = u.settings.language === "el";
    const notes = u.notes ?? [];
    const prev = notes.find((n) => n.id === id);
    if (!prev && notes.length >= NOTE_LIMITS.count) {
      throw new HttpError(
        409,
        el
          ? `Έχεις ήδη ${NOTE_LIMITS.count} σημειώσεις. Σβήσε κάποιες παλιές για να γράψεις νέες.`
          : `You already have ${NOTE_LIMITS.count} notes. Delete some old ones to add new ones.`,
        "notes_full",
      );
    }
    const now = new Date().toISOString();
    const next: Note = {
      id,
      title: patch.title ?? prev?.title ?? "",
      body: patch.body ?? prev?.body ?? "",
      // A note brought back after a delete keeps the date it was first written
      createdAt: prev?.createdAt ?? (patch.createdAt && Number.isFinite(Date.parse(patch.createdAt)) ? patch.createdAt : now),
      updatedAt: now,
    };
    const link = patch.link === null ? undefined : (patch.link ?? prev?.link);
    if (link) next.link = link;
    const sketch = patch.sketch === null ? undefined : (patch.sketch ?? prev?.sketch);
    if (sketch && sketch.strokes.length > 0) next.sketch = sketch;
    const drawings = patch.drawings === null ? undefined : (patch.drawings ?? prev?.drawings);
    if (drawings && drawings.length > 0) next.drawings = drawings;
    if (patch.pinned ?? prev?.pinned) next.pinned = true;
    const remindAt = patch.remindAt === null ? undefined : (patch.remindAt ?? prev?.remindAt);
    if (remindAt) {
      next.remindAt = new Date(remindAt).toISOString();
      // The same time keeps its "sent" mark; a new time is sent anew
      if (prev?.reminded && prev.reminded === next.remindAt) next.reminded = prev.reminded;
    }
    if (prev?.byAssistant) next.byAssistant = true;

    const others = notes.filter((n) => n.id !== id);
    if (JSON.stringify(others).length + JSON.stringify(next).length > NOTE_LIMITS.totalBytes) {
      throw new HttpError(
        413,
        el
          ? "Ο χώρος των σημειώσεών σου γέμισε. Σβήσε παλιές σημειώσεις ή σχέδια για να αποθηκευτεί αυτή."
          : "Your notes storage is full. Delete old notes or sketches so this one can be saved.",
        "notes_storage_full",
      );
    }
    users.update(u.id, (rec) => {
      rec.notes = [...(rec.notes ?? []).filter((n) => n.id !== id), next];
    });
    return c.json({ note: next });
  },
);

app.delete("/api/notes/:id", (c) => {
  const u = requireUser(c);
  const id = c.req.param("id");
  users.update(u.id, (rec) => {
    rec.notes = (rec.notes ?? []).filter((n) => n.id !== id);
  });
  return c.json({ ok: true });
});

app.post("/api/notes/ai", async (c) => {
  const u = requireUser(c);
  const request = NoteAiRequest.parse(await c.req.json());
  try {
    // The student pressed one of the note's AI tools: reading the note's own course file is their visit
    const text = await asStudent(() => noteAssist(u, request));
    return c.json({ text });
  } catch (err) {
    if (err instanceof AiQuotaError) throw err;
    throw new HttpError(422, (err as Error).message);
  }
});

/* ------------------------------------------------------------------ */
/* Production static frontend serving                                 */
/* ------------------------------------------------------------------ */

// Unknown API routes are JSON 404s (not the web app's index.html)
app.all("/api/*", (c) => c.json({ error: "Not found" }, 404));

const distCandidates = [
  path.resolve(process.cwd(), "apps/web/dist"),
  path.resolve(process.cwd(), "../web/dist"),
  path.resolve(process.cwd(), "dist"),
];
const clientDist = distCandidates.find((p) => fs.existsSync(p));

if (clientDist) {
  const relRoot = path.relative(process.cwd(), clientDist);
  app.use("/*", serveStatic({ root: relRoot }));
  app.get("*", (c) => {
    const indexPath = path.join(clientDist, "index.html");
    if (fs.existsSync(indexPath)) {
      return c.html(fs.readFileSync(indexPath, "utf8"));
    }
    return c.text("Not found", 404);
  });
}

/* ------------------------------------------------------------------ */
/* Start server + background poller                                    */
/* ------------------------------------------------------------------ */

export { app };

// Tests import the app without starting the poller or listening on a port
if (!process.env.VITEST) {
  // Users and sessions must be in memory before the first request or poll, so a login never
  // overwrites a stored account with a fresh record
  try {
    await initStore();
  } catch (e) {
    console.error(`[store] could not load data from Supabase, not starting: ${(e as Error).message}`);
    process.exit(1);
  }

  try {
    await initVapid();
  } catch (e) {
    console.warn(`[push] could not load VAPID keys from Supabase, using local ones: ${(e as Error).message}`);
  }

  startBackgroundPoller();

  serve({ fetch: app.fetch, port: env.port }, (info) => {
    console.log(
      `myClass server listening on http://localhost:${info.port} (pid ${process.pid}, store: ${storeBackend})`,
    );
    void checkServerGeminiKey();
  });
}
