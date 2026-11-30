import type { CatalogCourse, DepartmentInfo, University } from "@myclass/shared";
import type { UserRecord } from "../../store.js";
import type { AcademicYearBounds } from "../unipi-curriculum.js";

/** Semester fields of a course (all undefined = ungrouped). */
export interface SemesterFields {
  semester: string | undefined;
  semesterIndex: number | undefined;
  semesterFolder: string | undefined;
}

export interface SemesterContext {
  deptId?: string;
  publicCode?: string;
  postgraduate?: boolean;
}

export type CatalogRow = CatalogCourse & { facultyPath: string[] };

/** What a profile's catalog builder may use from the connector. */
export interface CatalogContext {
  user: UserRecord;
  /** Crawls a faculty subtree of `courses.php` on one portal (hit-free pages only). */
  crawl(portalBase: string, rootFc: number | undefined, opts: { maxDepth: number; maxPages: number; skipFc?: number[] }): Promise<CatalogRow[]>;
  /** "[Α] - (ΨΣ-014) - Λογική" -> plain title, public code and semester (through the profile's `semesterFor`). */
  tidyTitle<T extends { code: string; title: string; publicCode?: string }>(
    c: T,
    hints?: string[],
    ctx?: SemesterContext,
  ): { title: string; publicCode?: string } & SemesterFields;
  /** Remembers which portal a course lives on. */
  notePortal(code: string, portalBase: string): void;
}

/** Text the assistant's system prompt and catalog tool use for this university. */
export interface AssistantText {
  /** First line of the system prompt. */
  intro: string;
  /** ", <department> (department id …)" after the student's name, or "". */
  departmentSuffix: string;
  /** "- eClass portals: …" */
  portalsLine: string;
  /** Description of the search_catalog tool. */
  catalogTool: string;
  /** Description of search_catalog's departmentId parameter. */
  catalogDepartmentId: string;
}

/**
 * Everything that differs between universities. The University of Piraeus has its own (department
 * detection from the username, four portals, curated semesters and study guides); every other
 * university gets the generic one built from its registry entry.
 */
export interface UniversityProfile {
  university: University;
  /** Ordered portal base URLs for a student; the first one must accept the sign-in. */
  portalsForUser(username: string, chosenDepartmentId?: string): string[];
  /** The departments whose catalog the student can browse. */
  departments(user: UserRecord): DepartmentInfo[];
  /** Department guessed from the username, where the university's usernames say it. */
  detectDepartment(username: string): string | undefined;
  /**
   * eClass faculty codes a username may name, most likely first ("tourem24001" -> ["tourem"]),
   * matched against the live faculty tree. Empty when usernames say nothing (or, for UniPi, when
   * `detectDepartment` already knows).
   */
  departmentCodesForUsername(username: string): string[];
  /** The department whose catalog the student browses ("" = none chosen yet). */
  userDepartmentId(user: UserRecord): string;
  /** Display name of a department id. */
  departmentName(user: UserRecord, deptId: string): string | undefined;
  isDepartmentId(id: string): boolean;
  /** The department whose catalog holds a course code, where the code itself says so. */
  departmentForCode(query: string): string | undefined;
  /** The student still has to pick a department (no username-based detection). */
  needsDepartment(user: UserRecord): boolean;
  semesterFor(code: string, title: string, hints?: string[], ctx?: SemesterContext): SemesterFields;
  /** Best guess of the portal a course lives on before any listing has said so. */
  resolvePortalForCourse(code: string): string;
  /** Academic-year boundaries used to hide last year's items. */
  academicYearBounds(now?: Date): AcademicYearBounds;
  /** Catalog of one department, every source portal merged. */
  fetchCatalog(ctx: CatalogContext, departmentId: string): Promise<CatalogCourse[]>;
  /** A catalog page of `portalBase` that carries the CSRF token course_submit.php needs. */
  csrfPageFor(portalBase: string, user: UserRecord): string;
  /** Placeholder / test course codes that are never shown. */
  excludedCourseCodes: ReadonlySet<string>;
  /** Enrolled courses without a semester in their title take the one their catalog folder gave them. */
  useCatalogSemesters: boolean;
  assistant(user: UserRecord): AssistantText;
}
