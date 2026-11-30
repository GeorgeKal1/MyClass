/*
 * Open eClass 3.x pages a student sees (Ionian University 3.16.1, ASPETE 3.16.4), rebuilt from the
 * upstream templates at tag Release_3.16.4 (main/my_courses.php, modules/auth/courses.php +
 * Hierarchy::getFullPath / buildDepartmentChildrenNavigationHtml, modules/document/index.php,
 * modules/work/index.php show_student_assignments / show_submission_form,
 * modules/announcements/myannouncements.php, modules/message/ajax_handler.php,
 * modules/usage/usage.lib.php get_user_details). Names and codes are made up.
 */

const BASE = "https://eclass.aspete.gr";

export const MY_COURSES_3X = `<!DOCTYPE html><html><body><div id="content">
<div class='table-responsive'>
  <table class='table-default'>
    <thead class='list-header'><th>Μάθημα</th><th class='text-center'><span class='fa fa-gears'></span></th></thead>
    <tbody>
      <tr class=''>
        <td><strong><a href='${BASE}/courses/ASP101/'>Παιδαγωγική Ψυχολογία</a></strong> (ΠΑΙΔ-101)
          <div><small>Γ. Παπαδόπουλος</small></div></td>
        <td class='text-center'>
          <a href='course_favorite.php?course=ASP101&amp;fav=1&amp;from_ext_view=1'><span class='fa fa-bookmark-o'></span></a> &nbsp;
          <a href='${BASE}/main/unregcours.php?cid=211&amp;uid=4567' title='Απεγγραφή'><span class='fa fa-minus-circle'></span></a>
        </td>
      </tr>
      <tr class='not_visible'>
        <td><strong><a href='${BASE}/courses/ASP205/'>Διδακτική της Πληροφορικής</a></strong> (ΠΛΗ-205)
          <div><small>Μ. Νικολάου</small></div></td>
        <td class='text-center'><a href='${BASE}/main/unregcours.php?cid=318&amp;uid=4567'><span class='fa fa-minus-circle'></span></a></td>
      </tr>
    </tbody>
  </table>
</div></div></body></html>`;

export const CATALOG_3X = `<!DOCTYPE html><html><body><div id="content">
<form action='/modules/auth/courses.php' method='post'>
<ul class='list-group'>
  <li class='list-group-item list-header'><a name='top'></a>Σχολή: <a href='/modules/auth/courses.php?fc=1'>ΑΣΠΑΙΤΕ</a> » <a href='/modules/auth/courses.php?fc=4'>Σχολή Παιδαγωγικής</a> » Τμήμα Εκπαιδευτικών Ηλεκτρολόγων </li>
  <li class='list-group-item'><div class='table_td_header'><a href='courses.php?fc=9'>Α' Εξάμηνο</a>&nbsp;(Α)<small>&nbsp;&nbsp;-&nbsp;&nbsp;12&nbsp;μαθήματα</small></div></li>
  <li class='list-group-item'><div class='table_td_header'><a href='courses.php?fc=10'>Μαθήματα Επιλογής</a><small>&nbsp;&nbsp;-&nbsp;&nbsp;5&nbsp;μαθήματα</small></div></li>
</ul></form>
<div class='table-responsive'><table class='table-default'>
  <tr class='list-header'><th width='50' align='center'>Εγγραφή</th><th>Κωδικός</th><th width='220'>Εκπαιδευτής</th><th width='30' align='center'>Τύπος</th></tr>
  <tr><td align='center'><input type='checkbox' name='selectCourse[]' value='211' checked='checked' /></td>
    <input type='hidden' name='changeCourse[]' value='211'>
    <td><span id='cid211'><a href='/courses/ASP101/'>Παιδαγωγική Ψυχολογία</a></span> (ΠΑΙΔ-101)  </td>
    <td>Γ. Παπαδόπουλος</td><td class='text-center'><span class='fa fa-unlock'></span></td></tr>
  <tr><td align='center'><input type='checkbox' name='selectCourse[]' value='412' /></td>
    <input type='hidden' name='changeCourse[]' value='412'>
    <td><span id='cid412'><a href='/courses/ASP312/'>Ηλεκτρικά Κυκλώματα</a></span> (ΗΛΕ-312)  </td>
    <td>Κ. Ιωάννου</td><td class='text-center'><span class='fa fa-pencil'></span></td></tr>
  <tr><td align='center'><input type='checkbox' name='selectCourse[]' value='413' /></td>
    <input type='hidden' name='changeCourse[]' value='413'>
    <td><span id='cid413'><a href='/courses/ASP313/'>Ψηφιακά Συστήματα</a></span> (ΗΛΕ-313) <br />Κωδικός: <input type='password' name='pass413' autocomplete='off' /> </td>
    <td>Α. Γεωργίου</td><td class='text-center'><span class='fa fa-lock'></span></td></tr>
  <tr><td align='center'><input type='checkbox' name='selectCourse[]' value='414' disabled class="reg_closed" /></td>
    <input type='hidden' name='changeCourse[]' value='414'>
    <td><span id='cid414'>Κλειστό Μάθημα</span> (ΗΛΕ-399)<br><small><em><a href='../contact/index.php?course_id=414'>Αίτημα εγγραφής</a></em></small></td>
    <td>Β. Δημητρίου</td><td class='text-center'><span class='fa fa-lock'></span></td></tr>
</table></div>
<script type='text/javascript'>$(course_list_init);
var themeimg = '/template/default/img';
var courses = {"211":["ASP101",2],"412":["ASP312",2],"413":["ASP313",1],"414":["ASP399",0]};
</script><input type='hidden' name='token' value='CSRF-3X' />
</div></body></html>`;

export const DOCUMENTS_3X = `<!DOCTYPE html><html><body><div id="content">
<div><a href='/modules/document/index.php?course=ASP101&amp;openDir=/'>Αρχικός κατάλογος</a>&nbsp;&nbsp;<a href='/modules/document/index.php?course=ASP101&amp;download=/' title='Λήψη καταλόγου'><span class='fa fa-download'></span></a></div>
<table class='table-default'>
  <tr class='list-header'><th></th><th>Τύπος</th><th>Όνομα</th><th>Μέγεθος</th><th>Ημερομηνία</th><th></th></tr>
  <tr class="visible">
    <td class='text-center checkbox_td hide'><input type='checkbox' isDir='1' filepath='/5f1a2b3c' cbid='31' value='31'></td>
    <td class='text-center'><span class='fa fa-folder'></span></td>
    <td><input type='hidden' value='/modules/document/index.php?course=ASP101&amp;download=/5f1a2b3c'><a href='/modules/document/index.php?course=ASP101&amp;openDir=/5f1a2b3c'>Διαλέξεις</a></td>
    <td>&nbsp;</td><td class='center'>12/10/2026</td>
    <td class='text-center'><a href='/modules/document/index.php?course=ASP101&amp;download=/5f1a2b3c'><span class='fa fa-download'></span></a></td>
  </tr>
  <tr class="visible">
    <td class='text-center checkbox_td hide'><input type='checkbox' isDir='0' filepath='/6a7b8c9d.pdf' cbid='32' value='32'></td>
    <td class='text-center'><span class='fa fa-file-pdf-o'></span></td>
    <td><input type='hidden' value='/modules/document/index.php?course=ASP101&amp;download=/6a7b8c9d.pdf'><a href='/modules/document/file.php/ASP101/%CE%9F%CE%B4%CE%B7%CE%B3%CF%8C%CF%82.pdf' class='fileURL' target='_blank'>Οδηγός Μαθήματος.pdf</a>
      <br><span class='comment text-muted'><small>Το περίγραμμα</small></span></td>
    <td>420.5 KB</td><td title='15/10/2026, 10:19 π.μ.'>15/10/2026</td>
    <td class='text-center'><a href='/modules/document/index.php?course=ASP101&amp;download=/6a7b8c9d.pdf'><span class='fa fa-download'></span></a></td>
  </tr>
</table></div></body></html>`;

/** Built for a fixed "now" of 2026-11-24 (the test passes it). */
export const ASSIGNMENTS_3X = `<!DOCTYPE html><html><body><div id="content">
<div class='table-responsive'>
  <table id='assignment_table' class='table-default'>
    <thead><tr class='list-header'><th style='width:45%'>Τίτλος</th><th class='text-center' style='width:25%'>Προθεσμία υποβολής</th><th class='text-center'>Υποβλήθηκε</th><th class='text-center'>Βαθμός</th></tr></thead>
    <tbody>
      <tr class=''><td><a href='/modules/work/index.php?course=ASP101&amp;id=71'>Εργασία 1: Μελέτη περίπτωσης</a></td>
        <td class='text-center' data-sort='1'>Πέμπτη 27 Νοεμβρίου 2026 στις 11:55 μ.μ.<br>(<small>Απομένουν 3 ημέρες</small>)</td>
        <td class='text-center'><i class='fa fa-square-o'></i><br></td><td class='text-center'></td></tr>
      <tr class=''><td><a href='/modules/work/index.php?course=ASP101&amp;id=72'>Εργασία 2: Σχέδιο μαθήματος</a></td>
        <td class='text-center' data-sort='2'>αύριο στις 9:00 π.μ.<br>(<small>Απομένουν 14 ώρες</small>)</td>
        <td class='text-center'><i class='fa fa-square-o'></i><br></td><td class='text-center'></td></tr>
      <tr class=''><td><a href='/modules/work/index.php?course=ASP101&amp;id=70'>Εργασία 0: Παρουσίαση</a></td>
        <td class='text-center' data-sort='3'>Δευτέρα 2 Νοεμβρίου 2026 στις 11:59 μ.μ.<br>(<small><span class='text-danger'>έχει λήξει</span></small>)</td>
        <td class='text-center'><i class='fa fa-check-square-o'></i><br></td><td class='text-center'><div>8.5</div></td></tr>
      <tr class=''><td><a href='/modules/work/index.php?course=ASP101&amp;id=69'>Ανοιχτή εργασία</a></td>
        <td class='text-center' data-sort='4'>Χωρίς προθεσμία</td>
        <td class='text-center'><i class='fa fa-square-o'></i><br></td><td class='text-center'></td></tr>
    </tbody>
  </table>
</div></div></body></html>`;

export const ASSIGNMENT_DETAIL_3X = `<!DOCTYPE html><html><body><div id="content">
<div class='row'><div class='col-xs-12'><div class='action-bar-title'>Εργασία 1: Μελέτη περίπτωσης</div></div></div>
<div class='panel panel-default'><div class='panel-body'>
  <div class='row'><div class='col-sm-3'><strong>Περιγραφή:</strong></div><div class='col-sm-9'><p>Γράψτε μια μελέτη περίπτωσης 1500 λέξεων.</p></div></div>
  <div class='row'><div class='col-sm-3'><strong>Αρχείο:</strong></div><div class='col-sm-9'><a href='/modules/work/index.php?course=ASP101&amp;get=71&amp;file_type=1'>odigies.pdf</a></div></div>
</div></div>
<div class='form-wrapper'>
  <form class='form-horizontal' enctype='multipart/form-data' action='/modules/work/index.php?course=ASP101' method='post'>
    <input type='hidden' name='id' value='71' />
    <fieldset>
      <div class='form-group'><label for='userfile' class='col-sm-2 control-label'>Αρχείο:</label>
        <div class='col-sm-10'><input type='file' name='userfile' id='userfile'></div></div>
      <div class='form-group'><label for='stud_comments' class='col-sm-2 control-label'>Σχόλια:</label>
        <div class='col-sm-10'><textarea class='form-control' name='stud_comments' id='stud_comments' rows='5'></textarea></div></div>
      <div class='form-group'><div class='col-sm-10 col-sm-offset-2'>
        <input class='btn btn-primary' type='submit' name='work_submit' value='Υποβολή' />&nbsp;&nbsp;</div></div>
    </fieldset>
  </form>
</div></div></body></html>`;

export const MY_ANNOUNCEMENTS_3X = {
  aaData: [
    {
      "0": `<div class='table_td'>
              <div class='table_td_header clearfix'>
                  <a href='/modules/announcements/?course=ASP101&an_id=5501'>Αλλαγή αίθουσας</a>
              </div>
              <small class='text-grey'>Παιδαγωγική Ψυχολογία</small>
              <div class='table_td_body' data-id='5501'><p>Το μάθημα της Πέμπτης γίνεται στην Α2.</p></div>
              </div>`,
      "1": "χθες στις 7:47 μ.μ.",
    },
  ],
};

export const INBOX_3X = {
  aaData: [
    {
      DT_RowId: 9001,
      "0": `<i class='fa fa-envelope' title='Ώρες γραφείου' /></i>&nbsp;&nbsp;<b><a href='inbox.php?mid=9001'>Ώρες γραφείου</a></b>`,
      "1": `<b><a class="outtabs" href="index.php?course=ASP101">Παιδαγωγική Ψυχολογία</a></b>`,
      "2": `<a href='/main/profile/display_profile.php?id=12' class='outtabs'>Γ. Παπαδόπουλος</a>`,
      "3": "17/11/26, 10:19 π.μ.",
      "4": `<a href='javascript:void(0)' class='delete_in' data-id='9001'><span class='fa fa-times text-danger'></span></a>`,
    },
  ],
};

/** get_user_details: [day, course title, tool title, hits, seconds], the same as 4.x. */
export const USAGE_3X = [
  ["2026-11-16", "Παιδαγωγική Ψυχολογία", "Έγγραφα", "3", "1500"],
  ["2026-11-17", "Παιδαγωγική Ψυχολογία", "Εργασίες", "1", "900"],
];

export const LISTFACULTE_3X = `<!DOCTYPE html><html><body><div id="content">
<div class='row'><div class='col-xs-12'><div class='list-group'>
  <a href='#' class='list-group-item list-header'><b>Σχολή</b></a>
  <li class='list-group-item'><div class='table_td_header'><a href='opencourses.php?fc=4'>Σχολή Παιδαγωγικής και Τεχνολογικής Εκπαίδευσης</a>&nbsp;(ΣΠΤΕ)<small>&nbsp;&nbsp;-&nbsp;&nbsp;210&nbsp;μαθήματα</small></div></li>
  <li class='list-group-item'><div class='table_td_header'><a href='opencourses.php?fc=5'>Παιδαγωγικό Τμήμα</a><small>&nbsp;&nbsp;-&nbsp;&nbsp;80&nbsp;μαθήματα</small></div></li>
</div></div></div></div></body></html>`;
