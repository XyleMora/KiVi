// Desktop (Tauri) integration shared by the app pages. Without `window.__TAURI__`
// (the pages served to a headless test browser) `isDesktop` is false and nothing
// gets wired up.

import { settings, saveSettings, signedInForge, toast, tokenFor } from "../app/ui.js";
import { FORGES, forge } from "../forge/index.js";
import { mustSignOut, normaliseSlug, notFoundCase, pickApp, privateStepNeeded } from "./signin-app.js";

const T = window.__TAURI__;
export const isDesktop = !!T;
export const invoke = (cmd, args) => T.core.invoke(cmd, args);
export const listen = (event, fn) => T.event.listen(event, fn);

// ---- local folders -------------------------------------------------------------

/**
 * A project folder on disk, read through the Rust side (no browser file picker,
 * no copying into memory, and it can be reloaded when KiCad saves).
 */
export class TauriSource {
  constructor(path, files) {
    this.kind = "local";
    this.path = path;
    this.files = files;
    this.label = path.replace(/[\\/]+$/, "").split(/[\\/]/).pop();
  }
  async list() {
    return this.files;
  }
  has(path) {
    return this.files.includes(path);
  }
  async readBinary(path) {
    return new Uint8Array(await invoke("read_file", { path }));
  }
  async readText(path) {
    return new TextDecoder().decode(await this.readBinary(path));
  }
  url() {
    return null; // 3D models are handed over as blobs
  }
}

/** Where `path` sits inside the git copy at `root`: "" at its top, else "hardware/" (repository path style). */
export function folderPrefix(path, root) {
  const trim = (p) => p.replace(/[\\/]+$/, "");
  const inside = trim(path).slice(trim(root).length + 1);
  return trim(path).startsWith(trim(root)) && inside ? `${inside.replace(/\\/g, "/")}/` : "";
}

/**
 * A project folder in a git copy as it was at a commit (the viewer's history
 * menu), read from git; file paths are relative to the folder, as in TauriSource.
 */
export class GitRevSource {
  constructor(path, rev, prefix, files) {
    this.kind = "local";
    this.path = path;
    this.rev = rev;
    this.prefix = prefix; // the folder inside the copy ("" or "hardware/")
    this.files = files;
    this.label = path.replace(/[\\/]+$/, "").split(/[\\/]/).pop();
  }
  /** The folder `path` at commit `rev`. */
  static async open(path, rev) {
    const { root } = await invoke("git_info", { path });
    const prefix = folderPrefix(path, root);
    const all = await invoke("git_list", { path, rev });
    return new GitRevSource(path, rev, prefix, all.filter((f) => f.startsWith(prefix)).map((f) => f.slice(prefix.length)));
  }
  async list() {
    return this.files;
  }
  has(path) {
    return this.files.includes(path);
  }
  async readBinary(path) {
    return new Uint8Array(await invoke("git_read", { path: this.path, rev: this.rev, file: this.prefix + path }));
  }
  async readText(path) {
    return new TextDecoder().decode(await this.readBinary(path));
  }
  url() {
    return null;
  }
}

/**
 * A 3D model folder from Settings (e.g. KiCad's installed library), read
 * through the Rust side, which only hands out model files inside it.
 */
export class ModelDirSource {
  constructor(path) {
    this.kind = "model-dir";
    this.path = path;
    this.label = path;
    this.files = null;
  }
  list() {
    // Listed once: KiCad's library is thousands of files, and both the index
    // and the library-path lookup need the list.
    this.files ??= invoke("list_model_dir", { dir: this.path });
    return this.files;
  }
  async readBinary(path) {
    return new Uint8Array(await invoke("read_model_file", { dir: this.path, path }));
  }
  url() {
    return null; // handed over as blobs
  }
}

/** List `path` and start watching it; returns the source to open. */
export async function openFolder(path) {
  const files = await invoke("open_folder", { path });
  return new TauriSource(path, files);
}

/**
 * Files or folders dropped on the window. Tauri takes the drop itself and
 * reports file system paths (the page's own drop events get no files), so a
 * dropped folder opens like a picked one: from disk, with live reload.
 * `drop` gets the folder to open and, for a dropped KiCad file, its project.
 */
export function onDrop({ enter, leave, drop }) {
  listen("tauri://drag-enter", () => enter?.());
  listen("tauri://drag-leave", () => leave?.());
  listen("tauri://drag-drop", (e) => {
    leave?.();
    const path = e.payload?.paths?.[0];
    if (!path) return;
    const file = /\.kicad_(pro|sch|pcb)$/i.test(path);
    const name = path.split(/[\\/]/).pop();
    drop(file ? path.slice(0, path.length - name.length - 1) : path, file ? name.replace(/\.kicad_(sch|pcb)$/i, ".kicad_pro") : null);
  });
}

/**
 * Ask for a folder with the system's own chooser. On Linux that's the desktop
 * portal's (KDE: the Dolphin-style dialog), through picker.rs, since the dialog
 * plugin always shows GTK's; elsewhere, and if that fails, the dialog plugin.
 * @returns {Promise<string|null>} the folder, or null when cancelled
 */
export async function pickFolder(title = "Open KiCad project folder", defaultPath = undefined) {
  try {
    return await invoke("pick_folder", { title, defaultPath: defaultPath ?? null });
  } catch {
    return T.dialog.open({ directory: true, title, defaultPath });
  }
}

// ---- KiCad -----------------------------------------------------------------------

/** The KiCad linked in Settings: {program, version, vars} (lib.rs/kicad.rs), or null. */
export const linkedKicad = () => settings().kicad ?? null;

/** Check a KiCad program or installation folder; rejects with why it isn't one. */
export const inspectKicad = (path) => invoke("kicad_inspect", { path });

/** A project file inside a folder (`project` relative, with forward slashes). */
export const projectPath = (folder, project) => `${folder.replace(/[\\/]+$/, "")}/${project}`;

/**
 * Whether "Open in KiCad" can open `project` (a .kicad_pro path on this computer,
 * or null when the project isn't on it): {ok, title} for the button or menu item.
 */
export function kicadAction(project, notLocal = "Only for projects on this computer: open its folder, or Download or Link it from its card") {
  const k = linkedKicad();
  if (!k) return { ok: false, title: "Link KiCad in Settings first" };
  if (!project) return { ok: false, title: notLocal };
  if (!/\.kicad_pro$/i.test(project)) return { ok: false, title: "This project has no .kicad_pro file to open" };
  return { ok: true, title: `Open ${project.split(/[\\/]/).pop()} in KiCad ${k.version}` };
}

/** Open a project file (.kicad_pro) in the linked KiCad. */
export async function openInKicad(project) {
  const k = linkedKicad();
  if (!k) throw new Error("Link KiCad in Settings first");
  await invoke("kicad_open", { program: k.program, project });
  toast(`Opening ${project.split(/[\\/]/).pop()} in KiCad…`);
}

// ---- links ---------------------------------------------------------------------

/** Web links open in the system browser; the app's own pages stay in the window. */
export function routeExternalLinks() {
  document.addEventListener(
    "click",
    (e) => {
      const a = e.target.closest?.("a[href]");
      if (!a) return;
      const url = new URL(a.getAttribute("href"), location.href);
      if (url.origin === location.origin) {
        if (a.target === "_blank") {
          e.preventDefault();
          location.href = url.href; // "Open in new tab" etc.: one window, so navigate
        }
        return;
      }
      if (/^https?:$/.test(url.protocol)) {
        e.preventDefault();
        T.opener.openUrl(url.href);
      }
    },
    true,
  );
}

// ---- forge sign-in ---------------------------------------------------------------
// OAuth device flow, the same steps on every forge; what differs (addresses,
// scopes, error codes, how to register an app) is the adapter's `auth`
// (src/forge/*.js). Tokens expire (GitHub: 8 h, GitLab: 2 h) and come with a
// single-use refresh token; each forge's account is settings.accounts[id] =
// {token, auth: {clientId, token, refreshToken, expires, refreshExpires}}.

let buildConfig = null;
/** Sign-in settings baked into this build, per forge id ({clientId, appSlug?}). */
function built(f) {
  buildConfig ??= (isDesktop ? invoke("forge_build_config") : Promise.resolve({})).catch(() => ({}));
  return buildConfig.then((c) => c?.[f.id] ?? {});
}

/**
 * The sign-in app this build uses for `f`: the user's own (Settings → Sign-in
 * app), else the one built in, else the one entered when the build had none.
 * The slug comes from the same source as the client ID (see pickApp).
 * @param {import("../forge/index.js").Forge} f
 * @returns {Promise<{clientId: string, slug: string|null, source: "custom"|"built"|"entered"|null}>}
 */
export async function signInApp(f) {
  const s = settings();
  return pickApp({
    custom: s.customApps?.[f.id],
    built: await built(f),
    entered: { clientId: s[f.auth.clientIdKey], slug: f.auth.appSlugKey ? s[f.auth.appSlugKey] : null },
  });
}

/** The GitHub App's install / repository access page, or null if its URL name isn't known. */
export async function appInstallUrl(f = forge()) {
  if (!f.auth.appSlugKey || !f.web.appInstall) return null;
  const { slug } = await signInApp(f);
  return slug ? f.web.appInstall(slug) : null;
}

const oauth = (url, form) => invoke("oauth_post", { url, form });
const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";

/** The account to save for a token reply. */
function account(res, clientId) {
  const now = Date.now();
  return {
    token: res.access_token,
    auth: {
      clientId,
      token: res.access_token, // the token the refresh token belongs to
      refreshToken: res.refresh_token ?? null,
      expires: res.expires_in ? now + res.expires_in * 1000 : null,
      refreshExpires: res.refresh_token_expires_in ? now + res.refresh_token_expires_in * 1000 : null,
      signedInAt: now, // which account stays, should settings ever hold two (ui.js migrate)
    },
  };
}

/** Settings with one forge's account changed (null: signed out of it). */
function withAccount(s, id, acc) {
  const accounts = { ...(s.accounts ?? {}) };
  if (acc) accounts[id] = acc;
  else delete accounts[id];
  return { ...s, accounts };
}

/** Sign out of a forge. */
export function signOut(f) {
  saveSettings(withAccount(settings(), f.id, null));
}

// Access is only through signing in. A token that didn't come from it (pasted
// into Settings by earlier versions) is dropped, so the app is signed out.
if (isDesktop) {
  const s = settings();
  for (const [id, acc] of Object.entries(s.accounts ?? {})) if (acc?.token && acc.auth?.token !== acc.token) saveSettings(withAccount(settings(), id, null));
}

const refreshTimers = new Map();

/**
 * Sign out of `f` when its saved account was signed in through another app
 * than the one in use now: a token belongs to the app that issued it, so after
 * the user picks their own app (or two builds sharing settings use different
 * ones) it would no longer match the app KiVi signs in and shows access for. Resolves true when it signed out.
 * @param {import("../forge/index.js").Forge} f
 */
export async function dropStaleAccount(f) {
  const acc = settings().accounts?.[f.id];
  if (!acc || !mustSignOut(acc, (await signInApp(f)).clientId)) return false;
  clearTimeout(refreshTimers.get(f.id));
  signOut(f);
  return true;
}

// At page load, before the first refresh (ensureFreshToken waits for it).
const staleCheck = isDesktop
  ? Promise.all(
      FORGES.map((f) =>
        dropStaleAccount(f).then(
          (gone) => gone && toast(`Signed out of ${f.name}: this build uses another sign-in app. Sign in again`),
          (e) => console.warn("sign-in app check failed:", e),
        ),
      ),
    )
  : Promise.resolve();

const refreshing = new Map(); // forge id → Promise<token>
const MARGIN = 10 * 60 * 1000; // refresh this long before expiry

/**
 * Make sure a forge's signed-in token is valid for a while; refreshes it if
 * it's about to expire. Resolves with the current token (null signed out).
 * Safe to call often.
 * @param {import("../forge/index.js").Forge} [f]  the default forge if left out
 */
export function ensureFreshToken(f = forge()) {
  if (!isDesktop) return Promise.resolve(tokenFor(f));
  if (!refreshing.has(f.id)) {
    refreshing.set(
      f.id,
      refreshIfNeeded(f).finally(() => {
        refreshing.delete(f.id);
        scheduleRefresh(f);
      }),
    );
  }
  return refreshing.get(f.id);
}

/** Every signed-in forge's token, refreshed when needed (page load, window focus). */
export const ensureFreshTokens = () => Promise.all(FORGES.map((f) => ensureFreshToken(f)));

async function refreshIfNeeded(f) {
  await staleCheck;
  const acc = settings().accounts?.[f.id];
  const auth = acc?.auth;
  if (!auth?.refreshToken || !auth.expires || auth.token !== acc.token) return acc?.token ?? null;
  if (Date.now() < auth.expires - MARGIN) return acc.token;
  const dropRefresh = () => saveSettings(withAccount(settings(), f.id, { ...acc, auth: { ...auth, refreshToken: null } }));
  if (auth.refreshExpires && Date.now() > auth.refreshExpires) {
    dropRefresh();
    return acc.token; // expired: the page shows "token rejected" and offers sign-in
  }
  try {
    const res = await oauth(f.auth.tokenUrl, { client_id: auth.clientId, refresh_token: auth.refreshToken, grant_type: "refresh_token" });
    if (res.access_token) {
      // The user may have signed out or switched app while this was in flight: don't bring the old account back.
      if (settings().accounts?.[f.id]?.auth?.token !== auth.token) return tokenFor(f);
      saveSettings(withAccount(settings(), f.id, account(res, auth.clientId)));
      return res.access_token;
    }
    if (f.auth.refreshRejected(res)) dropRefresh();
    console.warn(`${f.name} token refresh failed:`, res.error_description ?? res.error);
  } catch (e) {
    console.warn(`${f.name} token refresh failed:`, e); // offline: try again later
  }
  return tokenFor(f);
}

function scheduleRefresh(f) {
  clearTimeout(refreshTimers.get(f.id));
  const auth = settings().accounts?.[f.id]?.auth;
  if (!auth?.refreshToken || !auth.expires) return;
  const wait = Math.max(60_000, auth.expires - MARGIN - Date.now());
  refreshTimers.set(f.id, setTimeout(() => ensureFreshToken(f), Math.min(wait, 2 ** 31 - 1)));
}

if (isDesktop) {
  // Timers stall while the computer sleeps; check again when the window comes back.
  window.addEventListener("focus", () => ensureFreshTokens());
  document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && ensureFreshTokens());
}

const signinHtml = (f) => `
<form method="dialog" class="settings signin">
  <h2>Sign in to ${escapeHtml(f.name)}</h2>
  <div data-step="client" hidden>
    <p class="muted settings-hint">This build has no ${escapeHtml(f.auth.appName)} configured. Register one at
      <a href="${escapeHtml(f.auth.registerUrl)}">${escapeHtml(f.auth.registerUrl.replace(/^https:\/\//, ""))}</a> ${f.auth.registerHint},
      and paste its ${escapeHtml(f.auth.idLabel)} (or build with <code>${escapeHtml(f.auth.buildEnv)}</code> set).</p>
    <label class="field-label" for="signin-client">${escapeHtml(f.auth.appName)} ${escapeHtml(f.auth.idLabel)}</label>
    <input id="signin-client" class="input mono" spellcheck="false" placeholder="${escapeHtml(f.auth.idPlaceholder)}">
    ${
      f.auth.appSlugKey
        ? `<label class="field-label" for="signin-slug">App URL name (${escapeHtml(f.host)}/apps/<em>name</em>), optional</label>
    <input id="signin-slug" class="input mono" spellcheck="false" placeholder="kivi-desktop">`
        : ""
    }
  </div>
  <div data-step="code" hidden>
    <p>Enter this code on ${escapeHtml(f.name)}:</p>
    <div class="signin-code mono" id="signin-code"></div>
    <p class="muted settings-hint" id="signin-status">Waiting for you to approve KiVi on ${escapeHtml(f.host)}…</p>
    ${
      signedInForge() && signedInForge() !== f.id
        ? `<p class="muted settings-hint">KiVi is signed in to one forge at a time: this signs you out of ${escapeHtml(forge(signedInForge()).name)}.</p>`
        : ""
    }
  </div>
  <div data-step="install" hidden>
    <p>Signed in. Now choose which repositories KiVi may read:</p>
    <p class="muted settings-hint">The app isn't installed on your account or any of your organisations yet, so only
      public repositories are visible. Install it on ${escapeHtml(f.name)}, pick the repositories, then close this dialog.</p>
  </div>
  <div data-step="private" hidden>
    <p>Signed in. KiVi's built-in ${escapeHtml(f.auth.appName)} is private, so only its owner can install it: ${escapeHtml(f.name)} would show “page not found”.</p>
    <p class="muted settings-hint">Public repositories work now. To read your private repositories, create your own
      ${escapeHtml(f.auth.appName)} (it stays yours: nobody else gets access) and choose it in Settings → Sign-in app.</p>
    <p class="muted settings-hint">The app's owner can <button type="button" id="signin-install-anyway" class="btn small">Install anyway</button></p>
  </div>
  <div class="row end gap">
    <button value="cancel" class="btn">Cancel</button>
    <button type="button" id="signin-go" class="btn primary">Continue</button>
  </div>
</form>`;

const escapeHtml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

const FORGE_TRADEMARKS = "GitHub is a trademark of GitHub, Inc. GITLAB is a trademark of GitLab Inc. KiVi isn't affiliated with either.";

/**
 * The sign-in chooser: one button per forge, with its logo loaded from the
 * forge itself (KiVi ships no forge logos, the user's choice; offline, or if a
 * logo can't load, the button shows only the name). Resolves with the forge
 * chosen, or null.
 * @returns {Promise<import("../forge/index.js").Forge|null>}
 */
export function chooseForge() {
  document.querySelector("#forge-chooser")?.remove();
  const current = signedInForge();
  const dlg = document.createElement("dialog");
  dlg.id = "forge-chooser";
  dlg.innerHTML = `<form method="dialog" class="settings forge-chooser">
    <h2>Sign in</h2>
    <p class="muted settings-hint">Choose where your projects are.${current ? ` KiVi is signed in to one at a time: you're signed in to ${escapeHtml(forge(current).name)} now.` : ""}</p>
    <div class="forge-choices">${FORGES.map(
      (f) => `<button type="submit" value="${escapeHtml(f.id)}" class="forge-choice"${f.id === current ? ' aria-current="true"' : ""}>
        <span class="forge-logo"><img alt="" src="${escapeHtml(f.web.logo)}" referrerpolicy="no-referrer"></span>
        <span class="forge-name">${escapeHtml(f.name)}</span>
        ${f.id === current ? `<span class="muted forge-note">signed in</span>` : ""}
      </button>`,
    ).join("")}</div>
    <p class="muted forge-marks">${escapeHtml(FORGE_TRADEMARKS)}</p>
    <div class="row end gap"><button value="cancel" class="btn" formnovalidate>Cancel</button></div>
  </form>`;
  // Not loaded (offline, blocked): the button keeps just the name.
  for (const img of dlg.querySelectorAll(".forge-logo img")) img.addEventListener("error", () => img.parentElement.remove());
  document.body.appendChild(dlg);
  dlg.showModal();
  return new Promise((resolve) =>
    dlg.addEventListener("close", () => {
      const f = FORGES.find((x) => x.id === dlg.returnValue) ?? null;
      dlg.remove();
      resolve(f);
    }),
  );
}

/**
 * Device flow: show a code, open the forge's device page, poll until approved,
 * then (GitHub) offer to install the App if it has no installations yet.
 * Resolves with the token (also saved in Settings), or null if cancelled.
 * @param {import("../forge/index.js").Forge} f
 */
export async function signInTo(f) {
  document.querySelector("#signin-dialog")?.remove(); // one per forge: rebuilt each time
  const dlg = document.createElement("dialog");
  dlg.id = "signin-dialog";
  dlg.innerHTML = signinHtml(f);
  document.body.appendChild(dlg);
  const step = (name) => {
    for (const el of dlg.querySelectorAll("[data-step]")) el.hidden = el.dataset.step !== name;
  };
  const go = dlg.querySelector("#signin-go");
  const app = await signInApp(f);
  let clientId = app.clientId;
  let cancelled = false;
  dlg.addEventListener("close", () => (cancelled = true), { once: true });
  dlg.showModal();

  if (!clientId) {
    step("client");
    clientId = await new Promise((resolve) => {
      go.onclick = () => resolve(dlg.querySelector("#signin-client").value.trim());
      dlg.addEventListener("close", () => resolve(""), { once: true });
    });
    if (!clientId || cancelled) return null;
    const slug = normaliseSlug(dlg.querySelector("#signin-slug")?.value);
    saveSettings({ ...settings(), [f.auth.clientIdKey]: clientId, ...(slug && { [f.auth.appSlugKey]: slug }) });
  }

  try {
    const code = await oauth(f.auth.deviceUrl, { client_id: clientId, ...(f.auth.scope && { scope: f.auth.scope }) });
    if (code.error) {
      if (f.auth.unknownClient(code)) {
        // The user's own app stays for them to fix in Settings; an entered one is forgotten so the dialog asks again.
        if (app.source === "custom") throw new Error(`${f.name} doesn't know the ${f.auth.idLabel} "${clientId}"; check it in Settings → Sign-in app`);
        // Wrong ID: forget it so the dialog asks again next time.
        const { [f.auth.clientIdKey]: _id, ...rest } = settings();
        if (f.auth.appSlugKey) delete rest[f.auth.appSlugKey];
        saveSettings(rest);
        throw new Error(`${f.name} doesn't know the ${f.auth.idLabel} "${clientId}"; check it and try again`);
      }
      throw new Error(f.auth.explain?.(code) ?? code.error_description ?? code.error);
    }
    step("code");
    dlg.querySelector("#signin-code").textContent = code.user_code;
    go.textContent = `Copy code and open ${f.name}`;
    go.onclick = () => {
      navigator.clipboard?.writeText(code.user_code).catch(() => {});
      T.opener.openUrl(code.verification_uri);
    };
    let interval = (code.interval ?? 5) * 1000;
    const deadline = Date.now() + (code.expires_in ?? 900) * 1000;
    while (!cancelled && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, interval));
      if (cancelled) break;
      const res = await oauth(f.auth.tokenUrl, { client_id: clientId, device_code: code.device_code, grant_type: DEVICE_GRANT });
      if (res.access_token) {
        // One forge at a time: this account replaces any other.
        for (const other of FORGES) if (other !== f) clearTimeout(refreshTimers.get(other.id));
        saveSettings({ ...settings(), accounts: { [f.id]: account(res, clientId) } });
        scheduleRefresh(f);
        toast(`Signed in to ${f.name}`);
        await offerInstall(f, dlg, step, go, res.access_token);
        if (dlg.open) dlg.close();
        return res.access_token;
      }
      if (res.error === "slow_down") interval += 5000;
      else if (res.error !== "authorization_pending") throw new Error(res.error_description ?? res.error);
    }
    if (!cancelled) throw new Error("The code expired; try again");
  } catch (e) {
    if (dlg.open) dlg.close();
    toast(`${f.name} sign-in failed: ${e.message ?? e}`, true);
  }
  return null;
}

/**
 * GitHub: if the App isn't installed anywhere the user can see, point them at
 * the install page, or, when it's KiVi's private built-in App (which nobody
 * but its owner can install), explain that and offer their own app.
 */
async function offerInstall(f, dlg, step, go, token) {
  if (!f.hasAppInstallation) return;
  const app = await signInApp(f);
  const url = await appInstallUrl(f);
  if (!url || (await f.hasAppInstallation(token)) !== false) return; // installed, or the forge can't tell
  const isPublic = app.source === "built" && app.slug && f.appIsPublic ? await f.appIsPublic(app.slug) : null;
  const done = new Promise((resolve) => dlg.addEventListener("close", resolve, { once: true }));
  dlg.querySelector('button[value="cancel"]').textContent = "Done";
  if (privateStepNeeded({ installed: false, source: app.source, isPublic })) {
    step("private");
    go.textContent = "Set up my own app…";
    go.onclick = () => {
      hintOpenSettings("signin-app"); // the page may reload once this dialog is done: the hint outlives that
      dlg.close();
    };
    dlg.querySelector("#signin-install-anyway").onclick = () => T.opener.openUrl(url);
  } else {
    step("install");
    go.textContent = `Install on ${f.name}`;
    go.onclick = () => T.opener.openUrl(url);
  }
  await done;
}

/** sessionStorage key: Settings section to open once the page has settled (see account.js). */
export const OPEN_SETTINGS_HINT = "kivi.openSettings";

/** Remember to open Settings at `section` once the page has settled, even across a reload (account.js reads it). */
export function hintOpenSettings(section) {
  try {
    sessionStorage.setItem(OPEN_SETTINGS_HINT, section);
  } catch {
    // no hint: the user opens Settings themselves
  }
}

/** Ask the header to open Settings, scrolled to a section (account.js owns the dialog). */
export const openSettingsAt = (section) => window.dispatchEvent(new CustomEvent("kivi:open-settings", { detail: { section } }));

/**
 * The explanation for a repository the forge answered 404 for ("add" in Remote
 * project…, "link" in Link to remote…): a typo, or private and out of reach of
 * the app signed in with. GitHub only reaches repositories the App is
 * installed on, so the message says which way out fits: repository access,
 * your own app (the built-in one is private), or, for a repository someone
 * else owns, asking its owner to install your app. Returns HTML (`nwo` escaped).
 * @param {import("../forge/index.js").Forge} f
 * @param {string} nwo  "owner/repo" as typed
 * @param {"add"|"link"} verb
 */
export async function notFoundHtml(f, nwo, verb) {
  const name = escapeHtml(nwo);
  const lead = `<code>${name}</code> isn't on ${escapeHtml(f.name)}`;
  const token = tokenFor(f);
  if (!token) return `${lead}, or it's private: sign in to ${escapeHtml(f.name)} to ${verb} it`;
  if (!f.auth.appSlugKey) return `${lead}, or this account can't see it`; // no install concept (GitLab)
  const app = await signInApp(f);
  const isPublic = app.source === "built" && app.slug && f.appIsPublic ? await f.appIsPublic(app.slug) : null;
  let login = null;
  try {
    login = (await f.user(token)).login;
  } catch {
    // unknown: treated as the user's own repository
  }
  const owner = nwo.split("/")[0];
  const kind = notFoundCase({ signedIn: true, login, owner, source: app.source, isPublic });
  const url = app.slug ? f.web.appInstall(app.slug) : null;
  const ownApp = `<a href="#" data-open-settings>Use your own app</a>`;
  if (kind === "own-private-builtin") return `${lead}, or it's private: KiVi's built-in app can't reach your private repositories. ${ownApp}`;
  if (kind === "shared-private-builtin") return `${lead}, or it's private. ${escapeHtml(owner)} would have to install an app on it, and KiVi's built-in app is private so nobody but its owner can. ${ownApp}`;
  const access = url ? `If it's private, add it to KiVi's <a href="${escapeHtml(url)}">repository access</a>, then try again` : `If it's private, add it to your app's repository access, then try again`;
  if (kind === "shared") {
    return `${lead}, or KiVi can't see it. If <code>${escapeHtml(owner)}</code> shared it with you, only its owner (for an organisation: an owner of it) can install your app on it: ${
      url ? `<button type="button" class="btn small" data-copy-install="${escapeHtml(url)}" data-owner="${escapeHtml(owner)}">Copy install link for the owner</button>` : "set your app's URL name in Settings → Sign-in app to get a link"
    }. If you can administer it yourself, ${url ? `add it to your app's <a href="${escapeHtml(url)}">repository access</a>` : "add it to your app's repository access"}.`;
  }
  return `${lead}, or KiVi can't see it. ${access}`;
}

/** Fill `el` with notFoundHtml and make its links work (copy link, open Settings). */
export async function showNotFound(el, f, nwo, verb) {
  el.innerHTML = await notFoundHtml(f, nwo, verb);
  el.querySelector("[data-open-settings]")?.addEventListener("click", (e) => {
    e.preventDefault();
    openSettingsAt("signin-app");
  });
  const copy = el.querySelector("[data-copy-install]");
  copy?.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(copy.dataset.copyInstall);
      toast(`Install link copied: send it to ${copy.dataset.owner}; it only works if your app can be installed on other accounts (see Your own sign-in app)`);
    } catch (e) {
      toast(`Couldn't copy the link: ${e.message ?? e}`, true);
    }
  });
  el.hidden = false;
}
