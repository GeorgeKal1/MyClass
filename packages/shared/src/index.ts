import { z } from "zod";

/* ------------------------------------------------------------------ */
/* Universities & Departments                                          */
/* ------------------------------------------------------------------ */

/**
 * How a portal signs students in:
 * - "cas": Apereo CAS (form #fm1, username/password/execution/_eventId)
 * - "shib-saml": Shibboleth SP at /secure/ -> IdP SAML2 login (j_username/j_password, _eventId_proceed) -> SAML auto-post back
 * - "shib-cas": eClass cas.php -> the CAS protocol of a Shibboleth IdP (/idp/profile/cas/login)
 * - "keycloak": eClass keycloak.php -> Keycloak OIDC (#kc-form-login)
 * - "native": eClass' own uname/pass form (eclass, LDAP, IMAP, POP3 and db accounts all use it)
 * - "hmu-json": the Hellenic Mediterranean University's own JSON sign-in API (beta, behind a flag)
 */
export type AuthKind = "cas" | "shib-saml" | "shib-cas" | "keycloak" | "native" | "hmu-json";

/**
 * Connector maturity, which lets the UI warn students:
 * - verified: tested end to end with a real student account
 * - beta: the sign-in route matches the live login pages (registry probe), no real sign-in yet
 * - untested: assumed from the Open eClass defaults
 * - unreachable: the portal refused connections from outside; not offered
 */
export type ConnectorStatus = "verified" | "beta" | "untested" | "unreachable";

/** One Open eClass installation of a university. */
export interface PortalSpec {
  id: string;
  /** Base URL, no trailing slash. May include a path (AUA: https://oeclass.aua.gr/eclass). */
  baseUrl: string;
  label: string;
  auth: AuthKind;
  /** Where the SSO sign-in starts when neither the login page nor midentity.php names it. */
  ssoStartUrl?: string;
  /** The Open eClass mobile API (mlogin/mtoken/mcourses) is switched on. */
  mobileApi: boolean;
  /** Open eClass release seen on the portal ("4.4.3"). */
  version: string;
  status: ConnectorStatus;
}

export interface University {
  id: string;
  name: string; // Greek name
  nameEn: string;
  /** Short names used in search and labels ("ΕΚΠΑ", "UoA"). */
  shortName?: string;
  shortNameEn?: string;
  /** Base URL of the primary portal, no trailing slash. */
  eclassUrl: string;
  /** Sign-in route of the primary portal. */
  auth: AuthKind;
  status: ConnectorStatus;
  /** Every Open eClass portal of the university; the first one is the primary. */
  portals: PortalSpec[];
  /** Which account to sign in with ("ιδρυματικός λογαριασμός", "UpnetID", …). */
  signInHint?: { el: string; en: string };
  /** Set when myClass cannot sign in to this university (shown in the picker instead of a sign-in). */
  unsupportedReason?: { el: string; en: string };
}

/** What the login picker needs about one university (GET /api/universities). */
export interface UniversitySummary {
  id: string;
  name: string;
  nameEn: string;
  shortName?: string;
  shortNameEn?: string;
  status: ConnectorStatus;
  signInHint?: { el: string; en: string };
  unsupportedReason?: { el: string; en: string };
  /** Portal hosts, for search ("eclass.uoa.gr"). */
  hosts: string[];
}

/** A department picked from the live faculty tree of a university's portal (non-UniPi universities). */
export interface FacultyChoice {
  universityId: string;
  portalId: string;
  fc: number;
  name: string;
  /** Names of the folders above it, root first ("Σχολή Θετικών Επιστημών"). */
  path?: string[];
  /** myClass chose it from the username (the department's eClass code); the student can change it. */
  detected?: boolean;
}

/** One folder of an Open eClass faculty tree (`listfaculties.php` / `courses.php?fc=N`). */
export interface FacultyNode {
  fc: number;
  name: string;
  /** The folder's eClass code ("TOUREM"), where the catalog shows it. */
  code?: string;
}

export interface FacultyTree {
  portalId: string;
  /** The folder shown; undefined = the root list. */
  fc?: number;
  /** Name of the folder shown. */
  name?: string;
  /** Folders above `fc`, root first. */
  path: FacultyNode[];
  /** Sub-folders of `fc`. */
  nodes: FacultyNode[];
  /** Courses directly in `fc` (a department usually has some, a school none). */
  courseCount: number;
}

export interface DepartmentInfo {
  id: string;
  name: string;
  nameEn: string;
  portalLabel?: string;
}

/* ------------------------------------------------------------------ */
/* eClass domain                                                       */
/* ------------------------------------------------------------------ */

export interface Course {
  code: string;
  title: string;
  publicCode?: string;
  professor?: string;
  /** Numeric eClass course id (needed for unenroll). */
  numericId?: number;
  /** Official or user-assigned semester label (e.g. "Α' Εξάμηνο", "Ε' Εξάμηνο"). */
  semester?: string;
  /** Numeric semester index (1..8 for Α'–Η' Εξάμηνο, 9 general/other, 10 electives pool, 11 postgraduate). */
  semesterIndex?: number;
  /** Folder-safe semester label (e.g. "Α_εξάμηνο" .. "Η_Εξάμηνο"). */
  semesterFolder?: string;
  departmentId?: string;
  departmentName?: string;
  /**
   * Source eClass portal: its host (e.g. "thales.cs.unipi.gr" or "eclass.unipi.gr"), plus the base
   * path for portals that live under one ("oeclass.aua.gr/eclass").
   */
  portal?: string;
  url?: string;
  enrolled?: boolean;
  locked?: boolean;
  /** Joining needs the course's registration code. */
  needsPassword?: boolean;
  archived?: boolean;
  color?: string;
}

export interface Announcement {
  id: string;
  courseCode: string;
  courseTitle?: string;
  title: string;
  contentHtml: string;
  contentText: string;
  date: string; // ISO
  url?: string;
}

export interface Attachment {
  name: string;
  url: string;
}

export interface Message {
  id: string;
  subject: string;
  sender: string;
  date: string; // ISO
  courseCode?: string;
  courseTitle?: string;
  read: boolean;
  preview?: string;
  bodyHtml?: string;
  attachments?: Attachment[];
}

/** Someone a message can go to in a course (a group's id starts with "_"). */
export interface MessageRecipient {
  id: string;
  name: string;
  group?: boolean;
}

/** What eClass said about a message sent from myClass. */
export interface MessageSendResult {
  ok: boolean;
  message: string;
}

/** A new message to people of one course, written in myClass and sent through eClass. */
export const MessageSend = z.object({
  courseCode: z.string().trim().min(1).max(80),
  recipients: z.array(z.string().regex(/^_?\d{1,12}$/)).min(1).max(200),
  subject: z.string().trim().max(250).default(""),
  body: z.string().trim().min(1).max(20_000),
  /** eClass also emails a copy to the recipients (its own "send by email" option, on by default). */
  mailing: z.boolean().default(true),
});

/** A reply to a message in the eClass inbox: it goes to the message's sender. */
export const MessageReply = z.object({
  body: z.string().trim().min(1).max(20_000),
  mailing: z.boolean().default(true),
});

export interface DocNode {
  /** Path inside the course document area, e.g. "/5f1a2b3c" */
  path: string;
  name: string;
  isDir: boolean;
  size?: number;
  date?: string;
  downloadUrl?: string;
  /** The file's real extension ("pdf"), from eClass' address, stored path or icon: the title may have none. */
  ext?: string;
}

export interface Assignment {
  id: string;
  courseCode: string;
  courseTitle?: string;
  title: string;
  deadline?: string; // ISO
  submitted: boolean;
  /** False when the state is just not known: deadlines from the calendar feed carry no hand-in state. */
  submissionKnown?: boolean;
  grade?: string;
  url?: string;
  /** Set when the assignment takes no submissions yet: when it opens (ISO). */
  opensAt?: string;
}

/** A tool/module enabled in a course on eClass (documents, assignments, forum, quizzes, …). */
export interface CourseTool {
  id: string;
  name: string;
  /** Absolute URL of the tool on the eClass portal. */
  url: string;
  /** True when myClass shows this tool natively (the rest open on eClass). */
  native: boolean;
}

export interface AssignmentDetail {
  id: string;
  courseCode: string;
  title: string;
  descriptionHtml: string;
  deadline?: string;
  submitted: boolean;
  grade?: string;
  attachments: Attachment[];
  /** The files the student handed in, opened through myClass. */
  submittedFiles?: Attachment[];
  canSubmit: boolean;
  submissionType: "file" | "text" | "none";
  maxFiles: number;
  existingSubmission?: string;
  url?: string;
}

export interface SubmissionResult {
  ok: boolean;
  message: string;
}

export interface DocumentSummary {
  path: string;
  name: string;
  summary: string;
  createdAt: string;
  cached?: boolean;
}

/** Non-fatal problems while loading data from one eClass portal (shown instead of a silent empty list). */
export interface PortalWarning {
  portal: string;
  message: string;
}

/** The student's own eClass usage ("Τα στατιστικά μου"), merged across their portals. */
export interface MyStats {
  /** Period covered, as YYYY-MM-DD (the last twelve months). */
  from: string;
  to: string;
  totals: {
    visits: number;
    seconds: number;
    activeDays: number;
    courses: number;
  };
  /** Last 30 days against the 30 days before them. */
  recent: { visits: number; seconds: number; prevVisits: number; prevSeconds: number };
  /** Twelve calendar months, oldest first, `month` as YYYY-MM (empty months included). */
  months: Array<{ month: string; visits: number; seconds: number }>;
  /** Courses by time spent, most first. */
  courses: Array<{ title: string; code?: string; visits: number; seconds: number; lastDay: string }>;
  /** eClass tools (Documents, Announcements, …) by visits, most first. */
  tools: Array<{ name: string; visits: number; seconds: number }>;
  /** Visits per weekday, Monday first. */
  weekdays: number[];
  warnings?: PortalWarning[];
  /**
   * Present when myClass' own background checks were taken out of eClass' log, or could not be.
   * `visits` is exact, `seconds` an estimate (net of time given back to the student's visits).
   */
  adjustment?: {
    visits: number;
    seconds: number;
    /** YYYY-MM-DD: days before this still include background checks (recorded before myClass kept count). */
    uncorrectedBefore?: string;
  };
}

export interface CatalogCourse {
  code: string;
  publicCode?: string;
  title: string;
  professor?: string;
  numericId?: number;
  enrolled: boolean;
  /** Registration is closed on eClass (no way to join from here). */
  locked?: boolean;
  /** Joining needs the course's registration code, given by the teacher. */
  needsPassword?: boolean;
  /** Official semester label (e.g. "Α' Εξάμηνο" .. "Η' Εξάμηνο"). */
  semester?: string;
  /** Numeric semester index (1..8 for Α'–Η' Εξάμηνο, 9 general/other, 10 electives pool, 11 postgraduate). */
  semesterIndex?: number;
  /** Folder-safe semester name (e.g. "Α_εξάμηνο", "Β_εξάμηνο", "Γ_εξάμηνο", "Δ_Εξάμηνο", "Ε_Εξάμηνο", etc.). */
  semesterFolder?: string;
  departmentId?: string;
  departmentName?: string;
  portal?: string;
  url?: string;
}

/* ------------------------------------------------------------------ */
/* Notifications                                                       */
/* ------------------------------------------------------------------ */

export type NotificationKind = "announcement" | "message" | "assignment" | "deadline" | "reminder" | "system";

export interface NotificationItem {
  id: string;
  kind: NotificationKind;
  title: string;
  body: string;
  courseCode?: string;
  courseTitle?: string;
  date: string;
  read: boolean;
  /** Link inside myClass, e.g. /courses/ABC101?tab=announcements */
  route?: string;
  /** Announcements only: whether the student has to do something. */
  triage?: TriageLabel;
  /** Messages only: the eClass message it is about, so opening that message clears it. */
  messageId?: string;
}

/* ------------------------------------------------------------------ */
/* Announcement triage                                                 */
/* ------------------------------------------------------------------ */

/** "action": the student has to do something (submit, register, show up, reply). "fyi": just information. */
export type TriageLabel = "action" | "fyi";

export interface AnnouncementTriage {
  label: TriageLabel;
  /** A few words on what to do, e.g. "Υποβολή έως 25/11" (action items only). */
  reason?: string;
}

/* ------------------------------------------------------------------ */
/* Study material (generated from one course file)                     */
/* ------------------------------------------------------------------ */

export type StudyKind = "flashcards" | "quiz" | "exam";

export interface Flashcard {
  front: string;
  back: string;
}

export interface QuizQuestion {
  question: string;
  options: string[];
  /** Index into `options`. */
  answer: number;
  explanation: string;
}

export interface ExamQuestion {
  question: string;
  /** Suggested marks out of 100 for the whole set. */
  points: number;
  modelAnswer: string;
}

export type StudyMaterial =
  | { kind: "flashcards"; name: string; cards: Flashcard[]; cached?: boolean }
  | { kind: "quiz"; name: string; questions: QuizQuestion[]; cached?: boolean }
  | { kind: "exam"; name: string; questions: ExamQuestion[]; cached?: boolean };

export const TriageRequest = z.object({
  items: z
    .array(
      z.object({
        id: z.string().max(200),
        courseCode: z.string().max(100),
        courseTitle: z.string().max(300).optional(),
        title: z.string().max(500),
        contentText: z.string().max(600),
        date: z.string().max(40),
      }),
    )
    .max(100),
});

export const StudyRequest = z.object({
  path: z.string().min(1).max(2000),
  kind: z.enum(["flashcards", "quiz", "exam"]),
  refresh: z.boolean().optional(),
});

/* ------------------------------------------------------------------ */
/* User / settings                                                     */
/* ------------------------------------------------------------------ */

export type ThemePref = "light" | "dark" | "system";
export type Lang = "el" | "en";
/** "server": the shared myClass Gemini key; "apiKey": the student's own Gemini key. */
export type AiMode = "server" | "apiKey";

/** A course file starred as important: enough to list and open it without asking eClass again. */
export interface StarredFile {
  courseCode: string;
  path: string;
  name: string;
  /** Folder names it sits in ("Διαλέξεις / Εβδομάδα 3"); empty = the course's top folder. */
  folder?: string;
  size?: number;
  date?: string;
  /** When it was starred (ISO). */
  at: string;
}

export interface UserSettings {
  theme: ThemePref;
  language: Lang;
  pollIntervalMin: number;
  notify: {
    announcements: boolean;
    messages: boolean;
    assignments: boolean;
    /** Push reminders 24 h and 1 h before an unsubmitted assignment is due. */
    deadlines: boolean;
    push: boolean;
  };
  accessibility: {
    /** Text size multiplier: 0.9, 1, 1.15 or 1.3. */
    fontScale: number;
    /** Off by default; "on" stops animations and transitions. */
    reduceMotion: "on" | "off";
  };
  mutedCourses: string[];
  /** Courses pinned to the top of the Courses list (course codes, in pin order). */
  pinnedCourses?: string[];
  /** Course files the student starred as important (newest first), shown in the course's "Highlighted" tab. */
  starredFiles?: StarredFile[];
  downloads: {
    /** How "download all courses" packages files. */
    allCoursesMode: "single-zip" | "zip-per-course";
  };
  ai: {
    mode: AiMode;
    /** Optional Gemini model override; empty = the server picks the best available Flash model. */
    model: string;
  };
  /**
   * Department whose catalog "All courses" shows. University of Piraeus: a department id (empty =
   * detected from the username). Other universities: `${portalId}:${fc}`, set together with `faculty`.
   */
  departmentId?: string;
  /** Other universities: the department the student picked from their portal's faculty tree. */
  faculty?: FacultyChoice;
}

export const DEFAULT_SETTINGS: UserSettings = {
  theme: "system",
  language: "el",
  pollIntervalMin: 15,
  notify: { announcements: true, messages: true, assignments: true, deadlines: true, push: false },
  accessibility: { fontScale: 1, reduceMotion: "off" },
  mutedCourses: [],
  downloads: { allCoursesMode: "single-zip" },
  ai: { mode: "server", model: "" },
};

export interface Me {
  id: string;
  universityId: string;
  universityName: string;
  universityNameEn?: string;
  departmentId?: string;
  departmentName?: string;
  /** No department chosen yet (universities without username-based detection): the app asks once. */
  needsDepartment?: boolean;
  username: string;
  displayName: string;
  rememberCredentials: boolean;
  settings: UserSettings;
  ai: {
    hasApiKey: boolean;
    serverKeyAvailable: boolean;
    /** Hourly limit on the shared key; null when the student uses their own key (no limit). */
    quota: AiQuota | null;
  };
  /** Private iCalendar feed of deadlines (for a phone calendar and its home-screen widget), when turned on. */
  calendarFeedUrl?: string;
}

export interface AiQuota {
  limit: number;
  used: number;
  /** ISO time the oldest counted request leaves the one-hour window (when used > 0). */
  resetAt?: string;
}

/* ------------------------------------------------------------------ */
/* Chat / AI                                                           */
/* ------------------------------------------------------------------ */

export type PendingActionStatus = "pending" | "confirmed" | "cancelled" | "done" | "failed";

export interface PendingAction {
  id: string;
  tool: string;
  args: Record<string, unknown>;
  summary: string;
  status: PendingActionStatus;
  result?: string;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  createdAt: string;
  action?: PendingAction;
  /** Tools the assistant used to build this answer (for transparency). */
  toolsUsed?: string[];
  /** Notes the assistant wrote during this answer (shown as links under it). */
  notes?: Array<{ id: string; title: string; remindAt?: string }>;
  /** The files the chat had attached when this question was asked (user messages). */
  files?: string[];
}

/**
 * Something the student attached to a chat so the assistant reads it with every question:
 * a course file (read from eClass), one of their notes, or a file from their device (its text,
 * kept on the server with the chat).
 */
export type ChatFile =
  | { kind: "course"; id: string; courseCode: string; courseTitle?: string; path: string; name: string }
  | { kind: "note"; id: string; noteId: string; title: string }
  | { kind: "upload"; id: string; name: string; chars: number };

/** One conversation with the assistant, without its messages (the list of chats). */
export interface ChatThreadSummary {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  /** Messages in it. */
  count: number;
  files: ChatFile[];
  /** The start of the last message. */
  preview?: string;
}

export interface ChatThread extends ChatThreadSummary {
  messages: ChatMessage[];
}

/** How the student writes, as the assistant learned it from their messages (shown with the memory, can be cleared). */
export interface ChatStyle {
  text: string;
  at: string;
}

/** A fact about the student the assistant keeps between chats (they can see and delete each one). */
export interface ChatMemoryItem {
  id: string;
  text: string;
  createdAt: string;
}

export const CHAT_LIMITS = {
  threads: 40,
  messagesPerThread: 120,
  filesPerThread: 4,
  memory: 40,
  memoryChars: 300,
  /** Text of one device file, and of all of them together (they live in the account's record). */
  uploadChars: 40_000,
  uploadsTotalChars: 400_000,
  /** A Word / PowerPoint / Excel file sent to have its text read. */
  uploadBytes: 8 * 1024 * 1024,
} as const;

/** Server-sent events from POST /api/chat */
export type ChatStreamEvent =
  /** A new chat was started by this question */
  | { type: "thread"; thread: ChatThreadSummary }
  /** The assistant wrote a note */
  | { type: "note"; note: Note }
  | { type: "text"; delta: string }
  | { type: "tool"; name: string }
  /** A tool finished: how many things it found, or the one course it settled on */
  | { type: "tool_done"; name: string; ok: boolean; count?: number; item?: string }
  | { type: "action"; action: PendingAction }
  | { type: "done"; message: ChatMessage }
  | { type: "error"; error: string };

/* ------------------------------------------------------------------ */
/* API request schemas                                                 */
/* ------------------------------------------------------------------ */

export const LoginRequest = z.object({
  /** Registry id of the university; older clients send none and mean the University of Piraeus. */
  universityId: z.string().min(1).max(40).regex(/^[a-z0-9-]+$/).default("unipi"),
  username: z.string().min(1).max(200),
  password: z.string().min(1).max(500),
  remember: z.boolean().default(true),
});
export type LoginRequest = z.infer<typeof LoginRequest>;

export const SettingsPatch = z
  .object({
    theme: z.enum(["light", "dark", "system"]),
    language: z.enum(["el", "en"]),
    pollIntervalMin: z.number().int().min(5).max(240),
    notify: z
      .object({
        announcements: z.boolean(),
        messages: z.boolean(),
        assignments: z.boolean(),
        deadlines: z.boolean(),
        push: z.boolean(),
      })
      .partial(),
    accessibility: z
      .object({
        fontScale: z.union([z.literal(0.9), z.literal(1), z.literal(1.15), z.literal(1.3)]),
        reduceMotion: z.enum(["on", "off"]),
      })
      .partial(),
    mutedCourses: z.array(z.string()),
    pinnedCourses: z.array(z.string().max(60)).max(60),
    starredFiles: z
      .array(
        z.object({
          courseCode: z.string().max(60),
          path: z.string().max(2000),
          name: z.string().max(400),
          folder: z.string().max(600).optional(),
          size: z.number().nonnegative().optional(),
          date: z.string().max(40).optional(),
          at: z.string().max(40),
        }),
      )
      .max(400),
    downloads: z.object({ allCoursesMode: z.enum(["single-zip", "zip-per-course"]) }),
    ai: z.object({ mode: z.enum(["server", "apiKey"]), model: z.string().max(80).optional().default("") }),
    departmentId: z.string().max(40),
    faculty: z.object({
      portalId: z.string().min(1).max(40),
      fc: z.number().int().nonnegative(),
      name: z.string().min(1).max(300),
      path: z.array(z.string().max(300)).max(10).optional(),
    }),
  })
  .partial();
export type SettingsPatch = z.infer<typeof SettingsPatch>;

export const ChatRequest = z.object({
  message: z.string().min(1).max(4000),
  /** The chat to continue; left out (or unknown), a new chat starts. */
  threadId: z.string().max(64).optional(),
});

const ChatFileInput = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("course"),
    courseCode: z.string().min(1).max(60),
    courseTitle: z.string().max(300).optional(),
    path: z.string().min(1).max(2000),
    name: z.string().min(1).max(400),
  }),
  z.object({ kind: z.literal("note"), noteId: z.string().min(1).max(64) }),
  /** A device file already sent to POST /api/chat/uploads */
  z.object({ kind: z.literal("upload"), id: z.string().min(1).max(64) }),
]);
export type ChatFileInput = z.infer<typeof ChatFileInput>;

/** A new chat (optionally with files attached before the first question). */
export const ChatThreadCreate = z.object({
  files: z.array(ChatFileInput).max(CHAT_LIMITS.filesPerThread).optional(),
});

export const ChatThreadPatch = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  files: z.array(ChatFileInput).max(CHAT_LIMITS.filesPerThread).optional(),
});

/**
 * A file from the student's device for a chat: its text (PDFs and plain text are read in the
 * browser), or a Word / PowerPoint / Excel file as base64 for the server to read.
 */
export const ChatUploadRequest = z
  .object({
    name: z.string().trim().min(1).max(400),
    text: z.string().max(CHAT_LIMITS.uploadChars * 3).optional(),
    dataBase64: z.string().max(Math.ceil((CHAT_LIMITS.uploadBytes * 4) / 3) + 8).optional(),
  })
  .refine((v) => Boolean(v.text) !== Boolean(v.dataBase64), { message: "Send either text or dataBase64" });

export const ActionDecision = z.object({
  actionId: z.string(),
  decision: z.enum(["confirm", "cancel"]),
});

export const DocumentSearchRequest = z.object({
  query: z.string().trim().min(2).max(200),
});

/** One file the AI file search found, with the folder it sits in and why it matches. */
export interface DocumentSearchResult {
  node: DocNode & { folder: string };
  why: string;
}

export interface DocumentSearchResponse {
  results: DocumentSearchResult[];
  /** How much was searched: files and folders, and whether some deep folders were left out. */
  searchedFiles: number;
  searchedFolders: number;
  truncated: boolean;
}

export const DocumentSummaryRequest = z.object({
  path: z.string().min(1).max(2000),
  refresh: z.boolean().optional(),
});

export const CourseMetaPatch = z.object({
  semester: z.string().max(60).optional(),
  archived: z.boolean().optional(),
});

/* ------------------------------------------------------------------ */
/* Notes                                                               */
/* ------------------------------------------------------------------ */

/** What a note is about: a course file, a deadline, a whole course. A note without one is personal. */
export type NoteLink =
  | {
      kind: "file";
      courseCode: string;
      courseTitle?: string;
      path: string;
      name: string;
      /** Folder names it sits in ("Διαλέξεις / Εβδομάδα 3"); empty = the course's top folder. */
      folder?: string;
      size?: number;
      date?: string;
    }
  | { kind: "deadline"; courseCode: string; courseTitle?: string; assignmentId: string; title: string; deadline?: string }
  | { kind: "course"; courseCode: string; courseTitle?: string };

export type NoteLinkKind = NoteLink["kind"];

/** Ink colours are names, not values: the app draws each one in the current theme. */
export type InkColor = "ink" | "accent" | "red" | "blue" | "green" | "yellow";

export interface InkStroke {
  tool: "pen" | "highlighter";
  color: InkColor;
  /** Line width in sketch units. */
  size: number;
  /** Flat x,y pairs in sketch units: the sketch is SKETCH_WIDTH units wide, whatever the screen. */
  points: number[];
}

/** The one full-width sketch notes had before drawings (still read, turned into a drawing when edited). */
export interface NoteSketch {
  /** Height in sketch units (it grows while you draw near the bottom). */
  height: number;
  strokes: InkStroke[];
}

/** Page units: the note's page is SKETCH_WIDTH units wide, whatever the screen. */
export const SKETCH_WIDTH = 1000;

/**
 * One drawing on a note: a frame the student places, sizes and shapes, with ink inside it.
 * The frame is in page units; the ink is in its own units, shown through the frame like an SVG
 * viewBox (`ox`, `oy`, `w / scale`, `h / scale`), so a corner handle scales the ink with the frame
 * while an edge handle only shows more or less paper.
 */
export interface NoteDrawing {
  id: string;
  /**
   * "text": `y` counts from the end of the note's text, so the drawing moves down as the text grows.
   * "page": `y` counts from the top of the text: the drawing stays where it was put, beside or over the text.
   */
  anchor: "text" | "page";
  x: number;
  y: number;
  w: number;
  h: number;
  /** Page units per ink unit (1 when left out). */
  scale?: number;
  /** The ink point at the frame's top-left corner (0 when left out). */
  ox?: number;
  oy?: number;
  strokes: InkStroke[];
}

export interface Note {
  /** Made by the app (so a new note can be edited before the server has it). */
  id: string;
  title: string;
  /** Plain text. */
  body: string;
  link?: NoteLink;
  /** Older notes only: see NoteDrawing. */
  sketch?: NoteSketch;
  drawings?: NoteDrawing[];
  pinned?: boolean;
  /** When to send the student a notification about this note (ISO). */
  remindAt?: string;
  /** The `remindAt` whose notification was sent (so changing the time sends a new one). */
  reminded?: string;
  /** Written by the assistant (the student may have edited it since). */
  byAssistant?: boolean;
  createdAt: string;
  updatedAt: string;
}

export const NOTE_LIMITS = {
  count: 500,
  title: 200,
  body: 50_000,
  strokes: 1500,
  pointsPerStroke: 6000,
  sketchHeight: 20_000,
  drawings: 60,
  /** All of one student's notes together, as JSON. */
  totalBytes: 3_000_000,
} as const;

export const NOTE_ID = /^[A-Za-z0-9_-]{8,64}$/;

const NoteLinkSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("file"),
    courseCode: z.string().min(1).max(60),
    courseTitle: z.string().max(300).optional(),
    path: z.string().min(1).max(2000),
    name: z.string().min(1).max(400),
    folder: z.string().max(600).optional(),
    size: z.number().nonnegative().optional(),
    date: z.string().max(40).optional(),
  }),
  z.object({
    kind: z.literal("deadline"),
    courseCode: z.string().min(1).max(60),
    courseTitle: z.string().max(300).optional(),
    assignmentId: z.string().min(1).max(200),
    title: z.string().max(500),
    deadline: z.string().max(40).optional(),
  }),
  z.object({
    kind: z.literal("course"),
    courseCode: z.string().min(1).max(60),
    courseTitle: z.string().max(300).optional(),
  }),
]);

const InkStrokesSchema = z
  .array(
    z.object({
      tool: z.enum(["pen", "highlighter"]),
      color: z.enum(["ink", "accent", "red", "blue", "green", "yellow"]),
      // Ink units: a pen drawn in a frame scaled down is wider in them
      size: z.number().min(0.1).max(400),
      points: z.array(z.number().finite()).max(NOTE_LIMITS.pointsPerStroke * 2),
    }),
  )
  .max(NOTE_LIMITS.strokes);

const NoteSketchSchema = z.object({
  height: z.number().min(100).max(NOTE_LIMITS.sketchHeight),
  strokes: InkStrokesSchema,
});

const NoteDrawingSchema = z.object({
  id: z.string().min(1).max(64),
  anchor: z.enum(["text", "page"]),
  x: z.number().min(-1).max(SKETCH_WIDTH),
  y: z.number().min(-1).max(NOTE_LIMITS.sketchHeight),
  w: z.number().min(10).max(SKETCH_WIDTH + 1),
  h: z.number().min(10).max(NOTE_LIMITS.sketchHeight),
  scale: z.number().min(0.05).max(20).optional(),
  ox: z.number().finite().optional(),
  oy: z.number().finite().optional(),
  strokes: InkStrokesSchema,
});

/**
 * A change to one note (PUT /api/notes/:id creates it when it is new). Fields left out stay as they
 * are; `link: null` / `sketch: null` remove them. `createdAt` is only read when the note is new
 * (bringing a deleted note back keeps its date).
 */
export const NotePatch = z.object({
  title: z.string().max(NOTE_LIMITS.title).optional(),
  body: z.string().max(NOTE_LIMITS.body).optional(),
  link: NoteLinkSchema.nullable().optional(),
  sketch: NoteSketchSchema.nullable().optional(),
  drawings: z.array(NoteDrawingSchema).max(NOTE_LIMITS.drawings).nullable().optional(),
  pinned: z.boolean().optional(),
  /** A reminder time (ISO); `null` removes it. */
  remindAt: z
    .string()
    .max(40)
    .refine((v) => Number.isFinite(Date.parse(v)), { message: "Invalid reminder time" })
    .nullable()
    .optional(),
  createdAt: z.string().max(40).optional(),
});
export type NotePatch = z.infer<typeof NotePatch>;

/** A question about one course file, from the file's window ("Ask AI" beside the preview). */
export const DocumentAskRequest = z.object({
  path: z.string().min(1).max(2000),
  question: z.string().trim().min(1).max(2000),
  /** Earlier turns about this file, oldest first. */
  history: z
    .array(z.object({ role: z.enum(["user", "assistant"]), text: z.string().max(8000) }))
    .max(12)
    .optional(),
});
export type DocumentAskRequest = z.infer<typeof DocumentAskRequest>;

/**
 * The note's AI tools. tidy / summarize / expand / quiz read the note only; fromFile and ask with a
 * file also read the linked course file.
 */
export type NoteAiAction = "tidy" | "summarize" | "expand" | "quiz" | "fromFile" | "ask";

export const NoteAiRequest = z.object({
  action: z.enum(["tidy", "summarize", "expand", "quiz", "fromFile", "ask"]),
  note: z.object({
    title: z.string().max(NOTE_LIMITS.title),
    body: z.string().max(NOTE_LIMITS.body),
    /** One line on what it is about ("Λογική · lecture3.pdf", "Εργασία 2, έως 10/12"). */
    context: z.string().max(600).optional(),
  }),
  file: z.object({ courseCode: z.string().min(1).max(60), path: z.string().min(1).max(2000) }).optional(),
  question: z.string().trim().max(2000).optional(),
  /** Earlier turns of the note's chat, oldest first. */
  history: z
    .array(z.object({ role: z.enum(["user", "assistant"]), text: z.string().max(8000) }))
    .max(12)
    .optional(),
});
export type NoteAiRequest = z.infer<typeof NoteAiRequest>;
