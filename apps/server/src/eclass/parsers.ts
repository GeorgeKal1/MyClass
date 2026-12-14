import * as cheerio from "cheerio";
import type {
  Announcement,
  Assignment,
  CatalogCourse,
  Course,
  DocNode,
  Message,
  MessageRecipient,
} from "@myclass/shared";

/**
 * Pure HTML / XML / JSON parsers for Open eClass 4.x (verified against 4.2.1 on
 * eclass.unipi.gr and 4.4.3 on thales.cs.unipi.gr).
 *
 * Kept pure (string/JSON in -> domain objects out) so every parser can be unit
 * tested against saved fixtures without network access.
 */

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

export function absUrl(base: string, href?: string | null): string | undefined {
  if (!href) return undefined;
  const trimmed = href.trim().replace(/&amp;/g, "&");
  if (!trimmed || trimmed.startsWith("javascript:")) return undefined;
  try {
    return new URL(trimmed, base).toString();
  } catch {
    return undefined;
  }
}

/**
 * A course file's real extension. Its title can have none ("Personal Notes Part I"), but eClass'
 * address for it ends in the file's own name (`file.php/CODE/notes.pdf`), its stored path keeps the
 * extension (`/6a7b8c9d.pdf`, also in `download=`), and its icon tells the type (`fa-file-pdf`).
 */
export function fileExtension(sources: Array<string | null | undefined>, icon = ""): string | undefined {
  for (const source of sources) {
    if (!source) continue;
    let s = source.replace(/&amp;/g, "&");
    const download = s.match(/[?&]download=([^&#]+)/);
    s = download ? download[1] : s.split(/[?#]/)[0];
    try {
      s = decodeURIComponent(s);
    } catch {
      /* keeps it as written */
    }
    const ext = s.match(/\.([a-z0-9]{1,5})$/i)?.[1];
    if (ext && !/^(php|html?)$/i.test(ext)) return ext.toLowerCase();
  }
  if (/file-pdf|\/pdf\.(png|gif|svg)/i.test(icon)) return "pdf";
  if (/file-(image|picture)|\/(image|jpg|png)\.(png|gif|svg)/i.test(icon)) return "png";
  if (/file-(video|movie)/i.test(icon)) return "mp4";
  if (/file-(audio|sound)/i.test(icon)) return "mp3";
  return undefined;
}

/** The row's file icon (`row.find(FILE_ICON).first()`) as fileExtension reads it: its classes and image. */
export const FILE_ICON = "[class*='fa-file'], img[src]";
export function iconText(icon: { attr(name: string): string | undefined }): string {
  return `${icon.attr("class") ?? ""} ${icon.attr("src") ?? ""}`;
}

export function stripHtml(html: string): string {
  const $ = cheerio.load(`<div>${html}</div>`);
  return $("div").text().replace(/\s+/g, " ").trim();
}

const GREEK_MONTHS: Record<string, number> = {
  ιαν: 0,
  φεβ: 1,
  μαρ: 2,
  απρ: 3,
  μαι: 4,
  μαϊ: 4,
  ιουν: 5,
  ιουλ: 6,
  αυγ: 7,
  σεπ: 8,
  οκτ: 9,
  νοε: 10,
  δεκ: 11,
};

function applyGreekMeridiem(hour: number, lower: string): number {
  const isPm = lower.includes("μ.μ") || lower.includes("μμ") || /\bpm\b/.test(lower);
  const isAm = lower.includes("π.μ") || lower.includes("πμ") || /\bam\b/.test(lower);
  if (isPm && hour < 12) return hour + 12;
  if (isAm && hour === 12) return 0;
  return hour;
}

/**
 * Parses dates formatted by Open eClass `format_locale_date()`:
 * - Relative dates: "σήμερα - 1:14 μ.μ.", "χθες - 7:47 μ.μ.", "προχθές - 10:00 π.μ.", "αύριο - 11:59 μ.μ."
 *   (a deadline of yesterday or tomorrow), and the English "today", "yesterday", "tomorrow"
 * - Numeric dates (4-digit or 2-digit year): "13-11-2026 14:30", "29/10/12, 10:19 π.μ.", "25/11/25"
 * - Greek month names: "13 Νοεμβρίου 2026, 2:30 μ.μ."
 * - ISO / RFC-2822 strings
 */
/** Days before today a relative eClass date means (negative: ahead), or undefined when it names no day. */
export function relativeDayOffset(lower: string): number | undefined {
  // Longer words first: "προχθές" holds "χθες", "μεθαύριο" holds "αύριο"
  if (lower.includes("προχθές") || lower.includes("προχθες")) return 2;
  if (lower.includes("χθες") || /\byesterday\b/.test(lower)) return 1;
  if (lower.includes("μεθαύριο") || lower.includes("μεθαυριο")) return -2;
  if (lower.includes("αύριο") || lower.includes("αυριο") || /\btomorrow\b/.test(lower)) return -1;
  if (lower.includes("σήμερα") || lower.includes("σημερα") || /\btoday\b/.test(lower)) return 0;
  return undefined;
}

export function parseEclassDate(raw?: string | null): string {
  if (!raw) return new Date().toISOString();
  const s = raw.replace(/\s+/g, " ").trim();
  if (!s) return new Date().toISOString();
  const lower = s.toLowerCase();

  // 1. Relative dates: days back ("χθες") or, for a deadline, ahead ("αύριο")
  const offsetDays = relativeDayOffset(lower);
  if (offsetDays !== undefined) {
    const now = new Date();
    const timeMatch = lower.match(/(\d{1,2}):(\d{2})/);
    const hh = timeMatch ? applyGreekMeridiem(Number(timeMatch[1]), lower) : 12;
    const mm = timeMatch ? Number(timeMatch[2]) : 0;
    const dt = new Date(now.getFullYear(), now.getMonth(), now.getDate() - offsetDays, hh, mm, 0);
    return dt.toISOString();
  }

  // 2. DD-MM-YYYY or DD/MM/YYYY or DD/MM/YY [optional time + π.μ./μ.μ.]
  const dmy = s.match(
    /(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})(?:[\s,+-]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/,
  );
  if (dmy) {
    const [, d, m, yRaw, hh = "0", mm = "0", ss = "0"] = dmy;
    let year = Number(yRaw);
    if (yRaw.length === 2) {
      year += year >= 70 ? 1900 : 2000;
    }
    const hour = applyGreekMeridiem(Number(hh), lower);
    const dt = new Date(year, Number(m) - 1, Number(d), hour, Number(mm), Number(ss));
    if (!Number.isNaN(dt.getTime())) return dt.toISOString();
  }

  // 3. Greek month name, e.g. "13 Νοεμβρίου 2026, 2:30 μ.μ."
  for (const [prefix, monthIdx] of Object.entries(GREEK_MONTHS)) {
    if (lower.includes(prefix)) {
      const nums = lower.match(/(\d{1,2})[^\d]+(\d{4})(?:.*?(\d{1,2}):(\d{2}))?/);
      if (nums) {
        const [, d, y, hh = "12", mm = "0"] = nums;
        const hour = applyGreekMeridiem(Number(hh), lower);
        const dt = new Date(Number(y), monthIdx, Number(d), hour, Number(mm));
        if (!Number.isNaN(dt.getTime())) return dt.toISOString();
      }
    }
  }

  const native = new Date(s);
  if (!Number.isNaN(native.getTime())) return native.toISOString();
  return new Date().toISOString();
}

export function parseFileSize(raw?: string | null): number | undefined {
  if (!raw) return undefined;
  const m = raw.trim().match(/([\d.,]+)\s*(B|KB|MB|GB)/i);
  if (!m) return undefined;
  const val = parseFloat(m[1].replace(",", "."));
  if (Number.isNaN(val)) return undefined;
  const unit = m[2].toUpperCase();
  const mult = unit === "GB" ? 1e9 : unit === "MB" ? 1e6 : unit === "KB" ? 1e3 : 1;
  return Math.round(val * mult);
}

/* ------------------------------------------------------------------ */
/* CAS login form                                                      */
/* ------------------------------------------------------------------ */

export interface CasFormSpec {
  actionUrl: string;
  fields: Record<string, string>;
  /** Name of the username input (`username`, `j_username`, `uname`, …). */
  userField?: string;
  /** Name of the password input; undefined when the form has no password field. */
  passField?: string;
}

/**
 * Detects an auto-submitting SSO hand-off form (SAML `SAMLResponse`/`RelayState`, Shibboleth
 * "proceed" pages, `<body onload="document.forms[0].submit()">`), which browsers post via JavaScript.
 */
export function parseAutoPostForm(html: string, pageUrl: string): CasFormSpec | null {
  const $ = cheerio.load(html);
  let found: CasFormSpec | null = null;
  $("form").each((_, el) => {
    if (found) return;
    const form = $(el);
    if (form.find("input[type='password']").length) return;
    const fields: Record<string, string> = {};
    form.find("input").each((__, inp) => {
      const name = $(inp).attr("name");
      const type = ($(inp).attr("type") || "text").toLowerCase();
      if (name && (type === "hidden" || type === "submit")) fields[name] = $(inp).attr("value") ?? "";
    });
    const isSaml = "SAMLResponse" in fields || "SAMLRequest" in fields || "RelayState" in fields;
    const autoSubmits = /\.submit\(\)/.test(html) || /onload=["'][^"']*submit/i.test(html);
    if (!isSaml && !(autoSubmits && Object.keys(fields).length > 0)) return;
    const actionUrl = absUrl(pageUrl, form.attr("action") || pageUrl) ?? pageUrl;
    found = { actionUrl, fields };
  });
  return found;
}

/**
 * Extracts the `<form>` action and hidden fields (`execution`, `lt`, `_eventId`,
 * `geolocation`, etc.) from an Apereo CAS / custom SSO login page.
 */
export function parseCasLoginForm(html: string, pageUrl: string): CasFormSpec | null {
  const $ = cheerio.load(html);
  // Apereo CAS (#fm1), Keycloak (#kc-form-login, absolute action), Shibboleth IdP and other password forms
  const form = $("form#fm1, form#kc-form-login, form[action*='login'], form:has(input[type='password'])").first();
  if (!form.length) return null;

  const actionAttr = form.attr("action") || pageUrl;
  const actionUrl = absUrl(pageUrl, actionAttr) ?? pageUrl;

  const fields: Record<string, string> = {};
  let userField: string | undefined;
  let passField: string | undefined;
  form.find("input").each((_, el) => {
    const inp = $(el);
    const name = inp.attr("name");
    const type = (inp.attr("type") || "text").toLowerCase();
    if (!name) return;
    if (type === "hidden" || type === "submit") {
      fields[name] = inp.attr("value") ?? "";
    } else if (type === "password" && !passField) {
      passField = name;
    } else if ((type === "text" || type === "email") && !userField) {
      userField = name;
    }
  });
  const hasEvent = () => Object.keys(fields).some((k) => k.startsWith("_eventId"));
  // Shibboleth IdPs name the event after the button that is pressed (`_eventId_proceed`); a
  // browser sends exactly that button's name and value. Apereo carries its event as a hidden field.
  if (!hasEvent()) {
    const buttons = form
      .find("button[name]")
      .filter((_, el) => ["", "submit"].includes(($(el).attr("type") || "").toLowerCase()))
      .toArray();
    const pressed = buttons.find((b) => $(b).attr("name") === "_eventId_proceed") ?? buttons[0];
    if (pressed) fields[$(pressed).attr("name")!] = $(pressed).attr("value") ?? "";
  }
  // Apereo CAS needs `_eventId=submit`; a form that names no event at all gets it (Keycloak takes none)
  if (!hasEvent() && form.attr("id") !== "kc-form-login") fields._eventId = "submit";
  return { actionUrl, fields, userField, passField };
}

/**
 * The SSO start link on an eClass login page: the `.sso-btn` of 4.x (cas.php, keycloak.php or
 * secure/), or the plain link of 3.x. When several are offered, the one for `auth` wins.
 * Social sign-ins (`index.php?provider=`) are never picked.
 */
export function findLoginPageSsoLink(html: string, pageUrl: string, auth?: string): string | undefined {
  const $ = cheerio.load(html);
  const links: string[] = [];
  $("a.sso-btn[href], a[href*='cas.php'], a[href*='keycloak.php'], a[href*='secure/']").each((_, a) => {
    const href = $(a).attr("href") || "";
    if (/[?&]provider=/.test(href) || /lostpass|register|newuser/i.test(href)) return;
    const url = absUrl(pageUrl, href);
    if (url && !links.includes(url)) links.push(url);
  });
  if (links.length === 0) return undefined;
  const want =
    auth === "keycloak" ? /keycloak\.php/i : auth === "shib-saml" ? /\/secure\/?(?:[?#]|$)/i : /cas\.php/i;
  return links.find((l) => want.test(l)) ?? links[0];
}

/** The eClass native sign-in form (uname/pass) on `main/login_form.php` or the home page. */
export function parseNativeLoginForm(html: string, pageUrl: string): CasFormSpec | null {
  const $ = cheerio.load(html);
  const form = $("form:has(input[name='uname']):has(input[name='pass'])").first();
  if (!form.length) return null;
  const fields: Record<string, string> = {};
  form.find("input[type='hidden'][name]").each((_, el) => {
    fields[$(el).attr("name")!] = $(el).attr("value") ?? "";
  });
  const submit = form.find("input[type='submit'][name], button[name='submit']").first();
  fields[submit.attr("name") || "submit"] = submit.attr("value") ?? "";
  return {
    actionUrl: absUrl(pageUrl, form.attr("action") || pageUrl) ?? pageUrl,
    fields,
    userField: "uname",
    passField: "pass",
  };
}

/**
 * What an SSO page says about the sign-in, when it is something myClass must stop at:
 * - "bad_credentials": the IdP turned the username or password down
 * - "sso_consent": a Shibboleth attribute-release / terms page (never answered for the student)
 * - "sso_second_factor": a one-time code or other required action (Keycloak OTP, …)
 * - "sso_captcha": a CAPTCHA
 */
export type SsoOutcome = "bad_credentials" | "sso_consent" | "sso_second_factor" | "sso_captcha";

export function detectSsoOutcome(url: string, html: string): SsoOutcome | null {
  if (/_shib_idp_consentOptions|_shib_idp_consentIds|_eventId_AttributeReleaseRejected|_eventId_TermsRejected/.test(html)) {
    return "sso_consent";
  }
  if (/\/login-actions\/required-action/i.test(url)) return "sso_second_factor";
  const $ = cheerio.load(html);
  if ($("#otp, input[name='otp'], input[name='totp'], #kc-otp-login-form").length) return "sso_second_factor";
  // A CAPTCHA widget on the page (a script include alone is not a demand)
  if ($(".g-recaptcha, .h-captcha, [data-sitekey]").length) return "sso_captcha";
  const errorText = $(
    // Apereo CAS (#msg.errors, 6.x #loginErrorsPanel), Shibboleth IdP, Keycloak
    "#msg.errors, #loginErrorsPanel, .output--failure, .form-error, #input-error, .kc-feedback-text, .alert-error",
  )
    .first()
    .text()
    .trim();
  if (errorText) return "bad_credentials";
  return null;
}

/* ------------------------------------------------------------------ */
/* Mobile API XML (`midentity.php`, `mcourses.php`, `mportfolio.php`)  */
/* ------------------------------------------------------------------ */

export interface IdentityInfo {
  /** Open eClass release (`<platform version>`). */
  version?: string;
  /** The first CAS sign-in URL (kept for older callers). */
  casUrl?: string;
  /** The first SSO sign-in URL of any kind (cas.php, secure/, keycloak.php, …). */
  ssoUrl?: string;
  /** Every `<auth>` entry; plain username/password logins carry no URL. */
  authUrls: Array<{ title: string; url?: string }>;
  /** The mobile API is switched off on this portal (it answers NOTENABLED). */
  notEnabled: boolean;
}

export function parseIdentityXml(xml: string, baseUrl: string): IdentityInfo {
  if (/^\s*NOTENABLED\s*$/.test(xml)) return { authUrls: [], notEnabled: true };
  const $ = cheerio.load(xml, { xmlMode: true });
  const version = $("platform").attr("version") ?? undefined;
  const authUrls = $("auth")
    .map((_, el) => {
      const raw = $(el).attr("url");
      return { title: $(el).attr("title") || "", url: raw ? absUrl(baseUrl, raw) : undefined };
    })
    .get()
    // Social sign-ins (index.php?provider=…) are not the university's SSO
    .filter((a) => !a.url || !/[?&]provider=/.test(a.url));
  const casAuth = authUrls.find((a) => /cas/i.test(a.title) || /cas\.php/i.test(a.url || ""));
  return {
    version,
    casUrl: casAuth?.url,
    ssoUrl: authUrls.find((a) => a.url)?.url,
    authUrls,
    notEnabled: false,
  };
}

export function parseMobileCoursesXml(xml: string): Course[] {
  const $ = cheerio.load(xml, { xmlMode: true });
  const out: Course[] = [];
  $("course").each((_, el) => {
    const node = $(el);
    const code = node.attr("code")?.trim();
    const rawTitle = node.attr("title")?.trim() || code;
    if (!code || !rawTitle) return;
    // mcourses.php formats title as `Title - PUBLIC_CODE` when code !== public_code
    const parts = rawTitle.split(" - ");
    const publicCode = parts.length > 1 ? parts[parts.length - 1]?.trim() : code;
    const title = parts.length > 1 ? parts.slice(0, -1).join(" - ").trim() : rawTitle;
    out.push({ code, title, publicCode });
  });
  return out;
}

/* ------------------------------------------------------------------ */
/* My Courses HTML (`/main/my_courses.php?term=`)                      */
/* ------------------------------------------------------------------ */

export interface ParsedMyCourses {
  courses: Course[];
  uid?: number;
}

/**
 * Parses the HTML fragment returned by `GET /main/my_courses.php?term=` in
 * Open eClass 4.x. Also extracts the numeric `course_id` and user `uid` from
 * the unenroll modal `<form action=".../main/unregcours.php?u=UID&cid=CID">`.
 */
export function parseMyCoursesHtml(html: string): ParsedMyCourses {
  const $ = cheerio.load(html);
  const byCode = new Map<string, Course>();
  let uid: number | undefined;

  // Map modal id -> { cid, uid, title }
  const modalMap = new Map<string, { cid: number; title?: string }>();
  $("form[action*='unregcours.php']").each((_, el) => {
    const action = $(el).attr("action") || "";
    const uMatch = action.match(/[?&]u=(\d+)/);
    const cMatch = action.match(/[?&]cid=(\d+)/);
    if (uMatch) uid = Number(uMatch[1]);
    if (cMatch) {
      const cid = Number(cMatch[1]);
      const modalId = $(el).closest(".modal").attr("id") || `exampleModal${cid}`;
      const title = $(el).find(".modal-body strong").first().text().trim() || undefined;
      modalMap.set(`#${modalId}`, { cid, title });
    }
  });

  $(".card").each((_, cardEl) => {
    const card = $(cardEl);
    const link = card.find("a[href*='/courses/']").first();
    const href = link.attr("href") || "";
    const m = href.match(/\/courses\/([^/?#]+)/);
    if (!m) return;
    const code = decodeURIComponent(m[1]);
    const title = link.text().replace(/\s+/g, " ").trim() || code;

    const texts = card
      .find(".card-body .card-text")
      .map((__, t) => $(t).text().replace(/\s+/g, " ").trim())
      .get();
    const publicCode = texts[0]?.split(":").slice(1).join(":").trim() || code;
    const professor = texts[1]?.split(":").slice(1).join(":").trim() || undefined;

    const modalTarget = card.find("[data-bs-target]").attr("data-bs-target");
    const modalInfo = modalTarget ? modalMap.get(modalTarget) : undefined;

    byCode.set(code, {
      code,
      title,
      publicCode,
      professor,
      numericId: modalInfo?.cid,
      enrolled: true,
    });
  });

  // Fallback: any /courses/<CODE>/ link on portfolio/sidebar
  if (byCode.size === 0) {
    $("a[href*='/courses/']").each((_, a) => {
      const href = $(a).attr("href") || "";
      const m = href.match(/\/courses\/([^/?#]+)\/?$/);
      if (!m) return;
      const code = decodeURIComponent(m[1]);
      const title = $(a).text().replace(/\s+/g, " ").trim();
      if (!code || !title || title.length < 2 || byCode.has(code)) return;
      byCode.set(code, { code, title, publicCode: code, enrolled: true });
    });
  }

  return { courses: [...byCode.values()], uid };
}

/* ------------------------------------------------------------------ */
/* Announcements (DataTables AJAX + RSS)                               */
/* ------------------------------------------------------------------ */

export interface DataTablesResponse {
  aaData?: Array<Record<string, string | number>>;
}

/**
 * Parses the JSON returned by DataTables `POST /modules/announcements/myannouncements.php`
 * or `POST /modules/announcements/index.php?course=CODE` (with `X-Requested-With: XMLHttpRequest`).
 */
export function parseAnnouncementsAjax(
  json: DataTablesResponse,
  baseUrl: string,
  fallbackCourse?: { code: string; title?: string },
): Announcement[] {
  const rows = json.aaData ?? [];
  const out: Announcement[] = [];

  for (const row of rows) {
    // Student course view puts HTML in col '0' and date in '1'; editor view uses '1' and '2'.
    const cellHtml = String(row["0"] ?? "").includes("table_td") ? String(row["0"]) : String(row["1"] ?? "");
    const dateRaw = String(row["0"] ?? "").includes("table_td") ? String(row["1"] ?? "") : String(row["2"] ?? "");
    if (!cellHtml) continue;

    const $ = cheerio.load(cellHtml);
    const a = $(".table_td_header a").first();
    const title = a.text().replace(/\s+/g, " ").trim();
    const href = a.attr("href") || "";
    const url = absUrl(baseUrl, href);

    const body = $(".table_td_body").first();
    const idFromAttr = body.attr("data-id") || href.match(/[?&]an_id=(\d+)/)?.[1] || String(row.DT_RowId ?? "");
    const courseFromAttr =
      body.attr("data-course-code") || href.match(/[?&]course=([^&]+)/)?.[1] || fallbackCourse?.code || "SYSTEM";
    const courseTitle = $("small.text-grey").first().text().replace(/\s+/g, " ").trim() || fallbackCourse?.title;

    const contentHtml = body.html()?.trim() ?? "";
    const contentText = stripHtml(contentHtml);

    if (!title && !contentText) continue;
    out.push({
      id: `${courseFromAttr}:${idFromAttr || title}`,
      courseCode: courseFromAttr,
      courseTitle,
      title: title || "(Χωρίς τίτλο)",
      contentHtml,
      contentText,
      date: parseEclassDate(dateRaw),
      url,
    });
  }
  return out;
}

export function parseAnnouncementsRss(xml: string, courseCode: string, courseTitle?: string): Announcement[] {
  const $ = cheerio.load(xml, { xmlMode: true });
  const out: Announcement[] = [];
  $("item").each((_, el) => {
    const item = $(el);
    const title = item.find("title").first().text().trim();
    const link = item.find("link").first().text().trim();
    const descHtml = item.find("description").first().text().trim();
    const pubDate = item.find("pubDate").first().text().trim();
    const anId = link.match(/[?&]an_id=(\d+)/)?.[1] || item.find("guid").text().trim() || title;
    out.push({
      id: `${courseCode}:${anId}`,
      courseCode,
      courseTitle,
      title: title || "(Χωρίς τίτλο)",
      contentHtml: descHtml,
      contentText: stripHtml(descHtml),
      date: parseEclassDate(pubDate),
      url: link || undefined,
    });
  });
  return out;
}

/* ------------------------------------------------------------------ */
/* Messages (`POST /modules/message/ajax_handler.php?mbox_type=inbox`) */
/* ------------------------------------------------------------------ */

export function parseInboxAjax(json: DataTablesResponse, baseUrl: string): Message[] {
  const rows = json.aaData ?? [];
  const out: Message[] = [];

  for (const row of rows) {
    const col0 = String(row["0"] ?? "");
    const col1 = String(row["1"] ?? "");
    const col2 = String(row["2"] ?? "");
    const col3 = String(row["3"] ?? "");
    const $0 = cheerio.load(col0);
    const subjLink = $0("a[href*='inbox.php']").first();
    const subject = subjLink.text().replace(/\s+/g, " ").trim();
    const href = subjLink.attr("href") || "";
    const mid = String(row.DT_RowId ?? (href.match(/[?&]mid=(\d+)/)?.[1] || ""));
    if (!mid && !subject) continue;

    const read = $0("i.fa-envelope-open").length > 0 || !col0.includes("<strong>");

    const $1 = cheerio.load(col1);
    const courseLink = $1("a[href*='course=']").first();
    const courseCode = courseLink.attr("href")?.match(/course=([^&]+)/)?.[1];
    const courseTitle = courseLink.text().replace(/\s+/g, " ").trim() || undefined;

    const $2 = cheerio.load(`<div>${col2}</div>`);
    const senderFromLink = $2("a").first().text().replace(/\s+/g, " ").trim();
    const sender = senderFromLink || stripHtml(col2) || "eClass";
    const date = parseEclassDate(stripHtml(col3));

    const attachHref = $0("a[href*='message_download.php']").attr("href");
    const attachments = attachHref
      ? [{ name: "attachment", url: absUrl(`${baseUrl}/modules/message/`, attachHref) ?? attachHref }]
      : undefined;

    out.push({
      id: mid,
      subject: subject || "(Χωρίς θέμα)",
      sender,
      date,
      courseCode,
      courseTitle,
      read,
      attachments,
    });
  }
  return out;
}

export function parseMessageBodyHtml(html: string, baseUrl: string): { bodyHtml: string; attachments: { name: string; url: string }[] } {
  const $ = cheerio.load(html);
  const cards = $("#msg_area .card-body");
  const bodyContainer = cards.length > 1 ? cards.eq(1) : cards.first();
  const bodyHtml = bodyContainer.find("div").first().html()?.trim() || bodyContainer.html()?.trim() || "";

  const attachments: { name: string; url: string }[] = [];
  $("#msg_area a[href*='message_download.php']").each((_, a) => {
    const href = $(a).attr("href");
    const url = absUrl(`${baseUrl}/modules/message/`, href);
    const name = $(a).text().replace(/\s+/g, " ").trim() || "attachment";
    if (url) attachments.push({ name, url });
  });

  return { bodyHtml, attachments };
}

/* ------------------------------------------------------------------ */
/* Writing messages (`/modules/message/index.php?upload=1`, the reply  */
/* box of `inbox.php?mid=N`, both posting to `message_submit.php`)     */
/* ------------------------------------------------------------------ */

export interface MessageForm {
  /** Absolute address of `message_submit.php` the form posts to. */
  action: string;
  /** Hidden inputs, the CSRF `token` among them (and `course` in a course message's reply box). */
  fields: Record<string, string>;
  /** The `recipients[]` choices the page offers; `selected` marks the ones already picked (a reply's sender). */
  recipients: Array<MessageRecipient & { selected: boolean }>;
  /** The course menu of the compose page opened outside a course: the courses that take messages. */
  courses: Array<{ code: string; title: string }>;
  /** The subject already filled in ("Re: ..." in a reply box). */
  title?: string;
  /** The text already filled in (a reply box quotes the message it answers). */
  body?: string;
  submitName: string;
  submitValue: string;
}

/**
 * The message form of a page, or `scope` inside it (`#replyBox` on a message's page). Null when the
 * page has none: the course's Messages tool is off, or the portal does not let students write.
 */
export function parseMessageForm(html: string, pageUrl: string, scope?: string): MessageForm | null {
  const $ = cheerio.load(html);
  const root = scope ? $(scope) : $.root();
  const form = root
    .find("form")
    .filter((_, f) => /message_submit\.php/i.test($(f).attr("action") ?? ""))
    .first();
  if (!form.length) return null;
  const action = absUrl(pageUrl, form.attr("action"));
  if (!action) return null;

  const fields: Record<string, string> = {};
  form.find("input[type='hidden'][name]").each((_, el) => {
    const name = $(el).attr("name")!;
    // A personal message's single preset recipient is chosen again by the caller
    if (name === "recipients" || name === "recipients[]") return;
    fields[name] = $(el).attr("value") ?? "";
  });

  const recipients: MessageForm["recipients"] = [];
  form.find("select[name='recipients[]'] option").each((_, el) => {
    const o = $(el);
    const id = (o.attr("value") ?? "").trim();
    if (!/^_?\d+$/.test(id) || o.attr("disabled") !== undefined) return;
    if (recipients.some((r) => r.id === id)) return;
    const name = o.text().replace(/\s+/g, " ").trim();
    recipients.push({ id, name: name || id, ...(id.startsWith("_") ? { group: true } : {}), selected: o.attr("selected") !== undefined });
  });

  const courses: MessageForm["courses"] = [];
  form.find("select[name='course'] option").each((_, el) => {
    const code = ($(el).attr("value") ?? "").trim();
    if (!code || code === "-1") return;
    courses.push({ code, title: $(el).text().replace(/\s+/g, " ").trim() });
  });

  const submit = form.find("[type='submit'][name], button[name='submit']").first();
  const title = form.find("input[name='message_title']").attr("value");
  const body = form.find("textarea[name='body']").text();
  return {
    action,
    fields,
    recipients,
    courses,
    ...(title !== undefined ? { title } : {}),
    ...(body ? { body } : {}),
    submitName: submit.attr("name") || "submit",
    submitValue: submit.attr("value") || submit.text().trim() || "Αποστολή",
  };
}

/**
 * `load_recipients.php`'s answer for one course: `{ "<user id>": "Surname Name (username)",
 * "_<group id>": "Group" }`. Anything else (a login page, an error) gives null.
 */
export function parseMessageRecipientsJson(text: string): MessageRecipient[] | null {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return Array.isArray(data) && data.length === 0 ? [] : null;
  const out: MessageRecipient[] = [];
  for (const [id, label] of Object.entries(data as Record<string, unknown>)) {
    if (!/^_?\d+$/.test(id) || typeof label !== "string") continue;
    const name = cheerio.load(`<i>${label}</i>`)("i").text().replace(/\s+/g, " ").trim();
    out.push({ id, name: name || id, ...(id.startsWith("_") ? { group: true } : {}) });
  }
  return out;
}

/**
 * The alert eClass shows after a form (its `Session::flash` message), if any. A message that went out
 * but whose email copy failed for some recipients comes back as a "warning".
 */
export function parseFlashMessage(html: string): { kind: "success" | "error" | "warning" | "info"; text: string } | undefined {
  const $ = cheerio.load(html);
  const el = $(".alert-success, .alert-danger, .alert-warning, .alert-info").first();
  const text = el.text().replace(/\s+/g, " ").trim();
  if (!text) return undefined;
  const kind = el.hasClass("alert-success")
    ? "success"
    : el.hasClass("alert-danger")
      ? "error"
      : el.hasClass("alert-warning")
        ? "warning"
        : "info";
  return { kind, text };
}

/** The student's plain text as the HTML eClass stores: paragraphs, line breaks, nothing else. */
export function plainTextToMessageHtml(text: string): string {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  return text
    .replace(/\r\n?/g, "\n")
    .trim()
    .split(/\n{2,}/)
    .map((p) => `<p>${esc(p).replace(/\n/g, "<br>")}</p>`)
    .join("");
}

/* ------------------------------------------------------------------ */
/* Documents (`/modules/document/index.php?course=CODE&openDir=/...`)  */
/* ------------------------------------------------------------------ */

export interface ParsedDocumentsPage {
  nodes: DocNode[];
  /** Native eClass "download whole folder as zip" URL, if present on the page. */
  dirZipUrl?: string;
}

export function parseDocumentsHtml(html: string, pageUrl: string): ParsedDocumentsPage {
  const $ = cheerio.load(html);
  const nodes: DocNode[] = [];

  // Native folder-zip link next to the breadcrumb
  let dirZipUrl: string | undefined;
  $("a[href*='download=']").each((_, a) => {
    if ($(a).closest("#document_table").length === 0) {
      dirZipUrl = absUrl(pageUrl, $(a).attr("href"));
      return false;
    }
    return undefined;
  });

  $("#document_table tbody tr").each((_, tr) => {
    const row = $(tr);
    if (row.find("td").length < 3) return;

    const cb = row.find("input[type='checkbox'][filepath]");
    const fileCell = row.find("td.fileURL-th").first();
    const link = (fileCell.length ? fileCell : row).find("a.fileURL-link, a.fileModal, a[href*='openDir='], a[href*='/file.php/']").first();
    if (!link.length) return;

    const name = link.text().replace(/\s+/g, " ").trim();
    if (!name) return;

    const href = link.attr("href") || "";
    const openDirMatch = href.match(/[?&]openDir=([^&#]+)/);
    const isDir =
      cb.attr("isdir") === "1" ||
      cb.attr("isDir") === "1" ||
      row.find(".fa-folder, .fa-folder-open").length > 0 ||
      Boolean(openDirMatch);

    const pathFromCb = cb.attr("filepath");
    const path = pathFromCb || (openDirMatch ? decodeURIComponent(openDirMatch[1]) : `/${name}`);

    const hiddenDownload = fileCell.find("input[type='hidden'][value*='download=']").attr("value");
    const cmdDownload = row.find("a[href*='download=']").attr("href");
    const downloadUrl = absUrl(pageUrl, hiddenDownload || cmdDownload || (!isDir ? href : undefined));
    const ext = isDir ? undefined : fileExtension([/\/file\.php\//.test(href) ? href : undefined, pathFromCb, hiddenDownload, cmdDownload], iconText(row.find(FILE_ICON).first()));

    const tds = row.find("td");
    const sizeText = tds.eq(tds.length - 3).text();
    const dateText = tds.eq(tds.length - 2).attr("title") || tds.eq(tds.length - 2).text();

    nodes.push({
      path,
      name,
      isDir,
      size: isDir ? undefined : parseFileSize(sizeText),
      date: dateText?.trim() ? parseEclassDate(dateText) : undefined,
      downloadUrl,
      ...(ext ? { ext } : {}),
    });
  });

  return { nodes, dirZipUrl };
}

/* ------------------------------------------------------------------ */
/* Assignments (`/modules/work/index.php?course=CODE`)                 */
/* ------------------------------------------------------------------ */

export function parseAssignmentsHtml(
  html: string,
  pageUrl: string,
  courseCode: string,
  courseTitle?: string,
): Assignment[] {
  const $ = cheerio.load(html);
  const out: Assignment[] = [];

  $("table[id^='assignment_table'] tbody tr, table.table-default tbody tr").each((_, tr) => {
    const tds = $(tr).find("td");
    if (tds.length < 4) return;

    const titleLink = tds.eq(0).find("a[href*='id=']").first();
    const title = (titleLink.text() || tds.eq(0).clone().children().remove().end().text()).replace(/\s+/g, " ").trim();
    if (!title) return;

    const href = titleLink.attr("href") || "";
    // A row without a link is an assignment that takes no submissions yet ("έναρξη στις …"). Its id
    // can still be in the row's e-portfolio button; failing that the id stays a placeholder, which
    // the course route swaps for the calendar feed's id (see reconcileAssignmentIds)
    const rowHtml = $(tr).html() ?? "";
    const id =
      href.match(/[?&]id=(\d+)/)?.[1] ||
      (titleLink.length ? undefined : rowHtml.match(/[?&;]rid=(\d+)|modal_work_(\d+)/)?.slice(1).find(Boolean)) ||
      `${courseCode}-${out.length + 1}`;
    const url = absUrl(pageUrl, href);

    const fullDeadlineCellText = tds.eq(1).text().replace(/\s+/g, " ").trim();
    const isExpired = /έχει λήξει|expired/i.test(fullDeadlineCellText);

    const deadlineCell = tds.eq(1).clone();
    deadlineCell.find("div, small").remove();
    let deadlineRaw = deadlineCell.text().replace(/\s+/g, " ").trim();
    // Some eClass themes wrap the date itself in a <div>: take the date from the whole cell then
    if (!/\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}/.test(deadlineRaw)) {
      const m = fullDeadlineCellText.match(/\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}(?:[\s,]+\d{1,2}:\d{2}(?::\d{2})?(?:\s*[πμ]\.?\s?μ\.?)?)?/i);
      if (m) deadlineRaw = m[0];
    }
    // Only a real date counts: text like "2 ημέρες" would otherwise parse as "now" and the deadline would vanish
    const greekMonth = Object.keys(GREEK_MONTHS).some((p) => deadlineRaw.toLowerCase().includes(p));
    // eClass writes a deadline of yesterday, today or tomorrow as a word ("χθες - 11:59 μ.μ."). Without
    // it, an assignment the day after its deadline had "no date", was dropped as expired, and its
    // hand-in could never be checked
    const relativeDay = relativeDayOffset(deadlineRaw.toLowerCase()) !== undefined && /\d{1,2}:\d{2}/.test(deadlineRaw);
    const hasDeadline =
      (/\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}/.test(deadlineRaw) || (greekMonth && /\d{4}/.test(deadlineRaw)) || relativeDay) &&
      !/χωρίς|no deadline|δεν υπάρχει|έχει λήξει/i.test(deadlineRaw);

    // Skip assignments that are marked expired without a valid date
    if (isExpired && !hasDeadline) return;

    const submitted = tds.eq(2).find(".fa-check, .fa-check-circle").length > 0;
    const gradeRaw = tds.eq(3).text().replace(/\s+/g, " ").trim();
    const grade = gradeRaw && gradeRaw !== "-" ? gradeRaw : undefined;

    // "έναρξη στις: 5 Δεκεμβρίου 2026 …" under the deadline of an assignment not open yet
    let opensAt: string | undefined;
    if (!titleLink.length) {
      tds
        .eq(1)
        .find("div, small")
        .each((_, el) => {
          const text = $(el).text().replace(/\s+/g, " ").trim();
          const m = text.match(/(?:έναρξη|start)[^:]*:\s*(.+)$/i);
          if (!m) return undefined;
          const raw = m[1];
          const month = Object.keys(GREEK_MONTHS).some((p) => raw.toLowerCase().includes(p));
          if (/\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}/.test(raw) || (month && /\d{4}/.test(raw))) opensAt = parseEclassDate(raw);
          return false;
        });
    }

    out.push({
      id: `${courseCode}:${id}`,
      courseCode,
      courseTitle,
      title,
      deadline: hasDeadline ? parseEclassDate(deadlineRaw) : undefined,
      submitted,
      grade,
      url,
      ...(opensAt ? { opensAt } : {}),
    });
  });

  return out;
}

/* ------------------------------------------------------------------ */
/* Assignment deadlines from the personal calendar (`/main/calendar_data.php`) */
/* ------------------------------------------------------------------ */

/**
 * The JSON the personal calendar loads (`main/calendar_data.php?from=<ms>&to=<ms>`, Open eClass
 * 4.2.1 to 4.4.3, `Calendar_Events::bootstrap_events`). Assignment deadlines of every enrolled
 * course come as `event_type: "assignment"` with the assignment id, the course code, the deadline
 * in epoch ms and the title "<course title>: <assignment title>" (HTML-escaped).
 *
 * The page has no course context, so eClass writes no usage hit for it: this is how myClass
 * learns about deadlines without "visiting" every course. It carries no submission state.
 */
export function parseCalendarDeadlines(
  json: string,
  pageUrl: string,
  courseTitles: Record<string, string[]>,
): Assignment[] {
  let data: { result?: Array<Record<string, unknown>> };
  try {
    data = JSON.parse(json) as typeof data;
  } catch {
    return [];
  }
  const decode = (s: string) => cheerio.load(`<div>${s}</div>`)("div").text().replace(/\s+/g, " ").trim();
  const out: Assignment[] = [];
  for (const ev of data.result ?? []) {
    if (ev.event_type !== "assignment") continue;
    const id = String(ev.id ?? "").trim();
    const courseCode = typeof ev.course === "string" ? decode(ev.course) : "";
    const start = Number(ev.start);
    if (!id || !courseCode || !Number.isFinite(start)) continue;
    const full = decode(String(ev.title ?? ""));
    // Take the course title off the front; a course title may itself contain ": "
    const known = courseTitles[courseCode.toUpperCase()] ?? [];
    const prefix = known.find((t) => t && full.startsWith(`${t}: `));
    const title = prefix ? full.slice(prefix.length + 2) : full.includes(": ") ? full.slice(full.indexOf(": ") + 2) : full;
    out.push({
      id: `${courseCode}:${id}`,
      courseCode,
      // Last entry is the title myClass shows (the first may be eClass' raw one)
      courseTitle: known[known.length - 1],
      title: title || full,
      deadline: new Date(start).toISOString(),
      // Unknown here; callers keep the last state seen on the course's own assignment page
      submitted: false,
      url: absUrl(pageUrl, typeof ev.url === "string" ? ev.url : `/modules/work/index.php?course=${encodeURIComponent(courseCode)}&id=${id}`),
    });
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Course catalog (`/modules/auth/courses.php`)                        */
/* ------------------------------------------------------------------ */

export interface FacultyLink {
  fc: number;
  name: string;
  /** The folder's eClass code, shown after its name ("(TOUREM)"); course codes start with it. */
  code?: string;
}

/** "(TOUREM-PMS)" next to a folder link -> "TOUREM-PMS". */
function facultyCodeNear(link: ReturnType<cheerio.CheerioAPI>): string | undefined {
  const text = link.nextAll("span, small").first().text().replace(/\s+/g, " ").trim();
  return text.match(/^\(([\p{L}\p{N}_.-]{1,40})\)$/u)?.[1];
}

export interface ParsedCatalogPage {
  courses: CatalogCourse[];
  facultyIds: number[];
  /** Sub-faculties listed on this page (departments, programmes, semesters, ...). */
  childFaculties: FacultyLink[];
  /** Breadcrumb ancestors of the current faculty (root first). */
  ancestorFaculties: FacultyLink[];
  /** Name of the faculty this page shows (last breadcrumb element), if any. */
  currentFacultyName?: string;
  csrfToken?: string;
}

export function parseCatalogHtml(html: string): ParsedCatalogPage {
  const $ = cheerio.load(html);
  const courses: CatalogCourse[] = [];
  const facultyIds = new Set<number>();

  const csrfToken = $("input[name='token']").first().attr("value") || undefined;

  // Extract Open eClass 4.x inline `var courses = {"151":["TMA117",2], ...};` map
  const jsCourseMap = new Map<number, { code: string; accessLevel: number }>();
  const jsMatch = html.match(/var\s+courses\s*=\s*(\{[\s\S]*?\})\s*;/);
  if (jsMatch?.[1]) {
    try {
      const parsed = JSON.parse(jsMatch[1]) as Record<string, [string, number]>;
      for (const [cidKey, tuple] of Object.entries(parsed)) {
        const cidNum = Number(cidKey);
        if (!Number.isNaN(cidNum) && Array.isArray(tuple) && typeof tuple[0] === "string") {
          jsCourseMap.set(cidNum, { code: tuple[0], accessLevel: Number(tuple[1] ?? 2) });
        }
      }
    } catch {
      /* ignore malformed inline script */
    }
  }

  const childFaculties: FacultyLink[] = [];
  const ancestorFaculties: FacultyLink[] = [];
  let currentFacultyName: string | undefined;
  const fcOf = (href?: string) => {
    const m = (href || "").match(/courses\.php\?(?:[^"'#]*&)?fc=(\d+)/);
    return m ? Number(m[1]) : undefined;
  };

  $("a[href*='courses.php?fc=']").each((_, a) => {
    const fc = fcOf($(a).attr("href"));
    if (fc !== undefined) facultyIds.add(fc);
  });

  // Breadcrumb: `<li class="list-group-item-action"><a fc=53>Uni</a> » <a fc=57>School</a> » Current</li>`
  let crumb = $("li.list-group-item-action, ol.breadcrumb, .breadcrumb")
    .filter((_, el) => $(el).find("a[href*='courses.php?fc=']").length > 0 && $(el).text().includes("»"))
    .first();
  // 4.4: a heading labelled as the category trail, `<h2 aria-label="Διαδρομή πλοήγησης …"><a fc=116>Uni</a>
  // » <span aria-current='Current'>Current</span></h2>`; a top folder has no links in it at all
  let crumbCurrent: string | undefined;
  if (!crumb.length) {
    const TRAIL_LABEL = /πλοήγησ|navigation|breadcrumb/i;
    // The heading (a top folder's has just its name); other labelled elements only with a trail in them
    crumb = $("h1, h2, h3, h4")
      .filter((_, el) => TRAIL_LABEL.test($(el).attr("aria-label") ?? ""))
      .first();
    if (!crumb.length) {
      crumb = $("nav, div")
        .filter((_, el) => TRAIL_LABEL.test($(el).attr("aria-label") ?? ""))
        .filter((_, el) => $(el).find("a[href*='courses.php?fc=']").length > 0 && $(el).text().includes("»"))
        .first();
    }
    const current = crumb.find("[aria-current]").first();
    crumbCurrent = current.length ? current.text().replace(/\s+/g, " ").trim() || undefined : undefined;
  }
  if (crumb.length) {
    crumb.find("a[href*='courses.php?fc=']").each((_, a) => {
      const fc = fcOf($(a).attr("href"));
      const name = $(a).text().replace(/\s+/g, " ").trim();
      if (fc !== undefined && name) ancestorFaculties.push({ fc, name });
    });
    const tail = crumbCurrent ?? crumb.text().split("»").pop()?.replace(/\s+/g, " ").trim();
    if (tail && !ancestorFaculties.some((f) => f.name === tail)) currentFacultyName = tail;
  }
  const ancestorIds = new Set(ancestorFaculties.map((f) => f.fc));

  $("li.list-group-item.element").each((_, li) => {
    const item = $(li);
    // Sub-faculty rows look like course rows but link to `courses.php?fc=N`
    const facultyLink = item.find("a[href*='courses.php?fc=']").first();
    if (facultyLink.length && item.find("input[name='selectCourse[]'], a[href*='/courses/']").length === 0) {
      const fc = fcOf(facultyLink.attr("href"));
      const name = facultyLink.text().replace(/\s+/g, " ").trim();
      if (fc !== undefined && name && !ancestorIds.has(fc) && !childFaculties.some((f) => f.fc === fc)) {
        const code = facultyCodeNear(facultyLink);
        childFaculties.push(code ? { fc, name, code } : { fc, name });
      }
      return;
    }
    // 4.4 writes a folder without courses as its name in a span, not a link (hierarchy.class.php,
    // `textIfEmpty`: "0 διαθέσιμα μαθήματα"): a folder, never a course
    if (item.hasClass("category-element") || item.find(".fa-folder-tree").length > 0) return;
    const cb = item.find("input[name='selectCourse[]']");
    const change = item.find("input[name='changeCourse[]']");
    const spanIdMatch = item.find("span[id^='cid']").attr("id")?.match(/^cid(\d+)$/);
    const cidStr = cb.attr("value") || change.attr("value") || spanIdMatch?.[1];
    const numericId = cidStr ? Number(cidStr) : undefined;

    const titleEl = item.find("a.TextBold, span.TextBold").first();
    const title = titleEl.text().replace(/\s+/g, " ").trim();
    if (!title) return;

    const href = titleEl.attr("href") || "";
    const codeFromHref = href.match(/\/courses\/([^/?#]+)/)?.[1];
    const infoHref = item.find("a[href*='info_course.php?c=']").attr("href") || "";
    const codeFromInfo = infoHref.match(/[?&]c=([^&#]+)/)?.[1];
    const metaHref = item.find("a[href*='showMetadata']").attr("href") || "";
    const codeFromMeta = metaHref.match(/showMetadata\(["']([^"']+)["']\)/)?.[1];
    const jsEntry = numericId !== undefined ? jsCourseMap.get(numericId) : undefined;

    const publicCodeText = titleEl.next("small").text().replace(/[()]/g, "").trim();

    const rawRealCode = jsEntry?.code || codeFromHref || codeFromInfo || codeFromMeta;
    const code = rawRealCode
      ? decodeURIComponent(rawRealCode)
      : publicCodeText || (numericId ? `CID${numericId}` : title);
    const publicCode = publicCodeText || code;

    const professor = item.find("small.vsmall-text").first().text().replace(/\s+/g, " ").trim() || undefined;
    const enrolled =
      cb.attr("checked") !== undefined ||
      item.find("i.fa-user, i.fa-check.Success-200-cl").length > 0;

    const hasPasswordInput =
      numericId !== undefined && item.find(`input[name='pass${numericId}']`).length > 0;
    const isRegClosed =
      cb.hasClass("reg_closed") ||
      jsEntry?.accessLevel === 0 ||
      (cb.length === 0 && !enrolled) ||
      (cb.attr("disabled") !== undefined && !enrolled && !hasPasswordInput);

    // A password course still takes registrations: the student types the course's code
    const needsPassword = !enrolled && (hasPasswordInput || (item.find(".fa-lock").length > 0 && !cb.hasClass("reg_closed")));
    const locked = isRegClosed && !needsPassword;

    courses.push({
      code,
      publicCode,
      title,
      professor,
      numericId,
      enrolled,
      locked,
      ...(needsPassword ? { needsPassword } : {}),
    });
  });

  // Older themes list sub-faculties as plain links outside `.element` rows
  if (childFaculties.length === 0) {
    $("#main a[href*='courses.php?fc='], .main-container a[href*='courses.php?fc=']").each((_, a) => {
      if (crumb.length && $(a).closest(crumb).length) return;
      const fc = fcOf($(a).attr("href"));
      const name = $(a).text().replace(/\s+/g, " ").trim();
      if (fc === undefined || !name || ancestorIds.has(fc) || childFaculties.some((f) => f.fc === fc)) return;
      childFaculties.push({ fc, name });
    });
  }

  return {
    courses,
    facultyIds: [...facultyIds],
    childFaculties,
    ancestorFaculties,
    currentFacultyName,
    csrfToken,
  };
}

/**
 * The top-level faculties of `modules/auth/listfaculties.php` (4.1+) or `listfaculte.php` (3.x):
 * every faculty link (`courses.php?fc=N`, `opencourses.php?fc=N` on 3.x) outside the breadcrumb.
 */
export function parseFacultyList(html: string): FacultyLink[] {
  const $ = cheerio.load(html);
  const out: FacultyLink[] = [];
  $("a[href*='courses.php?fc=']").each((_, a) => {
    if ($(a).closest(".breadcrumb, ol.breadcrumb, nav[aria-label='breadcrumb']").length) return;
    const fc = Number(($(a).attr("href") || "").match(/courses\.php\?(?:[^"'#]*&)?fc=(\d+)/)?.[1]);
    const name = $(a).text().replace(/\s+/g, " ").trim();
    if (!Number.isInteger(fc) || !name || out.some((f) => f.fc === fc)) return;
    const code = facultyCodeNear($(a));
    out.push(code ? { fc, name, code } : { fc, name });
  });
  return out;
}

/** Extracts user display name from a logged-in eClass page header/profile. */
export function parseUserDisplayName(html: string): string | undefined {
  const $ = cheerio.load(html);
  const candidates = [
    $("h4.username-text").first().text(),
    $(".user-name, .username, .profile-name, #dropdownMenuLink .text-truncate").first().text(),
    $("h3.text-center.mt-3").first().text(),
    $("a[href*='display_profile.php']").first().text(),
  ];
  for (const c of candidates) {
    const clean = c?.replace(/\s+/g, " ").trim();
    if (!clean || clean.length < 2 || clean.length > 80) continue;
    if (/^(το προφίλ μου|my profile|προφίλ|profile|αποσύνδεση|logout)$/i.test(clean)) continue;
    return clean;
  }
  return undefined;
}

/* ------------------------------------------------------------------ */
/* Session state detection                                             */
/* ------------------------------------------------------------------ */

/** True when an eClass response is the login page / SSO form instead of the requested content. */
export function isLoggedOutPage(url: string, html: string): boolean {
  if (/login_form\.php|\/cas\/login|:\/\/sso\.|\/idp\/|\/Shibboleth\.sso/i.test(url)) return true;
  // Keycloak sign-in / login actions, Shibboleth IdP profiles, HMU's own SSO
  if (/\/realms\/[^/]+\/(?:protocol\/openid-connect|login-actions)\//i.test(url)) return true;
  if (/\/idp\/profile\//i.test(url) || /:\/\/auth\.hmu\.gr\//i.test(url)) return true;
  if (html.includes("jumbotron-login")) return true;
  // Open eClass 3.x home page sign-in box
  if (/<form\b[^>]*\baction=["'][^"']*\?login_page=1/i.test(html) && /<input\b[^>]*\btype=["']?password/i.test(html)) return true;
  // A visible username + password field. Catalog pages also carry hidden uname/pass inputs on
  // "guest access" buttons of courses that allow guests, which are not a login page.
  const visibleField = (name: string) =>
    (html.match(new RegExp(`<input\\b[^>]*\\bname=["']${name}["'][^>]*>`, "gi")) ?? []).some(
      (tag) => !/\btype=["']?hidden/i.test(tag),
    );
  if (visibleField("uname") && visibleField("pass")) return true;
  // Mobile API answers for an expired/absent session
  const trimmed = html.trim();
  if (trimmed === "EXPIRED" || trimmed === "FAILED") return true;
  return false;
}

/** True when a university web application firewall blocked the request. */
export function isFirewallBlock(status: number, html: string): boolean {
  return (
    (status === 403 || status === 406 || status === 429) &&
    /web application firewall|request rejected|access denied|transfer is blocked/i.test(html)
  );
}

/* ------------------------------------------------------------------ */
/* Course home: available tools / modules                              */
/* ------------------------------------------------------------------ */

export interface CourseToolLink {
  /** Module id from the URL, e.g. "document", "work", "forum", "exercise", "gradebook". */
  id: string;
  name: string;
  url: string;
}

const SKIPPED_TOOL_IDS =
  /^(course_info|course_tools|usage|admin|course_home|create_course|user|course_metadata|course_description_edit|contact|help|auth|search|abuse_report|notifications|mobile)$/;

/** Extracts the course's enabled tools (left menu of `/courses/CODE/`). */
export function parseCourseTools(html: string, pageUrl: string, courseCode: string): CourseToolLink[] {
  const $ = cheerio.load(html);
  const out = new Map<string, CourseToolLink>();
  const enc = encodeURIComponent(courseCode);
  $("a[href*='/modules/']").each((_, a) => {
    const href = ($(a).attr("href") || "").replace(/&amp;/g, "&");
    if (!href.includes(`course=${courseCode}`) && !href.includes(`course=${enc}`)) return;
    const m = href.match(/\/modules\/([a-z_]+)\//i);
    if (!m) return;
    const id = m[1].toLowerCase();
    if (SKIPPED_TOOL_IDS.test(id)) return;
    // Per-item links (a single announcement, a folder, …) are not tool entry points
    if (/[?&](id|edit|delete|choice|an_id|mid|openDir|download|showQuota|eid|topic|forum)=/.test(href)) return;
    const name = ($(a).text().replace(/\s+/g, " ").trim() || $(a).attr("title")?.trim() || id).slice(0, 60);
    if (!name || out.has(id)) return;
    const url = absUrl(pageUrl, href);
    if (url) out.set(id, { id, name, url });
  });
  return [...out.values()];
}

/* ------------------------------------------------------------------ */
/* Assignment detail & submission                                      */
/* ------------------------------------------------------------------ */

export interface ParsedAssignmentDetail {
  title?: string;
  descriptionHtml: string;
  attachments: { name: string; url: string }[];
  /** The files the student handed in (eClass links them as `?get=<submission id>`, without `file_type`). */
  submittedFiles: { name: string; url: string }[];
  canSubmit: boolean;
  submissionType: "file" | "text" | "none";
  maxFiles: number;
  formAction?: string;
  hiddenFields: Record<string, string>;
  /** Text describing the student's existing submission (file name, date, grade), if any. */
  existingSubmission?: string;
  /** Flash message rendered on the page (e.g. after a submission). */
  flashMessage?: { kind: "success" | "error" | "info"; text: string };
}

/**
 * A link to a file the student handed in: `work/index.php?…&get=<submission id>` (also through a course
 * unit's `view.php?res_type=assignment`). The teacher's own file carries `file_type=1`, feedback `getcomment=`.
 */
export function isOwnSubmissionLink(href: string): boolean {
  let u: URL;
  try {
    u = new URL(href.replace(/&amp;/g, "&"), "https://x.invalid/");
  } catch {
    return false;
  }
  if (!/\/modules\/(work\/index|units\/view)\.php$/.test(u.pathname)) return false;
  return /^\d+$/.test(u.searchParams.get("get") ?? "") && u.searchParams.get("file_type") !== "1";
}

/** Changes the address of every link in a piece of HTML (`to` returns the new one, or undefined to keep it). */
export function rewriteHtmlLinks(html: string, to: (href: string) => string | undefined): string {
  if (!html) return html;
  const $ = cheerio.load(`<div id="__links">${html}</div>`);
  $("#__links a[href]").each((_, a) => {
    const next = to($(a).attr("href") ?? "");
    if (next) $(a).attr("href", next);
  });
  return $("#__links").html() ?? html;
}

export function parseAssignmentDetailHtml(html: string, pageUrl: string): ParsedAssignmentDetail {
  const $ = cheerio.load(html);
  const form = $("form#submit_assignment_form, form[enctype='multipart/form-data']:has(input[name='work_submit'])").first();
  const hiddenFields: Record<string, string> = {};
  form.find("input[type='hidden']").each((_, el) => {
    const name = $(el).attr("name");
    // `on_behalf_of` is teacher-only; `work_submit` is added explicitly on submit
    if (name && name !== "on_behalf_of" && name !== "work_submit") hiddenFields[name] = $(el).attr("value") ?? "";
  });

  const formHtml = form.html() ?? "";
  const hasTextEditor = form.find("textarea[name='submission_text'], #submission_text").length > 0;
  const hasFile = form.find("#uppy, input[type='file']").length > 0 || /userfile/.test(formHtml);
  const limitMatch = form.find("label[for='userfile']").text().match(/(\d+)\s*$/);
  const maxFiles = limitMatch ? Number(limitMatch[1]) : form.find("input[type='file'][multiple]").length ? 5 : 1;

  // Assignment description + teacher-provided files live in cards of the main column
  const main = $("#main, .main-container").first();
  const scope = main.length ? main : $("body");

  // Links stay relative on eClass ("/modules/work/…"): in the app they would point at myClass itself
  scope.find("a[href]").each((_, a) => {
    const url = absUrl(pageUrl, $(a).attr("href"));
    if (url) $(a).attr("href", url);
  });
  scope.find("img[src]").each((_, img) => {
    const url = absUrl(pageUrl, $(img).attr("src"));
    if (url) $(img).attr("src", url);
  });

  const attachments: { name: string; url: string }[] = [];
  const submittedFiles: { name: string; url: string }[] = [];
  scope.find("a[href*='get='], a[href*='getcomment='], a[href*='download='], a[href*='file.php'], a[href*='get_file']").each((_, a) => {
    if ($(a).closest("form").length) return;
    const url = absUrl(pageUrl, $(a).attr("href"));
    const name = $(a).text().replace(/\s+/g, " ").trim();
    if (!url || !name) return;
    const list = isOwnSubmissionLink(url) ? submittedFiles : attachments;
    if (!list.some((x) => x.url === url)) list.push({ name, url });
  });

  const descParts: string[] = [];
  scope.find(".card").each((_, card) => {
    const c = $(card);
    if (c.closest("form").length || c.find("form").length) return;
    if (c.parents(".card").length) return;
    // The box with the student's own hand-in is shown by the app on its own (its files open in the app)
    if (c.find("a[href]").toArray().some((a) => isOwnSubmissionLink($(a).attr("href") ?? ""))) return;
    const body = c.find(".card-body").first();
    const part = (body.length ? body : c).html()?.trim();
    if (part && stripHtml(part).length > 0) descParts.push(part);
  });

  let existingSubmission: string | undefined;
  scope.find(".card, table").each((_, el) => {
    if (existingSubmission) return;
    const text = $(el).text().replace(/\s+/g, " ").trim();
    if (/(έχετε ήδη υποβάλει|Υποβλήθηκε|Ημερομηνία αποστολής|Your submission|already submitted|Date of submission)/i.test(text)) {
      existingSubmission = text.slice(0, 400);
    }
  });

  const alertEl = scope.find(".alert-success, .alert-danger, .alert-warning, .alert-info").first();
  const flashText = alertEl.text().replace(/\s+/g, " ").trim();
  const flashMessage = flashText
    ? {
        kind: alertEl.hasClass("alert-success")
          ? ("success" as const)
          : alertEl.hasClass("alert-danger") || alertEl.hasClass("alert-warning")
            ? ("error" as const)
            : ("info" as const),
        text: flashText.slice(0, 400),
      }
    : undefined;

  return {
    // The page's own title field first: on 4.4 the page heading is the course ("Μάθημα : …")
    title:
      ($("#assignment_title").first().text() || $("h1, .action-bar-title, .page-title").first().text()).replace(/\s+/g, " ").trim() ||
      undefined,
    descriptionHtml: descParts.slice(0, 3).join("<hr/>"),
    attachments: attachments.slice(0, 20),
    submittedFiles: submittedFiles.slice(0, 20),
    canSubmit: form.length > 0,
    submissionType: form.length === 0 ? "none" : hasTextEditor && !hasFile ? "text" : "file",
    maxFiles: Math.max(1, Math.min(20, maxFiles || 1)),
    formAction: form.length ? absUrl(pageUrl, form.attr("action") || pageUrl) : undefined,
    hiddenFields,
    existingSubmission,
    flashMessage,
  };
}

/* ------------------------------------------------------------------ */
/* Semester inference from free text (faculty names, course titles)    */
/* ------------------------------------------------------------------ */

const GREEK_SEMESTER_LETTERS: Record<string, number> = {
  α: 1, β: 2, γ: 3, δ: 4, ε: 5, στ: 6, ζ: 7, η: 8, θ: 9, ι: 10,
};

/** Returns 1..10 when text clearly names a semester ("Α' Εξάμηνο", "5ο εξάμηνο", "Semester 3"). */
export function semesterFromText(text: string): number | undefined {
  const s = text.toLowerCase();
  const num =
    s.match(/(\d{1,2})\s*(?:ο|o|ου|th|st|nd|rd)?\s*(?:εξάμηνο|εξαμηνο|εξ\.|semester)/i) ||
    s.match(/semester\s*(\d{1,2})/i);
  if (num) {
    const n = Number(num[1]);
    if (n >= 1 && n <= 10) return n;
  }
  const letter = s.match(/(?:^|[\s(])(στ|[αβγδεζηθι])\s*['΄’]?\s*(?:εξάμηνο|εξαμηνο)/i);
  if (letter) return GREEK_SEMESTER_LETTERS[letter[1].toLowerCase()];
  return undefined;
}
