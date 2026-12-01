// Which sign-in app is used, when a changed app signs you out, and which
// explanation a missing repository gets (gjs, no network).
//   gjs -m tests/signin-app.js

import { buildCustomApps, clientIdLooksOdd, mustSignOut, normaliseSlug, notFoundCase, pickApp, privateAppNote, privateStepNeeded } from "../src/desktop/signin-app.js";

let failures = 0;
const check = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failures++;
  print(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : `\n     got  ${JSON.stringify(got)}\n     want ${JSON.stringify(want)}`}`);
};

// normaliseSlug: every way of pasting the app's address.
check("slug: bare name", normaliseSlug("my-kivi"), "my-kivi");
check("slug: app page", normaliseSlug("https://github.com/apps/my-kivi"), "my-kivi");
check("slug: no scheme", normaliseSlug("github.com/apps/my-kivi"), "my-kivi");
check("slug: install page", normaliseSlug("https://github.com/apps/my-kivi/installations/new"), "my-kivi");
check("slug: trimmed", normaliseSlug("  my-kivi \n"), "my-kivi");
check("slug: dots and odd characters are not names", [normaliseSlug("."), normaliseSlug(".."), normaliseSlug("a b"), normaliseSlug("-x")], ["", "", "", ""]);
check("slug: query and fragment dropped", [normaliseSlug("https://github.com/apps/my-kivi?tab=x"), normaliseSlug("github.com/apps/my-kivi#x")], ["my-kivi", "my-kivi"]);
check("slug: other addresses and an empty /apps/ are not names", [normaliseSlug("https://github.com/my-kivi"), normaliseSlug("https://github.com/apps/")], ["", ""]);
check("slug: lower-cased", normaliseSlug("My-Kivi"), "my-kivi");
check("slug: empty and missing", [normaliseSlug(""), normaliseSlug(undefined), normaliseSlug(null)], ["", "", ""]);

// pickApp: custom → built → entered, slug from the same source.
const custom = { clientId: "Iv23-mine", slug: "mine" };
const built = { clientId: "Iv23-built", appSlug: "kivi" };
const entered = { clientId: "Iv23-typed", slug: "typed" };
check("custom wins over built", pickApp({ custom, built, entered }), { clientId: "Iv23-mine", slug: "mine", source: "custom" });
check("built wins over entered", pickApp({ built, entered }), { clientId: "Iv23-built", slug: "kivi", source: "built" });
check("entered when nothing else", pickApp({ entered }), { clientId: "Iv23-typed", slug: "typed", source: "entered" });
check("nothing", pickApp({}), { clientId: "", slug: null, source: null });
check("no arguments", pickApp(), { clientId: "", slug: null, source: null });
check("custom without slug never borrows the built-in slug", pickApp({ custom: { clientId: "Iv23-mine" }, built }), { clientId: "Iv23-mine", slug: null, source: "custom" });
check("built without slug never borrows the entered one", pickApp({ built: { clientId: "Iv23-built" }, entered }), { clientId: "Iv23-built", slug: null, source: "built" });
check("empty custom is ignored", pickApp({ custom: { clientId: "  ", slug: "x" }, built }), { clientId: "Iv23-built", slug: "kivi", source: "built" });
check("custom id is trimmed, slug normalised", pickApp({ custom: { clientId: " Iv23-mine ", slug: "https://github.com/apps/mine/installations/new" } }), { clientId: "Iv23-mine", slug: "mine", source: "custom" });
check("non-string client id ignored", pickApp({ custom: { clientId: 5 }, built }).source, "built");

// mustSignOut: only a recorded, different app.
check("different app signs out", mustSignOut({ auth: { clientId: "A" } }, "B"), true);
check("same app stays", mustSignOut({ auth: { clientId: "A" } }, "A"), false);
check("legacy account without auth stays", mustSignOut({ token: "x", auth: null }, "B"), false);
check("auth without a client id stays", mustSignOut({ auth: {} }, "B"), false);
check("no account", mustSignOut(undefined, "B"), false);
check("no app configured: nothing to compare", mustSignOut({ auth: { clientId: "A" } }, ""), false);

// privateStepNeeded: the explanation only for a private built-in app not installed anywhere.
check("private step: built, not installed, private", privateStepNeeded({ installed: false, source: "built", isPublic: false }), true);
check("private step: public app", privateStepNeeded({ installed: false, source: "built", isPublic: true }), false);
check("private step: unknown (offline)", privateStepNeeded({ installed: false, source: "built", isPublic: null }), false);
check("private step: custom app", privateStepNeeded({ installed: false, source: "custom", isPublic: false }), false);
check("private step: entered app", privateStepNeeded({ installed: false, source: "entered", isPublic: false }), false);
check("private step: installed already", privateStepNeeded({ installed: true, source: "built", isPublic: false }), false);
check("private step: installation unknown", privateStepNeeded({ installed: null, source: "built", isPublic: false }), false);

// notFoundCase
const nf = (o) => notFoundCase({ signedIn: true, login: "alice", owner: "alice", source: "custom", isPublic: null, ...o });
check("not found: signed out", nf({ signedIn: false }), "signed-out");
check("not found: own repository, own app", nf({}), "own");
check("not found: own repository, public built-in app", nf({ source: "built", isPublic: true }), "own");
check("not found: own repository, built-in app of unknown visibility", nf({ source: "built", isPublic: null }), "own");
check("not found: own repository, private built-in app", nf({ source: "built", isPublic: false }), "own-private-builtin");
check("not found: someone else's repository", nf({ owner: "bob" }), "shared");
check("not found: owner compared without case", nf({ owner: "ALICE" }), "own");
check("not found: someone else's, private built-in app", nf({ owner: "bob", source: "built", isPublic: false }), "shared-private-builtin");
check("not found: login unknown counts as own", nf({ login: null, owner: "bob" }), "own");

// clientIdLooksOdd: a warning only.
check("github id ok", clientIdLooksOdd("github", "Iv23liJya5iBKP7blH81"), false);
check("github old id ok", clientIdLooksOdd("github", "Iv1.8a61f9b3a7aba766"), false);
check("github id odd", clientIdLooksOdd("github", "12345"), true);
check("gitlab id ok", clientIdLooksOdd("gitlab", "a".repeat(64)), false);
check("gitlab id odd", clientIdLooksOdd("gitlab", "abc"), true);
check("unknown forge never odd", clientIdLooksOdd("other", "x"), false);

// buildCustomApps
check(
  "customApps from the form",
  buildCustomApps([
    { forge: "github", on: true, clientId: " Iv23-mine ", slug: "github.com/apps/mine/installations/new" },
    { forge: "gitlab", on: true, clientId: "  ", slug: undefined },
  ]),
  { github: { clientId: "Iv23-mine", slug: "mine" } },
);
check("unticked forge dropped", buildCustomApps([{ forge: "github", on: false, clientId: "Iv23-mine", slug: "mine" }]), {});
check("gitlab has no slug", buildCustomApps([{ forge: "gitlab", on: true, clientId: "x" }]), { gitlab: { clientId: "x" } });

// privateAppNote
check("private note: nothing for a public app", privateAppNote({ source: "custom", isPublic: true }), "");
check("private note: nothing when unknown (offline)", privateAppNote({ source: "custom", isPublic: null }), "");
check("private note: nothing without an app", privateAppNote({ source: null, isPublic: false }), "");
check("private note: built-in app", privateAppNote({ source: "built", isPublic: false }).startsWith("KiVi's built-in app is private"), true);
check("private note: own app says who can install it and the way out", /only the account that owns it/.test(privateAppNote({ source: "custom", isPublic: false })) && /Any account/.test(privateAppNote({ source: "entered", isPublic: false })), true);

if (failures) {
  print(`${failures} failed`);
  throw new Error("tests failed");
}
print("all passed");
