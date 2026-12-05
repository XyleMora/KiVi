// Header shared by every desktop page: the projects / pull requests icons and
// the account menu (Sign in, which asks which forge, or the one account signed
// in: profile, repository access; then Settings and Sign out), plus the
// Settings dialog. Forge access is only through signing in (device flow,
// src/desktop/tauri.js), to one forge at a time; there is no token to paste.
//
// Other code asks for a sign-in with
// `window.dispatchEvent(new CustomEvent("kivi:signin", {detail: {forge: id}}))`
// (the review panel does, so it needs no Tauri imports; no detail = the default
// forge chooser), and hears about saved settings through the "kivi:settings" event.
// `kivi:open-settings` ({detail: {section}}) opens Settings at a pane ("general", "kicad",
// "models", "signin") or at the "signin-app" group.
//
// Settings → KiCad links an installed KiCad (settings.kicad, from kicad_inspect):
// "Open in KiCad" uses its program, and the 3D view its path variables.

import { $, escapeHtml, settings, saveSettings, signedInForge, toast, tokenFor } from "../app/ui.js";
import { parseModelSource } from "../sources.js";
import { FORGES, forge } from "../forge/index.js";
import { buildCustomApps, clientIdLooksOdd, normaliseSlug, privateAppNote } from "./signin-app.js";
import { ICONS } from "./icons.js";
import { checkNow, initUpdates, openUpdateDialog, updateState } from "./updates.js";
import { appInstallUrl, chooseForge, dropStaleAccount, inspectKicad, OPEN_SETTINGS_HINT, pickFolder, signInApp, signInTo, signOut as signOutOf } from "./tauri.js";

// Where KiCad usually is, as the path box's example and the folder picker's start.
const KICAD_HINT = /Windows/.test(navigator.userAgent)
  ? "C:\\Program Files\\KiCad\\10.0"
  : /Mac OS X|Macintosh/.test(navigator.userAgent)
    ? "/Applications/KiCad"
    : "/usr";

const USER_GUIDE = "https://github.com/XyleMora/KiVi/blob/main/docs/README.md";

// The Settings panes, in sidebar order. `section` names in openSettings() map to these
// (and "signin-app", the Sign-in app group, to "signin").
const PANES = [
  ["general", "General", "gear"],
  ["kicad", "KiCad", "chip"],
  ["models", "3D models", "cube"],
  ["signin", "Sign-in", "key"],
];

/** A row with a label, a description and a switch on the right; the whole row toggles it. */
const switchRow = (id, label, desc, descId = "") => `
      <label class="prefs-row" for="${id}">
        <span class="prefs-text"><span class="prefs-label">${label}</span><span class="prefs-desc"${descId ? ` id="${descId}" aria-live="polite"` : ""}>${desc}</span></span>
        <input type="checkbox" class="switch" id="${id}">
      </label>`;

const ownAppHtml = (f) => {
  const id = escapeHtml(f.id);
  return `
      <div class="own-app" data-forge="${id}">
        ${switchRow(`set-own-app-${id}`, `Use my own ${escapeHtml(f.name)} ${escapeHtml(f.auth.appName.replace(/^GitHub /, ""))}`, "", `set-own-app-${id}-status`)}
        <div class="own-app-fields" hidden>
          <label class="field-label" for="set-own-app-${id}-id">${escapeHtml(f.auth.idLabel)}</label>
          <input id="set-own-app-${id}-id" class="input mono" spellcheck="false" autocomplete="off" placeholder="${escapeHtml(f.auth.idPlaceholder)}">
          ${
            f.auth.appSlugKey
              ? `<label class="field-label" for="set-own-app-${id}-slug">App URL name <span class="muted">(${escapeHtml(f.host)}/apps/<em>name</em>)</span></label>
          <input id="set-own-app-${id}-slug" class="input mono" spellcheck="false" autocomplete="off" placeholder="my-kivi">`
              : ""
          }
          <div class="settings-hint error-text" id="set-own-app-${id}-error" role="alert" hidden></div>
        </div>
      </div>`;
};

const SETTINGS_HTML = `
<form method="dialog" class="prefs">
  <header class="prefs-head">
    <h2 id="prefs-title">Settings</h2>
    <button type="button" class="prefs-close" id="set-close" aria-label="Close" title="Close (Esc)">${ICONS.close}</button>
  </header>
  <div class="prefs-body">
    <nav class="prefs-nav" role="tablist" aria-orientation="vertical" aria-labelledby="prefs-title">
      ${PANES.map(
        ([id, label, icon]) =>
          `<button type="button" role="tab" id="set-tab-${id}" data-pane="${id}" aria-controls="set-pane-${id}" aria-selected="false" tabindex="-1">${ICONS[icon]}<span>${label}</span></button>`,
      ).join("")}
    </nav>
    <div class="prefs-panes">
    <section class="prefs-pane" role="tabpanel" id="set-pane-general" aria-labelledby="set-tab-general" data-pane="general" hidden>
      <h3 class="prefs-title">General</h3>
      <div class="prefs-group">
        <h4>Appearance</h4>
        ${switchRow("set-sch-dark", "Dark schematic", "Draw schematic sheets on a dark background. Applies at once to open schematics.")}
      </div>
      <div class="prefs-group">
        <h4>Updates</h4>
        ${switchRow("set-check-updates", "Check for updates automatically", "Shortly after start-up and every 6 hours. Off: KiVi only checks when you ask.")}
        <div class="prefs-row">
          <span class="prefs-text"><span class="prefs-label">Version</span><span class="prefs-desc" id="set-update-status"></span></span>
          <button type="button" class="btn small" id="set-update-now">Check now</button>
        </div>
      </div>
    </section>
    <section class="prefs-pane" role="tabpanel" id="set-pane-kicad" aria-labelledby="set-tab-kicad" data-pane="kicad" hidden>
      <h3 class="prefs-title">KiCad</h3>
      <p class="prefs-intro">Link an installed KiCad to enable <b>Open in KiCad</b> and let the 3D view find models in its libraries and path variables.</p>
      <div class="prefs-group">
        <h4>Installation</h4>
        <label class="field-label" for="set-kicad-path">KiCad's program or installation folder</label>
        <div class="row gap prefs-inline">
          <input id="set-kicad-path" class="input mono kicad-path" spellcheck="false" autocomplete="off">
          <button type="button" class="btn" id="set-kicad-browse">${ICONS.folder}<span>Browse…</span></button>
        </div>
        <div class="prefs-status" id="set-kicad-status" aria-live="polite"></div>
      </div>
    </section>
    <section class="prefs-pane" role="tabpanel" id="set-pane-models" aria-labelledby="set-tab-models" data-pane="models" hidden>
      <h3 class="prefs-title">3D models</h3>
      <div class="prefs-group">
        ${switchRow("set-load-models", "Load 3D component models", "Off: the 3D view shows the bare board, which opens faster and needs no downloads.")}
      </div>
      <div class="prefs-group">
        <h4>Model sources</h4>
        <p class="prefs-desc">One per line: a URL prefix for KiCad library models, a GitHub repository (<code>owner/repo</code>, <code>owner/repo@branch:folder</code>) or GitLab project searched by file name, or a folder on this computer. The project's own models always come first, then folders, then the rest in list order. A linked KiCad adds its library and add-ons by itself.</p>
        <textarea id="set-model-sources" class="input mono" rows="6" spellcheck="false" aria-label="3D model sources"></textarea>
        <div class="row end"><button type="button" class="btn small" id="set-add-model-dir">${ICONS.folder}<span>Add folder…</span></button></div>
      </div>
    </section>
    <section class="prefs-pane" role="tabpanel" id="set-pane-signin" aria-labelledby="set-tab-signin" data-pane="signin" hidden>
      <h3 class="prefs-title">Sign-in</h3>
      <div class="prefs-group" id="set-signin-app" tabindex="-1">
        <h4>Sign-in app</h4>
        <p class="prefs-desc">Optional: sign in through your own app instead of KiVi's, so nobody else holds keys to your repositories. Changing the app signs you out of that forge.
          <a href="${USER_GUIDE}#your-own-sign-in-app">How to create one</a></p>
        ${FORGES.map(ownAppHtml).join("")}
      </div>
    </section>
    </div>
  </div>
  <footer class="prefs-foot">
    <button type="button" class="btn" id="set-cancel">Cancel</button>
    <button value="save" class="btn primary">Save</button>
  </footer>
</form>`;

/** The account menu: `face` is the button's content, `head` the top of the panel. */
/**
 * The account menu: `sections` of {head, items} (one per forge), then Settings.
 * An item is [icon, label, action, href?, forge id?].
 */
function accountMenu(face, sections, footer, dot = "") {
  const item = ([icon, label, act, href, f]) =>
    href
      ? `<a role="menuitem" href="${escapeHtml(href)}">${ICONS[icon]}<span>${escapeHtml(label)}</span></a>`
      : `<button type="button" role="menuitem" data-act="${act}"${f ? ` data-forge="${escapeHtml(f)}"` : ""}>${ICONS[icon]}<span>${escapeHtml(label)}</span></button>`;
  const section = ({ head, items }) => `${head ? `<div class="menu-head">${head}</div><hr>` : ""}${items.map(item).join("")}`;
  return `<details class="menu account-menu">
    <summary class="account-button" aria-label="Account menu" aria-haspopup="menu">${face}${ICONS.chevron}${dot}</summary>
    <div class="menu-panel" role="menu">
      ${[...sections.map(section), footer.map(item).join("")].join("<hr>")}
    </div>
  </details>`;
}

/**
 * Put the shared header controls into the page's `.top-actions`.
 * @param {object} [opts]
 * @param {boolean} [opts.homeLinks]  add the projects / pull requests / issues icons (the home page has its own)
 * @param {() => void} [opts.onAccountChange]  after signing in or out (default: reload the page)
 * @returns {{renderAccount(): Promise<void>, signIn(): Promise<void>}}
 */
export function initHeader({ homeLinks = true, onAccountChange = () => location.reload() } = {}) {
  const actions = $(".top-actions");
  if (homeLinks) {
    const nav = document.createElement("nav");
    nav.className = "home-switch";
    nav.setAttribute("aria-label", "Home");
    nav.innerHTML =
      `<a class="btn icon" href="inbox.html#projects" title="Projects" aria-label="Projects">${ICONS.repo}</a>` +
      `<a class="btn icon" href="inbox.html#prs" title="Pull requests" aria-label="Pull requests">${ICONS.pullRequest}</a>` +
      `<a class="btn icon" href="inbox.html#issues" title="Issues" aria-label="Issues">${ICONS.issue}</a>`;
    actions.appendChild(nav);
  }
  let el = $("#account");
  if (!el) {
    el = document.createElement("div");
    el.id = "account";
    el.className = "account";
    actions.appendChild(el);
  }

  const dlg = document.createElement("dialog");
  dlg.id = "settings";
  dlg.innerHTML = SETTINGS_HTML;
  document.body.appendChild(dlg);
  // Folders are tried before web sources anyway; listing them first shows that.
  $("#set-add-model-dir").addEventListener("click", async () => {
    try {
      const dir = await pickFolder("Choose a 3D model folder");
      if (!dir) return;
      const box = $("#set-model-sources");
      const lines = box.value.split("\n").map((l) => l.trim()).filter((l) => l && l !== dir);
      box.value = [dir, ...lines].join("\n");
    } catch (e) {
      toast(`Couldn't open the folder picker: ${e.message ?? e}`, true);
    }
  });

  // KiCad: checked as soon as the path changes; Save keeps the last good check.
  let kicad = null; // {program, version, vars} | null (not linked)
  let kicadCheck = Promise.resolve();
  const kicadBox = $("#set-kicad-path");
  kicadBox.placeholder = KICAD_HINT;
  const showKicad = (html) => ($("#set-kicad-status").innerHTML = html);
  const describeKicad = (k) =>
    k
      ? `KiCad ${escapeHtml(k.version)} · <code>${escapeHtml(k.program)}</code>` +
        Object.entries(k.vars)
          .map(([name, dir]) => `<div class="kicad-var"><code>\${${escapeHtml(name)}}</code> = <code>${escapeHtml(dir)}</code></div>`)
          .join("")
      : "Not linked: Open in KiCad is greyed out.";
  function checkKicad() {
    const path = kicadBox.value.trim();
    if (!path) {
      kicad = null;
      showKicad(describeKicad(null));
      return (kicadCheck = Promise.resolve());
    }
    if (path === kicad?.program) return kicadCheck;
    showKicad("Checking…");
    kicadCheck = inspectKicad(path).then(
      (info) => {
        if (kicadBox.value.trim() !== path) return; // changed again meanwhile
        kicad = info;
        kicadBox.value = info.program;
        showKicad(describeKicad(info));
      },
      (e) => {
        if (kicadBox.value.trim() !== path) return;
        kicad = undefined; // not a KiCad: Save keeps the one already linked
        showKicad(`<span class="error-text">${escapeHtml(e.message ?? String(e))}</span>`);
      },
    );
    return kicadCheck;
  }
  kicadBox.addEventListener("change", checkKicad);
  $("#set-kicad-browse").addEventListener("click", async () => {
    try {
      const dir = await pickFolder("Choose KiCad's installation folder", kicadBox.value.trim() || KICAD_HINT);
      if (!dir) return;
      kicadBox.value = dir;
      checkKicad();
    } catch (e) {
      toast(`Couldn't open the folder picker: ${e.message ?? e}`, true);
    }
  });

  $("#set-cancel").addEventListener("click", () => dlg.close("cancel")); // Save is the form's default button: Enter in a field saves
  $("#set-close").addEventListener("click", () => dlg.close("cancel"));

  // The sidebar: vertical tabs (arrow keys, Home/End move between them, as ARIA tabs do).
  const tabs = [...dlg.querySelectorAll('[role="tab"]')];
  let pane = PANES[0][0]; // the last pane shown: Settings reopens there
  function showPane(name, focusTab = false) {
    if (!PANES.some(([id]) => id === name)) name = PANES[0][0];
    pane = name;
    for (const t of tabs) {
      const on = t.dataset.pane === name;
      t.setAttribute("aria-selected", String(on));
      t.tabIndex = on ? 0 : -1;
      if (on && focusTab) t.focus();
    }
    for (const p of dlg.querySelectorAll('[role="tabpanel"]')) p.hidden = p.dataset.pane !== name;
    dlg.querySelector(".prefs-panes").scrollTop = 0;
  }
  for (const t of tabs) t.addEventListener("click", () => showPane(t.dataset.pane));
  dlg.querySelector('[role="tablist"]').addEventListener("keydown", (e) => {
    const i = tabs.findIndex((t) => t.dataset.pane === pane);
    const next = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: tabs.length - 1 }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    showPane(tabs[(next + tabs.length) % tabs.length].dataset.pane, true);
  });
  // Settings → Sign-in app: the user's own app per forge (settings.customApps).
  const ownBox = (f) => $(`#set-own-app-${f.id}`);
  const ownId = (f) => $(`#set-own-app-${f.id}-id`);
  const ownSlug = (f) => $(`#set-own-app-${f.id}-slug`);
  const ownError = (f) => $(`#set-own-app-${f.id}-error`);
  const showOwn = (f) => ((ownBox(f).closest(".own-app").querySelector(".own-app-fields").hidden = !ownBox(f).checked));
  for (const f of FORGES) ownBox(f).addEventListener("change", () => showOwn(f));
  async function showApps() {
    for (const f of FORGES) {
      const own = settings().customApps?.[f.id];
      ownBox(f).checked = !!own?.clientId;
      ownId(f).value = own?.clientId ?? "";
      if (ownSlug(f)) ownSlug(f).value = own?.slug ?? "";
      ownError(f).hidden = true;
      showOwn(f);
      const app = await signInApp(f);
      $(`#set-own-app-${f.id}-status`).textContent =
        app.source === "custom"
          ? `Using your app${app.slug ? ` ${app.slug}` : ""}`
          : app.source === "built"
            ? "Using KiVi's built-in app"
            : app.source === "entered"
              ? "Using the app you entered when signing in"
              : "No app configured: you'll be asked when you sign in";
      // Whether other accounts could install this app: asked after the status shows, so Settings opens at once.
      if (app.slug && f.appIsPublic) {
        const isPublic = await f.appIsPublic(app.slug);
        const note = privateAppNote({ source: app.source, isPublic });
        if (note) $(`#set-own-app-${f.id}-status`).textContent += `. ${note}`;
      }
    }
  }
  /** The `customApps` the form describes; null (and a message in the form) if a field is missing. */
  function readApps() {
    let ok = true;
    for (const f of FORGES) {
      const err = ownError(f);
      err.hidden = true;
      if (!ownBox(f).checked) continue;
      const missing = !ownId(f).value.trim() ? `Enter the ${f.auth.idLabel}` : f.auth.appSlugKey && !normaliseSlug(ownSlug(f).value) ? "Enter the app's URL name, as in github.com/apps/<name> (without it there is no Repository access link)" : null;
      if (missing) {
        err.textContent = missing;
        err.hidden = false;
        ok = false;
      }
    }
    return ok
      ? buildCustomApps(FORGES.map((f) => ({ forge: f.id, on: ownBox(f).checked, clientId: ownId(f).value, slug: ownSlug(f)?.value })))
      : null;
  }
  // A missing field keeps the dialog open, with the message beside it.
  dlg.addEventListener("submit", (e) => {
    if (e.submitter?.value === "save" && !readApps()) {
      e.preventDefault();
      showPane("signin"); // the message is on that pane, which may not be the one showing
      dlg.querySelector(".own-app-fields:not([hidden]) .error-text:not([hidden])")?.scrollIntoView?.({ block: "center" });
    }
  });

  dlg.addEventListener("close", async () => {
    if (dlg.returnValue !== "save") return;
    await checkKicad(); // a path typed and saved straight away
    const sources = $("#set-model-sources").value.split("\n").map((l) => l.trim()).filter(Boolean);
    const bad = sources.filter((l) => !l.startsWith("#") && !parseModelSource(l));
    if (bad.length) toast(`Not a URL, repository or folder: ${bad[0]}`, true);
    else toast("Settings saved");
    if (kicad === undefined) toast("KiCad wasn't linked: that path isn't a KiCad installation", true);
    const { modelBase, kicad: oldKicad, ...rest } = settings(); // modelBase: replaced by modelSources
    const linked = kicad === undefined ? oldKicad : kicad;
    const customApps = readApps() ?? settings().customApps ?? {};
    for (const f of FORGES) {
      const id = customApps[f.id]?.clientId;
      if (id && id !== settings().customApps?.[f.id]?.clientId && clientIdLooksOdd(f.id, id)) toast(`That doesn't look like a ${f.name} ${f.auth.idLabel}: saved anyway, check it if sign-in fails`, true);
    }
    saveSettings({ ...rest, ...(linked && { kicad: linked }), customApps, schDark: $("#set-sch-dark").checked, modelSources: sources, loadModels: $("#set-load-models").checked, checkUpdates: $("#set-check-updates").checked });
    window.dispatchEvent(new Event("kivi:settings"));
    // A token belongs to the app that issued it: another app means signing in again.
    let signedOut = false;
    for (const f of FORGES) {
      try {
        if (await dropStaleAccount(f)) {
          signedOut = true;
          toast(`Signed out of ${f.name}: sign in again to use your app`);
        }
      } catch (e) {
        toast(`Couldn't check the sign-in app: ${e.message ?? e}`, true);
      }
    }
    if (signedOut) onAccountChange();
  });

  // Settings → updates: the switch, which release feed this build follows, Check now.
  function showUpdates(s) {
    const { info } = updateState();
    const box = $("#set-check-updates");
    box.checked = s.checkUpdates !== false;
    box.disabled = $("#set-update-now").disabled = info ? !info.enabled : true;
    $("#set-update-status").textContent = !info ? "" : info.enabled ? `KiVi ${info.current} · updates from ${info.repo}` : "Updates are off in this build";
  }
  $("#set-update-now").addEventListener("click", async () => {
    const button = $("#set-update-now");
    button.disabled = true;
    try {
      if (await checkNow()) {
        dlg.close("cancel"); // the update dialog takes over
        openUpdateDialog();
      } else toast("KiVi is up to date");
    } catch (e) {
      toast(`Couldn't check for updates: ${e.message ?? e}`, true);
    } finally {
      button.disabled = false;
    }
  });

  /** Show the pane `section` names (a pane id, or "signin-app" for that group); null keeps the last one. */
  const scrollToSection = (section) => {
    if (!section) return;
    showPane(section === "signin-app" ? "signin" : section);
    const target = section === "signin-app" ? $("#set-signin-app") : null;
    target?.scrollIntoView?.({ block: "start" });
    target?.focus({ preventScroll: true });
  };

  let opening = false;
  async function openSettings(section = null) {
    if (dlg.open || opening) {
      scrollToSection(section);
      return;
    }
    opening = true;
    const { DEFAULT_MODEL_BASE } = await import("../pcb/board3d.js"); // three.js: only when needed
    const s = settings();
    $("#set-sch-dark").checked = s.schDark === true;
    $("#set-model-sources").value = (s.modelSources ?? [s.modelBase ?? DEFAULT_MODEL_BASE]).join("\n");
    $("#set-load-models").checked = s.loadModels !== false;
    showUpdates(s);
    showApps().catch((e) => toast(`Couldn't read the sign-in app: ${e.message ?? e}`, true));
    kicad = s.kicad ?? null;
    kicadBox.value = kicad?.program ?? "";
    showKicad(describeKicad(kicad));
    dlg.returnValue = ""; // Escape keeps the last one: it must not count as Save
    opening = false;
    showPane(pane);
    dlg.showModal();
    scrollToSection(section);
    if (!section) dlg.querySelector('[role="tab"][aria-selected="true"]')?.focus(); // not the close button
    // KiCad's own paths may have changed since it was linked (Preferences → Configure Paths).
    if (kicad) {
      const program = kicad.program;
      inspectKicad(program).then(
        (info) => kicadBox.value.trim() === program && ((kicad = info), showKicad(describeKicad(info))),
        (e) => kicadBox.value.trim() === program && showKicad(`<span class="error-text">${escapeHtml(e.message ?? String(e))}</span>`),
      );
    }
  }

  /**
   * Sign in: to the forge named (an id or forge object), else to the one
   * chosen in the forge chooser. One forge at a time: it replaces any other.
   */
  async function signIn(f) {
    f = typeof f === "string" ? forge(f) : f ?? (await chooseForge());
    if (!f) return;
    try {
      if (await signInTo(f)) {
        onAccountChange();
        openHintedSettings(); // pages that don't reload; the others find the hint at start-up
      }
    } catch (e) {
      toast(`${f.name} sign-in failed: ${e.message ?? e}`, true);
    }
  }

  function signOut(f) {
    signOutOf(f);
    onAccountChange();
  }

  async function renderAccount() {
    const settingsItem = ["gear", "Settings", "settings"];
    const signInItem = ["signIn", "Sign in", "signin"];
    const update = updateState().available;
    // The first item of every state of the menu while an update waits.
    const withUpdate = (items) => (update ? [["download", `Update to v${update.version}…`, "update"], ...items] : items);
    const dot = update ? `<span class="update-dot" title="Update available"></span>` : "";
    const id = signedInForge();
    if (!id) {
      el.innerHTML = accountMenu(
        `<span class="avatar avatar-blank">${ICONS.person}</span>`,
        [{ head: `<div><strong>Not signed in</strong><span class="muted">Public repositories only</span></div>`, items: withUpdate([signInItem]) }],
        [settingsItem],
        dot,
      );
    } else {
      const f = forge(id);
      let me = null, error = null;
      try {
        me = await f.user(tokenFor(f));
      } catch (e) {
        error = e;
      }
      const signOutItem = ["signOut", "Sign out", "signout", null, f.id];
      if (!me) {
        el.innerHTML = accountMenu(
          `<span class="tag warn">signed out</span>`,
          [{ head: `<div><strong>${escapeHtml(f.name)} ended the sign-in</strong><span class="muted">${escapeHtml(error.message)}</span></div>`, items: withUpdate([["signIn", "Sign in again", "signin", null, f.id], settingsItem]) }],
          [signOutItem],
          dot,
        );
      } else {
        const access = await appInstallUrl(f);
        el.innerHTML = accountMenu(
          `<img class="avatar" src="${escapeHtml(f.avatar(me.avatar, 64))}" alt=""><span class="account-login">${escapeHtml(me.login)}</span>`,
          [
            {
              head: `<img class="avatar avatar-lg" src="${escapeHtml(f.avatar(me.avatar, 80))}" alt=""><div><strong>${escapeHtml(me.login)}</strong><span class="muted">${escapeHtml(me.name ? `${me.name} · ${f.name}` : f.name)}</span></div>`,
              items: withUpdate([["person", `Your ${f.name} profile`, null, me.url], ...(access ? [["key", "Repository access", null, access]] : []), settingsItem]),
            },
          ],
          [signOutItem],
          dot,
        );
      }
    }
    for (const b of el.querySelectorAll("[data-act]")) {
      b.addEventListener("click", () => {
        b.closest("details").open = false;
        if (b.dataset.act === "signin") signIn(b.dataset.forge || null);
        if (b.dataset.act === "settings") openSettings();
        if (b.dataset.act === "update") openUpdateDialog();
        if (b.dataset.act === "signout") signOut(forge(b.dataset.forge));
      });
    }
  }

  /** Open Settings at the section a dialog asked for before the page changed (see OPEN_SETTINGS_HINT). */
  function openHintedSettings() {
    let section = null;
    try {
      section = sessionStorage.getItem(OPEN_SETTINGS_HINT);
      sessionStorage.removeItem(OPEN_SETTINGS_HINT);
    } catch {
      // storage unavailable
    }
    if (section) openSettings(section).catch((err) => toast(`Couldn't open Settings: ${err.message ?? err}`, true));
  }
  openHintedSettings();

  initUpdates(() => renderAccount());
  window.addEventListener("kivi:signin", (e) => signIn(e.detail?.forge ?? null));
  window.addEventListener("kivi:open-settings", (e) => openSettings(e.detail?.section ?? null).catch((err) => toast(`Couldn't open Settings: ${err.message ?? err}`, true)));
  return { renderAccount, signIn };
}

// Menus close on a click elsewhere, on Escape, and after picking a link.
document.addEventListener("click", (e) => {
  for (const d of document.querySelectorAll("details.menu[open]")) if (!d.contains(e.target) || e.target.closest(".menu-panel a")) d.open = false;
});
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  for (const d of document.querySelectorAll("details.menu[open]")) {
    e.preventDefault(); // handled: other Escape handlers (the home page's drawer) leave it
    d.open = false;
    d.querySelector("summary").focus();
  }
});
