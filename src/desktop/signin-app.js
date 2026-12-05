// Which sign-in app KiVi uses, and when that changes what the user sees. Pure
// (no DOM, no Tauri), so it runs under gjs and Node like update-check.js.

/**
 * "https://github.com/apps/my-kivi/installations/new", "github.com/apps/my-kivi"
 * or "my-kivi" → "my-kivi".
 * @param {string} text
 */
export function normaliseSlug(text) {
  let t = String(text ?? "").trim().replace(/[?#].*$/, "");
  if (t.includes("/apps/")) t = t.replace(/^.*\/apps\//, "").replace(/\/.*$/, "");
  t = t.toLowerCase(); // GitHub's URL names are lower case
  return /^[a-z0-9][a-z0-9-]*$/.test(t) ? t : ""; // a bare name only: no other address, "." or ".."
}

/**
 * Choose the app: the user's own (Settings → Sign-in app), else the one built
 * in, else the one entered when the build had none. The slug always comes from
 * the same source as the client ID: a custom client ID with the built-in slug
 * would send the user to another app's install page.
 * @param {{custom?: {clientId?: string, slug?: string}|null, built?: {clientId?: string, appSlug?: string}|null,
 *   entered?: {clientId?: string, slug?: string}|null}} sources
 * @returns {{clientId: string, slug: string|null, source: "custom"|"built"|"entered"|null}}
 */
export function pickApp({ custom, built, entered } = {}) {
  const id = (v) => (typeof v === "string" ? v.trim() : "");
  const slugOf = (v) => normaliseSlug(v) || null;
  if (id(custom?.clientId)) return { clientId: id(custom.clientId), slug: slugOf(custom.slug), source: "custom" };
  if (id(built?.clientId)) return { clientId: id(built.clientId), slug: slugOf(built.appSlug), source: "built" };
  if (id(entered?.clientId)) return { clientId: id(entered.clientId), slug: slugOf(entered.slug), source: "entered" };
  return { clientId: "", slug: null, source: null };
}

/**
 * Whether a saved account must be signed out because the app that issued its
 * token isn't the one in use now. Accounts without a recorded app (earlier
 * versions) are left alone, and so is everything when no app is configured.
 * @param {{auth?: {clientId?: string}|null}|null|undefined} account
 * @param {string} effectiveClientId
 */
export function mustSignOut(account, effectiveClientId) {
  const had = account?.auth?.clientId;
  return !!had && !!effectiveClientId && had !== effectiveClientId;
}

/**
 * The "private built-in app" explanation replaces the install step when the
 * App isn't installed anywhere, is the built-in one and GitHub says it's
 * private. Unknown (offline, rate limited) keeps the normal step.
 * @param {{installed: boolean|null, source: string|null, isPublic: boolean|null}} s
 */
export function privateStepNeeded({ installed, source, isPublic }) {
  return installed === false && isPrivateBuiltin({ source, isPublic });
}

/** KiVi's built-in app, and GitHub says it's private (so nobody but its owner can install it). */
export const isPrivateBuiltin = ({ source, isPublic }) => source === "built" && isPublic === false;

/**
 * Why a repository wasn't found, for the message that explains what to do.
 * @param {{signedIn: boolean, login?: string|null, owner: string, source: string|null, isPublic: boolean|null}} c
 * @returns {"signed-out"|"own-private-builtin"|"own"|"shared"|"shared-private-builtin"}
 */
export function notFoundCase({ signedIn, login, owner, source, isPublic }) {
  if (!signedIn) return "signed-out";
  const privateBuiltin = isPrivateBuiltin({ source, isPublic });
  const shared = !!login && !!owner && owner.toLowerCase() !== login.toLowerCase();
  if (shared) return privateBuiltin ? "shared-private-builtin" : "shared";
  return privateBuiltin ? "own-private-builtin" : "own";
}

/** Client IDs that look wrong (still saved: formats change). */
export function clientIdLooksOdd(forgeId, id) {
  if (forgeId === "github") return !/^Iv[0-9a-z.]{6,}$/i.test(id);
  if (forgeId === "gitlab") return !/^[0-9a-f]{64}$/i.test(id);
  return false;
}

/**
 * The `customApps` setting from the form: forges that are unticked or have no
 * client ID are dropped.
 * @param {Array<{forge: string, on: boolean, clientId: string, slug?: string}>} rows
 */
export function buildCustomApps(rows) {
  const out = {};
  for (const r of rows) {
    const clientId = (r.clientId ?? "").trim();
    if (!r.on || !clientId) continue;
    const slug = normaliseSlug(r.slug);
    out[r.forge] = { clientId, ...(slug && { slug }) };
  }
  return out;
}

/**
 * The note under Settings → Sign-in app about an app GitHub says is private (its
 * public page is a 404): only the account that owns it can install it.
 * @param {{source: string|null, isPublic: boolean|null}} a
 * @returns {string}  "" when there's nothing to say (public, unknown, or no app)
 */
export function privateAppNote({ source, isPublic }) {
  if (isPublic !== false) return "";
  if (source === "built") return "KiVi's built-in app is private: only its owner can give it access to private repositories. Use your own app to reach yours.";
  if (source === "custom" || source === "entered") return "GitHub says this app is private (or its URL name is wrong): only the account that owns it can install it, so for any other account GitHub shows “page not found”. To use it with other accounts, make it public (Any account) in its settings.";
  return "";
}
