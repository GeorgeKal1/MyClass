import * as cheerio from "cheerio";
import type { Assignment, CatalogCourse, Course } from "@myclass/shared";
import {
  absUrl,
  FILE_ICON,
  fileExtension,
  iconText,
  parseAnnouncementsAjax,
  parseAssignmentDetailHtml,
  parseAssignmentsHtml,
  parseCatalogHtml,
  parseDocumentsHtml,
  parseEclassDate,
  parseFileSize,
  parseInboxAjax,
  parseMyCoursesHtml,
  stripHtml,
  type FacultyLink,
  type ParsedAssignmentDetail,
  type ParsedCatalogPage,
  type ParsedDocumentsPage,
  type ParsedMyCourses,
} from "./parsers.js";

/*
 * Open eClass 3.x pages (Ionian University 3.16.1, ASPETE 3.16.4), rebuilt from the upstream
 * templates at tag Release_3.16.4: Bootstrap 3 tables (`table.table-default`) instead of 4.x cards,
 * `unregcours.php?cid=&uid=` links, catalog rows in a table, Font Awesome 4 icons. Pages whose
 * output is the same as 4.x (announcements and inbox AJAX, calendar feed, usage JSON) use the 4.x
 * parsers. Which set a portal gets comes from its `platform@version` (midentity.php).
 */

const clean = (s: string) => s.replace(/\s+/g, " ").trim();

/** `main/my_courses.php` 3.x: one table row per course, the unenrol link carries cid and uid. */
export function parseMyCoursesHtml3x(html: string): ParsedMyCourses {
  const $ = cheerio.load(html);
  const byCode = new Map<string, Course>();
  let uid: number | undefined;
  $("table.table-default tr").each((_, tr) => {
    const row = $(tr);
    const link = row.find("td a[href*='/courses/']").first();
    const code = link.attr("href")?.match(/\/courses\/([^/?#]+)/)?.[1];
    if (!code) return;
    const decoded = decodeURIComponent(code);
    const cell = link.closest("td");
    const title = clean(link.text()) || decoded;
    const publicCode = clean(cell.clone().children().remove().end().text()).match(/^\(([^()]+)\)/)?.[1]?.trim();
    const professor = clean(cell.find("div small").first().text()) || undefined;
    const unreg = row.find("a[href*='unregcours.php']").attr("href") || "";
    const cid = Number(unreg.match(/[?&]cid=(\d+)/)?.[1]) || undefined;
    const u = Number(unreg.match(/[?&](?:amp;)?uid=(\d+)/)?.[1]) || undefined;
    if (u) uid = u;
    if (!byCode.has(decoded)) {
      byCode.set(decoded, { code: decoded, title, publicCode: publicCode || decoded, professor, numericId: cid, enrolled: true });
    }
  });
  if (byCode.size === 0) return parseMyCoursesHtml(html);
  return { courses: [...byCode.values()], uid };
}

/**
 * `modules/auth/courses.php?fc=N` 3.x: breadcrumb in `li.list-header` ("Σχολή: A » B » C"),
 * sub-faculties as `li.list-group-item` links, courses as rows of `table.table-default`.
 */
export function parseCatalogHtml3x(html: string): ParsedCatalogPage {
  const $ = cheerio.load(html);
  const csrfToken = $("input[name='token']").first().attr("value") || undefined;

  const jsCourseMap = new Map<number, { code: string; accessLevel: number }>();
  const jsMatch = html.match(/var\s+courses\s*=\s*(\{[\s\S]*?\})\s*;/);
  if (jsMatch?.[1]) {
    try {
      for (const [k, t] of Object.entries(JSON.parse(jsMatch[1]) as Record<string, [string, number]>)) {
        if (Array.isArray(t) && typeof t[0] === "string") jsCourseMap.set(Number(k), { code: t[0], accessLevel: Number(t[1] ?? 2) });
      }
    } catch {
      /* malformed inline script */
    }
  }

  const fcOf = (href?: string) => {
    const m = (href || "").match(/courses\.php\?(?:[^"'#]*&)?fc=(\d+)/);
    return m ? Number(m[1]) : undefined;
  };

  const ancestorFaculties: FacultyLink[] = [];
  let currentFacultyName: string | undefined;
  const crumb = $("li.list-header").filter((_, el) => $(el).text().includes("»")).first();
  if (crumb.length) {
    crumb.find("a[href*='courses.php?fc=']").each((_, a) => {
      const fc = fcOf($(a).attr("href"));
      const name = clean($(a).text());
      if (fc !== undefined && name) ancestorFaculties.push({ fc, name });
    });
    const tail = clean(crumb.text().split("»").pop() ?? "");
    if (tail) currentFacultyName = tail;
  } else {
    // At a root there is no "»": the header is "Σχολή: <name>"
    const header = clean($("li.list-header").first().text());
    const m = header.match(/:\s*(.+)$/);
    if (m && !/[»]/.test(m[1])) currentFacultyName = m[1].trim();
  }
  const ancestorIds = new Set(ancestorFaculties.map((f) => f.fc));

  const childFaculties: FacultyLink[] = [];
  $("li.list-group-item a[href*='courses.php?fc=']").each((_, a) => {
    if ($(a).closest("li.list-header").length) return;
    const fc = fcOf($(a).attr("href"));
    const name = clean($(a).text());
    if (fc === undefined || !name || ancestorIds.has(fc) || childFaculties.some((f) => f.fc === fc)) return;
    childFaculties.push({ fc, name });
  });

  const courses: CatalogCourse[] = [];
  $("table.table-default tr").each((_, tr) => {
    const row = $(tr);
    const tds = row.find("td");
    if (tds.length < 3) return;
    const cb = row.find("input[name='selectCourse[]']");
    const span = row.find("span[id^='cid']").first();
    const cid = Number(cb.attr("value") || span.attr("id")?.replace(/^cid/, "")) || undefined;
    const link = span.find("a[href*='/courses/']").first();
    const title = clean(span.text());
    if (!title) return;
    const jsEntry = cid !== undefined ? jsCourseMap.get(cid) : undefined;
    const codeFromHref = link.attr("href")?.match(/\/courses\/([^/?#]+)/)?.[1];
    const titleCell = span.closest("td");
    const publicCode = clean(titleCell.clone().find("span, br, small, input, a").remove().end().text()).match(/\(([^()]+)\)/)?.[1]?.trim();
    const rawCode = jsEntry?.code || (codeFromHref ? decodeURIComponent(codeFromHref) : undefined);
    const code = rawCode || publicCode || (cid ? `CID${cid}` : title);
    const professor = clean(tds.eq(tds.length - 2).text()) || undefined;
    const enrolled = cb.attr("checked") !== undefined || row.find("i.fa-user").length > 0;
    const hasPassword = cid !== undefined && row.find(`input[name='pass${cid}']`).length > 0;
    const closed = cb.hasClass("reg_closed") || jsEntry?.accessLevel === 0 || (cb.length === 0 && !enrolled);
    const needsPassword = !enrolled && hasPassword;
    courses.push({
      code,
      publicCode: publicCode || code,
      title,
      professor,
      numericId: cid,
      enrolled,
      locked: closed && !needsPassword,
      ...(needsPassword ? { needsPassword } : {}),
    });
  });

  // Root pages list the top-level faculties like listfaculte.php does
  if (childFaculties.length === 0 && courses.length === 0) {
    const fromList = parseCatalogHtml(html).childFaculties;
    childFaculties.push(...fromList.filter((f) => !ancestorIds.has(f.fc)));
  }

  return {
    courses,
    facultyIds: [...new Set([...ancestorFaculties, ...childFaculties].map((f) => f.fc))],
    childFaculties,
    ancestorFaculties,
    currentFacultyName,
    csrfToken,
  };
}

/** `modules/document/index.php` 3.x: the same row layout as 4.x in `table.table-default`, no #document_table. */
export function parseDocumentsHtml3x(html: string, pageUrl: string): ParsedDocumentsPage {
  if (html.includes("document_table")) return parseDocumentsHtml(html, pageUrl);
  const $ = cheerio.load(html);
  let dirZipUrl: string | undefined;
  $("a[href*='download=']").each((_, a) => {
    if ($(a).closest("table.table-default").length === 0) {
      dirZipUrl = absUrl(pageUrl, $(a).attr("href"));
      return false;
    }
    return undefined;
  });
  const nodes: ParsedDocumentsPage["nodes"] = [];
  $("table.table-default tr").each((_, tr) => {
    const row = $(tr);
    const tds = row.find("td");
    if (tds.length < 4) return;
    const cb = row.find("input[type='checkbox'][filepath]");
    const link = row.find("a[href*='openDir='], a[href*='/file.php/'], a[href*='file.php?']").first();
    const name = clean(link.text());
    if (!link.length || !name) return;
    const href = link.attr("href") || "";
    const openDir = href.match(/[?&]openDir=([^&#]+)/);
    const isDir = cb.attr("isdir") === "1" || cb.attr("isDir") === "1" || row.find(".fa-folder, .fa-folder-o").length > 0 || Boolean(openDir);
    const path = cb.attr("filepath") || (openDir ? decodeURIComponent(openDir[1]) : `/${name}`);
    const hidden = row.find("input[type='hidden'][value*='download=']").attr("value");
    const iconDownload = row.find("a[href*='download=']").attr("href");
    const sizeText = tds.eq(tds.length - 3).text();
    const dateText = tds.eq(tds.length - 2).attr("title") || tds.eq(tds.length - 2).text();
    const ext = isDir
      ? undefined
      : fileExtension([/\/file\.php\//.test(href) ? href : undefined, cb.attr("filepath"), hidden, iconDownload], iconText(row.find(FILE_ICON).first()));
    nodes.push({
      path,
      name,
      isDir,
      size: isDir ? undefined : parseFileSize(sizeText),
      date: dateText.trim() ? parseEclassDate(dateText) : undefined,
      downloadUrl: absUrl(pageUrl, hidden || iconDownload || (!isDir ? href : undefined)),
      ...(ext ? { ext } : {}),
    });
  });
  return { nodes, dirZipUrl };
}

/** "αύριο στις 11:55 μ.μ." / "μεθαύριο …": ICU's relative dates of 3.x, as a dd-mm-yyyy date eClass' parser reads. */
function absoluteRelativeDay(text: string, now: Date): string {
  const lower = text.toLowerCase();
  const offset = lower.includes("μεθαύριο") ? 2 : lower.includes("αύριο") ? 1 : 0;
  if (!offset) return text;
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
  const time = lower.match(/(\d{1,2}):(\d{2})\s*([πμ]\.?\s?μ\.?)?/);
  return `${d.getDate()}-${d.getMonth() + 1}-${d.getFullYear()}${time ? ` ${time[0]}` : ""}`;
}

/**
 * `modules/work/index.php?course=` 3.x: the same columns as 4.x, but a hand-in shows as
 * `fa-check-square-o` and deadlines are ICU full dates ("Πέμπτη 27 Νοεμβρίου 2026 στις 11:55 μ.μ.",
 * "αύριο στις …").
 */
export function parseAssignmentsHtml3x(html: string, pageUrl: string, courseCode: string, courseTitle?: string, now = new Date()): Assignment[] {
  const $ = cheerio.load(html);
  // Normalise to what the 4.x parser understands: a check icon, and absolute dates
  $("i.fa-check-square-o, i.fa-check-square").addClass("fa-check");
  $("table#assignment_table tbody tr td:nth-child(2), table.table-default tbody tr td:nth-child(2)").each((_, td) => {
    const cell = $(td);
    const text = cell.clone().children("small, br").remove().end().text();
    if (/αύριο|μεθαύριο/i.test(text)) cell.text(absoluteRelativeDay(text, now));
    else cell.find("small").remove();
    cell.text(cell.text().replace(/\(\s*\)/g, "").replace(/\s+στις\s+/i, ", "));
  });
  return parseAssignmentsHtml($.html(), pageUrl, courseCode, courseTitle);
}

export interface ParsedAssignmentDetail3x extends ParsedAssignmentDetail {
  /** Name of the file input: 3.x uses `userfile` for one file and `userfile[]` for several. */
  fileField?: string;
}

/** Assignment page 3.x: Bootstrap 3 panels instead of cards; one-file assignments post `userfile`. */
export function parseAssignmentDetailHtml3x(html: string, pageUrl: string): ParsedAssignmentDetail3x {
  const $ = cheerio.load(html);
  // The 4.x parser reads the description from cards; 3.x draws the same boxes as panels
  $(".panel").addClass("card");
  $(".panel-body").addClass("card-body");
  const parsed = parseAssignmentDetailHtml($.html(), pageUrl);
  const fileInput = $("form[enctype='multipart/form-data']:has(input[name='work_submit']) input[type='file']").first();
  const fileField = fileInput.attr("name") || undefined;
  // The teacher's file: `?course=…&get=<assignment id>&file_type=1`
  const attachments = [...parsed.attachments];
  $("a[href*='get='][href*='file_type=1']").each((_, a) => {
    if ($(a).closest("form").length) return;
    const url = absUrl(pageUrl, $(a).attr("href"));
    const name = clean($(a).text());
    if (url && name && !attachments.some((x) => x.url === url)) attachments.push({ name, url });
  });
  return {
    ...parsed,
    attachments: attachments.slice(0, 20),
    fileField,
    maxFiles: fileField === "userfile" ? 1 : parsed.maxFiles,
    title: parsed.title ? stripHtml(parsed.title) : parsed.title,
  };
}

/** The parsers one portal needs, chosen by its Open eClass release. */
export interface ParserSet {
  release: 3 | 4;
  myCourses: (html: string) => ParsedMyCourses;
  catalog: (html: string) => ParsedCatalogPage;
  documents: (html: string, pageUrl: string) => ParsedDocumentsPage;
  assignments: (html: string, pageUrl: string, courseCode: string, courseTitle?: string) => Assignment[];
  assignmentDetail: (html: string, pageUrl: string) => ParsedAssignmentDetail3x;
  announcements: typeof parseAnnouncementsAjax;
  inbox: typeof parseInboxAjax;
  /** listfaculties.php from 4.1 on, listfaculte.php before. */
  facultyListPage: string;
}

const V4: ParserSet = {
  release: 4,
  myCourses: parseMyCoursesHtml,
  catalog: parseCatalogHtml,
  documents: parseDocumentsHtml,
  assignments: parseAssignmentsHtml,
  assignmentDetail: parseAssignmentDetailHtml,
  announcements: parseAnnouncementsAjax,
  inbox: parseInboxAjax,
  facultyListPage: "listfaculties.php",
};

const V3: ParserSet = {
  release: 3,
  myCourses: parseMyCoursesHtml3x,
  catalog: parseCatalogHtml3x,
  documents: parseDocumentsHtml3x,
  assignments: (html, pageUrl, code, title) => parseAssignmentsHtml3x(html, pageUrl, code, title),
  assignmentDetail: parseAssignmentDetailHtml3x,
  announcements: parseAnnouncementsAjax,
  inbox: parseInboxAjax,
  facultyListPage: "listfaculte.php",
};

/** `release` as major + minor / 100 (4.04, 3.16; see releaseNumber); unknown releases get the 4.x parsers. */
export function parsersFor(release: number | undefined): ParserSet {
  if (release !== undefined && release < 4) return V3;
  // listfaculties.php came with 4.1
  if (release !== undefined && release < 4.01) return { ...V4, facultyListPage: "listfaculte.php" };
  return V4;
}
