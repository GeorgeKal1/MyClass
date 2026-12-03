import { describe, expect, it } from "vitest";
import { parseFlashMessage, parseMessageForm, parseMessageRecipientsJson, plainTextToMessageHtml } from "../src/eclass/parsers.js";
import { eclassHitFor } from "../src/eclass/request-origin.js";

const base = "https://eclass.example.gr";

// The shape of Open eClass 4.x's compose page inside a course (modules/message/index.php?course=X&upload=1&type=cm)
const COURSE_COMPOSE = `
<form class='form-horizontal' role='form' method='post' action='message_submit.php?course=TMA117' enctype='multipart/form-data' onsubmit='return checkForm(this)'>
  <input id='titleid' type='text' class='form-control' value='Φοιτητής' disabled>
  <select name='recipients[]' multiple='multiple' class='form-control' id='select-recipients'>
    <option value='12'>ΠΑΠΑΔΟΠΟΥΛΟΣ ΓΙΩΡΓΟΣ (gpap)</option>
    <option value='12'>ΠΑΠΑΔΟΠΟΥΛΟΣ ΓΙΩΡΓΟΣ (gpap)</option>
    <option value = '_7'>Ομάδα Α</option>
    <option value='_8' disabled>Άδεια ομάδα</option>
  </select>
  <input type='text' name='message_title' id='message_title_id'>
  <textarea name='body' id='body'></textarea>
  <input type='file' name='file' id='file_ID'>
  <input type='hidden' name='MAX_FILE_SIZE' value='100000000'>
  <input id='send_mail_id' type='checkbox' name='mailing' value='1' checked />
  <button class='submitAdminBtn' type='submit' name='submit' value='Αποστολή'>Αποστολή</button>
  <input type='hidden' name='token' value='abc123'>
</form>`;

describe("message forms", () => {
  it("reads a course's compose page: address, token, the people and groups it offers", () => {
    const form = parseMessageForm(COURSE_COMPOSE, `${base}/modules/message/index.php?course=TMA117&upload=1&type=cm`)!;
    expect(form.action).toBe(`${base}/modules/message/message_submit.php?course=TMA117`);
    expect(form.fields).toEqual({ MAX_FILE_SIZE: "100000000", token: "abc123" });
    expect(form.recipients).toEqual([
      { id: "12", name: "ΠΑΠΑΔΟΠΟΥΛΟΣ ΓΙΩΡΓΟΣ (gpap)", selected: false },
      { id: "_7", name: "Ομάδα Α", group: true, selected: false },
    ]);
    expect(form.courses).toEqual([]);
    expect(form).toMatchObject({ submitName: "submit", submitValue: "Αποστολή" });
  });

  it("finds no form on a page without one (Messages switched off)", () => {
    expect(parseMessageForm(`<div class='alert alert-danger'>Δεν επιτρέπεται</div>`, `${base}/modules/message/index.php`)).toBeNull();
  });

  it("reads only the reply box of a message page, not its forward box", () => {
    const page = `
      <div id='replyBox'><form method='post' action='message_submit.php'>
        <input type='hidden' name='token' value='t1'><input type='hidden' name='course' value='TMA117' />
        <select name='recipients[]' multiple><option value='12' selected>ΠΑΠΑΔΟΠΟΥΛΟΣ</option><option value='13'>ΑΛΛΟΣ</option></select>
        <input type='text' name='message_title' value='Re: Εξέταση'>
        <textarea name='body'>&lt;p&gt;Η εξέταση&lt;/p&gt;&lt;hr align='left' width='70%'&gt;&lt;br&gt;&lt;br&gt;</textarea>
        <input type='submit' name='submit' value='Καταχώρηση'>
      </form></div>
      <div id='forwardBox'><form method='post' action='message_submit.php'><input type='hidden' name='token' value='t2'></form></div>`;
    const form = parseMessageForm(page, `${base}/modules/message/inbox.php?mid=5`, "#replyBox")!;
    expect(form.fields).toEqual({ token: "t1", course: "TMA117" });
    expect(form.recipients.filter((r) => r.selected).map((r) => r.id)).toEqual(["12"]);
    expect(form.title).toBe("Re: Εξέταση");
    expect(form.body).toBe("<p>Η εξέταση</p><hr align='left' width='70%'><br><br>");
    expect(form.submitValue).toBe("Καταχώρηση");
  });

  it("reads the course menu of the compose page opened outside a course", () => {
    const page = `<form method='post' action='message_submit.php'>
      <select id='courseselect' name='course'><option value='-1'>Επιλέξτε</option><option value='TMA117'>ΑΝΑΛΥΣΗ Ι</option></select>
      <select name='recipients[]' multiple></select><input type='hidden' name='token' value='t'></form>`;
    expect(parseMessageForm(page, `${base}/modules/message/index.php?upload=1&type=cm`)!.courses).toEqual([{ code: "TMA117", title: "ΑΝΑΛΥΣΗ Ι" }]);
  });
});

describe("load_recipients.php", () => {
  it("turns its id -> name answer into people and groups", () => {
    expect(parseMessageRecipientsJson(`{"12":"ΠΑΠΑΔΟΠΟΥΛΟΣ &amp; ΣΙΑ (gpap)","_7":"Ομάδα Α","x":"no"}`)).toEqual([
      { id: "12", name: "ΠΑΠΑΔΟΠΟΥΛΟΣ & ΣΙΑ (gpap)" },
      { id: "_7", name: "Ομάδα Α", group: true },
    ]);
    // PHP sends an empty array for nobody
    expect(parseMessageRecipientsJson("[]")).toEqual([]);
    expect(parseMessageRecipientsJson("{}")).toEqual([]);
    expect(parseMessageRecipientsJson("<html>login</html>")).toBeNull();
  });
});

describe("what eClass answers and what is sent", () => {
  it("tells success, failure and a sent message whose email copy failed apart", () => {
    expect(parseFlashMessage(`<div class='alert alert-success'>Η αποστολή έγινε</div>`)).toEqual({ kind: "success", text: "Η αποστολή έγινε" });
    expect(parseFlashMessage(`<div class='alert alert-danger'>Δεν επιλέξατε παραλήπτη</div>`)?.kind).toBe("error");
    expect(parseFlashMessage(`<div class='alert alert-warning'>Μη έγκυρο email: x</div>`)?.kind).toBe("warning");
    expect(parseFlashMessage(`<p>nothing</p>`)).toBeUndefined();
  });

  it("sends the student's text as plain paragraphs, never as HTML of their own", () => {
    expect(plainTextToMessageHtml("Γεια σας,\r\nμια ερώτηση.\n\n<script>x</script> & τέλος")).toBe(
      "<p>Γεια σας,<br>μια ερώτηση.</p><p>&lt;script&gt;x&lt;/script&gt; &amp; τέλος</p>",
    );
  });

  it("composing outside a course is not a course visit; inside one it is (the student's own)", () => {
    expect(eclassHitFor(`${base}/modules/message/index.php?upload=1&type=cm`)).toBeNull();
    expect(eclassHitFor(`${base}/modules/message/load_recipients.php`)).toBeNull();
    expect(eclassHitFor(`${base}/modules/message/message_submit.php`)).toBeNull();
    expect(eclassHitFor(`${base}/modules/message/index.php?course=TMA117&upload=1&type=cm`)?.courseCode).toBe("TMA117");
  });
});
