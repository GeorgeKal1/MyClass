/*
 * Sign-in pages as each identity provider renders them, rebuilt from the providers' own templates
 * (Apereo CAS 6 casLoginView, Shibboleth IdP v4 login.vm / client-storage-read.vm /
 * attribute-release.vm, Keycloak login.ftl / login-otp.ftl) and Open eClass Release_4.4.3 /
 * Release_3.16.4 main/login_form.php. Session tokens are replaced; nothing here came from a
 * signed-in session.
 */

export const APEREO_LOGIN = `<!DOCTYPE html><html lang="el"><head><title>Central Authentication Service</title></head>
<body><main class="container">
<form method="post" id="fm1" action="login">
  <section class="cas-field"><label for="username">Όνομα χρήστη</label>
    <input class="required" id="username" size="25" tabindex="1" type="text" name="username" autocomplete="off" value=""/></section>
  <section class="cas-field"><label for="password">Κωδικός</label>
    <input class="required" type="password" id="password" size="25" tabindex="2" name="password" autocomplete="off" value=""/></section>
  <input type="hidden" name="execution" value="EXECUTION-TOKEN-1"/>
  <input type="hidden" name="_eventId" value="submit"/>
  <input type="hidden" name="geolocation"/>
  <button class="mdc-button" name="submitBtn" accesskey="l" type="submit">Είσοδος</button>
</form>
</main></body></html>`;

export const APEREO_ERROR = `<!DOCTYPE html><html><body>
<form method="post" id="fm1" action="login">
  <div id="loginErrorsPanel" class="banner banner-danger alert alert-danger"><p>Λανθασμένα στοιχεία.</p></div>
  <div id="msg" class="errors"><span>Invalid credentials.</span></div>
  <input id="username" type="text" name="username" value="student1"/>
  <input type="password" id="password" name="password" value=""/>
  <input type="hidden" name="execution" value="EXECUTION-TOKEN-2"/>
  <input type="hidden" name="_eventId" value="submit"/>
  <button name="submitBtn" type="submit">Είσοδος</button>
</form></body></html>`;

/** Apereo login page that shows a reCAPTCHA widget. */
export const APEREO_CAPTCHA = APEREO_LOGIN.replace(
  `<input type="hidden" name="geolocation"/>`,
  `<input type="hidden" name="geolocation"/><div class="g-recaptcha" data-sitekey="SITEKEY"></div>`,
);

export const SHIB_LOCALSTORAGE = `<!DOCTYPE html><html><head><title>Loading Session Information</title></head>
<body onload="doLoad()">
<noscript><p><strong>Note:</strong> Since your browser does not support JavaScript, you must press the Continue button once to proceed.</p></noscript>
<form name="form1" action="/idp/profile/SAML2/Redirect/SSO?execution=e1s1" method="post">
  <input type="hidden" name="csrf_token" value="_csrf1" />
  <input name="shib_idp_ls_exception.shib_idp_session_ss" type="hidden" />
  <input name="shib_idp_ls_success.shib_idp_session_ss" type="hidden" value="false" />
  <input name="shib_idp_ls_value.shib_idp_session_ss" type="hidden" />
  <input name="shib_idp_ls_supported" type="hidden" />
  <input name="_eventId_proceed" type="hidden" />
  <noscript><input type="submit" value="Continue" /></noscript>
</form>
<script>function doLoad() { var f = document.form1; f.submit(); }</script>
</body></html>`;

/** Shibboleth login form; `action` differs between the SAML2 and the CAS-protocol profile. */
export const shibLogin = (action: string) => `<!DOCTYPE html><html><head><title>Web Login Service</title></head><body>
<div class="wrapper"><div class="container"><main class="content"><div class="column one">
<form action="${action}" method="post">
  <input type="hidden" name="csrf_token" value="_csrf2" />
  <div class="form-element-wrapper"><label for="username">Username</label>
    <input class="form-element form-field" id="username" name="j_username" type="text" value=""></div>
  <div class="form-element-wrapper"><label for="password">Password</label>
    <input class="form-element form-field" id="password" name="j_password" type="password" value=""></div>
  <div class="form-element-wrapper"><input type="checkbox" name="donotcache" value="1" id="donotcache"><label for="donotcache">Do not remember login</label></div>
  <div class="form-element-wrapper"><input id="_shib_idp_revokeConsent" type="checkbox" name="_shib_idp_revokeConsent" value="true">
    <label for="_shib_idp_revokeConsent">Clear prior granting of permission for release of your information to this service.</label></div>
  <div class="form-element-wrapper"><button class="form-element form-button" type="submit" name="_eventId_proceed"
    onClick="this.childNodes[0].nodeValue='Logging in, please wait...'">Login</button></div>
</form>
</div></main></div></div></body></html>`;

export const shibError = (action: string) => `<!DOCTYPE html><html><body>
<form action="${action}" method="post">
  <input type="hidden" name="csrf_token" value="_csrf3" />
  <section><p class="form-element form-error">The password you entered was incorrect.</p></section>
  <input class="form-element form-field" id="username" name="j_username" type="text" value="student1">
  <input class="form-element form-field" id="password" name="j_password" type="password" value="">
  <button class="form-element form-button" type="submit" name="_eventId_proceed">Login</button>
</form></body></html>`;

export const SHIB_CONSENT = `<!DOCTYPE html><html><body>
<form action="/idp/profile/SAML2/Redirect/SSO?execution=e1s4" method="post">
  <input type="hidden" name="csrf_token" value="_csrf4" />
  <p>You are about to access the service: eClass</p>
  <table><tr><td>uid</td><td>student1</td></tr><tr><td>mail</td><td>student1@example.edu</td></tr></table>
  <input id="_shib_idp_doNotRememberConsent" type="radio" name="_shib_idp_consentOptions" value="_shib_idp_doNotRememberConsent">
  <input id="_shib_idp_rememberConsent" type="radio" name="_shib_idp_consentOptions" value="_shib_idp_rememberConsent" checked>
  <input type="hidden" name="_shib_idp_consentIds" value="uid">
  <input type="submit" name="_eventId_AttributeReleaseRejected" value="Reject">
  <input type="submit" name="_eventId_proceed" value="Accept">
</form></body></html>`;

export const samlPost = (acs: string) => `<!DOCTYPE html><html><body onload="document.forms[0].submit()">
<noscript><p><strong>Note:</strong> Since your browser does not support JavaScript, you must press the Continue button once to proceed.</p></noscript>
<form action="${acs}" method="post">
  <input type="hidden" name="RelayState" value="ss:mem:relay1"/>
  <input type="hidden" name="SAMLResponse" value="PHNhbWxwOlJlc3BvbnNlPg=="/>
  <noscript><input type="submit" value="Continue"/></noscript>
</form></body></html>`;

export const KEYCLOAK_ACTION =
  "https://auth.hua.gr/realms/HUA/login-actions/authenticate?session_code=SC1&execution=EX1&client_id=eclass&tab_id=TAB1";

export const KEYCLOAK_LOGIN = `<!DOCTYPE html><html><head><title>Sign in to HUA</title></head><body id="keycloak-bg">
<div id="kc-form"><div id="kc-form-wrapper">
<form id="kc-form-login" onsubmit="login.disabled = true; return true;" action="${KEYCLOAK_ACTION.replace(/&/g, "&amp;")}" method="post">
  <div class="form-group"><label for="username" class="pf-c-form__label pf-c-form__label-text">Username or email</label>
    <input tabindex="1" id="username" class="pf-c-form-control" name="username" value="" type="text" autofocus autocomplete="off" aria-invalid=""/></div>
  <div class="form-group"><label for="password" class="pf-c-form__label pf-c-form__label-text">Password</label>
    <input tabindex="2" id="password" class="pf-c-form-control" name="password" type="password" autocomplete="off" aria-invalid=""/></div>
  <div id="kc-form-buttons" class="form-group">
    <input type="hidden" id="id-hidden-input" name="credentialId"/>
    <input tabindex="4" class="pf-c-button pf-m-primary pf-m-block btn-lg" name="login" id="kc-login" type="submit" value="Sign In"/>
  </div>
</form></div></div></body></html>`;

export const KEYCLOAK_ERROR = `<!DOCTYPE html><html><body>
<form id="kc-form-login" action="https://auth.hua.gr/realms/HUA/login-actions/authenticate?session_code=SC2&amp;execution=EX1&amp;client_id=eclass&amp;tab_id=TAB1" method="post">
  <input tabindex="1" id="username" name="username" value="student1" type="text" aria-invalid="true"/>
  <input tabindex="2" id="password" name="password" type="password" aria-invalid="true"/>
  <span id="input-error" class="pf-c-form__helper-text pf-m-error required kc-feedback-text" aria-live="polite">Invalid username or password.</span>
  <input type="hidden" id="id-hidden-input" name="credentialId"/>
  <input name="login" id="kc-login" type="submit" value="Sign In"/>
</form></body></html>`;

export const KEYCLOAK_OTP = `<!DOCTYPE html><html><body>
<form id="kc-otp-login-form" action="https://auth.hua.gr/realms/HUA/login-actions/authenticate?session_code=SC3&amp;execution=EX2&amp;client_id=eclass&amp;tab_id=TAB1" method="post">
  <label for="otp">One-time code</label>
  <input id="otp" name="otp" autocomplete="off" type="text" class="pf-c-form-control" autofocus aria-invalid=""/>
  <input class="pf-c-button pf-m-primary" name="login" id="kc-login" type="submit" value="Sign In"/>
</form></body></html>`;

/** Open eClass 4.4.3 main/login_form.php: the eClass form, one SSO button, one social button. */
export const eclass44LoginForm = (base: string, ssoPath: string) => `<!DOCTYPE html><html lang="el"><body>
<main id="main" class="col-12 main-section"><div class="row">
<div class='col-12'><div class='form-wrapper form-edit'>
<form class='form-horizontal' role='form' action='${base}/?login_page=1' method='post'>
  <div class='form-group text-start'><label for='username_id' class='form-label'>Όνομα χρήστη</label>
    <input id='username_id' class='login-input w-100' placeholder='&#xf007;' type='text' name='uname' autocomplete='on' /></div>
  <div class='form-group text-start mt-3'><label for='password_id' class='form-label'>Συνθηματικό&nbsp;(password)</label>
    <div class='input-group flex-nowrap'><input id='password_id' class='login-input border-end-0 w-100 mt-0' placeholder='&#xf084;' type='password' name='pass' autocomplete='on'>
    <button tabindex='0' type='button' id='revealPass' class='input-group-text'><i class='fa-solid fa-eye fa-md'></i></button></div></div>
  <input class='btn w-100 login-form-submit mt-5 mb-2' type='submit' name='submit' value='Είσοδος'>
</form></div>
<div class='col-12 text-md-start text-center mt-4'><a class='text-decoration-underline' href='${base}/modules/auth/lostpass.php'>Ξεχάσατε το συνθηματικό σας;</a></div></div>
${
  ssoPath
    ? `<div class='col-12 d-flex justify-content-center align-items-center'><div class='form-wrapper form-edit wrapper-sso w-100'>
  <a class='btn submitAdminBtnDefault sso-btn d-inline-flex' href='${base}/${ssoPath}'>Είσοδος με τον ιδρυματικό λογαριασμό</a></div></div>`
    : ""
}
<a class='btn submitAdminBtnDefault btn-google social-btn m-2 d-inline-flex gap-1' href='${base}/index.php?provider=google'>Google</a>
</div></main></body></html>`;

/** Open eClass 3.16.4 main/login_form.php: a CAS link plus the eClass form. */
export const eclass3LoginForm = (base: string) => `<!DOCTYPE html><html lang="el"><body><div id="main-content"><div class="row">
<div class='col-sm-6'><div class='panel panel-default'><div class='panel-heading'>Ακαδημαϊκή ταυτότητα</div><div class='panel-body'>
  <a class='btn btn-primary btn-block' href='${base}/modules/auth/cas.php' style='line-height:40px;'>Είσοδος</a></div></div></div>
<div class='col-sm-6'><div class='panel panel-default'><div class='panel-body'>
<form class='form-horizontal' role='form' action='${base}/?login_page=1' method='post'>
  <div class='form-group'><div class='col-xs-12'><input class='form-control' name='uname' placeholder='Όνομα χρήστη' autofocus></div></div>
  <div class='form-group'><div class='col-xs-12'><input class='form-control' name='pass' placeholder='Συνθηματικό' type='password'></div></div>
  <div class='form-group'><div class='col-xs-12'><button class='btn btn-primary margin-bottom-fat' type='submit' name='submit' value='Είσοδος'>Είσοδος</button></div></div>
</form></div></div></div>
</div></div></body></html>`;

/** midentity.php as Open eClass 4.4.3 writes it (createIdentityDom). */
export const identityXml = (version: string, auths: Array<{ title: string; url?: string }>) =>
  `<?xml version="1.0" encoding="utf-8"?>
<identity>
  <institute name="Πανεπιστήμιο" url="https://www.example.gr/"/>
  <platform name="Open eClass" version="${version}"/>
  <administrator name="Διαχειριστής"/>
${auths.map((a) => `  <auth title="${a.title}"${a.url ? ` url="${a.url}"` : ""}/>`).join("\n")}
</identity>`;

/** A signed-in eClass portfolio page. */
export const PORTFOLIO = `<!DOCTYPE html><html><body><h4 class="username-text">ΔΟΚΙΜΑΣΤΙΚΟΣ ΦΟΙΤΗΤΗΣ</h4>
<div class="portfolio-courses"></div></body></html>`;

/** The page eClass shows a signed-out visitor (4.x home with the login box). */
export const SIGNED_OUT_HOME = `<!DOCTYPE html><html><body><div class="jumbotron jumbotron-login">
<form action="/" method="post"><input type="text" name="uname"><input type="password" name="pass">
<button type="submit" name="submit">Είσοδος</button></form></div></body></html>`;
