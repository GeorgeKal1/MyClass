import archiver from "archiver";
import { PassThrough, Readable } from "node:stream";
import { FormData as UndiciFormData } from "undici";
import type {
  Announcement,
  Assignment,
  AssignmentDetail,
  CatalogCourse,
  Course,
  CourseTool,
  DepartmentInfo,
  DocNode,
  FacultyChoice,
  FacultyTree,
  Message,
  MessageRecipient,
  MessageSendResult,
  MyStats,
  PortalWarning,
  SubmissionResult,
  University,
} from "@myclass/shared";
import { decrypt, encrypt } from "../crypto.js";
import { aggregateUsage, eclassStatsDate, parseUsageDetails, statsWindow, subtractBackground, ymd } from "../stats.js";
import { users, type UserRecord } from "../store.js";
import { backgroundHitsFor, eclassDay, ensureHitLedger, noteEclassResponse, rememberCourseTitles } from "./hit-ledger.js";
import { EclassHttp } from "./http.js";
import {
  parseAnnouncementsRss,
  parseCalendarDeadlines,
  parseCourseTools,
  parseFacultyList,
  parseFlashMessage,
  parseMessageBodyHtml,
  parseMessageForm,
  parseMessageRecipientsJson,
  parseMobileCoursesXml,
  plainTextToMessageHtml,
  rewriteHtmlLinks,
  type MessageForm,
  isFirewallBlock,
  isLoggedOutPage,
  type DataTablesResponse,
} from "./parsers.js";
import {
  filterCurrentAcademicYearAnnouncements,
  filterCurrentAcademicYearAssignments,
  filterCurrentAcademicYearDocs,
  SEMESTERS,
  splitCourseTitle,
} from "./unipi-curriculum.js";
import { parseDepartmentId, profileFor, type CatalogContext, type SemesterContext } from "./profiles/index.js";
import { isCodeMatch, resolveCourse, textMatchesQuery, type CourseResolution } from "./course-match.js";
import { currentOrigin, ECLASS_MODULES, eclassHitFor, withOrigin } from "./request-origin.js";
import { parsersFor } from "./parsers-3x.js";
import { authenticatePortalSession, FirewallError, knownPortalInfo, portalRelease, portalSpecFor } from "./sso.js";
import { getUniversity, portalKey } from "./universities.js";

export interface SubmissionInput {
  files: Array<{ name: string; type: string; data: Buffer }>;
  text?: string;
  comments?: string;
}

/** Joining a course that asks for its registration code: none given ("required") or a wrong one. */
/** A message eClass will not take as written (no recipient, someone not offered, Messages off): the student can fix it. */
export class MessageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MessageError";
  }
}

export class CoursePasswordError extends Error {
  constructor(
    readonly reason: "required" | "wrong",
    readonly courseTitle: string,
  ) {
    super(reason === "required" ? `"${courseTitle}" asks for a registration code` : `Wrong registration code for "${courseTitle}"`);
    this.name = "CoursePasswordError";
  }
}

export interface EclassConnector {
  verifyLogin(): Promise<{ displayName: string }>;
  listCourses(): Promise<Course[]>;
  /** Like listCourses, plus per-portal warnings so the UI can explain an empty list. */
  listCoursesDetailed(): Promise<{ courses: Course[]; warnings: PortalWarning[] }>;
  getAnnouncements(courseCode?: string): Promise<Announcement[]>;
  /**
   * Assignment deadlines of every enrolled course from eClass' personal calendar feed. No course
   * page is opened, so nothing shows up in the student's eClass usage. No submission state.
   */
  getDeadlines(): Promise<Assignment[]>;
  getMessages(): Promise<Message[]>;
  getMessage(id: string): Promise<Message | null>;
  /**
   * Who the student may write to in a course, as eClass offers it. Read from the compose page opened
   * outside the course and `load_recipients.php` (no course visit); a portal without them falls back
   * to the course's own compose page (a visit to the course's Messages, the student's own).
   */
  messageRecipients(courseCode: string): Promise<MessageRecipient[]>;
  /** Sends a new message to people of one course through eClass (the student pressed Send). */
  sendMessage(input: { courseCode: string; recipients: string[]; subject: string; text: string; mailing: boolean }): Promise<MessageSendResult>;
  /** Answers a message of the inbox through its own reply box on eClass: to its sender, "Re:" subject. */
  replyToMessage(id: string, input: { text: string; mailing: boolean }): Promise<MessageSendResult>;
  listDocuments(courseCode: string, dir?: string): Promise<DocNode[]>;
  /**
   * Every file of a course with its folder, for the AI file search. Folders listed in the last hours
   * come from memory; the rest are opened (the student pressed search: one visit per folder, capped).
   */
  listDocumentTree(courseCode: string, maxFolders?: number): Promise<DocumentTree>;
  /** One course's assignment page (counts as a visit to that course on eClass). */
  getAssignments(courseCode: string): Promise<Assignment[]>;
  getAssignmentDetail(courseCode: string, assignmentId: string): Promise<AssignmentDetail>;
  submitAssignment(courseCode: string, assignmentId: string, input: SubmissionInput): Promise<SubmissionResult>;
  getCourseTools(courseCode: string): Promise<CourseTool[]>;
  listDepartments(): Promise<DepartmentInfo[]>;
  /**
   * One level of a portal's live faculty tree (`fc` undefined = the top level), for picking a
   * department. Public, hit-free catalog pages only; cached per portal for 24 h.
   */
  facultyTree(portalId: string, fc?: number): Promise<FacultyTree>;
  /**
   * The department the username names, where the university's usernames start with the
   * department's eClass code ("tourem24001" -> the folder coded TOUREM). Public catalog pages only.
   */
  detectFaculty(): Promise<Omit<FacultyChoice, "universityId"> | undefined>;
  /** The faculty-tree folder a department id (`${portalId}:${fc}`) names, with its name and path. */
  facultyById(departmentId: string): Promise<Omit<FacultyChoice, "universityId"> | undefined>;
  defaultDepartmentId(): string;
  listCatalog(query?: string, departmentId?: string): Promise<CatalogCourse[]>;
  /**
   * The catalog course a code, eClass id or title names (accents, numerals and Greek/Latin
   * look-alike letters don't matter). Looks in `departmentId` (default: the student's own), then in
   * the department a course code belongs to.
   */
  findCatalogCourse(query: string, departmentId?: string): Promise<CourseResolution<CatalogCourse>>;
  /** The student's own usage statistics, merged across every portal they use. */
  getMyStats(): Promise<MyStats>;
  /**
   * `password`: the course's registration code, for courses that ask for one. `departmentId`: the
   * catalog the course was picked from, when it is not the student's own department.
   */
  enrollCourse(codeOrId: string, password?: string, departmentId?: string): Promise<Course>;
  unenrollCourse(codeOrId: string): Promise<Course>;
  /**
   * One course file (a visit to the course on eClass). `reuseOpened`: a copy the student fetched in
   * the last hours will do (AI summary, then study cards of the same file), saving another visit.
   */
  downloadFile(
    courseCode: string,
    filePathOrUrl: string,
    opts?: { reuseOpened?: boolean },
  ): Promise<{ filename: string; contentType: string; body: Buffer | Readable }>;
  /** Downloads an absolute eClass URL (e.g. an assignment attachment) through the user's session. */
  downloadPortalUrl(courseCode: string, url: string): Promise<{ filename: string; contentType: string; body: Buffer }>;
  streamCourseZip(courseCode: string): Promise<{ filename: string; stream: Readable }>;
}

/* ------------------------------------------------------------------ */
/* Per-user shared state                                               */
/* ------------------------------------------------------------------ */

// Transient in-memory passwords for "session-only" logins (remember=false)
const sessionPasswords = new Map<string, string>();
/**
 * ONE live cookie jar per user, shared by every request. Previously each request deserialized
 * its own copy, so parallel requests re-authenticated independently and overwrote each other's
 * cookies; on portals with Open eClass' "double login lock" every new login also killed the
 * previous session, so users ended up permanently logged out (e.g. 0 courses on eclass.unipi.gr).
 */
const httpByUser = new Map<string, EclassHttp>();
/** In-flight re-authentication per `${userId}|${portal}` so concurrent requests wait for one login. */
const reauthInFlight = new Map<string, Promise<void>>();
/** Bumped after every successful re-authentication per `${userId}|${portal}`. */
const authGeneration = new Map<string, number>();
/** Which portal each course was found on (`${userId}|${CODE}` -> base URL). */
const coursePortalByUser = new Map<string, string>();
/** Semester a catalog folder gave a course (`${userId}|${CODE}`), for universities without curated curricula. */
const catalogSemesterByUser = new Map<string, { semester?: string; semesterIndex?: number; semesterFolder?: string }>();
/** Secondary portals (`${userId}|${base}`) whose login failed recently, so requests skip them for a while. */
const secondaryLoginRefused = new Map<string, number>();
const SECONDARY_RETRY_MS = 30 * 60 * 1000;
const persistTimers = new Map<string, NodeJS.Timeout>();

/** Faculty trees per `${portalBase}|${fc}` (public pages, the same for every student). */
const facultyTreeCache = new Map<string, { at: number; tree: FacultyTree }>();
const FACULTY_TTL_MS = 24 * 60 * 60 * 1000;

// Short-lived in-memory catalog cache per user
const catalogCache = new Map<string, { expiresAt: number; items: CatalogCourse[] }>();
const CATALOG_TTL_MS = 10 * 60 * 1000;

export function invalidateUserCatalogCache(userId: string) {
  for (const key of catalogCache.keys()) {
    if (key.startsWith(`${userId}:`)) catalogCache.delete(key);
  }
}

export function setTransientCredentials(userId: string, password?: string, serializedJar?: string) {
  if (password) sessionPasswords.set(userId, password);
  if (serializedJar) {
    try {
      httpByUser.set(userId, EclassHttp.fromSerialized(serializedJar));
    } catch {
      /* keep the previous jar */
    }
  }
  invalidateUserCatalogCache(userId);
}

export function forgetUserSession(userId: string) {
  sessionPasswords.delete(userId);
  httpByUser.delete(userId);
  invalidateUserCatalogCache(userId);
  for (const key of [...openedByStudent.keys()]) if (key.startsWith(`${userId}|`)) forgetOpened(key);
}


/* ------------------------------------------------------------------ */
/* What the student opened (for the assistant)                         */
/* ------------------------------------------------------------------ */

/** Something other than the student (the assistant, a background check) asked for a course page. */
export class NotOpenedByStudentError extends Error {
  constructor(what: string) {
    super(
      `${what} has not been opened in myClass yet. Opening it now would count as a visit to the course in the ` +
        `student's eClass statistics, so only the student can open it: ask them to open it in myClass ` +
        `(Courses → the course), then try again.`,
    );
    this.name = "NotOpenedByStudentError";
  }
}

export interface DocumentTree {
  /** Files with the folder path they sit in ("" = the course's top folder). */
  files: Array<DocNode & { folder: string }>;
  /** Folders looked at, and how many of them had to be opened on eClass for this. */
  folders: number;
  opened: number;
  /** More folders than the cap: the deepest ones were not searched. */
  truncated: boolean;
}

/**
 * Course document lists, files and assignment pages the student opened in myClass, kept for a
 * while so the assistant can read them without opening the course page again (eClass would log
 * that as one more visit, and the assistant is not the student). Also the download address of
 * every listed file, so a later download costs only the file itself. Oldest entries go first.
 */
const OPENED_TTL_MS = 6 * 60 * 60_000;
const OPENED_FILE_MAX_BYTES = 15 * 1024 * 1024;
const OPENED_TOTAL_MAX_BYTES = 60 * 1024 * 1024;
const OPENED_MAX_ENTRIES = 3000;
const openedByStudent = new Map<string, { at: number; value: unknown; bytes: number }>();
let openedBytes = 0;

function forgetOpened(key: string) {
  const e = openedByStudent.get(key);
  if (!e) return;
  openedBytes -= e.bytes;
  openedByStudent.delete(key);
}

function rememberOpened(key: string, value: unknown, bytes = 0) {
  forgetOpened(key);
  if (bytes > OPENED_FILE_MAX_BYTES) return;
  const now = Date.now();
  openedByStudent.set(key, { at: now, value, bytes });
  openedBytes += bytes;
  for (const [k, e] of openedByStudent) {
    const fits = openedBytes <= OPENED_TOTAL_MAX_BYTES && openedByStudent.size <= OPENED_MAX_ENTRIES;
    if (fits && now - e.at < OPENED_TTL_MS) break;
    forgetOpened(k);
  }
}

function openedEarlier<T>(key: string): T | undefined {
  const e = openedByStudent.get(key);
  if (!e) return undefined;
  if (Date.now() - e.at >= OPENED_TTL_MS) {
    forgetOpened(key);
    return undefined;
  }
  return e.value as T;
}

/* ------------------------------------------------------------------ */
/* Login                                                               */
/* ------------------------------------------------------------------ */

/**
 * Header values arrive as Latin-1 (one char per byte). eClass sends Greek filenames as raw UTF-8
 * inside `filename="…"`, which then reads as "MÎÎÎ…"; turn such names back into proper UTF-8.
 */
export function fixHeaderUtf8(name: string): string {
  if (!/[\u0080-ÿ]/.test(name) || /[^\u0000-ÿ]/.test(name)) return name;
  const decoded = Buffer.from(name, "latin1").toString("utf8");
  return decoded.includes("�") ? name : decoded;
}

function hostOf(base: string): string {
  try {
    return new URL(base).host;
  } catch {
    return base;
  }
}

/**
 * Ordered eClass portals for a student; the first one must authenticate for login to succeed.
 * University of Piraeus: from the username (see profiles/unipi.ts). Others: the registry's portals.
 */
export function portalsForUser(uni: University, username: string, chosenDepartmentId?: string): string[] {
  return profileFor(uni).portalsForUser(username, chosenDepartmentId);
}

/** The department whose catalog the student browses ("" when they have not picked one yet). */
export function userDepartmentId(user: UserRecord): string {
  return profileFor(user.universityId).userDepartmentId(user);
}

/** The base URL a URL belongs to, compared with its path (two portals can share a host). */
function isOnPortal(url: URL, portalBase: string): boolean {
  const base = new URL(portalBase);
  if (url.host !== base.host) return false;
  const prefix = base.pathname.replace(/\/+$/, "");
  return !prefix || url.pathname === prefix || url.pathname.startsWith(`${prefix}/`);
}

export { authenticatePortalSession };

/**
 * Performs a fresh login on every portal the student uses and returns the authenticated
 * cookie jar along with the student's real display name.
 */
export async function performEclassLogin(
  uni: University,
  username: string,
  password: string,
  /** The myClass user id, for the request audit. */
  owner?: string,
): Promise<{ http: EclassHttp; displayName: string; mobileToken?: string }> {
  const http = new EclassHttp();
  http.owner = owner;
  const [primaryBase, ...others] = portalsForUser(uni, username);
  const primary = await authenticatePortalSession(http, primaryBase, username, password);
  let displayName = primary.displayName;

  for (const base of others) {
    try {
      const res = await authenticatePortalSession(http, base, username, password);
      if (!displayName && res.displayName) displayName = res.displayName;
    } catch (err) {
      console.warn(`[login] secondary portal ${hostOf(base)} failed: ${(err as Error).message}`);
    }
  }

  return { http, displayName: displayName || username, mobileToken: primary.mobileToken };
}

export function getConnectorForUser(user: UserRecord, passwordOverride?: string): EclassConnector {
  return createLiveConnector(user, getUniversity(user.universityId), passwordOverride);
}

/* ------------------------------------------------------------------ */
/* Connector                                                           */
/* ------------------------------------------------------------------ */

function createLiveConnector(user: UserRecord, uni: University, passwordOverride?: string): EclassConnector {
  const profile = profileFor(uni);
  const portals = profile.portalsForUser(user.username, user.settings.departmentId);
  const primaryBase = portals[0];
  const bounds = () => profile.academicYearBounds(new Date());
  /** The parsers of one portal's Open eClass release (3.x or 4.x, from midentity.php). */
  const P = (portalBase: string) => parsersFor(portalRelease(portalBase));
  ensureHitLedger(user);
  const uidByBase = new Map<string, number>();
  const csrfTokenByBase = new Map<string, string>();
  const messagePortalMap = new Map<string, string>();
  /** The student asked for exactly this page in the app; anyone else only gets what they opened before. */
  const byStudent = () => currentOrigin() === "interactive";
  const openedKey = (kind: "docs" | "url" | "file" | "asg", courseCode: string, rest: string) =>
    `${user.id}|${kind}|${courseCode.toUpperCase()}|${rest}`;

  /** Semester grouping comes from the university's profile (UniPi: curated curricula and study guides). */
  const semesterFor = (code: string, title: string, hints: string[] = [], ctx: SemesterContext = {}) =>
    profile.semesterFor(code, title, hints, ctx);

  const resolvePortalBase = (courseCode?: string): string => {
    if (!courseCode) return primaryBase;
    const known = coursePortalByUser.get(`${user.id}|${courseCode.toUpperCase()}`);
    if (known) return known;
    return profile.resolvePortalForCourse(courseCode);
  };

  const getHttp = (): EclassHttp => {
    let http = httpByUser.get(user.id);
    if (!http) {
      http = new EclassHttp();
      if (user.encSession) {
        try {
          http = EclassHttp.fromSerialized(decrypt(user.encSession));
        } catch {
          /* start fresh */
        }
      }
      httpByUser.set(user.id, http);
    }
    http.owner = user.id;
    return http;
  };

  /** Persist the shared jar (debounced – the JSON store rewrites the whole file on every update). */
  const persistSoon = () => {
    if (!user.remember) return;
    if (persistTimers.has(user.id)) return;
    persistTimers.set(
      user.id,
      setTimeout(() => {
        persistTimers.delete(user.id);
        const http = httpByUser.get(user.id);
        if (!http) return;
        users.update(user.id, (u) => {
          u.encSession = encrypt(http.serialize());
        });
      }, 2000),
    );
  };

  const getPassword = (): string | undefined => {
    if (passwordOverride) return passwordOverride;
    const mem = sessionPasswords.get(user.id);
    if (mem) return mem;
    if (user.encPassword) {
      try {
        return decrypt(user.encPassword);
      } catch {
        return undefined;
      }
    }
    return undefined;
  };

  /** Re-login to one portal; concurrent callers share the same attempt. */
  const reauth = (portalBase: string): Promise<void> => {
    const key = `${user.id}|${portalBase}`;
    const inflight = reauthInFlight.get(key);
    if (inflight) return inflight;
    const refusedUntil = secondaryLoginRefused.get(key) ?? 0;
    if (portalBase !== primaryBase && refusedUntil > Date.now()) {
      return Promise.reject(new Error(`${hostOf(portalBase)} did not accept this account`));
    }
    const attempt = (async () => {
      const pw = getPassword();
      if (!pw) throw new Error("eClass session expired. Please sign in again.");
      let displayName: string | undefined;
      try {
        ({ displayName } = await authenticatePortalSession(getHttp(), portalBase, user.username, pw));
      } catch (err) {
        // A department portal the student has no account on: stop retrying it on every request
        if (portalBase !== primaryBase) secondaryLoginRefused.set(key, Date.now() + SECONDARY_RETRY_MS);
        throw err;
      }
      secondaryLoginRefused.delete(key);
      authGeneration.set(key, (authGeneration.get(key) ?? 0) + 1);
      persistSoon();
      if (displayName && displayName !== user.displayName && !/^(Το προφίλ μου|My profile)$/i.test(displayName)) {
        user.displayName = displayName;
        users.update(user.id, (u) => {
          u.displayName = displayName;
        });
      }
    })().finally(() => reauthInFlight.delete(key));
    reauthInFlight.set(key, attempt);
    return attempt;
  };

  /** Runs `doRequest`; if the portal answers with a login page, re-authenticates once and retries. */
  /** Tells the hit ledger about a response that reached eClass with an active session. */
  const noteHits = (portalBase: string, hops: string[]) => {
    for (const url of hops) noteEclassResponse(user, portalKey(portalBase), url);
  };

  const withSession = async <T extends { url: string; html: string; status: number; hops: string[] }>(
    portalBase: string,
    doRequest: (http: EclassHttp) => Promise<T>,
    looksLoggedOut: (r: T) => boolean = (r) => isLoggedOutPage(r.url, r.html),
  ): Promise<T> => {
    const key = `${user.id}|${portalBase}`;
    const genBefore = authGeneration.get(key) ?? 0;
    let res = await doRequest(getHttp());
    if (isFirewallBlock(res.status, res.html)) throw new FirewallError(hostOf(portalBase));
    if (looksLoggedOut(res)) {
      // Someone else may have already re-logged-in while this request was in flight
      if ((authGeneration.get(key) ?? 0) === genBefore) await reauth(portalBase);
      else await reauthInFlight.get(key);
      res = await doRequest(getHttp());
      if (isFirewallBlock(res.status, res.html)) throw new FirewallError(hostOf(portalBase));
      if (looksLoggedOut(res)) {
        throw new Error(`Could not open an eClass session on ${hostOf(portalBase)}. Please sign out and sign in again.`);
      }
    }
    noteHits(portalBase, res.hops);
    persistSoon();
    return res;
  };

  const authedGet = (portalBase: string, url: string) =>
    withSession(portalBase, (http) => http.getText(url));

  const authedAjaxPost = async (
    portalBase: string,
    url: string,
    form: Record<string, string>,
  ): Promise<DataTablesResponse> => {
    const res = await withSession(
      portalBase,
      async (http) => {
        const r = await http.request(url, {
          method: "POST",
          form,
          headers: { "X-Requested-With": "XMLHttpRequest" },
        });
        return { url: r.url, html: await r.text(), status: r.status, hops: r.hops };
      },
      // A non-JSON answer usually means the session expired. On a page eClass counts (a course's
      // announcements) only a real login page earns a retry: every attempt there is one more visit.
      (r) => isLoggedOutPage(r.url, r.html) || (!eclassHitFor(url) && !r.html.trim().startsWith("{")),
    );
    try {
      return JSON.parse(res.html) as DataTablesResponse;
    } catch {
      return { aaData: [] };
    }
  };

  /* ---- Writing messages ---- */

  interface ComposeForm {
    portalBase: string;
    pageUrl: string;
    form: MessageForm;
    /** The course as the compose page outside a course names it (posted in the form, not the address). */
    courseField?: string;
  }

  /**
   * The compose form for a course's message. First the one eClass shows outside any course
   * (`index.php?upload=1&type=cm`, with a menu of the courses that take messages): neither it nor
   * `load_recipients.php` nor `message_submit.php` without `?course=` counts as a course visit. A
   * portal without that menu (older releases) gets the course's own compose page instead.
   */
  const courseMessageForm = async (courseCode: string): Promise<ComposeForm> => {
    const portalBase = resolvePortalBase(courseCode);
    const central = await authedGet(portalBase, `${portalBase}/modules/message/index.php?upload=1&type=cm`);
    const form = parseMessageForm(central.html, central.url);
    if (form?.courses.length) {
      const course = form.courses.find((c) => c.code.toUpperCase() === courseCode.toUpperCase());
      if (!course) throw new MessageError("This course does not take messages on eClass (its Messages tool is off), or you are not enrolled in it.");
      return { portalBase, pageUrl: central.url, form, courseField: course.code };
    }
    const page = await authedGet(portalBase, `${portalBase}/modules/message/index.php?course=${encodeURIComponent(courseCode)}&upload=1&type=cm`);
    const own = parseMessageForm(page.html, page.url);
    if (!own) throw new MessageError("This course does not take messages on eClass (its Messages tool is off).");
    return { portalBase, pageUrl: page.url, form: own };
  };

  /** Who the compose form lets the student write to: `load_recipients.php` for the menu outside a course, else its own list. */
  const recipientsOf = async (c: ComposeForm): Promise<MessageRecipient[]> => {
    if (!c.courseField) return c.form.recipients.map(({ id, name, group }) => ({ id, name, ...(group ? { group } : {}) }));
    const res = await withSession(c.portalBase, async (http) => {
      const r = await http.request(`${c.portalBase}/modules/message/load_recipients.php`, {
        method: "POST",
        form: { course: c.courseField! },
        headers: { "X-Requested-With": "XMLHttpRequest", Referer: c.pageUrl },
      });
      return { url: r.url, html: await r.text(), status: r.status, hops: r.hops };
    });
    const list = parseMessageRecipientsJson(res.html);
    if (!list) throw new MessageError("eClass did not say who you can write to in this course. Try again later.");
    return list;
  };

  /** Posts a message form back to eClass and reads its answer (the flash message of the page it lands on). */
  const postMessage = async (
    portalBase: string,
    pageUrl: string,
    form: MessageForm,
    msg: { course?: string; recipients: string[]; subject: string; bodyHtml: string; mailing: boolean },
  ): Promise<MessageSendResult> => {
    const action = new URL(form.action);
    // The message must go back to the same eClass it came from, and only to its message form
    if (!isOnPortal(action, portalBase) || !/\/modules\/message\/message_submit\.php$/i.test(action.pathname)) {
      throw new Error("Unexpected address on the eClass page.");
    }
    const fd = new UndiciFormData();
    for (const [k, v] of Object.entries(form.fields)) if (!(k === "course" && msg.course)) fd.append(k, v);
    if (msg.course) fd.append("course", msg.course);
    for (const r of msg.recipients) fd.append("recipients[]", r);
    fd.append("message_title", msg.subject);
    fd.append("body", msg.bodyHtml);
    if (msg.mailing) fd.append("mailing", "1");
    fd.append(form.submitName, form.submitValue);

    const res = await getHttp().request(form.action, {
      method: "POST",
      multipart: fd,
      headers: { Referer: pageUrl, Origin: new URL(pageUrl).origin },
    });
    const html = await res.text();
    persistSoon();
    if (isFirewallBlock(res.status, html)) throw new FirewallError(hostOf(portalBase));
    if (isLoggedOutPage(res.url, html)) throw new Error("Your eClass session expired before the message was sent. Please try again.");
    noteHits(portalBase, res.hops);

    const flash = parseFlashMessage(html);
    if (flash?.kind === "error") return { ok: false, message: flash.text };
    // "warning": sent, but the email copy did not reach everyone
    if (flash?.kind === "success" || flash?.kind === "warning") return { ok: true, message: flash.text };
    // Sent messages land back on the message list; anything else is not a confirmation
    if (res.status < 400 && /\/modules\/message\/(?:index\.php)?$/i.test(new URL(res.url).pathname)) {
      return { ok: true, message: "Sent through eClass." };
    }
    return { ok: false, message: res.status < 400 ? "eClass did not confirm the message. Check your sent messages on eClass." : `eClass answered with HTTP ${res.status}.` };
  };

  /** "[Α] - (ΨΣ-014) - Λογική" -> title "Λογική", public code "ΨΣ-014", semester 1. */
  const tidyTitle = <T extends { code: string; title: string; publicCode?: string }>(
    c: T,
    hints: string[] = [],
    ctx: SemesterContext = {},
  ) => {
    const split = splitCourseTitle(c.title);
    const publicCode = split.curriculumCode ?? c.publicCode;
    const bracketSem = split.semesterIndex !== undefined ? SEMESTERS[split.semesterIndex] : undefined;
    const sem = bracketSem
      ? { semester: bracketSem.shortLabel, semesterIndex: bracketSem.index, semesterFolder: bracketSem.folder }
      : semesterFor(c.code, split.title, hints, { ...ctx, publicCode });
    return {
      title: split.title,
      publicCode,
      ...sem,
    };
  };

  const decorateCourse = (c: Course, portalBase: string): Course => {
    coursePortalByUser.set(`${user.id}|${c.code.toUpperCase()}`, portalBase);
    // The raw eClass title, which is what the usage log prints for this course
    rememberCourseTitles(user, portalKey(portalBase), [{ code: c.code, title: c.title }]);
    // Enrolled courses are read against the student's own department curriculum
    const tidy = tidyTitle(c, [], { deptId: profile.userDepartmentId(user) });
    // Universities without curated curricula: the catalog folder the course was last seen in
    const fromCatalog =
      profile.useCatalogSemesters && tidy.semesterIndex === undefined
        ? catalogSemesterByUser.get(`${user.id}|${c.code.toUpperCase()}`)
        : undefined;
    return {
      ...c,
      ...tidy,
      ...(fromCatalog ?? {}),
      portal: portalKey(portalBase),
      url: c.url ?? `${portalBase}/courses/${encodeURIComponent(c.code)}/`,
      enrolled: true,
    };
  };

  /**
   * Enrolled courses of one portal, trying (1) the "My courses" page, (2) the official mobile
   * API, (3) the portfolio page – different Open eClass versions/themes break different ones.
   */
  const listPortalCourses = async (portalBase: string): Promise<Course[]> => {
    const host = hostOf(portalBase);
    const { html } = await authedGet(portalBase, `${portalBase}/main/my_courses.php?term=`);
    const parsed = P(portalBase).myCourses(html);
    if (parsed.uid) uidByBase.set(portalBase, parsed.uid);
    if (parsed.courses.length > 0) {
      console.log(`[courses] ${host}: ${parsed.courses.length} via my_courses`);
      return parsed.courses.map((c) => decorateCourse(c, portalBase));
    }

    // Mobile API (same data source as the official eClass app), where the portal has it switched on
    const http = getHttp();
    const mobileApi = portalSpecFor(portalBase).mobileApi && knownPortalInfo(portalBase).mobileApi !== false;
    const cookies = mobileApi ? await http.jar.getCookies(portalBase) : [];
    const tokens = [
      mobileApi ? http.tokens[portalBase] : undefined,
      ...cookies.filter((c) => /^PHPSESSID$|sess/i.test(c.key)).map((c) => c.value),
    ].filter((t, i, arr): t is string => Boolean(t) && arr.indexOf(t) === i);
    for (const token of tokens) {
      try {
        const mRes = await http.request(`${portalBase}/modules/mobile/mcourses.php`, {
          method: "POST",
          form: { token },
        });
        const xml = await mRes.text();
        if (xml.includes("<courses")) {
          const list = parseMobileCoursesXml(xml);
          console.log(`[courses] ${host}: ${list.length} via mobile API`);
          if (list.length > 0) return list.map((c) => decorateCourse(c, portalBase));
        }
      } catch {
        /* try the next strategy */
      }
    }

    // Portfolio page links (older themes)
    const portfolio = await authedGet(portalBase, `${portalBase}/main/portfolio.php`);
    const fromPortfolio = P(portalBase).myCourses(portfolio.html).courses;
    console.log(`[courses] ${host}: ${fromPortfolio.length} via portfolio`);
    return fromPortfolio.map((c) => decorateCourse(c, portalBase));
  };

  const listCoursesDetailed = async (): Promise<{ courses: Course[]; warnings: PortalWarning[] }> => {
    const warnings: PortalWarning[] = [];
    const lists = await Promise.all(
      portals.map(async (p) => {
        try {
          return await listPortalCourses(p);
        } catch (err) {
          const message = (err as Error).message || "Unknown error";
          console.warn(`[courses] ${portalKey(p)} failed: ${message}`);
          warnings.push({ portal: portalKey(p), message });
          return [];
        }
      }),
    );
    const byCode = new Map<string, Course>();
    for (const c of lists.flat()) {
      if (profile.excludedCourseCodes.has(c.code)) continue;
      if (!byCode.has(c.code)) byCode.set(c.code, c);
    }
    const courses = [...byCode.values()].sort(
      (a, b) => (a.semesterIndex ?? 99) - (b.semesterIndex ?? 99) || a.title.localeCompare(b.title, "el"),
    );
    return { courses, warnings };
  };

  const listCourses = async () => (await listCoursesDetailed()).courses;

  /** A course's Documents page (a visit to that course on eClass): only for the student, else what they opened. */
  const listDocuments = async (courseCode: string, dir = "/"): Promise<DocNode[]> => {
    const listingKey = openedKey("docs", courseCode, dir || "/");
    if (!byStudent()) {
      const seen = openedEarlier<DocNode[]>(listingKey);
      if (seen) return seen;
      throw new NotOpenedByStudentError(`The documents of ${courseCode}${dir && dir !== "/" ? ` (folder ${dir})` : ""}`);
    }
    const portalBase = resolvePortalBase(courseCode);
    const dirParam = dir && dir !== "/" ? `&openDir=${encodeURIComponent(dir)}` : "";
    const pageUrl = `${portalBase}/modules/document/index.php?course=${encodeURIComponent(courseCode)}${dirParam}`;
    const { html, url } = await authedGet(portalBase, pageUrl);
    const { nodes, dirZipUrl } = P(portalBase).documents(html, url);
    const currentYearNodes = filterCurrentAcademicYearDocs(nodes, new Date(), bounds());
    if (dirZipUrl && (dir === "/" || !dir)) {
      rememberOpened(openedKey("url", courseCode, "__ROOT_ZIP__"), dirZipUrl);
    }
    for (const n of currentYearNodes) {
      if (n.downloadUrl) rememberOpened(openedKey("url", courseCode, n.path), n.downloadUrl);
    }
    const listing = currentYearNodes.map((n) => ({
      ...n,
      downloadUrl: `/api/courses/${encodeURIComponent(courseCode)}/documents/file?path=${encodeURIComponent(n.path)}`,
    }));
    rememberOpened(listingKey, listing);
    return listing;
  };

  /* -------------------------- Catalog ----------------------------- */

  /**
   * Crawls a faculty subtree of `/modules/auth/courses.php` (department -> programme ->
   * semester folders, …). Ancestors from the breadcrumb are never visited, so the crawl
   * cannot climb up to the whole university.
   */
  const crawlFaculty = async (
    portalBase: string,
    rootFc: number | undefined,
    opts: { maxDepth: number; maxPages: number; skipFc?: number[] },
  ): Promise<Array<CatalogCourse & { facultyPath: string[] }>> => {
    const visited = new Set<number>(opts.skipFc);
    const out: Array<CatalogCourse & { facultyPath: string[] }> = [];
    let level: Array<{ fc?: number; path: string[] }> = [{ fc: rootFc, path: [] }];
    let pages = 0;

    for (let depth = 0; depth <= opts.maxDepth && level.length && pages < opts.maxPages; depth++) {
      const next: Array<{ fc?: number; path: string[] }> = [];
      const batch = level.filter((n) => n.fc === undefined || !visited.has(n.fc)).slice(0, opts.maxPages - pages);
      for (const n of batch) if (n.fc !== undefined) visited.add(n.fc);
      pages += batch.length;

      for (let i = 0; i < batch.length; i += 6) {
        const results = await Promise.all(
          batch.slice(i, i + 6).map(async (node) => {
            const url =
              node.fc !== undefined
                ? `${portalBase}/modules/auth/courses.php?fc=${node.fc}`
                : `${portalBase}/modules/auth/courses.php`;
            try {
              const { html } = await authedGet(portalBase, url);
              return { node, parsed: P(portalBase).catalog(html) };
            } catch (err) {
              console.warn(`[catalog] ${hostOf(portalBase)} fc=${node.fc}: ${(err as Error).message}`);
              return null;
            }
          }),
        );
        for (const r of results) {
          if (!r) continue;
          const { node, parsed } = r;
          if (parsed.csrfToken) csrfTokenByBase.set(portalBase, parsed.csrfToken);
          for (const a of parsed.ancestorFaculties) visited.add(a.fc);
          const path = node.path.length ? node.path : parsed.currentFacultyName ? [parsed.currentFacultyName] : [];
          for (const c of parsed.courses) out.push({ ...c, facultyPath: path });
          for (const child of parsed.childFaculties) {
            if (!visited.has(child.fc)) next.push({ fc: child.fc, path: [...path, child.name] });
          }
        }
      }
      level = next;
    }
    return out;
  };

  const defaultDepartmentId = () => profile.userDepartmentId(user);

  /** One department's catalog, built by the university's profile from crawled faculty folders. */
  const fetchCatalog = async (departmentId: string): Promise<CatalogCourse[]> => {
    const ctx: CatalogContext = {
      user,
      crawl: crawlFaculty,
      tidyTitle,
      notePortal: (code, portalBase) => coursePortalByUser.set(`${user.id}|${code.toUpperCase()}`, portalBase),
    };
    const items = await profile.fetchCatalog(ctx, departmentId);
    if (profile.useCatalogSemesters) {
      for (const c of items) {
        if (c.semesterIndex === undefined) continue;
        catalogSemesterByUser.set(`${user.id}|${c.code.toUpperCase()}`, {
          semester: c.semester,
          semesterIndex: c.semesterIndex,
          semesterFolder: c.semesterFolder,
        });
      }
    }
    return items;
  };

  const listCatalog = async (query?: string, departmentId?: string): Promise<CatalogCourse[]> => {
    const deptId = departmentId || defaultDepartmentId();
    const cacheKey = `${user.id}:${deptId}`;
    const now = Date.now();
    let items: CatalogCourse[];

    const cached = catalogCache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
      items = cached.items;
    } else {
      const [raw, enrolledCourses] = await Promise.all([fetchCatalog(deptId), listCourses().catch(() => [])]);
      const enrolledSet = new Set(enrolledCourses.map((c) => c.code.toUpperCase()));
      const byCode = new Map<string, CatalogCourse>();
      for (const c of raw) {
        const key = c.code.toUpperCase();
        if (!byCode.has(key)) byCode.set(key, { ...c, enrolled: c.enrolled || enrolledSet.has(key) });
      }
      items = [...byCode.values()].sort(
        (a, b) => (a.semesterIndex ?? 99) - (b.semesterIndex ?? 99) || a.title.localeCompare(b.title, "el"),
      );
      // An empty catalog is a failed crawl (sign-in lapsed, portal down), not a department without
      // courses: caching it would answer "not found" for the next ten minutes
      if (items.length) catalogCache.set(cacheKey, { expiresAt: now + CATALOG_TTL_MS, items });
    }

    const q = query?.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (c) =>
        c.title.toLowerCase().includes(q) ||
        c.code.toLowerCase().includes(q) ||
        (c.publicCode?.toLowerCase().includes(q) ?? false) ||
        (c.professor?.toLowerCase().includes(q) ?? false) ||
        (c.semester?.toLowerCase().includes(q) ?? false) ||
        (c.semesterFolder?.toLowerCase().includes(q) ?? false) ||
        // "αναλυση 1" finds "ΑΝΑΛΥΣΗ Ι", "τμα117" finds TMA117
        isCodeMatch(c, query!) ||
        textMatchesQuery(`${c.title} ${c.professor ?? ""}`, query!),
    );
  };

  const findCatalogCourse = async (query: string, departmentId?: string): Promise<CourseResolution<CatalogCourse>> => {
    const own = defaultDepartmentId();
    const asked = departmentId && profile.isDepartmentId(departmentId) ? departmentId : undefined;
    const depts = [asked ?? own];
    const byCode = profile.departmentForCode(query);
    if (byCode && !depts.includes(byCode)) depts.push(byCode);
    if (asked && !depts.includes(own)) depts.push(own);

    let firstMiss: CourseResolution<CatalogCourse> | undefined;
    for (const d of depts) {
      const res = resolveCourse(await listCatalog(undefined, d), query);
      if (res.status !== "not_found") return res;
      firstMiss ??= res;
    }
    return firstMiss ?? { status: "not_found", suggestions: [] };
  };

  const describeCandidates = (list: Array<{ title: string; code: string; publicCode?: string }>) =>
    list.map((c) => `${c.title} (${c.publicCode ?? c.code})`).join(", ");

  /* --------------------- Enrollment helpers ------------------------ */

  /** Open eClass 4.x AJAX registration: POST `course_submit.php` with `{ cid, state, token }`. */
  const fetchPortalCsrfToken = async (portalBase: string): Promise<string | undefined> => {
    const fcUrl = profile.csrfPageFor(portalBase, user);
    const { html } = await authedGet(portalBase, fcUrl);
    const { csrfToken } = P(portalBase).catalog(html);
    if (csrfToken) csrfTokenByBase.set(portalBase, csrfToken);
    return csrfToken;
  };

  const submitCourseToggle = async (
    portalBase: string,
    numericId: number,
    state: "true" | "false",
    password?: string,
  ): Promise<string> => {
    let token = csrfTokenByBase.get(portalBase) ?? (await fetchPortalCsrfToken(portalBase));
    const doSubmit = async (csrf: string | undefined) => {
      const http = getHttp();
      const res = await http.request(`${portalBase}/modules/auth/course_submit.php`, {
        method: "POST",
        form: {
          cid: String(numericId),
          state,
          ...(password !== undefined ? { password } : {}),
          ...(csrf ? { token: csrf } : {}),
        },
        headers: {
          "X-Requested-With": "XMLHttpRequest",
          Referer: `${portalBase}/modules/auth/courses.php`,
        },
      });
      persistSoon();
      return (await res.text()).trim();
    };

    let statusText = await doSubmit(token);
    // "unauthorized" answers a wrong course code; retrying with a new token would not change that
    if (statusText !== "registered" && statusText !== "unregistered" && statusText !== "unauthorized") {
      // Refresh CSRF token (re-login happens inside authedGet if needed) and retry once
      token = await fetchPortalCsrfToken(portalBase);
      statusText = await doSubmit(token);
    }
    return statusText;
  };

  const downloadFromPortal = async (portalBase: string, targetUrl: string, fallbackName: string) => {
    const http = getHttp();
    let res = await http.request(targetUrl);
    const ct = res.headers.get("content-type") || "";
    if (ct.includes("text/html")) {
      // Could be a login page – re-auth once and retry
      const html = await res.text();
      if (isLoggedOutPage(res.url, html)) {
        await reauth(portalBase);
        res = await getHttp().request(targetUrl);
      } else {
        noteHits(portalBase, res.hops);
        persistSoon();
        return { filename: fallbackName, contentType: ct, body: Buffer.from(html, "utf8") };
      }
    }
    noteHits(portalBase, res.hops);
    persistSoon();
    const disp = res.headers.get("content-disposition") || "";
    const fnMatch = disp.match(/filename\*?=(?:UTF-8'')?["']?([^"';\n]+)/i);
    let filename = fallbackName;
    if (fnMatch) {
      try {
        filename = decodeURIComponent(fnMatch[1]);
      } catch {
        filename = fnMatch[1];
      }
      filename = fixHeaderUtf8(filename);
    }
    const contentType = res.headers.get("content-type") || "application/octet-stream";
    const arrayBuf = await res.raw.arrayBuffer();
    return { filename, contentType, body: Buffer.from(arrayBuf) };
  };

  const assignmentPageUrl = (courseCode: string, numericId: string) => {
    const portalBase = resolvePortalBase(courseCode);
    return {
      portalBase,
      url: `${portalBase}/modules/work/index.php?course=${encodeURIComponent(courseCode)}&id=${encodeURIComponent(numericId)}`,
    };
  };

  const numericAssignmentId = (assignmentId: string) => {
    const id = assignmentId.includes(":") ? assignmentId.split(":").pop()! : assignmentId;
    if (!/^\d+$/.test(id)) throw new Error("Invalid assignment id");
    return id;
  };

  /**
   * eClass' personal usage log, with myClass' own background checks taken out (see hit-ledger.ts).
   * Visits removed are exact; seconds are an estimate. Days before the ledger started cannot be
   * separated and are left as eClass reports them (flagged with `uncorrectedBefore`).
   */
  const getMyStatsNow = async (): Promise<MyStats> => {
    const { start, end } = statsWindow();
    const from = ymd(start);
    const to = ymd(end);
    const warnings: PortalWarning[] = [];
    let removedVisits = 0;
    let removedSeconds = 0;
    let earliestOwnDay: string | undefined;
    const perPortal = await Promise.all(
      portals.map(async (portalBase) => {
        try {
          // The personal stats page tells its chart script which user id to plot
          const page = await authedGet(portalBase, `${portalBase}/modules/usage/index.php?t=u`);
          const uid = Number(page.html.match(/\buser\s*=\s*(\d+)\s*;/)?.[1]) || uidByBase.get(portalBase);
          if (!uid) throw new Error("no personal statistics page");
          const url =
            `${portalBase}/modules/usage/results.php?t=ud&u=${uid}` +
            `&s=${eclassStatsDate(start)}&e=${eclassStatsDate(end)}`;
          const res = await authedGet(portalBase, url);
          const rows = parseUsageDetails(JSON.parse(res.html.trim() || "[]"));
          for (const r of rows) {
            if (r.visits > 0 && (!earliestOwnDay || r.day < earliestOwnDay)) earliestOwnDay = r.day;
          }
          const host = portalKey(portalBase);
          const adjusted = subtractBackground(rows, backgroundHitsFor(user, host, from, to), ECLASS_MODULES);
          removedVisits += adjusted.removedVisits;
          removedSeconds += adjusted.removedSeconds;
          if (adjusted.unmatchedVisits > 0) {
            console.warn(`[stats] ${host}: ${adjusted.unmatchedVisits} background hits matched no usage row`);
          }
          return adjusted.rows;
        } catch (err) {
          const message = (err as Error).message || "Unknown error";
          console.warn(`[stats] ${portalKey(portalBase)} failed: ${message}`);
          warnings.push({ portal: portalKey(portalBase), message });
          return [];
        }
      }),
    );

    // Background checks only started once the student joined myClass. Between then and the day
    // the ledger started (the day itself only partly counted), they cannot be told apart.
    const ledger = ensureHitLedger(user);
    let uncorrectedBefore: string | undefined;
    if (new Date(ledger.since).getTime() - new Date(user.createdAt).getTime() > 60_000) {
      const sinceDay = eclassDay(new Date(ledger.since));
      const firstFullDay = new Date(`${sinceDay}T12:00:00Z`);
      firstFullDay.setUTCDate(firstFullDay.getUTCDate() + 1);
      const boundary = firstFullDay.toISOString().slice(0, 10);
      const joinedDay = eclassDay(new Date(user.createdAt));
      const hasMixedDays = earliestOwnDay !== undefined && earliestOwnDay < boundary;
      // Only flag it when some activity in the window falls between joining and the boundary
      if (hasMixedDays && boundary > from && joinedDay < boundary) uncorrectedBefore = boundary;
    }

    const adjustment =
      removedVisits > 0 || uncorrectedBefore
        ? { visits: removedVisits, seconds: Math.round(removedSeconds), uncorrectedBefore }
        : undefined;
    return {
      ...aggregateUsage(perPortal.flat()),
      warnings: warnings.length ? warnings : undefined,
      adjustment,
    };
  };

  const facultyTree = async (portalId: string, fc?: number): Promise<FacultyTree> => {
    const portal = uni.portals.find((p) => p.id === portalId);
    if (!portal) throw new Error("Unknown portal");
    const base = portal.baseUrl;
    const key = `${base}|${fc ?? "root"}`;
    const cached = facultyTreeCache.get(key);
    if (cached && Date.now() - cached.at < FACULTY_TTL_MS) return cached.tree;

    let tree: FacultyTree;
    const fromCatalogPage = (html: string, at: number): FacultyTree => {
      const parsed = P(base).catalog(html);
      return {
        portalId,
        fc: at,
        name: parsed.currentFacultyName,
        path: parsed.ancestorFaculties.map((f) => ({ fc: f.fc, name: f.name })),
        nodes: parsed.childFaculties.map((f) => ({ fc: f.fc, name: f.name, ...(f.code ? { code: f.code } : {}) })),
        courseCount: parsed.courses.length,
      };
    };
    if (fc === undefined) {
      // listfaculties.php from 4.1 on, listfaculte.php before; a single root redirects to its own page
      const page = P(base).facultyListPage;
      const res = await authedGet(base, `${base}/modules/auth/${page}`);
      const single = res.url.match(/courses\.php\?(?:[^#]*&)?fc=(\d+)/);
      const listed = single ? [] : parseFacultyList(res.html);
      if (single) {
        tree = { ...fromCatalogPage(res.html, Number(single[1])), path: [] };
      } else if (listed.length) {
        tree = { portalId, path: [], nodes: listed, courseCount: 0 };
      } else {
        // A portal that hides its course menu (`dont_display_courses_menu`: University of Crete's School
        // of Education, 2026-11-28) sends listfaculties.php home. courses.php without fc still opens the
        // student's own department, and the first folder of its trail is the top of the tree.
        const own = await authedGet(base, `${base}/modules/auth/courses.php`);
        const parsed = P(base).catalog(own.html);
        const top = parsed.ancestorFaculties[0];
        tree = top
          ? { ...(await facultyTree(portalId, top.fc)), path: [] }
          : {
              portalId,
              name: parsed.currentFacultyName,
              path: [],
              nodes: parsed.childFaculties.map((f) => ({ fc: f.fc, name: f.name, ...(f.code ? { code: f.code } : {}) })),
              courseCount: parsed.courses.length,
            };
      }
    } else {
      const res = await authedGet(base, `${base}/modules/auth/courses.php?fc=${fc}`);
      tree = fromCatalogPage(res.html, fc);
    }
    facultyTreeCache.set(key, { at: Date.now(), tree });
    return tree;
  };

  /**
   * The department a username names. Some universities give students usernames that start with
   * their department's eClass code (Aegean: "tourem24001", folder "(TOUREM)"); the profile turns the
   * username into candidate codes, matched against the top of each portal's faculty tree and one
   * level below it (schools -> departments). Public, hit-free catalog pages, cached for 24 h.
   */
  const detectFaculty = async (): Promise<Omit<FacultyChoice, "universityId"> | undefined> => {
    const want = profile.departmentCodesForUsername(user.username).map((c) => c.toLowerCase());
    if (!want.length) return undefined;
    const pick = (nodes: FacultyTree["nodes"]) => {
      for (const code of want) {
        const hit = nodes.find((n) => n.code?.toLowerCase() === code);
        if (hit) return hit;
      }
      return undefined;
    };
    for (const portal of uni.portals.filter((p) => p.status !== "unreachable")) {
      try {
        const root = await facultyTree(portal.id);
        const rootPath = [...root.path.map((p) => p.name), ...(root.fc !== undefined && root.name ? [root.name] : [])];
        const top = pick(root.nodes);
        if (top) return { portalId: portal.id, fc: top.fc, name: top.name, path: rootPath.slice(0, 10) };
        // Schools at the top, departments under them: a short list only, a long one is the departments
        if (root.nodes.length > 20) continue;
        for (const school of root.nodes) {
          const tree = await facultyTree(portal.id, school.fc);
          const hit = pick(tree.nodes);
          if (hit) return { portalId: portal.id, fc: hit.fc, name: hit.name, path: [...rootPath, school.name].slice(0, 10) };
        }
      } catch (err) {
        console.warn(`[department] ${hostOf(portal.baseUrl)}: ${(err as Error).message}`);
      }
    }
    return undefined;
  };

  const facultyById = async (departmentId: string): Promise<Omit<FacultyChoice, "universityId"> | undefined> => {
    const dept = parseDepartmentId(uni, departmentId);
    if (!dept) return undefined;
    const tree = await facultyTree(dept.portal.id, dept.fc);
    // The name as the folder's parent lists it, else as its own page does
    const parent = tree.path.length ? await facultyTree(dept.portal.id, tree.path[tree.path.length - 1].fc).catch(() => undefined) : undefined;
    const name = tree.name || parent?.nodes.find((n) => n.fc === dept.fc)?.name;
    return name ? { portalId: dept.portal.id, fc: dept.fc, name, path: tree.path.map((p) => p.name).slice(0, 10) } : undefined;
  };

  /**
   * The departments next to the student's own in the live faculty tree (its school's and the other
   * schools'), so the department menus offer a choice like UniPi's. Public, hit-free catalog pages,
   * cached for 24 h; a folder that does not load is left out.
   */
  const treeDepartments = async (own: DepartmentInfo): Promise<DepartmentInfo[]> => {
    const dept = parseDepartmentId(uni, own.id);
    if (!dept) return [own];
    const { portal } = dept;
    const [root, { path }] = [await facultyTree(portal.id), await facultyTree(portal.id, dept.fc)];
    const parent = path[path.length - 1];
    let rows: Array<{ node: FacultyTree["nodes"][number]; school?: string }>;
    if (!parent || parent.fc === root.fc) {
      // Departments right under the top of the tree (Aegean)
      rows = root.nodes.map((node) => ({ node }));
    } else {
      // Departments inside schools: every school's, four requests at a time
      const above = path.length > 1 ? await facultyTree(portal.id, path[path.length - 2].fc) : root;
      const schools = above.nodes.length <= 20 ? above.nodes : [parent];
      rows = [];
      for (let i = 0; i < schools.length; i += 4) {
        const trees = await Promise.all(
          schools.slice(i, i + 4).map((sc) => facultyTree(portal.id, sc.fc).then((t) => ({ sc, t }), () => undefined)),
        );
        for (const x of trees) {
          if (x) rows.push(...x.t.nodes.map((node) => ({ node, school: x.sc.name })));
        }
      }
    }
    // "Undergraduate" under every department: the folder above tells them apart
    const count = new Map<string, number>();
    for (const { node } of rows) count.set(node.name, (count.get(node.name) ?? 0) + 1);
    const list = rows.map(({ node, school }) => {
      const name = school && (count.get(node.name) ?? 0) > 1 ? `${school} - ${node.name}` : node.name;
      return { id: `${portal.id}:${node.fc}`, name, nameEn: name, portalLabel: portal.label };
    });
    return list.some((d) => d.id === own.id) ? list : [own, ...list];
  };

  return {
    async verifyLogin() {
      const pw = getPassword();
      if (!pw) throw new Error("Password is required to verify login");
      const { http, displayName } = await performEclassLogin(uni, user.username, pw, user.id);
      httpByUser.set(user.id, http);
      persistSoon();
      return { displayName };
    },
    listCourses,
    listCoursesDetailed,
    async getAnnouncements(courseCode?: string): Promise<Announcement[]> {
      if (courseCode) {
        // Not the student opening this course's Announcements: the account-wide list, filtered
        if (!byStudent()) {
          const wanted = courseCode.toUpperCase();
          return (await this.getAnnouncements()).filter((a) => a.courseCode.toUpperCase() === wanted);
        }
        const portalBase = resolvePortalBase(courseCode);
        // The course's RSS feed first: eClass does not count it as a visit. The announcements page
        // itself (counted) only when the feed has nothing to show.
        const rss = await authedGet(
          portalBase,
          `${portalBase}/modules/announcements/rss.php?c=${encodeURIComponent(courseCode)}`,
        ).catch(() => null);
        const fromRss = rss ? parseAnnouncementsRss(rss.html, courseCode) : [];
        if (fromRss.length > 0) return filterCurrentAcademicYearAnnouncements(fromRss, new Date(), bounds());

        const json = await authedAjaxPost(
          portalBase,
          `${portalBase}/modules/announcements/index.php?course=${encodeURIComponent(courseCode)}`,
          { start: "0", length: "50", "search[value]": "" },
        );
        return filterCurrentAcademicYearAnnouncements(P(portalBase).announcements(json, portalBase, { code: courseCode }), new Date(), bounds());
      }

      const results = await Promise.all(
        portals.map(async (portalBase) => {
          try {
            const json = await authedAjaxPost(portalBase, `${portalBase}/modules/announcements/myannouncements.php`, {
              start: "0",
              length: "50",
              "search[value]": "",
            });
            return P(portalBase).announcements(json, portalBase);
          } catch {
            return [];
          }
        }),
      );
      const merged = filterCurrentAcademicYearAnnouncements(results.flat(), new Date(), bounds());
      return merged.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
    },
    async getMessages(): Promise<Message[]> {
      const results = await Promise.all(
        portals.map(async (portalBase) => {
          try {
            const json = await authedAjaxPost(
              portalBase,
              `${portalBase}/modules/message/ajax_handler.php?mbox_type=inbox`,
              { start: "0", length: "50", "search[value]": "" },
            );
            const list = P(portalBase).inbox(json, portalBase);
            for (const m of list) messagePortalMap.set(m.id, portalBase);
            return list;
          } catch {
            return [];
          }
        }),
      );
      return results.flat().sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
    },
    async getMessage(id: string): Promise<Message | null> {
      const list = await this.getMessages();
      const summary = list.find((m) => m.id === id);
      const portalBase =
        messagePortalMap.get(id) ?? (summary?.courseCode ? resolvePortalBase(summary.courseCode) : primaryBase);
      const { html } = await authedGet(portalBase, `${portalBase}/modules/message/inbox.php?mid=${encodeURIComponent(id)}`);
      const detail = parseMessageBodyHtml(html, portalBase);
      return {
        id,
        subject: summary?.subject ?? `Μήνυμα #${id}`,
        sender: summary?.sender ?? "eClass",
        date: summary?.date ?? new Date().toISOString(),
        courseCode: summary?.courseCode,
        courseTitle: summary?.courseTitle,
        read: true,
        bodyHtml: detail.bodyHtml,
        attachments: detail.attachments.length ? detail.attachments : summary?.attachments,
      };
    },
    async messageRecipients(courseCode: string): Promise<MessageRecipient[]> {
      const compose = await courseMessageForm(courseCode);
      return (await recipientsOf(compose)).sort((a, b) => Number(Boolean(a.group)) - Number(Boolean(b.group)) || a.name.localeCompare(b.name, "el"));
    },
    async sendMessage(input): Promise<MessageSendResult> {
      const compose = await courseMessageForm(input.courseCode);
      // Only people eClass itself offers this student (its submit page does not check)
      const allowed = new Set((await recipientsOf(compose)).map((r) => r.id));
      const recipients = [...new Set(input.recipients)];
      if (!recipients.length) throw new MessageError("Choose at least one recipient.");
      if (recipients.some((r) => !allowed.has(r))) throw new MessageError("eClass does not let you write to one of the people you chose in this course.");
      return postMessage(compose.portalBase, compose.pageUrl, compose.form, {
        ...(compose.courseField ? { course: compose.courseField } : {}),
        recipients,
        subject: input.subject.trim(),
        bodyHtml: plainTextToMessageHtml(input.text),
        mailing: input.mailing,
      });
    },
    async replyToMessage(id: string, input): Promise<MessageSendResult> {
      if (!/^\d+$/.test(id)) throw new MessageError("Unknown message.");
      if (!messagePortalMap.has(id)) await this.getMessages();
      const portalBase = messagePortalMap.get(id) ?? primaryBase;
      const page = await authedGet(portalBase, `${portalBase}/modules/message/inbox.php?mid=${encodeURIComponent(id)}`);
      const form = parseMessageForm(page.html, page.url, "#replyBox");
      if (!form) throw new MessageError("eClass does not offer a reply to this message. Open it on eClass to answer.");
      const recipients = form.recipients.filter((r) => r.selected).map((r) => r.id);
      if (!recipients.length) throw new MessageError("eClass did not say who sent this message, so the reply has nowhere to go.");
      // eClass fills the reply with the message and a line under it; the answer goes on top, the message below it
      const quoted = (form.body ?? "").replace(/(?:\s*<br\s*\/?>)*\s*<hr[^>]*>(?:\s*<br\s*\/?>)*\s*$/i, "").trim();
      const bodyHtml = `${plainTextToMessageHtml(input.text)}${quoted ? `<br><hr align='left' width='70%'>${quoted}` : ""}`;
      return postMessage(portalBase, page.url, form, { recipients, subject: (form.title ?? "").trim(), bodyHtml, mailing: input.mailing });
    },
    listDocuments,
    async listDocumentTree(courseCode: string, maxFolders = 30): Promise<DocumentTree> {
      const files: DocumentTree["files"] = [];
      const queue: Array<{ path: string; folder: string[] }> = [{ path: "/", folder: [] }];
      let folders = 0;
      let opened = 0;
      let truncated = false;
      while (queue.length) {
        const dir = queue.shift()!;
        if (folders >= maxFolders) {
          truncated = true;
          break;
        }
        folders++;
        const known = openedEarlier<DocNode[]>(openedKey("docs", courseCode, dir.path));
        if (!known) opened++;
        const nodes = known ?? (await listDocuments(courseCode, dir.path));
        for (const n of nodes) {
          if (n.isDir) queue.push({ path: n.path, folder: [...dir.folder, n.name] });
          else files.push({ ...n, folder: dir.folder.join(" / ") });
        }
      }
      return { files, folders, opened, truncated };
    },
    async getAssignments(courseCode: string): Promise<Assignment[]> {
      // One course only, never a sweep: eClass logs each course's assignment page as a visit to
      // that course. Every course at once comes from getDeadlines(), which eClass does not count.
      if (!courseCode) throw new Error("getAssignments needs a course; use getDeadlines() for every course");
      try {
        const portalBase = resolvePortalBase(courseCode);
        const pageUrl = `${portalBase}/modules/work/index.php?course=${encodeURIComponent(courseCode)}`;
        const { html, url } = await authedGet(portalBase, pageUrl);
        return filterCurrentAcademicYearAssignments(P(portalBase).assignments(html, url, courseCode), new Date(), bounds());
      } catch {
        return [];
      }
    },
    async getDeadlines(): Promise<Assignment[]> {
      const courses = await listCourses().catch(() => [] as Course[]);
      // The feed writes "<eClass course title>: <assignment>"; offer both the raw and the shown title
      const titles: Record<string, string[]> = {};
      for (const c of courses) {
        const raw = c.portal ? user.eclassHits?.portals[c.portal]?.titles?.[c.code.toUpperCase()] : undefined;
        titles[c.code.toUpperCase()] = [raw, c.title].filter((t): t is string => Boolean(t));
      }
      const from = Date.now() - 120 * 86_400_000;
      const to = Date.now() + 365 * 86_400_000;
      const lists = await Promise.all(
        portals.map(async (portalBase) => {
          try {
            const res = await withSession(portalBase, (http) =>
              http.getText(`${portalBase}/main/calendar_data.php?from=${from}&to=${to}`),
            );
            if (!res.html.trim().startsWith("{")) {
              console.warn(`[deadlines] ${hostOf(portalBase)}: calendar feed did not answer with JSON`);
              return [];
            }
            return parseCalendarDeadlines(res.html, res.url, titles);
          } catch (err) {
            console.warn(`[deadlines] ${hostOf(portalBase)}: ${(err as Error).message}`);
            return [];
          }
        }),
      );
      const enrolled = new Set(courses.map((c) => c.code.toUpperCase()));
      const byId = new Map<string, Assignment>();
      for (const a of lists.flat()) {
        // The feed also lists courses the account teaches or has left; keep the student's own
        if (enrolled.size && !enrolled.has(a.courseCode.toUpperCase())) continue;
        if (!byId.has(a.id)) byId.set(a.id, a);
      }
      return filterCurrentAcademicYearAssignments([...byId.values()], new Date(), bounds());
    },
    async getAssignmentDetail(courseCode: string, assignmentId: string): Promise<AssignmentDetail> {
      const id = numericAssignmentId(assignmentId);
      const detailKey = openedKey("asg", courseCode, id);
      if (!byStudent()) {
        const seen = openedEarlier<AssignmentDetail>(detailKey);
        if (seen) return seen;
        throw new NotOpenedByStudentError(`Assignment ${courseCode}:${id}`);
      }
      const { portalBase, url } = assignmentPageUrl(courseCode, id);
      // One page, one visit: deadline and hand-in state come from what myClass already knows
      // (calendar feed, the course's assignment list), not from loading the list page as well
      const { html, url: finalUrl } = await authedGet(portalBase, url);
      const parsed = P(portalBase).assignmentDetail(html, finalUrl);
      const fullId = `${courseCode}:${id}`;
      const known = user.deadlines?.find((d) => d.id.toUpperCase() === fullId.toUpperCase());
      // Files on the portal open through myClass (the student's eClass session is on the server)
      const viaApp = (url: string) => `/api/courses/${encodeURIComponent(courseCode)}/proxy?url=${encodeURIComponent(url)}`;
      const fileLinks = new Set([...parsed.attachments, ...(parsed.submittedFiles ?? [])].map((a) => a.url));
      const detail: AssignmentDetail = {
        id: fullId,
        courseCode,
        title: known?.title ?? parsed.title ?? `#${id}`,
        descriptionHtml: rewriteHtmlLinks(parsed.descriptionHtml, (href) => (fileLinks.has(href) ? viaApp(href) : undefined)),
        deadline: known?.deadline,
        submitted: Boolean(parsed.existingSubmission) || Boolean(parsed.submittedFiles?.length) || Boolean(known?.submitted),
        attachments: parsed.attachments.map((a) => ({ name: a.name, url: viaApp(a.url) })),
        submittedFiles: (parsed.submittedFiles ?? []).map((a) => ({ name: a.name, url: viaApp(a.url) })),
        canSubmit: parsed.canSubmit,
        submissionType: parsed.submissionType,
        maxFiles: parsed.maxFiles,
        existingSubmission: parsed.existingSubmission,
        url,
      };
      rememberOpened(detailKey, detail);
      return detail;
    },
    async submitAssignment(courseCode: string, assignmentId: string, input: SubmissionInput): Promise<SubmissionResult> {
      const id = numericAssignmentId(assignmentId);
      const { portalBase, url } = assignmentPageUrl(courseCode, id);
      const page = await authedGet(portalBase, url);
      const form = P(portalBase).assignmentDetail(page.html, page.url);
      if (!form.canSubmit || !form.formAction) {
        throw new Error("This assignment does not accept submissions right now (closed, not started, or you are not enrolled).");
      }
      if (form.submissionType === "file" && input.files.length === 0) {
        throw new Error("Please attach at least one file.");
      }
      if (form.submissionType === "text" && !input.text?.trim()) {
        throw new Error("Please write your answer before submitting.");
      }
      if (input.files.length > form.maxFiles) {
        throw new Error(`This assignment accepts at most ${form.maxFiles} file(s).`);
      }
      // The submission must go back to the same eClass host we scraped the form from
      if (!isOnPortal(new URL(form.formAction), portalBase)) {
        throw new Error("Unexpected submission address on the eClass page.");
      }

      // 4.x always takes `userfile[]`; 3.x names one-file assignments `userfile`
      const fileField = P(portalBase).release === 3 ? (form.fileField ?? "userfile") : "userfile[]";
      const fd = new UndiciFormData();
      for (const [k, v] of Object.entries(form.hiddenFields)) fd.append(k, v);
      if (!("id" in form.hiddenFields)) fd.append("id", id);
      if (form.submissionType === "text") fd.append("submission_text", input.text ?? "");
      for (const f of input.files) {
        fd.append(fileField, new Blob([new Uint8Array(f.data)], { type: f.type || "application/octet-stream" }), f.name);
      }
      fd.append("stud_comments", input.comments ?? "");
      fd.append("work_submit", "true");

      const http = getHttp();
      const res = await http.request(form.formAction, {
        method: "POST",
        multipart: fd,
        headers: { Referer: page.url, Origin: new URL(page.url).origin },
      });
      const html = await res.text();
      persistSoon();
      if (isFirewallBlock(res.status, html)) throw new FirewallError(hostOf(portalBase));
      if (isLoggedOutPage(res.url, html)) throw new Error("Your eClass session expired during the upload. Please try again.");
      noteHits(portalBase, res.hops);

      const after = P(portalBase).assignmentDetail(html, res.url);
      if (after.flashMessage?.kind === "error") return { ok: false, message: after.flashMessage.text };
      // eClass answers with the assignment page (or the course's assignment list) again, which shows
      // the hand-in: confirmed there, not by loading the list once more (one more visit to the course)
      forgetOpened(openedKey("asg", courseCode, id));
      const confirmed =
        Boolean(after.existingSubmission) ||
        Boolean(P(portalBase).assignments(html, res.url, courseCode).find((a) => a.id === `${courseCode}:${id}`)?.submitted);
      if (confirmed || after.flashMessage?.kind === "success") {
        return { ok: true, message: after.flashMessage?.text || "Submitted to eClass." };
      }
      return {
        ok: res.status < 400,
        message:
          after.flashMessage?.text ||
          (res.status < 400
            ? "Sent to eClass. Open the assignment on eClass to double-check the submission."
            : `eClass answered with HTTP ${res.status}.`),
      };
    },
    async getCourseTools(courseCode: string): Promise<CourseTool[]> {
      const portalBase = resolvePortalBase(courseCode);
      const { html, url } = await authedGet(portalBase, `${portalBase}/courses/${encodeURIComponent(courseCode)}/`);
      const native = new Set(["announcements", "document", "work", "message"]);
      return parseCourseTools(html, url, courseCode).map((t) => ({ ...t, native: native.has(t.id) }));
    },
    getMyStats(): Promise<MyStats> {
      return withOrigin("stats", () => getMyStatsNow());
    },
    async listDepartments(): Promise<DepartmentInfo[]> {
      const own = profile.departments(user);
      if (uni.id === "unipi" || own.length !== 1) return own;
      // A slow portal must not hold the catalog back: the student's own department now, the rest next time
      const list = treeDepartments(own[0]).catch(() => own);
      return Promise.race([list, new Promise<DepartmentInfo[]>((resolve) => setTimeout(() => resolve(own), 4000).unref())]);
    },
    facultyTree,
    detectFaculty,
    facultyById,
    defaultDepartmentId,
    listCatalog,
    findCatalogCourse,
    async enrollCourse(codeOrId: string, password?: string, departmentId?: string): Promise<Course> {
      const found = await findCatalogCourse(codeOrId, departmentId);
      if (found.status === "ambiguous") {
        throw new Error(`"${codeOrId}" matches several courses: ${describeCandidates(found.candidates)}`);
      }
      if (found.status === "not_found") {
        throw new Error(
          `Course "${codeOrId}" was not found in the university catalog` +
            (found.suggestions.length ? `. Similar: ${describeCandidates(found.suggestions)}` : ""),
        );
      }
      const match = found.course;
      if (!match.numericId) {
        throw new Error(`eClass gives no way to join "${match.title}" (its catalog entry has no registration option)`);
      }
      if (match.locked) {
        throw new Error(`Registration for "${match.title}" is closed on eClass`);
      }
      const code = password?.trim();
      if (match.needsPassword && !code) {
        throw new CoursePasswordError("required", match.title);
      }

      const portalBase = resolvePortalBase(match.code);
      const statusText = await submitCourseToggle(portalBase, match.numericId, "true", code || undefined);
      if (statusText === "unauthorized" && (match.needsPassword || code)) {
        throw new CoursePasswordError(code ? "wrong" : "required", match.title);
      }
      if (statusText !== "registered") {
        throw new Error(`eClass could not register "${match.title}" (response: ${statusText || "unknown"})`);
      }
      invalidateUserCatalogCache(user.id);

      return {
        code: match.code,
        publicCode: match.publicCode ?? match.code,
        title: match.title,
        professor: match.professor,
        numericId: match.numericId,
        semester: match.semester,
        semesterIndex: match.semesterIndex,
        semesterFolder: match.semesterFolder,
        portal: match.portal,
        enrolled: true,
      };
    },
    async unenrollCourse(codeOrId: string): Promise<Course> {
      const allCourses = await listCourses();
      const mine = resolveCourse(allCourses, codeOrId);
      if (mine.status === "ambiguous") {
        throw new Error(`"${codeOrId}" matches several of your courses: ${describeCandidates(mine.candidates)}`);
      }
      // A copy: the numeric id filled in below must not leak into the cached course list
      let target: Course | undefined = mine.status === "found" ? { ...mine.course } : undefined;

      if (!target) {
        const cat = resolveCourse(await listCatalog(), codeOrId);
        if (cat.status === "found") target = { ...cat.course, enrolled: false };
      }
      if (!target) throw new Error(`Course "${codeOrId}" is not in your enrolled courses`);

      const portalBase = resolvePortalBase(target.code);
      if (!target.numericId) {
        const catalog = await listCatalog();
        const catMatch = catalog.find((c) => c.code.toUpperCase() === target!.code.toUpperCase());
        if (catMatch?.numericId) target.numericId = catMatch.numericId;
      }
      if (!uidByBase.get(portalBase) || !target.numericId) {
        const { html } = await authedGet(portalBase, `${portalBase}/main/my_courses.php?term=`);
        const parsed = P(portalBase).myCourses(html);
        if (parsed.uid) uidByBase.set(portalBase, parsed.uid);
        const refreshed = parsed.courses.find((c) => c.code === target!.code);
        if (refreshed?.numericId) target.numericId = refreshed.numericId;
      }
      if (!target.numericId) throw new Error(`Could not resolve numeric course ID for "${codeOrId}" to unenroll`);

      const statusText = await submitCourseToggle(portalBase, target.numericId, "false");
      if (statusText !== "unregistered") {
        const uid = uidByBase.get(portalBase);
        if (uid) {
          await getHttp().request(`${portalBase}/main/unregcours.php?u=${uid}&cid=${target.numericId}`, {
            method: "POST",
            form: { doit: "1", fromMyCoursesPage: "1" },
          });
          persistSoon();
        }
      }
      invalidateUserCatalogCache(user.id);
      return { ...target, enrolled: false };
    },
    async downloadFile(courseCode: string, filePath: string, opts: { reuseOpened?: boolean } = {}) {
      const fileKey = openedKey("file", courseCode, filePath);
      if (!byStudent() || opts.reuseOpened) {
        const seen = openedEarlier<{ filename: string; contentType: string; body: Buffer }>(fileKey);
        if (seen) return seen;
        if (!byStudent()) throw new NotOpenedByStudentError(`The file ${filePath} of ${courseCode}`);
      }
      const portalBase = resolvePortalBase(courseCode);
      // The address from the folder listing the student just opened: the download is then the only visit
      const urlKey = openedKey("url", courseCode, filePath);
      let targetUrl = openedEarlier<string>(urlKey);
      if (!targetUrl) {
        const parentDir = filePath.includes("/") ? filePath.slice(0, filePath.lastIndexOf("/")) || "/" : "/";
        await listDocuments(courseCode, parentDir);
        targetUrl = openedEarlier<string>(urlKey);
      }
      if (!targetUrl) {
        targetUrl = `${portalBase}/modules/document/file.php/${encodeURIComponent(courseCode)}${filePath}`;
      }
      const file = await downloadFromPortal(portalBase, targetUrl, filePath.split("/").pop() || "download");
      rememberOpened(fileKey, file, file.body.length);
      return file;
    },
    async downloadPortalUrl(courseCode: string, url: string) {
      const portalBase = resolvePortalBase(courseCode);
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        throw new Error("Invalid file address");
      }
      // Only ever fetch files from the course's own eClass portal over https (no open proxy)
      if (parsed.protocol !== "https:" || !isOnPortal(parsed, portalBase)) {
        throw new Error("This file is not on your eClass portal");
      }
      const file = await downloadFromPortal(portalBase, parsed.toString(), decodeURIComponent(parsed.pathname.split("/").pop() || "download"));
      // A page instead of a file: eClass no longer has it (or won't give it), and its page must not open as one
      if (/text\/html/i.test(file.contentType)) {
        throw new Error(
          user.settings.language === "el"
            ? "Το eClass δεν έδωσε το αρχείο: ίσως αφαιρέθηκε. Άνοιξέ το από το eClass."
            : "eClass did not send the file: it may have been removed. Open it on eClass.",
        );
      }
      return file;
    },
    async streamCourseZip(courseCode: string) {
      const portalBase = resolvePortalBase(courseCode);
      const rootNodes = await listDocuments(courseCode, "/");
      const nativeZipUrl = openedEarlier<string>(openedKey("url", courseCode, "__ROOT_ZIP__"));

      if (nativeZipUrl) {
        const res = await getHttp().request(nativeZipUrl);
        noteHits(portalBase, res.hops);
        persistSoon();
        const ct = res.headers.get("content-type") || "";
        if (res.status === 200 && (ct.includes("zip") || ct.includes("octet-stream")) && res.raw.body) {
          return {
            filename: `${courseCode}-documents.zip`,
            stream: Readable.fromWeb(res.raw.body as unknown as import("node:stream/web").ReadableStream),
          };
        }
        await res.raw.body?.cancel();
      }

      // Fallback: recursively fetch files and stream a zip via archiver
      const archive = archiver("zip", { zlib: { level: 6 } });
      const stream = new PassThrough();
      archive.pipe(stream);

      const walk = async (nodes: DocNode[], prefix: string) => {
        for (const node of nodes) {
          if (node.isDir) {
            const children = await listDocuments(courseCode, node.path);
            await walk(children, `${prefix}${node.name}/`);
          } else {
            try {
              const file = await this.downloadFile(courseCode, node.path);
              archive.append(file.body as Buffer, { name: `${prefix}${node.name}` });
            } catch {
              /* skip unreadable file */
            }
          }
        }
      };

      void (async () => {
        try {
          await walk(rootNodes, "");
          await archive.finalize();
        } catch (err) {
          stream.destroy(err as Error);
        }
      })();

      return { filename: `${courseCode}-documents.zip`, stream };
    },
  };
}
