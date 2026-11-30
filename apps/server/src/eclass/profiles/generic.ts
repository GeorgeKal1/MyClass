import type { CatalogCourse, PortalSpec, University } from "@myclass/shared";
import type { UserRecord } from "../../store.js";
import { semesterFromText } from "../parsers.js";
import { curriculumSemesterFrom, isPostgraduatePath, POSTGRAD_INDEX, ELECTIVES_INDEX, type CurriculaMap } from "../unipi-curricula.js";
import { getCurrentAcademicYearBounds, hasPastAcademicYearTag, isPastExamRoom, SEMESTERS, type AcademicYearBounds } from "../unipi-curriculum.js";
import { portalKey } from "../universities.js";
import type { SemesterContext, SemesterFields, UniversityProfile } from "./types.js";

/*
 * Every university other than the University of Piraeus. The department is a folder of the
 * portal's live faculty tree, stored as `settings.faculty` with the department id `${portalId}:${fc}`.
 * Where usernames start with the department's eClass code (Aegean: "tourem24001" and the folder
 * "(TOUREM)"), myClass picks it at sign-in (`detected`); otherwise the student picks it once.
 */

export interface GenericProfileOptions {
  /** Curated curricula by department id (`${portalId}:${fc}`), added per university later. */
  curricula?: CurriculaMap;
  /** Academic-year boundaries, when the university's year does not start on 25 September. */
  academicYearBounds?: (now?: Date) => AcademicYearBounds;
  /**
   * Username prefixes that differ from the department's eClass code (lower-case prefix -> code),
   * tried before the prefix itself.
   */
  usernameCodeAliases?: Record<string, string>;
}

/** Letters then digits ("tourem24001", "icsd21001"): the letters may be a department code. */
const CODED_USERNAME = /^([a-z]{2,12})\d{2,}$/i;

/** Names the department picker saved before it could read 4.4's category trail ("#122"). */
const PLACEHOLDER_NAME = /^#\d+$/;

const DEPT_ID = /^([a-z0-9-]+):(\d+)$/;

/** "main:57" -> the portal and faculty id, when the portal belongs to `uni`. */
export function parseDepartmentId(uni: University, id: string): { portal: PortalSpec; fc: number } | undefined {
  const m = DEPT_ID.exec(id);
  if (!m) return undefined;
  const portal = uni.portals.find((p) => p.id === m[1]);
  return portal ? { portal, fc: Number(m[2]) } : undefined;
}

/** Semester 1..10 named in a title or folder ("Α' Εξάμηνο", "9ο εξάμηνο"), as a SEMESTERS index. */
function semesterIndexFromText(text: string): number | undefined {
  const n = semesterFromText(text);
  if (n === undefined) return undefined;
  if (n <= 8) return n;
  return n === 9 ? 12 : 13; // Θ' and Ι' of five-year programmes
}

/** A catalog folder for electives ("Μαθήματα Επιλογής", "Elective courses"). */
const ELECTIVES_FOLDER = /επιλογ|elective/i;

export function genericProfile(uni: University, opts: GenericProfileOptions = {}): UniversityProfile {
  const primary = uni.portals[0];

  const chosenFaculty = (user: UserRecord) => {
    const f = user.settings.faculty;
    if (!f || f.universityId !== uni.id || PLACEHOLDER_NAME.test(f.name)) return undefined;
    return uni.portals.some((p) => p.id === f.portalId) ? f : undefined;
  };

  const userDepartmentId = (user: UserRecord) => {
    const f = chosenFaculty(user);
    return f ? `${f.portalId}:${f.fc}` : "";
  };

  /**
   * Most specific first: a semester named in the title, the university's curated curriculum (none
   * yet), then the catalog folders the course sits in (nearest first), else ungrouped.
   */
  const semesterFor = (code: string, title: string, hints: string[] = [], ctx: SemesterContext = {}): SemesterFields => {
    const fromFolders = () => {
      for (const h of hints) {
        const idx = semesterIndexFromText(h);
        if (idx !== undefined) return idx;
        if (ELECTIVES_FOLDER.test(h)) return ELECTIVES_INDEX;
      }
      return undefined;
    };
    const idx = ctx.postgraduate
      ? POSTGRAD_INDEX
      : (semesterIndexFromText(title) ??
        (opts.curricula ? curriculumSemesterFrom(opts.curricula, ctx.deptId, { code, publicCode: ctx.publicCode, title }) : undefined) ??
        fromFolders());
    const sem = idx !== undefined ? SEMESTERS[idx] : undefined;
    return sem
      ? // Past the 8th semester courses group under "General & other", like UniPi's; the label stays exact
        { semester: sem.shortLabel, semesterIndex: sem.index >= 12 ? 9 : sem.index, semesterFolder: sem.folder }
      : { semester: undefined, semesterIndex: undefined, semesterFolder: undefined };
  };

  const bounds = opts.academicYearBounds ?? ((now?: Date) => getCurrentAcademicYearBounds(now));

  return {
    university: uni,
    portalsForUser: () => uni.portals.filter((p) => p.status !== "unreachable").map((p) => p.baseUrl),
    departments(user) {
      const f = chosenFaculty(user);
      if (!f) return [];
      const portal = uni.portals.find((p) => p.id === f.portalId);
      return [{ id: `${f.portalId}:${f.fc}`, name: f.name, nameEn: f.name, portalLabel: portal?.label }];
    },
    detectDepartment: () => undefined,
    departmentCodesForUsername(username) {
      const letters = CODED_USERNAME.exec(username.trim())?.[1]?.toLowerCase();
      if (!letters) return [];
      const alias = opts.usernameCodeAliases?.[letters];
      return alias && alias.toLowerCase() !== letters ? [alias, letters] : [letters];
    },
    userDepartmentId,
    departmentName: (user, deptId) => (userDepartmentId(user) === deptId ? chosenFaculty(user)?.name : undefined),
    isDepartmentId: (id) => parseDepartmentId(uni, id) !== undefined,
    departmentForCode: () => undefined,
    needsDepartment: (user) => !chosenFaculty(user),
    semesterFor,
    resolvePortalForCourse: () => primary.baseUrl,
    academicYearBounds: bounds,
    async fetchCatalog(ctx, departmentId) {
      const dept = parseDepartmentId(uni, departmentId);
      if (!dept) return [];
      const base = dept.portal.baseUrl;
      const name = ctx.user.settings.faculty?.fc === dept.fc ? ctx.user.settings.faculty.name : undefined;
      // The department folder fans out into programme -> semester folders, like UniPi's central portal
      const rows = await ctx.crawl(base, dept.fc, { maxDepth: 3, maxPages: 60 });
      const now = new Date();
      const b = bounds(now);
      return rows
        .filter((c) => !hasPastAcademicYearTag(c.title, now, b) && !isPastExamRoom(c.title, now, b))
        .map(({ facultyPath, ...c }) => {
          ctx.notePortal(c.code, base);
          return {
            ...c,
            ...ctx.tidyTitle(c, [...facultyPath].reverse(), { deptId: departmentId, postgraduate: isPostgraduatePath(facultyPath) }),
            departmentId,
            departmentName: name ?? facultyPath[0],
            portal: portalKey(base),
            url: `${base}/courses/${encodeURIComponent(c.code)}/`,
          } satisfies CatalogCourse;
        });
    },
    csrfPageFor(portalBase, user) {
      const f = chosenFaculty(user);
      const portal = uni.portals.find((p) => p.baseUrl === portalBase);
      // The department's own folder lists courses, so it carries the registration token
      return f && portal && f.portalId === portal.id
        ? `${portalBase}/modules/auth/courses.php?fc=${f.fc}`
        : `${portalBase}/modules/auth/courses.php`;
    },
    excludedCourseCodes: new Set<string>(),
    useCatalogSemesters: true,
    assistant(user) {
      const f = chosenFaculty(user);
      const portals = uni.portals.filter((p) => p.status !== "unreachable");
      return {
        intro: `You are myClass, the study assistant inside an app that brings a ${uni.nameEn} (${uni.name}) student's Open eClass into one place.`,
        departmentSuffix: f
          ? `, ${[...(f.path ?? []), f.name].join(" / ")} (department id ${f.portalId}:${f.fc})`
          : ", department not chosen yet (they can pick it in Courses → All or Settings)",
        portalsLine: `- eClass portal${portals.length > 1 ? "s" : ""}: ${portals.map((p) => p.label).join(", ")} (Open eClass ${portals.map((p) => p.version).join(" / ")}).`,
        catalogTool: `Lists or searches the course catalog of the student's ${uni.nameEn} department (all semesters) with course code, title, professor, semester and enrollment status.`,
        catalogDepartmentId: `Optional department id in the form "portal:faculty" (the student's own is ${f ? `${f.portalId}:${f.fc}` : "not chosen yet"}). Defaults to the student's department.`,
      };
    },
  };
}
