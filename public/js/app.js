// App shell: sign-in, routing, the photo grid view, search and filters, live updates.
import { getScore, setUser, syncFromBoard, onScoreChange, needsSync } from "./provisional.js";
import { noteNewest, newSince, lastLooked, caughtUp, caughtUpOnQuestions, refreshSeen, settleSeen, hasNewChange, seenPointsWeek, markPointsSeen, reshuffle } from "./news.js";
import { navMarks, streakAtRisk, newPhotosHref, freshLabel, circleName, askFace } from "./lib/marks.js";
import { circle, drawCircles, myPerson } from "./circle.js";
import { weekStart } from "./lib/scoring.js";
import { api, state, imgUrl, photoCache, forgetPhotoList, personSuggestions, bootSettled, bootDone, loadPeople, needNames, loadFacets, loadCollections, refreshLists, showStored, bootRequest, forgetLists, remember, matchPeople, personName, albumName, groupName } from "./api.js";
import { whoIs, shellOf } from "./lib/listcache.js";
import { CACHE_VERSION, validEntry, planFor, changesCover, canCatchUp, rowsFor, applyChanges, recordToSave } from "./lib/photocache.js";
import { setStars, setVote, addToAlbumDialog, moveToAlbumDialog, renderAlbumsPage, editAlbumDialog, groupDialog } from "./collections.js";
import { BRANCHES, PARAM, branchLabel, ruleFromParams } from "./lib/group.js";
import { h, clear, $, icon, dotted, siteLogo, setFavicons, iconButton, toast, dialog, confirmDialog, chipInput, chipList, pickerField, combobox } from "./ui.js";
import { Grid, R } from "./grid.js";
import { loadGate } from "./lib/loadgate.js";
import { parseWhen, decadeOf } from "./lib/dates.js";
import { Lightbox } from "./lightbox.js";
import { bulkEdit, rotateMany } from "./editor.js";
import { flushAll, sendLeftovers } from "./saving.js";
import { offerPagePill } from "./savepill.js";
import { rowFacts, photoFacts, countsDelta } from "./lib/pending.js";
import { NO_ONE } from "./lib/noone.js";
import { Q_LABELS } from "./lib/questions.js";
import { onUploaded } from "./uploadnotify.js";
// Pages and action-only tools not needed for the first screen load when first opened (the browser fetches each once; see src/assets.js).
const later = {
  stories: () => import("./stories-page.js"), about: () => import("./bio-page.js"), aboutDialog: () => import("./about.js"), albumAbout: () => import("./album-about.js"), print: () => import("./print-page.js"),
  upload: () => import("./upload.js"), people: () => import("./people-page.js"), family: () => import("./family-page.js"),
  admin: () => import("./admin-page.js"), manage: () => import("./manage-page.js"), more: () => import("./more-page.js"), alerts: () => import("./alerts-page.js"), access: () => import("./access.js"),
  faces: () => import("./faces.js"), download: () => import("./download.js"),
};
import { shareDialog } from "./share.js";
import { clearShared } from "./lib/sharing.js";
import { savedSort, saveSort } from "./lib/sortpref.js";
import { NONE, withTotal, waitingHref, waitingRows } from "./lib/waiting.js";
import { shouldPing, recheckIn } from "./lib/visits.js";
import { canManage, canFix, canSeeTree } from "./lib/manage-tabs.js";
import { MAX_PRINT_PHOTOS } from "./lib/print-layout.js";
import { matchedName } from "./lib/pnames.js";
import { markRow, stepRow } from "./ui.js"; // the arrow keys of the search box
import { nonAdminRoute } from "./lib/admin-tabs.js";
import { watchViewport } from "./viewport.js";
import { moreRow, menuDialog } from "./ui.js";

const app = $("#app");
watchViewport(); // on-screen keyboard: keep the viewer and dialogs inside what is visible (see app.css, html.kb-up)
const LIST_PARAMS = ["q", "newer", "near", "dnear", "when", "person", "pmode", "descendants_of", "ancestors_of", "siblings_of", "tree_of", "partners", "group", "album", "story", "has", "starred", "down", "uploaded", "requests", "asked", "with", "added", "tag", "place", "decade", "needs", "batch", "sort", "trash"];
let listSince = null; // where the "uploaded since" filter starts, as the server worked it out
let grid, lightbox, view, listKey = null, listRows = [], pollTimer, searchInput, selBar, chipsBar, jumpBar, countEl, toolsEl, checkBar;

// ---------- routing ----------
function route() {
  const [path, query = ""] = location.hash.replace(/^#/, "").split("?");
  return { path: path || "/", params: new URLSearchParams(query) };
}
function setParams(update, { replace = false, histState = null } = {}) {
  const { path, params } = route();
  for (const [k, v] of Object.entries(update)) {
    params.delete(k);
    for (const x of [v].flat()) if (x !== null && x !== undefined && x !== "") params.append(k, x);
  }
  const qs = params.toString();
  const hash = `#${path === "/" || !path ? "/" : path}${qs ? `?${qs}` : ""}`;
  if (replace) history.replaceState(history.state, "", hash); else history.pushState(histState, "", hash);
  onRoute();
}

// ---------- sign in ----------
function renderLogin(message, { back = false } = {}) {
  const pw = h("input", { type: "password", autocomplete: "current-password", placeholder: "Family password", required: true, autofocus: true });
  const err = h("p.error", message || "");
  const form = h("form.login-card", {
    onsubmit: async (e) => {
      e.preventDefault();
      try {
        await api("/api/login", { method: "POST", body: { password: pw.value } });
        boot();
      } catch (ex) { err.textContent = ex.message; pw.select(); }
    },
  }, h("div.login-logo", siteLogo(state.site)), h("h1", state.site.title),
    route().path === "/upload" && (route().params.get("shared") || route().params.get("claim"))
      ? h("p.notice", "Sign in to upload the photos you shared. They'll be waiting on the Upload page.") : null,
    h("p.muted", back ? "Enter the family password to help label the photos." : "Enter the family password to see and help label the photos."), pw, h("button.primary", "Sign in"), err,
    back ? h("button.link", { type: "button", onclick: backToPhotos }, "← Back to the photos") : null,
    state.site.request_access ? h("div.or-request", h("span", "or"),
      h("button", { type: "button", onclick: () => accessScreen({ back }) }, "Request access")) : null,
    h("button.link.about-link", { type: "button", onclick: () => later.aboutDialog().then((m) => m.aboutDialog()) }, "How this site works, and your privacy"));
  clear(app, h("div.login", form));
  pw.focus();
}

/**
 * The request card instead of the password box: the form, or where this browser's request stands (always asked first, so nobody who is
 * waiting is offered to ask again). `back`: they came from the photos, not from the sign-in page.
 */
async function accessScreen({ back = false, status } = {}) {
  const access = await later.access();
  status ??= await access.pendingRequest();
  if (status === "approved") return enterAgain();
  access.requestAccessScreen(app, state.site, { status, onApproved: enterAgain, onStatus: (now) => { if (state.me?.viewer) state.me.access = now === "none" ? null : now; },
    ...(back ? { back: "Back to the photos", onBack: backToPhotos, onPassword: () => renderLogin("", { back }) } : { onBack: () => renderLogin() }) });
}
const backToPhotos = () => { dropGrid(); renderShell(); lastPath = null; onRoute(); };
/** Start again as whoever this browser is now (it has just been let in, or let do more). */
function enterAgain() { dropGrid(); lastPath = null; forgetLists(); state.me = null; return boot(); }

async function askName(force = false) {
  if (state.me.name && !force) return;
  const input = h("input", { type: "text", value: state.me.name || "", placeholder: "e.g. Aunt Mary", autocomplete: "name" });
  for (;;) {
    const ok = await dialog(force ? "Change your name" : "Welcome! What's your name?", h("div",
      h("p.muted", "It's shown next to the information you add, so everyone knows who to ask."), input),
      force ? [{ label: "Cancel", value: false }, { label: "Save", value: true, primary: true }] : [{ label: "Continue", value: true, primary: true }],
      { onOpen: () => input.focus(), check: () => (input.value.trim() ? null : ["Type your name first", input]) });
    if (!ok && force) return;
    const name = input.value.trim();
    if (!name) continue;
    try {
      const saved = await api("/api/me", { method: "POST", body: { name } });
      state.me.name = name;
      remember();
      if (saved?.taken) setTimeout(() => later.alerts().then((m) => m.nameTakenNotice(name)), 300);
      updateDots();
      return;
    }
    catch (e) { toast(e.message, { error: true }); }
  }
}

// ---------- shell ----------
function navLinks(cls) {
  const me = state.me;
  if (me.viewer) return h(`nav.${cls}`,
    h("a", { href: "#/", "data-nav": "photos" }, icon("photos"), h("span", "Photos")),
    h("a", { href: "#/people", "data-nav": "people" }, icon("people"), h("span", "People")),
    h("a", { href: "#/albums", "data-nav": "albums" }, icon("album"), h("span", "Library")));
  const isBottom = cls === "bottom";
  return h(`nav.${cls}`,
    h("a", { href: "#/", "data-nav": "photos" }, icon("photos"), h("span", "Photos")),
    h("a", { href: "#/people", "data-nav": "people" }, icon("people"), h("span", "People")),
    h("a", { href: "#/albums", "data-nav": "albums" }, icon("album"), h("span", "Library")),
    h("a", { href: "#/?needs=1", "data-nav": "needs" }, icon("help"), h("span", "Needs info")),
    !isBottom && (me.can_upload || me.is_admin) ? h("a", { href: "#/upload", "data-nav": "upload" }, icon("upload"), h("span", "Upload")) : null,
    h("button.you", { type: "button", "data-nav": "admin", "aria-haspopup": "dialog", onclick: meMenu }, circle(), h("span.you-label", circleName(me))));
}

/**
 * What needs the admin (access requests, photos flagged for deletion, browsers waiting for trust), as a number on the
 * circle and a row each at the top of its menu. Admins only: others never get the data.
 */
function setWaiting(w) {
  if (!state.me?.is_admin || !w) return;
  state.me.admin_waiting = w;
  state.me.access_waiting = w.access;
  updateDots();
  window.dispatchEvent(new CustomEvent("admin-waiting-changed", { detail: w }));
}
/** A page that knows one count changed says so ({ access: 2 }); the sum and the tab are worked out here. */
window.addEventListener("admin-waiting", (e) => setWaiting(withTotal({ ...(state.me?.admin_waiting || NONE), ...e.detail })));

let lookAgain = () => {}; // the top search's suggestions, once more
/** Everyone's other names have arrived (needNames in api.js): what is being searched for may be one of them. */
window.addEventListener("people-names", () => { lookAgain(); if (state.me && route().path === "/") renderMatches(route().params); });

function renderShell() {
  const narrow = matchMedia("(max-width: 600px)").matches;
  searchInput = h("input", { type: "search", placeholder: narrow ? "Search photos…" : "Search people, places, years, tags…", "aria-label": "Search", enterkeyhint: "search",
    role: "combobox", autocomplete: "off", "aria-autocomplete": "list", "aria-expanded": "false", "aria-controls": "top-suggest" });
  const suggest = h("ul.suggest#top-suggest", { role: "listbox", "aria-label": "Suggestions", hidden: true });
  const goes = new Map(); // a row -> what picking it does
  let marked = -1, rowIds = 0;
  const open = (on) => { suggest.hidden = !on; searchInput.setAttribute("aria-expanded", String(on)); if (!on) { marked = -1; markRow(searchInput, suggest, -1); } };
  const row = (kind, label, go) => {
    const li = h("li", { role: "option", id: `top-suggest-${++rowIds}`, "aria-selected": "false", onmousedown: (e) => { e.preventDefault(); take(li); } }, h("small", kind), label);
    goes.set(li, go);
    return li;
  };
  const take = (li) => { clearTimeout(t); clearTimeout(storyTimer); storySeq++; searchInput.value = ""; open(false); goes.get(li)(); };
  let t, storyTimer = 0, storySeq = 0;
  const showSuggest = () => {
    const q = searchInput.value.trim().toLowerCase();
    const items = [];
    if (q) {
      // "June", "summer", "August 1993", "Christmas in the 80s": a When filter (by the photo's date, not words in it).
      const w = parseWhen(q);
      if (w) items.push({ label: w.label, kind: "When", set: { when: searchInput.value.trim(), q: null } });
      // Picking a person adds them to anyone already chosen: photos with all of them together.
      const chosen = route().path === "/" ? route().params.getAll("person") : [];
      for (const p of matchPeople(q).filter((p) => !chosen.includes(String(p.id))).slice(0, 4)) {
        items.push({ label: p.name, hint: matchedName(p, q), kind: chosen.length ? "And person" : "Person", set: { person: [...chosen, p.id], q: null } });
      }
      for (const g of state.collections.groups.filter((x) => x.name.toLowerCase().includes(q)).slice(0, 3)) items.push({ label: g.name, kind: "Group", set: { group: g.id, q: null } });
      for (const a of state.collections.albums.filter((x) => x.name.toLowerCase().includes(q)).slice(0, 3)) items.push({ label: a.name, kind: "Album", set: { album: a.id, q: null } });
      for (const p of state.facets.places.filter((x) => x.v.toLowerCase().includes(q)).slice(0, 3)) items.push({ label: p.v, kind: "Place", set: { place: p.v, q: null } });
      for (const x of state.facets.tags.filter((x) => x.v.toLowerCase().startsWith(q)).slice(0, 3)) items.push({ label: x.v, kind: "Tag", set: { tag: x.v, q: null } });
    }
    goes.clear(); marked = -1; searchInput.removeAttribute("aria-activedescendant");
    clear(suggest, items.map((it) => row(it.kind, it.hint ? h("span", it.label, h("span.name-hint", ` · ${it.hint}`)) : it.label, () => setParams(it.set))));
    open(!!items.length);
    // Stories match by their words too (asked of the server, so a little later than the rest).
    clearTimeout(storyTimer);
    const mine = ++storySeq;
    if (q.length >= 2) storyTimer = setTimeout(() => api(`/api/stories?q=${encodeURIComponent(q)}`).then((r) => {
      if (mine !== storySeq || searchInput.value.trim().toLowerCase() !== q) return;
      for (const s of r.stories.slice(0, 3)) suggest.append(row("Story", s.title, () => { location.hash = `#/story/${s.id}`; }));
      if (suggest.hidden && suggest.children.length) open(true);
    }).catch(() => {}), 250);
  };
  lookAgain = () => { if (document.activeElement === searchInput && searchInput.value.trim()) showSuggest(); };
  searchInput.addEventListener("focus", () => needNames());
  searchInput.addEventListener("input", () => {
    showSuggest();
    clearTimeout(t);
    t = setTimeout(() => { if (route().path === "/") setParams({ q: searchInput.value.trim() || null }, { replace: true }); }, 450);
  });
  searchInput.addEventListener("keydown", (e) => {
    if ((e.key === "ArrowDown" || e.key === "ArrowUp") && !suggest.hidden) {
      e.preventDefault();
      marked = stepRow(marked, suggest.children.length, e.key);
      markRow(searchInput, suggest, marked);
      return;
    }
    if (e.key === "Enter" && marked >= 0) { e.preventDefault(); take(suggest.children[marked]); searchInput.blur(); return; }
    if (e.key === "Enter") {
      clearTimeout(t); clearTimeout(storyTimer); storySeq++; open(false); searchInput.blur();
      const text = searchInput.value.trim();
      // Months, seasons and holidays (any year), or a month of a year: filter by date. Plain years and decades stay
      // a word search, which also finds them in captions and tags.
      const w = parseWhen(text);
      const set = w && (w.months || !/^\d{4}s?$|^'?\d0s$/.test(text.toLowerCase())) ? { when: text, q: null } : { q: text || null };
      if (set.when) searchInput.value = "";
      if (route().path !== "/") location.hash = `#/?${new URLSearchParams(Object.entries(set).filter(([, v]) => v)).toString()}`; else setParams(set);
    }
    if (e.key === "Escape") open(false);
  });
  searchInput.addEventListener("blur", () => setTimeout(() => open(false), 150));

  const mobileUpload = !state.me.viewer && (state.me.can_upload || state.me.is_admin)
    ? h("a.icon-btn.mobile-upload-btn", { href: "#/upload", title: "Upload photos", "aria-label": "Upload photos" }, icon("upload"))
    : null;
  const sideNav = navLinks("side");
  const bottomNav = navLinks("bottom");
  const viewerBtns = state.me.viewer
    ? [h("button.icon-btn.about-btn", { type: "button", onclick: () => { if (hasNewChange()) location.hash = "#/about"; else later.aboutDialog().then((m) => m.aboutDialog()); }, title: "About this site", "aria-label": "About this site" }, icon("about")),
       viewerButton(state.me.access)]
    : null;
  if (!state.me.viewer) setUser({ id: state.me.id, muted: !!state.me.points_muted });
  const header = h("header.top",
    h("a.brand", { href: "#/", "aria-label": state.site.title || "Home" }, siteLogo(state.site), h("span", state.site.title)),
    h("form.search", { role: "search", onsubmit: (e) => e.preventDefault() }, icon("search"), searchInput, suggest),
    sideNav,
    mobileUpload,
    viewerBtns);
  view = h("main#view");
  selBar = h("div.selbar", { hidden: true });
  clear(app, header, view, bottomNav, selBar);
}

/** The last button of someone who can only look: Sign in, or, once this browser has asked to be let in, where that stands. */
function viewerButton(access) {
  const [label, title, go] = access === "requested" ? ["Request sent", "Waiting for an admin to answer. Tap to see where it stands", () => accessScreen({ back: true, status: access })]
    : access === "view" || (access === "denied" && state.me.via === "approved") ? ["View only", "You can look at everything. Tap to ask to add names, dates and places too", () => accessScreen({ back: true, status: access })]
    : ["Sign in", "Sign in with the family password to add names, dates and places", () => renderLogin("", { back: true })];
  return h(`button.signin${label === "Sign in" ? "" : ".quiet"}`, { type: "button", onclick: go, title }, label);
}

async function meMenu() {
  const me = state.me;
  const news = marksNow().circle;
  if (news.points) markPointsSeen(weekStart()); // the points are the first thing in the menu: seen now
  let dlgRef = null;
  let action = null;
  const pick = (v) => () => { action = v; dlgRef?.close(); };
  const card = h("div.me-pts-card");
  const lbBtn = () => h("button.more-menu-lb", { type: "button", onclick: pick("leaderboard") }, icon("star"), "Leaderboard");
  const mutedLb = h("div", { hidden: true }, lbBtn());
  const drawCard = () => {
    const s = getScore();
    if (s.muted) { card.hidden = true; mutedLb.hidden = false; return; }
    card.hidden = false;
    mutedLb.hidden = true;
    const pct = Math.min(100, Math.round((100 * s.week) / Math.max(1, s.threshold)));
    const rem = Math.max(0, s.threshold - s.week);
    clear(card,
      h("div.me-pts-row",
        h("strong", `This week: ${s.week.toLocaleString()} pts`),
        s.streakLen >= 1 ? h("span.streak-badge", `🔥 ${s.streakLen} wk streak`) : null),
      h("div.me-pts-bar", h("span", { style: { width: `${pct}%` } })),
      h("div.me-pts-foot",
        h("small.muted", rem > 0 ? `${rem} to keep streak · All time: ${s.all.toLocaleString()}` : `Streak secured!${s.streakBonus ? ` (+${s.streakBonus} bonus)` : ""} · All time: ${s.all.toLocaleString()}`)),
      lbBtn());
  };
  drawCard();
  if (!state.me.points_muted && needsSync()) {
    api("/api/leaderboard?range=all", { quiet: true }).then((d) => { syncFromBoard(d); drawCard(); }).catch(() => {});
  }
  // What the number or the dot was about comes first: one row per thing, each going straight to its page.
  const person = myPerson();
  const row = (ic, label, go, extra = null) => moreRow(ic, label, pick(go), { extra });
  const forYou = [
    ...(me.is_admin ? waitingRows(me.admin_waiting).map(([ic, words, href]) => row(ic, words, href)) : []),
    askFace(me, person) ? row("face", `You're linked to ${person.name}. Choose your picture`, "you") : null,
    news.change ? row("sparkle", "What's new on this site", "news", h("span.new-badge", "New")) : null,
  ].filter(Boolean);
  const content = h("div.more-menu",
    forYou.length ? h("div.for-you", forYou) : null,
    h("div.more-menu-head",
      h("div.more-menu-id",
        circle({ big: true }),
        h("div", h("strong", me.name || "You"),
          person ? h("small.muted", dotted(person.name, me.devices > 1 ? `${me.devices} devices` : null))
            : h("button.link", { type: "button", onclick: pick("you") }, "Which person are you?"))),
      card,
      mutedLb,
      h("div.more-menu-quick",
        h("button", { type: "button", onclick: pick("name") }, "Change name"),
        h("button.danger", { type: "button", onclick: pick("out") }, "Sign out"))),
    h("div.more-menu-sec",
      h("h3.lbl", "Your settings"),
      row("face", "Profile & Theme", "you"),
      row("mail", "Alerts", "alerts"),
      row("people", "My devices", "devices"),
      row("link", "Share links", "share")),
    h("div.more-menu-sec",
      h("h3.lbl", "Site"),
      canManage(me) ? row("wrench", "Manage library", "manage") : null,
      row("shield", me.is_admin ? "Admin tools" : "Admin sign-in", "admin"),
      row("about", "About", "about")));
  await dialog(null, content, [{ label: "Close", value: false }], { onOpen: (d) => { dlgRef = d; }, label: circleName(me) });
  if (action?.startsWith("#/")) location.hash = action;
  if (action === "name") askName(true);
  if (action === "out") signOut();
  if (action === "leaderboard") later.people().then((m) => m.leaderboardDialog());
  if (action === "you") location.hash = "#/more/you";
  if (action === "alerts") location.hash = "#/alerts";
  if (action === "devices") location.hash = "#/devices";
  if (action === "share") {
    const box = location.hash === "#/more/share" ? document.querySelector("#view .share-make input") : null;
    if (box) box.focus(); // already on the page that holds the form and list: no dialog over it
    else shareDialog();
  }
  if (action === "manage") location.hash = "#/manage";
  if (action === "admin") location.hash = me.is_admin ? waitingHref(me.admin_waiting) : "#/more/admin";
  if (action === "news") location.hash = "#/about";
  if (action === "about") later.aboutDialog().then((m) => m.aboutDialog());
}

async function signOut() {
  if (!(await confirmDialog("Sign out?", "You'll need the family password to sign back in. Your edits stay.", "Sign out", true))) return;
  await flushAll(); // changes still counting down
  await api("/api/logout", { method: "POST" });
  await clearShared().catch(() => {}); // photos shared into the app and not uploaded yet
  forgetLists(); // the saved people, counts and albums go with the sign-in
  await forgetPhotoList(); // and the saved photo list (finished before the page reloads)
  location.hash = "#/";
  location.reload();
}
// Profile & Theme (more-page.js) holds the same things as this menu and asks for them with this event.
window.addEventListener("user-action", (e) => { if (e.detail === "name") askName(true); if (e.detail === "out") signOut(); });

// ---------- photos view ----------
function listQuery(params) {
  const q = new URLSearchParams();
  for (const k of LIST_PARAMS) for (const v of params.getAll(k)) q.append(k, v);
  q.sort();
  return q.toString();
}
/** The new photos and nothing else (Photos with its dot on, or the "3 new" chip): seeing this list clears the dot. */
const isNewView = (params) => !!params.get("newer") && params.get("uploaded") !== "me" && LIST_PARAMS.every((k) => k === "newer" || k === "uploaded" || k === "sort" || !params.get(k));
/** Needs info, or its questions, and nothing else: every open question is in it, so seeing this list clears their dot. */
const isQuestionsView = (params) => (params.get("needs") === "1" || params.get("asked") === "open") && LIST_PARAMS.every((k) => ["needs", "asked", "sort"].includes(k) || !params.get(k));
/** How many photos others added since you last looked. A view-only visitor's are counted from the whole list; until that is here, `true` for "some". */
function freshCount() {
  if (!state.me.viewer) return state.me.fresh || 0;
  const since = newSince();
  if (!(state.facets.latest_id > since)) return 0;
  return fullShown ? listRows.filter((r) => r[R.id] > since).length : true;
}
/** "Tue, Dec 15", for "3 new since …". The address only has the photo to start from, so the day is kept with it for this tab. */
function newSinceDay(newer) {
  const KEY = "new-since";
  try {
    if (Number(newer) === newSince()) sessionStorage.setItem(KEY, JSON.stringify({ newer, at: lastLooked() }));
    const kept = JSON.parse(sessionStorage.getItem(KEY));
    if (kept?.newer !== newer || !kept.at) return "you last looked";
    const at = new Date(kept.at);
    return at.toDateString() === new Date().toDateString() ? "earlier today" : at.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  } catch { return "you last looked"; }
}
let newHeading = null, focusNew = false; // the new view's "3 new since …"; whether to move the focus there once it's loaded
const isUnfiltered = (params) => LIST_PARAMS.every((k) => k === "sort" || !params.get(k));
// The order: shuffled unless chosen; lists about uploads (new since your visit, a batch, around a photo) in upload order.
// [value, its name in the menu, its name in the row on a narrow screen, where the long one doesn't fit]
const SORTS = [["random", "Shuffle", "Shuffle"], ["date", "Date: Oldest to Newest", "Oldest"], ["date_desc", "Date: Newest to Oldest", "Newest"], ["upload", "Upload: Oldest to Newest", "First added"],
  ["added", "Upload: Newest to Oldest", "Last added"], ["place", "Place: A → Z", "Place A–Z"], ["place_desc", "Place: Z → A", "Place Z–A"], ["people", "People: Most to Least", "Most people"]];
const defaultSort = (params) => (params.get("newer") || params.get("batch") || params.get("near") ? "upload" : params.get("dnear") ? "date" : "random");
const SORT_VALUES = SORTS.map(([v]) => v);
const storage = () => { try { return window.localStorage; } catch { return null; } };
// Lists about uploads (or "taken around then") keep their own starting order; any other list opens in the order this browser last chose.
const sortOf = (params) => (SORT_VALUES.includes(params.get("sort")) ? params.get("sort")
  : params.get("newer") || params.get("batch") || params.get("near") || params.get("dnear") ? defaultSort(params) : savedSort(storage(), SORT_VALUES) || defaultSort(params));
const withoutSort = (params) => { const p = new URLSearchParams(params); p.delete("sort"); return p; };

// ---------- Needs info's choices ----------
// All, or one missing detail (src/photos.js, NEEDS_FIELDS). [needs=, its count in the list's answer, label]
const NEEDS_CHOICES = [["1", "all", "All"], ...["people", "date", "place", "caption"].map((f) => [f, f, Q_LABELS[f]])];
// One short question each: no instructions, and nothing about how much to write (the fields say that for themselves).
const NEEDS_ASK = {
  1: "These photos are missing a date or people.",
  people: "Who’s in these?",
  date: "When were these taken?",
  place: "Where were these taken?",
  caption: "What’s happening in these?",
  asked: "Family members have asked about these photos.",
};
const HINTS_SEEN = "needs-hints";
/** Each hint is for the first time only, in this browser: it stays while you're on that list and isn't there the next time. */
function firstLook(key) {
  if (view.querySelector(`[data-hint="${key}"]`)) return true; // on screen now: drawing the view again keeps it
  let seen = [];
  try { seen = JSON.parse(storage()?.getItem(HINTS_SEEN)) || []; } catch { /* nothing kept */ }
  if (seen.includes(key)) return false;
  try { storage()?.setItem(HINTS_SEEN, JSON.stringify([...seen, key])); } catch { /* private mode, storage full: it shows again */ }
  return true;
}
const NOTHING_NEEDED = { 1: "Nothing is missing a date or people.", people: "Nothing is waiting for a name.", date: "Every photo has a date.", place: "Every photo has a place.", caption: "Every photo has a caption." };
/** The one detail a Needs info list is about ("people", "date", "place", "caption"), or null. */
const neededField = (params) => (params.get("needs") !== "1" && NEEDS_CHOICES.some(([v]) => v === params.get("needs")) ? params.get("needs") : null);
/** The choices stand on Needs info and its questions, except on the screen with one job (with=noface). */
const hasNeedsTabs = (params) => !!(params.get("needs") || params.get("asked") === "open") && params.get("with") !== "noface" && !state.me.viewer;
let needsCounted = null; // { for: the other filters, counts }: the last ones, so changing choice doesn't blank the numbers
const needsStale = new Set(); // photos with a detail saved on Needs info: they and the counts are read again once no photo is open
const otherFilters = (params) => { const p = new URLSearchParams(listQuery(params)); for (const k of ["needs", "asked", "sort"]) p.delete(k); return p.toString(); };
const showNeedsCounts = (nav, counts) => nav.querySelectorAll("[data-count]").forEach((el) => { el.textContent = counts[el.dataset.count].toLocaleString(); });
/** Links, so the address says which list this is, and Back works. */
function needsTabs(params) {
  const href = (v) => { const p = new URLSearchParams(params); for (const k of ["asked", "photo", "select"]) p.delete(k); p.set("needs", v); return `#/?${p}`; };
  const nav = h("nav.seg.seg-full.needs-tabs", { "aria-label": "What’s missing" }, NEEDS_CHOICES.map(([v, count, label]) =>
    h("a", { href: href(v), "aria-current": params.get("needs") === v ? "page" : null }, h("span", label), " ", h("span.needs-n", { "data-count": count }))));
  if (needsCounted?.for === otherFilters(params)) showNeedsCounts(nav, needsCounted.counts);
  return nav;
}
/** What the list's answer says about Needs info: the counts, and the photos with no faces found. */
function fillNeeds(params, counts) {
  needsCounted = { for: otherFilters(params), counts };
  const nav = view.querySelector(".needs-tabs");
  if (nav) showNeedsCounts(nav, counts);
  const line = view.querySelector(".no-face-line");
  if (line) showNoFace(line, counts.noface);
}
/** What was answered leaves the list, and the counts follow: one read when the photo is closed, not one for every save. */
function rereadNeeds() {
  const { path, params } = route();
  if (!needsStale.size || path !== "/" || params.get("photo") || !hasNeedsTabs(params)) return;
  const ids = [...needsStale];
  needsStale.clear();
  updateList(params, ids);
}

function renderPhotosView(params) {
  chipsBar = h("div.chips-bar");
  matchesBox = h("section.search-matches", { hidden: true, "aria-label": "Stories, albums and people matching your search" });
  jumpBar = h("div.jump-bar");
  aboutBox = h("div.album-about", { hidden: true });
  countEl = h("span.count");
  const sort = sortOf(params);
  const sortSel = h("select.tool-select", { title: "Order", "aria-label": "Order", onchange: () => {
    saveSort(storage(), sortSel.value);
    setParams({ sort: sortSel.value === sortOf(withoutSort(params)) ? null : sortSel.value }); // not in the address when it's what the page opens in anyway
  } },
    SORTS.map(([v, label]) => h("option", { value: v, selected: v === sort }, label)));
  requestAnimationFrame(() => fitSelect(sortSel));
  const tools = toolsEl = h("div.tools",
    countEl,
    h("span.spacer"),
    h("button.tool", { type: "button", onclick: filtersDialog, title: "Filter by people, place, when taken or when uploaded", "aria-label": "Filters" }, icon("filter"), h("span.filters-name", "Filters")),
    h("label.tool.sort-tool", icon("sort"), h("span.sort-short", { "aria-hidden": "true" }, SORTS.find(([v]) => v === sort)[2]), sortSel),
    sort === "random" ? h("button.tool.icon-only", { type: "button", title: "Shuffle again", "aria-label": "Shuffle again", onclick: () => { reshuffle(); grid?.setData(listRows, "random"); window.scrollTo(0, 0); } }, icon("shuffle")) : null,
    h("button.tool", { type: "button", onclick: () => grid.setSelecting(!grid.selecting), title: "Select photos" }, icon("select"), "Select"));
  // Needs info: photos the face finder found nothing in can be checked together for "No one to name". That screen has the one job:
  // tick them, then press the button that sits under the grid (renderSelBar).
  const checking = params.get("with") === "noface" && !state.me.viewer;
  const field = neededField(params);
  const tabs = hasNeedsTabs(params) ? needsTabs(params) : null;
  const noFaceLine = field === "people" && !params.get("with") && !state.me.viewer ? h("p.no-face-line", { hidden: true }) : null;
  checkBar = checking ? h("div.check-bar", { hidden: true }) : null;
  const asking = !!(params.get("needs") || params.get("asked") === "open") && !state.me.viewer;
  const hintKey = asking && !checking ? (NEEDS_ASK[params.get("needs")] ? params.get("needs") : "asked") : null;
  const needs = !asking ? null
    : checking ? h("div.callout.needs-callout", h("div", h("strong", "Can you help?"), " No faces were found in these. Tick the ones with nobody to name, then press Mark."))
    : !firstLook(hintKey) ? noFaceLine // the hint has had its turn; the photos with no faces are still offered
    : h("div.callout.needs-callout", { "data-hint": hintKey },
      h("div", h("strong", "Can you help?"), ` ${NEEDS_ASK[hintKey]}`, noFaceLine),
      h("button", { type: "button", onclick: () => later.people().then((m) => m.leaderboardDialog()) }, icon("star"), "Leaderboard"));
  newHeading = null;
  const contextBar = (() => {
    if (isNewView(params)) {
      newHeading = h("h1.context-now", { tabindex: "-1", "data-since": newSinceDay(params.get("newer")) }, "New photos");
      return h("div.context-bar", h("a.back", { href: "#/" }, icon("left"), "All photos"), h("span.muted", "·"), newHeading);
    }
    const album = params.get("album");
    if (album) return h("div.context-bar", h("a.back", { href: "#/albums" }, icon("left"), "Albums"), h("span.muted", "·"), h("strong", albumName(album)));
    const persons = params.getAll("person");
    if (persons.length === 1) return h("div.context-bar", h("a.back", { href: "#/people" }, icon("left"), "People"), h("span.muted", "·"), h("strong", personName(Number(persons[0]))));
    const story = params.get("story");
    if (story) return h("div.context-bar", h("a.back", { href: `#/story/${story}` }, icon("left"), "Back to story"), storyTitles.get(Number(story)) ? [h("span.muted", "·"), h("strong", storyTitles.get(Number(story)))] : null);
    if (params.get("asked") === "answered") return h("div.context-bar", h("a.back", { href: "#/?needs=1" }, icon("left"), "Needs info"), h("span.muted", "·"), h("strong", "Your questions, answered"));
    if (params.get("batch")) return h("div.context-bar", h("a.back", { href: "#/upload" }, icon("left"), "Upload"), h("span.muted", "·"), h("strong", "Upload batch"));
    return null;
  })();
  const container = h("div.grid-wrap");
  // The selection bar takes the place of the count/sort/select row while selecting, so it's right where you tapped Select.
  // What a search found besides photos comes first, so the count, the order and the decades stand right over the photos they are about.
  const onTab = !!document.activeElement?.closest(".needs-tabs"); // chosen with the keyboard: stay on the choices
  clear(view, matchesBox, h("div.photos-head", contextBar, tabs, chipsBar, tools, selBar, jumpBar), aboutBox, needs, container, checkBar);
  if (onTab) tabs?.querySelector('[aria-current="page"]')?.focus({ preventScroll: true });
  grid?.destroy();
  const filteredEmpty = !isUnfiltered(params)
    ? [h("span", "No photos match your search or filters. "), h("button.link", { type: "button", onclick: () => { location.hash = "#/"; } }, "Clear filters")]
    : undefined;
  grid = new Grid(container, { onOpen: (id) => setParams({ photo: id }, { histState: { lb: true } }), onSelect: renderSelBar, askedFirst: isAskedView(params),
    keepSelecting: !!checkBar, // taking the last tick off doesn't end the job
    empty: params.get("with") === "noface" ? [h("span", "None left to check. "), h("a", { href: "#/?needs=people" }, "Back to Needs info")]
      : isNewView(params) ? h("div.new-empty", h("h2", "You're all caught up"), h("p", "There's nothing new since you last looked."),
        h("a.button.primary", { href: "#/" }, "See all photos"), state.me.viewer ? null : h("a", { href: "#/?added=edit" }, "New since your last edits"))
      : params.get("asked") === "open" ? "No questions right now. Use “Ask for help” in any photo's details to ask one."
      : params.get("asked") === "answered" ? "Nothing new: you've seen every answer to your questions."
      : (LIST_PARAMS.every((k) => k === "needs" || k === "sort" || !params.get(k)) && NOTHING_NEEDED[params.get("needs")]) || filteredEmpty });
  renderSelBar(grid.selected);
  renderChips(params);
}

/** "1,234 photos" in the tools row. Two parts, so that a narrow screen can drop the word and keep the number (app.css). */
const showCount = (n) => clear(countEl, h("span", n.toLocaleString()), " ", h("span", n === 1 ? "photo" : "photos"));

/** A select is as wide as its longest option; make it as wide as the chosen one, so the tools row fits on a phone. */
function fitSelect(sel) {
  if (!sel.isConnected || !sel.selectedOptions[0]) return;
  const cs = getComputedStyle(sel);
  const ctx = (fitSelect.ctx ||= document.createElement("canvas").getContext("2d"));
  ctx.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
  const w = ctx.measureText(sel.selectedOptions[0].text).width + parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight) + 4;
  sel.style.width = `${Math.ceil(w)}px`;
}

/** The lists made for answering questions: open a photo there and its asked details are shown straight away. */
const isAskedView = (params) => !!(params.get("needs") || params.get("asked"));

const storyTitles = new Map(); // story id -> headline, for the story= filter chip
let foundBios = { q: "", list: [] }; // people whose biography matches the search, for the matches row
let foundStories = { q: "", list: [] }; // the stories matching the current search words
const bioShown = new Map(); // person id -> whether a view-only visitor can read their biography
let aboutBox = null; // an album's About story, above its photos
let matchesBox = null; // the Stories, Albums, and People found by a search, above the photos
function renderChips(params) {
  const chips = [];
  const chip = (label, key, value, ico) => chips.push(h("span.fchip", ico ? icon(ico) : null, label, h("button", { type: "button", "aria-label": "Remove filter",
    onclick: () => setParams({ [key]: value === undefined ? null : params.getAll(key).filter((x) => x !== value) }) }, icon("close"))));
  if (params.get("q")) chip(`“${params.get("q")}”`, "q");
  if (params.get("newer")) chips.push(h("span.fchip", icon("sparkle"), "New since you last looked", h("button", { type: "button", "aria-label": "Remove filter",
    onclick: () => setParams({ newer: null, uploaded: params.get("uploaded") === "others" ? null : params.get("uploaded") }) }, icon("close"))));
  if (isNewView(params) && !state.me.viewer) chips.push(h("a.fchip.suggest-chip", { href: "#/?added=edit" }, "Since your last edits"));
  if (params.get("near")) chip(`Uploaded around the same time as #${params.get("near")}`, "near", undefined, "clock");
  if (params.get("dnear")) chip(`Taken around the same time as #${params.get("dnear")}`, "dnear", undefined, "calendar");
  if (params.get("when")) chip(parseWhen(params.get("when"))?.label || params.get("when"), "when", undefined, "calendar");
  const persons = params.getAll("person");
  const any = params.get("pmode") === "any";
  persons.forEach((id, i) => chip(`${i ? (any ? "or " : "+ ") : ""}${personName(Number(id))}`, "person", id, i ? null : "face"));
  // A branch of the family (a rule the server works out): its own chip each, and "Including partners".
  if (canSeeTree(state.me)) for (const k of BRANCHES) for (const id of params.getAll(PARAM[k])) chip(branchLabel({ k, of: Number(id) }, personName), PARAM[k], id);
  const ruled = canSeeTree(state.me) && BRANCHES.some((k) => params.get(PARAM[k]));
  if (ruled && params.get("partners") === "1") chip("Including partners", "partners");
  if (ruled && !params.get("partners")) chips.push(h("button.fchip.add-chip", { type: "button", title: "Add their partners too", onclick: () => setParams({ partners: "1" }) }, "+ Partners"));
  if (ruled || persons.length > 1) chips.push(h("button.fchip.add-chip", { type: "button", title: "Keep this selection as a named group", onclick: async () => {
    if (await groupDialog(null, persons.map(Number), ruleFromParams(params))) toast("Group saved. Find it on the People page and in Filters."); } }, "Save as group"));
  // With two or more people: all of them together, or any of them.
  if (persons.length + BRANCHES.reduce((n, k) => n + params.getAll(PARAM[k]).length, 0) > 1) chips.push(h("button.fchip.mode-chip", { type: "button", title: "Switch between photos with all of them and photos with any of them",
    onclick: () => setParams({ pmode: any ? null : "any" }) }, any ? "Any of them ⇄" : "All together ⇄"));
  // (Not beside "No one to name": nobody is on those photos with it.)
  if (persons.length && !persons.map(Number).includes(NO_ONE)) chips.push(h("button.fchip.add-chip", { type: "button", onclick: () => addPersonDialog(persons) }, "+ Add person"));
  // One person: rename them (or fix their aliases) right here. Merged or deleted: drop the filter.
  const one = persons.length === 1 && !state.me.viewer && state.people?.find((p) => p.id === Number(persons[0]));
  if (one) chips.push(h("button.button.chip-act", { type: "button", onclick: async () => {
    if (!(await (await later.people()).editPerson(one))) return;
    if (state.people.some((p) => p.id === one.id)) renderChips(route().params); else setParams({ person: null, pmode: null });
  } }, icon("edit"), "Edit person"));
  const aboutFace = (p) => (p?.cover ? h("img.chip-face", { src: imgUrl(p.cover), alt: "" }) : icon("person"));
  if (one) chips.push(h("a.button.chip-act", { href: `#/people/${one.id}/about`, title: `What's written about ${one.name}` }, aboutFace(one), "About"));
  // A view-only visitor is told only if there is something for them to read: ask once per person, and show the link if there is.
  if (persons.length === 1 && state.me.viewer) {
    const pid = Number(persons[0]);
    const vp = state.people?.find((p) => p.id === pid);
    if (pid !== NO_ONE && !bioShown.has(pid)) api(`/api/people/${pid}/about`).then(() => true, () => false).then((ok) => { bioShown.set(pid, ok); if (ok && route().params.getAll("person").length === 1) renderChips(route().params); });
    else if (bioShown.get(pid)) chips.push(h("a.button.chip-act", { href: `#/people/${pid}/about` }, aboutFace(vp), "About"));
  }
  for (const g of params.getAll("group")) chip(groupName(g), "group", g, "people");
  if (aboutBox) {
    const id = params.get("album") || "";
    if (aboutBox.dataset.album !== id) {
      aboutBox.dataset.album = id; aboutBox.hidden = true; clear(aboutBox);
      if (id) later.albumAbout().then((m) => m.fillAlbumAbout(aboutBox, Number(id)));
    }
  }
  if (params.get("album")) {
    const a = state.collections.albums.find((x) => x.id === Number(params.get("album")));
    chip(albumName(params.get("album")), "album", undefined, "album");
    if (a && !state.me.viewer) chips.push(h("button.button.chip-act", { type: "button", onclick: async () => { const r = await editAlbumDialog(a); if (r === "deleted") setParams({ album: null }); else if (r) renderChips(route().params); } }, icon("edit"), "Edit album"));
    if (a) chips.push(h("a.button.chip-act", { href: `#/album/${a.id}/print`, title: `Print ${a.name}` }, icon("print"), "Print album"));
  }
  if (params.get("story")) {
    const sid = Number(params.get("story"));
    chip(`Story: ${storyTitles.get(sid) || "…"}`, "story", undefined, "book");
    if (!storyTitles.has(sid)) api(`/api/stories/${sid}`).then((r) => storyTitles.set(sid, r.story.title), () => storyTitles.set(sid, "Story")).then(() => { if (route().params.get("story") === String(sid)) renderChips(route().params); });
    else chips.push(h("a.fchip.add-chip", { href: `#/story/${sid}` }, "Read the story"));
  }
  if (params.get("has") === "raw") chip("Has a RAW file", "has", undefined, "file");
  if (params.get("starred") === "me") chip("My stars", "starred", undefined, "star");
  if (params.get("starred") === "any") chip("Starred by anyone", "starred", undefined, "star");
  if (params.get("uploaded") === "me") chip("Uploaded by me", "uploaded", undefined, "upload");
  if (params.get("uploaded") === "others" && !params.get("newer")) chip("Uploaded by others", "uploaded", undefined, "upload");
  if (params.get("down") === "any") chip("Not needed", "down", undefined, "down");
  if (params.get("down") === "me") chip("My not needed", "down", undefined, "down");
  if (params.get("down") === "hide") chip("Hiding not needed", "down");
  if (params.get("requests") === "open") chip("Better copy or original asked for", "requests", undefined, "wrench");
  if (params.get("asked") === "open") chip("Questions", "asked", undefined, "help");
  if (params.get("asked") === "answered") chip("Your questions, answered", "asked", undefined, "check");
  if (params.get("with") === "people") chip("With people", "with", undefined, "people");
  if (params.get("with") === "nobody") chip("No people named", "with");
  if (params.get("with") === "noface") chip("No faces found", "with", undefined, "face");
  if (params.get("added")) chip(sinceLabel(params.get("added")), "added", undefined, "clock");
  if (params.get("place")) chip(params.get("place"), "place", undefined, "pin");
  if (params.get("tag")) chip(`# ${params.get("tag")}`, "tag");
  if (params.get("decade")) chip(`${params.get("decade")}s`, "decade");
  if (params.get("needs") && !hasNeedsTabs(params)) chip("Needs info", "needs");
  if (params.get("batch")) chip("Upload batch", "batch");
  if (params.get("trash")) chip("Trash", "trash");
  const fresh = freshCount(); // others' photos you haven't looked at yet
  if (!chips.length && fresh) chips.push(h("a.fchip.suggest-chip.new-chip", { href: newPhotosHref(newSince()) }, icon("sparkle"), `${fresh === true ? "New photos" : `${freshLabel(fresh)} new`} since you last looked`));
  if (!chips.filter((c) => !c.classList.contains("new-chip")).length && !params.get("needs") && state.facets.total && !state.me.viewer) {
    const needsN = state.facets.needs || 0;
    if (state.facets.questions) chips.push(h("a.fchip.suggest-chip", { href: "#/?asked=open" }, icon("help"), `${state.facets.questions} question${state.facets.questions === 1 ? "" : "s"}`));
    if (needsN) chips.push(h("a.fchip.suggest-chip", { href: "#/?needs=1" }, `${needsN} need info`));
    chips.push(h("a.fchip.suggest-chip", { href: "#/?added=edit" }, "New since your last edits"));
    if (state.facets.downs && (state.me.is_admin || state.me.can_upload)) chips.push(h("a.fchip.suggest-chip", { href: "#/?down=any" }, icon("down"), `${state.facets.downs} not needed`));
    if (state.facets.requests && (state.me.is_admin || state.me.can_upload)) chips.push(h("a.fchip.suggest-chip", { href: "#/manage/requests" }, icon("wrench"), `${state.facets.requests} request${state.facets.requests === 1 ? "" : "s"}`));
  }
  // Your questions that someone answered: first, until you've looked at each (so you can ask again if it isn't right).
  const answered = state.me.answered || 0;
  if (answered && params.get("asked") !== "answered") chips.unshift(h("a.fchip.suggest-chip.answered-chip", { href: "#/?asked=answered" },
    icon("check"), `${answered === 1 ? "One of your questions was" : `${answered} of your questions were`} answered`));
  clear(chipsBar, chips);
  chipsBar.hidden = !chips.length;
  renderMatches(params);
}

/** After a search: the stories, albums and people whose names or words match, above the photos and their count. Each opens its own page or list. */
function renderMatches(params) {
  if (!matchesBox) return;
  const q = (params.get("q") || "").trim();
  let stories = [];
  if (q.length >= 2) {
    if (foundStories.q !== q) {
      foundStories = { q, list: [] };
      api(`/api/stories?q=${encodeURIComponent(q)}`).then((r) => { foundStories = { q, list: r.stories }; if ((route().params.get("q") || "").trim() === q) renderMatches(route().params); }, () => {});
    }
    stories = foundStories.list;
    if (foundBios.q !== q) {
      foundBios = { q, list: [] };
      api(`/api/bios?q=${encodeURIComponent(q)}`).then((r) => { foundBios = { q, list: r.people }; if ((route().params.get("q") || "").trim() === q) renderMatches(route().params); }, () => {});
    }
  }
  const low = q.toLowerCase();
  const found = q.length < 2 ? [] : [
    ...stories.slice(0, 6).map((s) => ["Story", s.title, `#/story/${s.id}`]),
    ...state.collections.albums.filter((a) => a.name.toLowerCase().includes(low)).slice(0, 6).map((a) => ["Album", a.name, `#/?album=${a.id}`]),
    ...matchPeople(low).slice(0, 6).map((p) => ["Person", p.name, `#/?person=${p.id}`, matchedName(p, low)]),
    ...(q.length >= 2 ? foundBios.list.filter((b) => foundBios.q === q && !matchPeople(low).slice(0, 6).some((p) => p.id === b.id)).slice(0, 4).map((b) => ["About", b.name, `#/people/${b.id}/about`]) : [])];
  clear(matchesBox, found.length ? [h("h2.matches-title", "Stories, Albums, and People"),
    h("div.matches-row", found.map(([kind, label, href, hint]) => h("a.chip.match", { href }, h("small", kind), label, hint ? h("span.name-hint", ` · ${hint}`) : null)))] : []);
  matchesBox.hidden = !found.length;
}

const ADDED = [["edit", "Since my last edits"], ["1d", "In the last day"], ["7d", "In the last week"], ["30d", "In the last month"], ["90d", "In the last 3 months"], ["365d", "In the last year"]];
function sinceLabel(added) {
  const day = (at) => new Date(at.replace(" ", "T") + "Z").toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
  if (added === "edit" && listSince?.how === "edit") return `Uploaded since your edits on ${day(listSince.at)}`;
  if (added === "edit" && listSince?.how === "first") return `Uploaded since you first visited (${day(listSince.at)})`;
  return `Uploaded ${(ADDED.find(([v]) => v === added)?.[1] || "recently").replace(/^In/, "in").replace(/^Since my/, "since your")}`;
}

/** "+ Add person" next to the people chips: narrow to photos that also have someone else in them. */
async function addPersonDialog(persons) {
  let dlg = null, picked = null;
  const picker = chipInput({ values: [], placeholder: "Type a name",
    suggest: (q) => personSuggestions(q, { without: persons.map(Number) }),
    onAdd: (it) => { picked = it; dlg?.close(""); }, onRemove: () => {} });
  await dialog("Add a person", h("div", h("p.muted", `Photos with ${persons.map((id) => personName(Number(id))).join(route().params.get("pmode") === "any" ? " or " : ", ")} ${route().params.get("pmode") === "any" ? "or" : "and"}…`), picker),
    [{ label: "Cancel", value: false }], { onOpen: (d) => { dlg = d; setTimeout(() => d.querySelector(".chip-input input")?.focus(), 50); } });
  if (picked) setParams({ person: [...persons, picked.id] });
}

/** Filters: basics (people, place, when, album) plus collapsed more filters. */
async function filtersDialog() {
  const { params } = route();
  const people = params.getAll("person").map(Number).map((id) => ({ id, label: personName(id) }));
  const modeSel = h("select", [["", "All of them together"], ["any", "Any of them"]].map(([v, label]) => h("option", { value: v, selected: v === (params.get("pmode") || "") }, label)));
  const modeField = h("label.field", h("span.lbl", "Match"), modeSel);
  const syncMode = () => { modeField.hidden = people.length + BRANCHES.reduce((n, k) => n + params.getAll(PARAM[k]).length, 0) < 2; };
  const picker = chipList(people, { placeholder: "Add a person", more: "And…", onChange: syncMode, suggest: (q) => personSuggestions(q, { without: people.map((p) => p.id) }) });
  syncMode();
  const sel = (options, value) => h("select", options.map(([v, label]) => h("option", { value: v, selected: v === (value || "") }, label)));
  const withSel = sel([["", "Anyone or no one"], ["people", "Anyone named"], ["nobody", "No one named yet"]], params.get("with"));
  const placeSel = combobox({
    options: state.facets.places.map((p) => ({ value: p.v, label: p.v, hint: String(p.n) })),
    value: params.get("place") || "",
    emptyLabel: "Anywhere",
    ariaLabel: "Place",
  });
  const addedSel = sel([["", "Any time"], ...ADDED], params.get("added"));
  const groupSel = combobox({
    options: state.collections.groups.map((g) => ({ value: String(g.id), label: g.name })),
    value: params.get("group") || "",
    emptyLabel: "No group",
    ariaLabel: "People group",
  });
  const albumSel = combobox({
    options: state.collections.albums.map((a) => ({ value: String(a.id), label: a.name, hint: String(a.n) })),
    value: params.get("album") || "",
    emptyLabel: "Any album or none",
    ariaLabel: "Album",
  });
  const starSel = sel([["", "Starred or not"], ["me", "My stars"], ["any", "Starred by anyone"]], params.get("starred"));
  const downSel = sel([["", "Show them"], ["hide", "Hide them"], ["any", "Only not needed (anyone's)"], ["me", "Only my not needed"]], params.get("down"));
  const upSel = sel([["", "Anyone"], ["me", "Me (on any of my devices)"], ["others", "Everyone else"]], params.get("uploaded"));
  const editNote = h("small.muted", { hidden: addedSel.value !== "edit" }, "Counts from your last edit made more than a day ago, on any device signed in with your name.");
  addedSel.addEventListener("change", () => { editNote.hidden = addedSel.value !== "edit"; });
  const whenHint = h("small.muted.when-hint");
  const showWhen = () => {
    const raw = whenIn.value.trim();
    const w = parseWhen(raw);
    whenHint.textContent = !raw ? "" : w ? `→ ${w.label}` : "Not a date I understand — try a year, month, or season";
    whenHint.classList.toggle("error", !!raw && !w);
  };
  const whenIn = h("input", { type: "text", value: params.get("when") || "", placeholder: "e.g. June, summer, 1993, 80s…", autocomplete: "off", oninput: showWhen });
  showWhen();
  const hasMore = !!(params.get("album") || params.get("with") || params.get("group") || params.get("starred") || params.get("down") || params.get("uploaded"));
  const moreSection = h("details.filters-more", { open: hasMore },
    h("summary", "More filters"),
    h("div.filters-more-body",
      state.collections.albums.length ? h("div.field", h("span.lbl", "Album"), albumSel) : null,
      h("label.field", h("span.lbl", "Tagging status"), withSel),
      state.collections.groups.length ? h("div.field", h("span.lbl", "People group"), groupSel) : null,
      state.me.viewer ? null : h("label.field", h("span.lbl", "Stars"), starSel),
      state.me.viewer ? null : h("label.field", h("span.lbl", "Not needed"), downSel),
      state.me.viewer || !(state.me.is_admin || state.me.can_upload) ? null : h("label.field", h("span.lbl", "Uploaded by"), upSel)));
  const r = await dialog("Filters", h("div.filters-form",
    pickerField("People", picker),
    modeField,
    h("div.field", h("span.lbl", "Place"), placeSel),
    h("label.field", h("span.lbl", "When"), whenIn, whenHint),
    h("label.field", h("span.lbl", "Uploaded"), addedSel, editNote),
    moreSection),
  [{ label: "Clear all", value: "clear" }, { label: "Cancel", value: false }, { label: "Show photos", value: true, primary: true }],
  { beforeClose: (v) => {
    if (v === true && whenIn.value.trim() && !parseWhen(whenIn.value)) {
      showWhen();
      whenIn.focus();
      return false;
    }
    return true;
  } });
  if (r === "clear") return setParams({ newer: null, person: null, pmode: null, descendants_of: null, ancestors_of: null, siblings_of: null, tree_of: null, partners: null, group: null, album: null, story: null, has: null, starred: null, down: null, uploaded: null, requests: null, asked: null, with: null, place: null, when: null, dnear: null, added: null, tag: null, decade: null, needs: null, q: null });
  if (r !== true) return;
  setParams({ person: people.map((p) => p.id), pmode: people.length + BRANCHES.reduce((n, k) => n + params.getAll(PARAM[k]).length, 0) > 1 ? modeSel.value || null : null, group: groupSel.value || null, album: albumSel.value || null,
    starred: starSel.value || null, down: downSel.value || null, uploaded: upSel.value || null, with: withSel.value || null, place: placeSel.value || null,
    when: parseWhen(whenIn.value) ? whenIn.value.trim() : null, added: addedSel.value || null });
}

function renderJump(params) {
  const sort = sortOf(params);
  // Shuffled: only show decades that actually exist in the current filtered photo list.
  if (sort === "random") {
    if (params.get("decade")) return clear(jumpBar);
    const seen = new Set();
    for (const r of listRows) {
      if (!r[R.from]) continue;
      const d = decadeOf(r[R.from], r[R.to]);
      if (Number.isInteger(d)) seen.add(d);
    }
    const decades = [...seen].sort((a, b) => a - b);
    if (decades.length < 2) return clear(jumpBar);
    return clear(jumpBar, decades.map((d) => h("button", { type: "button", title: `Only the ${d}s`, onclick: () => setParams({ decade: d }) }, `${d}s`)));
  }
  if (sort !== "date" && sort !== "date_desc") return clear(jumpBar);
  const secs = grid.sections();
  if (secs.length < 2) return clear(jumpBar);
  clear(jumpBar, secs.map((s) => h("button", { type: "button", onclick: () => grid.scrollToSection(s.key) }, s.label)));
}

// The upload orders put a divider between uploads, labelled with when and who; those details come separately (one small, cached request).
async function loadBatches(params) {
  const sort = sortOf(params);
  if (sort !== "upload" && sort !== "added") return;
  try {
    const res = await fetch("/api/upload-batches", { credentials: "same-origin", cache: "no-cache" });
    if (!res.ok) return;
    const { batches } = await res.json();
    if (grid && sortOf(route().params) === sort) grid.setBatches(batches);
  } catch { /* the dividers just say the day */ }
}

// The whole (unfiltered) photo list is kept in this browser (lib/photocache.js): a visit asks the server only what changed
// since, and fetches the whole list when there's no usable copy. `photoCache.mem` is the copy in use, `photoCache.db` the one on disk.
let fullShown = false; // the grid holds the unfiltered list (so it can be kept)
let persistTimer;
const RECHECK_MS = 20_000; // a copy checked this recently isn't asked about again (sorting, coming back from a photo)
/** Make `rows` (as of `rev`) the copy in use, and save it to disk shortly. `full`: it came whole from the server. */
function keepList(rows, rev, full) {
  const was = photoCache.mem;
  photoCache.mem = { v: CACHE_VERSION, who: whoIs(state.me), format: state.listFormat ?? was?.format ?? 0, rev, at: full || !was ? Date.now() : was.at, checked: Date.now(), rows };
  clearTimeout(persistTimer);
  if (full) { persistTimer = null; saveList(); } // a whole list is saved at once: a reload right after must find it
  else persistTimer = setTimeout(saveList, 2000);
}
let saving = Promise.resolve();
function saveList() {
  clearTimeout(persistTimer); persistTimer = null;
  saving = saving.then(async () => {
    if (state.listFormat === null) await bootSettled; // the format the server speaks isn't known until boot answers
    const rec = recordToSave(photoCache.mem, state.listFormat);
    if (rec) await photoCache.db?.write(rec);
  }).catch(() => {});
}
const saveNow = () => { if (persistTimer) saveList(); };
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") saveNow(); });
window.addEventListener("pagehide", saveNow);
/** After the grid's list changed by a patch: the copy follows it (same array), as of the rev the page is at. */
function syncList() {
  if (!fullShown || !grid || !state.rev || !photoCache.mem) return;
  keepList(grid.rows, state.rev, false);
}
/** The held list brought up to date: { rows, rev }, or null when it can't be trusted and the whole list is needed. */
async function heldList() {
  const who = whoIs(state.me);
  if (!who) return null;
  if (state.listFormat === null) await bootSettled; // older stored copy without listFormat: wait to hear what the server expects
  let entry = photoCache.mem;
  if (!entry) { entry = (await photoCache.db?.read()) || null; if (entry) photoCache.mem = entry; }
  // Before /api/boot returns, paint a valid cached list immediately; boot() will reconcile against bootRev once it arrives.
  if (!bootDone && entry && validEntry(entry) && entry.who === who && entry.format === state.listFormat) {
    return { rows: entry.rows, rev: entry.rev };
  }
  const bootRev = state.bootRev; state.bootRev = null; // good for the first look only: later the server may have moved on
  // (Not one from before a change this page has heard of, while it was showing something else.)
  const fresh = entry && entry.who === who && entry.rev >= (state.rev || 0) && Date.now() - (entry.checked || 0) < RECHECK_MS;
  const plan = fresh ? "current" : planFor(entry, { who, format: state.listFormat ?? entry?.format, bootRev });
  if (plan === "full") { photoCache.mem = null; return null; }
  if (plan === "current") { entry.checked = Date.now(); return { rows: entry.rows, rev: entry.rev }; }
  try {
    const res = await api(`/api/changes?since=${entry.rev}`);
    if (!changesCover(entry.rev, res)) { photoCache.mem = null; return null; }
    const rows = applyChanges(entry.rows, res.photos, R.flags);
    keepList(rows, res.rev, false);
    return { rows, rev: res.rev };
  } catch (e) {
    if (e.status) { photoCache.mem = null; return null; } // the server said no: ask for the list itself
    return { rows: entry.rows, rev: entry.rev }; // can't reach it: what's held, caught up at the next check
  }
}

// Loads of the gallery's list still in flight go stale when the grid is torn down (another page, a new sign-in), so they never touch it.
const listGate = loadGate();
const dropGrid = () => { listGate.cancel(); listKey = null; grid?.destroy(); grid = null; };
let shownKey = null; // the list the grid holds, once it has arrived
const behind = new Set(); // changed photos that list hasn't been brought up to date with yet (a second change can come while the first is asked about)
/** A filtered list after these photos changed: only they are asked about, where that is enough, and everything else stays put. */
async function updateList(params, changed) {
  const key = listQuery(params);
  for (const id of changed) behind.add(id);
  const ids = [...behind];
  if (grid && shownKey === key && listKey === key && !fullShown && canCatchUp(key, ids)) {
    if (!ids.length) return; // something else changed (an album, a story): nothing this list shows
    const current = listGate.start();
    try {
      const q = new URLSearchParams(key);
      q.delete("sort"); q.set("ids", ids.join());
      const data = await api(`/api/photos?${q}`);
      if (!current()) return;
      for (const id of ids) behind.delete(id);
      if (grid.patch(rowsFor(ids, data.photos, R.flags))) listRows = grid.rows;
      listArrived(params, data);
      if (lightbox?.isOpen) lightbox.updateNav();
      return;
    } catch { if (!current()) return; } // ask for the whole list, which says so if it can't be reached
  }
  listKey = null;
  loadList(params);
}
/** What sits around the list says what it holds now: the count, the years to jump to, and on Needs info its choices. */
function listArrived(params, data) {
  if (data.counts) fillNeeds(params, data.counts); // counted with each load, so they follow what has been answered
  const callout = view.querySelector(".needs-callout");
  if (callout && params.get("needs")) callout.hidden = !listRows.length; // nothing to ask about
  showCount(listRows.length);
  renderJump(params);
  if (isQuestionsView(params)) caughtUpOnQuestions(data.newest_question);
}
async function loadList(params) {
  const key = listQuery(params);
  if (key === listKey) return;
  listKey = key; shownKey = null;
  needsStale.clear(); behind.clear();
  const current = listGate.start();
  fullShown = false;
  countEl.textContent = "Loading…";
  try {
    const whole = isUnfiltered(params);
    let data = whole ? await heldList() : null;
    if (!current()) return;
    if (data) data = { ...data, photos: data.rows, since: null };
    else {
      // The grid puts them in order itself, so the order isn't part of the question: the same photos in another order are a 304.
      const q = new URLSearchParams(key);
      q.delete("sort");
      const res = await fetch(`/api/photos?${q}`, { credentials: "same-origin", cache: "no-cache" });
      if (res.status === 401) return window.dispatchEvent(new CustomEvent("signed-out"));
      data = await res.json();
      if (data.error) throw new Error(data.error);
      if (!current()) return;
      if (whole) keepList(data.photos, data.rev, true);
    }
    fullShown = whole; shownKey = key;
    listRows = data.photos;
    if (JSON.stringify(data.since) !== JSON.stringify(listSince) || (whole && freshCount())) { listSince = data.since; renderChips(params); }
    state.rev = data.rev; // what this list is current as of (a poll that ran meanwhile waited, so nothing newer is lost)
    grid.setData(listRows, sortOf(params));
    loadBatches(params);
    listArrived(params, data);
    if (newHeading) {
      newHeading.textContent = listRows.length ? `${freshLabel(listRows.length)} new since ${newHeading.dataset.since}` : "Nothing new";
      if (focusNew) newHeading.focus({ preventScroll: true });
      // They're on the screen: seen, as far as this answer goes (an address that starts after the mark would skip some, so it doesn't count).
      if (isNewView(params) && Number(params.get("newer")) <= newSince()) caughtUp(data.newest);
    }
    focusNew = false;
    const centre = params.get("near") || params.get("dnear");
    if (centre) grid.scrollToPhoto(Number(params.get("photo") || centre), Number(centre));
    if (lightbox?.isOpen) lightbox.updateNav(); // the list it steps through has just arrived
    // ?select=all (from the Upload page's "Review this batch"): start with every photo selected, ready to edit.
    if (params.get("select") === "all" && listRows.length && !state.me.viewer) {
      grid.setSelecting(true);
      grid.selectAll(listRows);
      setParams({ select: null }, { replace: true });
    }
    if (checkBar) startChecking();
  } catch (e) {
    if (!current()) return; // left the gallery (or asked for another list) meanwhile: nothing to report here
    countEl.textContent = "";
    toast(e.message, { error: true });
  }
}

/** Rotate the selected photos the same way (uploaders). The selection stays, so they can be turned again. */
let rotating = false;
async function rotateSelected(list) {
  if (rotating) return toast("Still rotating the last ones…");
  const n = list.length;
  const delta = await dialog(`Rotate ${n} photo${n === 1 ? "" : "s"}`, h("p.muted", "Only the copies shown on the site are turned; each original keeps its pixels and gets the new orientation, written into downloads."),
    [{ label: "↺ Left", value: -1, row: 0, center: true }, { label: "180°", value: 2, row: 0, center: true }, { label: "↻ Right", value: 1, row: 0, center: true },
      { label: "Cancel", value: false, row: 1, center: true }]);
  if (!delta) return;
  rotating = true;
  toast(`Rotating 0 of ${n}…`, { ms: 600000 });
  try {
    const done = await rotateMany(list, delta, (i) => toast(`Rotating ${i} of ${n}…`, { ms: 600000 }));
    if (done === n) toast(`Rotated ${done} photo${done === 1 ? "" : "s"}`);
  } finally { rotating = false; poll(); }
}

/**
 * The check screen is for ticking, so it starts that way, with nothing ticked. Once per list: ✕ still gives the photos back, to
 * look closer. With none left there is nothing to tick.
 */
function startChecking() {
  if (!listRows.length) grid.setSelecting(false);
  else if (!grid.checkStarted) grid.setSelecting(true);
  grid.checkStarted = listRows.length > 0; // photos brought back by Undo start it again
}

/** On Needs info's "Who": how many of the photos listed had no faces found, with the way to go through them together. */
function showNoFace(line, n) {
  line.hidden = !n;
  if (n) clear(line, n === 1 ? "1 has no faces found. " : `${n.toLocaleString()} have no faces found. `,
    h("button.link", { type: "button", onclick: () => setParams({ with: "noface" }) }, n === 1 ? "Check it" : "Check them together"));
}

/**
 * "No one to name" for the selected photos (src/faces.js, noOneBatch). Those with a name, a name to confirm or a question about
 * who are left alone. If faces would be marked "Not a face" it asks first. Undo is offered over the page.
 */
async function noOneSelected(list) {
  const send = async (body, out = []) => {
    for (let i = 0; i < list.length; i += 100) out.push(await api("/api/faces/no-one", { method: "POST", body: { ids: list.slice(i, i + 100), ...body } }));
    return out;
  };
  const sum = (answers, f) => answers.reduce((n, r) => n + f(r), 0);
  const photos = (n) => `${n} photo${n === 1 ? "" : "s"}`;
  const onCheckScreen = !!checkBar; // there the ticking goes on; elsewhere the selection is done with
  try {
    await flushAll(); // a change still waiting (someone added) is saved first, so those photos are left alone
    const plan = await send({});
    const bare = sum(plan, (r) => r.bare.length), faces = sum(plan, (r) => r.withFaces.length), left = sum(plan, (r) => r.left);
    const why = "they have a name, a name to confirm or a question about who";
    if (!bare && !faces) return toast(`Nothing to mark: ${why}.`, { ms: 6000 });
    let dismiss = false;
    if (faces) {
      const how = await dialog(`Mark ${photos(bare + faces)} “No one to name”?`,
        h("div", h("p", `${faces === 1 ? "1 of them has" : `${faces} of them have`} faces found. Marking ${faces === 1 ? "it" : "them"} also marks those faces “Not a face”.`),
          left ? h("p.muted", `${left} other${left === 1 ? " is" : "s are"} left as ${left === 1 ? "it is" : "they are"}: ${why}.`) : null),
        [{ label: "Cancel", value: false }, bare ? { label: `Skip those ${faces}`, value: "skip" } : null, { label: `Mark ${bare + faces}`, value: "all", primary: true }].filter(Boolean));
      if (!how) return;
      dismiss = how === "all";
    }
    const answers = [];
    try { await send({ apply: true, dismiss }, answers); } catch (e) {
      if (!answers.length) throw e;
      toast(e.message, { error: true }); // stopped part-way: what was marked still gets its Undo
    }
    const done = sum(answers, (r) => r.done), edits = answers.flatMap((r) => r.edits);
    if (onCheckScreen) grid?.clearSelection(); else grid?.setSelecting(false);
    poll();
    offerPagePill({ label: `${photos(done)}: no one to name${list.length > done ? ` · ${list.length - done} left as ${list.length - done === 1 ? "it was" : "they were"}` : ""}`, icon: "check",
      run: async () => {
        for (let i = 0; i < edits.length; i += 50) await api("/api/edits/undo", { method: "POST", body: { ids: edits.slice(i, i + 50) } });
        poll();
      } });
  } catch (e) { toast(e.message, { error: true }); }
}

/** Faces for the selected photos: look again (adds missed faces, keeps names) or bring back faces marked “Not a face”. */
async function facesSelected(list) {
  const n = list.length;
  const how = await dialog(`Faces in ${n} photo${n === 1 ? "" : "s"}`,
    h("p.muted", "Looking again only adds faces that were missed (for example in a photo that was sideways). Names, confirmed faces and anything marked “Not a face” stay as they are."),
    [{ label: "Cancel", value: false }, { label: "Bring back “Not a face”", value: "restore" }, { label: "Look for faces again", value: "again", primary: true }]);
  if (how === "again") { if (await (await later.faces()).redetect(list)) poll(); }
  if (how === "restore") { if (await (await later.faces()).restoreFacesNow({ photos: list })) poll(); }
}

function renderSelBar(selected) {
  if (!grid?.selecting) { selBar.hidden = true; if (checkBar) checkBar.hidden = true; if (toolsEl) toolsEl.hidden = false; document.body.classList.remove("has-selbar"); return; }
  selBar.hidden = false;
  if (toolsEl) toolsEl.hidden = true;
  document.body.classList.add("has-selbar");
  const ids = () => [...selected];
  const none = !selected.size;
  const doEdit = async () => {
    const done = await bulkEdit(ids());
    if (done.left) { selected.clear(); done.left.forEach((id) => selected.add(id)); grid.showSelected(); } // stopped part-way: the unanswered ones
    if (done) poll();
  };
  const doStar = async () => {
    const r = await setStars(ids(), true);
    if (r) { toast(`Starred ${selected.size} photo${selected.size === 1 ? "" : "s"}`); poll(); }
  };
  const doNotNeeded = async () => {
    const r = await setVote("down", ids(), true);
    if (r) { toast(`Marked ${selected.size} photo${selected.size === 1 ? "" : "s"} as not needed`); poll(); }
  };
  const doAlbum = async () => { if (await addToAlbumDialog(ids())) { grid.setSelecting(false); poll(); } };
  const doStory = async () => {
    const r = await (await later.stories()).addToStoryDialog(ids());
    if (r && !r.made) { grid.setSelecting(false); poll(); }
  };
  const doRotate = () => rotateSelected(ids());
  const doFaces = () => facesSelected(ids());
  const doNoOne = () => noOneSelected(ids());
  const doRemoveAlbum = async () => {
    const list = ids(), n = list.length, album = route().params.get("album"), name = albumName(album);
    const send = async (how) => { await api(`/api/albums/${album}/photos`, { method: "POST", body: { [how]: list } }); loadCollections().catch(() => {}); poll(); };
    try {
      await send("remove");
      grid.setSelecting(false);
      offerPagePill({ label: `Took ${n} photo${n === 1 ? "" : "s"} out of ${name}`, icon: "album", run: () => send("add") });
    } catch (e) { toast(e.message, { error: true }); }
  };
  const doMoveAlbum = async () => {
    if (await moveToAlbumDialog(ids(), route().params.get("album"))) { grid.setSelecting(false); poll(); }
  };
  const doPrint = async () => {
    const list = ids();
    if (list.length > MAX_PRINT_PHOTOS) { toast(`You can print up to ${MAX_PRINT_PHOTOS} photos at a time. Choose fewer.`, { error: true }); return; }
    const rp = route().params;
    const defaultTitle = rp.get("album") ? albumName(rp.get("album"))
      : rp.getAll("person").length === 1 ? personName(Number(rp.getAll("person")[0]))
      : rp.getAll("group").length === 1 ? groupName(rp.getAll("group")[0])
      : rp.get("place") ? rp.get("place")
      : rp.get("decade") ? `${rp.get("decade")}s`
      : rp.get("tag") ? rp.get("tag")
      : "";
    const m = await later.print();
    grid.setSelecting(false);
    location.hash = m.buildPhotosPrintHash(list, defaultTitle);
  };
  const doDownload = async () => {
    const how = await dialog(`Download ${selected.size} photos`, h("p.muted", "Each file has its date, people, place, caption and tags written into it. metadata.json and metadata.csv are included."),
      [{ label: "Cancel", value: false }, { label: "Separate files", value: "files" }, { label: "ZIP", value: "zip", primary: true }]);
    if (how === "zip") (await later.download()).downloadZip(ids());
    if (how === "files") (await later.download()).downloadFiles(ids());
  };
  const doDelete = async () => {
    const n = selected.size;
    if (!(await confirmDialog(`Delete ${n} photo${n === 1 ? "" : "s"}?`, state.me.status === "trusted" ? "They go to the trash, where an admin can restore them." : "They'll be flagged for deletion. An admin decides.", "Delete", true))) return;
    const list = ids();
    try {
      for (let i = 0; i < list.length; i += 100) await api("/api/edit", { method: "POST", body: { ids: list.slice(i, i + 100), changes: { deleted: { value: true } } } });
      toast("Deleted");
      grid.setSelecting(false);
      poll();
    } catch (e) { toast(e.message, { error: true }); }
  };
  const canStory = !state.me.viewer && (state.me.can_upload || state.me.is_admin || state.me.status === "trusted");
  const canRotate = state.me.can_upload || state.me.is_admin;
  const inAlbum = !state.me.viewer && !!route().params.get("album");
  const doMoreSheet = () => menuDialog(`${selected.size} selected`, [
    !state.me.viewer ? ["person", "No one to name", doNoOne] : null,
    canStory ? ["book", "Add to story", doStory] : null,
    !state.me.viewer ? ["down", "Mark as not needed", doNotNeeded] : null,
    canRotate ? ["rotr", "Rotate", doRotate] : null,
    canFix(state.me) ? ["face", "Faces", doFaces] : null,
    inAlbum ? ["close", "Remove from album", doRemoveAlbum] : null,
    inAlbum ? ["move", "Move to another album", doMoveAlbum] : null,
    ["print", "Print / PDF", doPrint],
    !state.me.viewer ? ["trash", "Delete", doDelete, { danger: true }] : null]);
  const allSelected = listRows.length > 0 && selected.size >= listRows.length;
  const top = h("div.sel-top",
    iconButton("close", "Done selecting", () => grid.setSelecting(false)),
    h("strong", `${selected.size} selected`),
    h("span.spacer"),
    listRows.length ? h("button.sel-all", { type: "button", onclick: () => (allSelected ? grid.clearSelection() : grid.selectAll(listRows)) }, allSelected ? "Clear all" : "Select all") : null);
  if (checkBar) {
    // The check screen: no other actions, and the one there is says what it will do, at the bottom where the thumb is.
    const mark = async (e) => { const btn = e.currentTarget; btn.disabled = true; await doNoOne(); btn.disabled = false; };
    clear(selBar, top);
    clear(checkBar, h("button.primary", { type: "button", onclick: mark }, `Mark ${selected.size} as “No one to name”`));
    checkBar.hidden = none;
    return;
  }
  clear(selBar,
    top,
    h("div.sel-acts",
      state.me.viewer ? null : h("button", { type: "button", disabled: none, onclick: doEdit }, icon("edit"), h("span", "Edit")),
      state.me.viewer ? null : h("button", { type: "button", disabled: none, onclick: doAlbum }, icon("album"), h("span", "Album")),
      state.me.viewer ? null : h("button", { type: "button", disabled: none, title: "Star these for yourself", onclick: doStar }, icon("star"), h("span", "Star")),
      h("button", { type: "button", disabled: none, onclick: doDownload }, icon("download"), h("span", "Download")),
      h("button.sel-more-btn", { type: "button", disabled: none, onclick: doMoreSheet }, icon("dots"), h("span", "More")),
      !state.me.viewer ? h("button.sel-extra", { type: "button", disabled: none, title: "Nobody to name in these", onclick: doNoOne }, icon("person"), h("span", "No one")) : null,
      state.me.viewer ? null : h("button.sel-extra", { type: "button", disabled: none, title: "Mark as not needed", onclick: doNotNeeded }, icon("down"), h("span", "Not needed")),
      canStory ? h("button.sel-extra", { type: "button", disabled: none, title: "Add these to a story, or start one", onclick: doStory }, icon("book"), h("span", "Story")) : null,
      canRotate ? h("button.sel-extra", { type: "button", disabled: none, title: "Rotate these", onclick: doRotate }, icon("rotr"), h("span", "Rotate")) : null,
      canFix(state.me) ? h("button.sel-extra", { type: "button", disabled: none, title: "Look for faces again, or bring back faces marked “Not a face”", onclick: doFaces }, icon("face"), h("span", "Faces")) : null,
      inAlbum ? h("button.sel-extra", { type: "button", disabled: none, onclick: doRemoveAlbum, title: "Take these out of the album" }, icon("close"), h("span", "Remove from album")) : null,
      inAlbum ? h("button.sel-extra", { type: "button", disabled: none, title: "Move these to another album", onclick: doMoveAlbum }, icon("move"), h("span", "Move")) : null,
      h("button.sel-extra", { type: "button", disabled: none, title: "Print or save these photos as PDF", onclick: doPrint }, icon("print"), h("span", "Print")),
      state.me.viewer ? null : h("button.danger.sel-extra", { type: "button", disabled: none, onclick: doDelete }, icon("trash"), h("span", "Delete"))));
}

// A real visit is told to the server, which alone cancels email alerts about what you already saw: a visible tab that is opened,
// brought to the front, or navigated to the gallery, People, Albums, Alerts or Admin (lib/visits.js). Background requests and an
// idle tab never count, and neither does passing through Upload or My devices. At most one every 5 minutes.
let lastVisitPing = 0;
function visitPing() {
  if (!state.me || !shouldPing({ visible: document.visibilityState === "visible", viewer: state.me.viewer, path: route().path, now: Date.now(), last: lastVisitPing })) return;
  lastVisitPing = Date.now();
  api("/api/visit", { method: "POST", quiet: true }).catch(() => {});
}
document.addEventListener("visibilitychange", visitPing);

// ---------- updates ----------
// No background polling: a tab picks up changes when the page loads, when someone comes back to it (checkOnReturn), and right after
// it changes something itself (saving, rotating, deleting, uploading, naming faces...). A tab left open and in view asks nothing.
let pollWaits = 0;
async function poll({ knownRev = null, fromBoot = false } = {}) {
  clearTimeout(pollTimer);
  try {
    if (document.visibilityState === "visible" && state.me) {
      // The gallery's list is still on its way (and will be as new as the server is): changes are applied to it, not to nothing.
      if (!state.rev && route().path === "/" && pollWaits++ < 20) { pollTimer = setTimeout(() => poll({ knownRev, fromBoot }), 700); return; }
      pollWaits = 0;
      if (!state.rev && state.bootRev) state.rev = state.bootRev; // another page: nothing to bring up to date yet
      if (state.me.is_admin && !fromBoot) api("/api/admin/access/count", { quiet: true }).then((r) => setWaiting(r.waiting)).catch(() => {});
      const rev = knownRev ?? (await api("/api/rev")).rev;
      if (rev > state.rev) {
        state.bootRev = null; // the server has moved on since boot
        const since = state.rev;
        const answer = await api(`/api/changes?since=${since}`);
        const { rev: newRev, photos } = answer;
        state.rev = newRev;
        const ids = photos.map((r) => r[R.id]);
        lightbox?.refresh(ids);
        const { path, params } = route();
        if (path === "/" && grid) {
          if (isUnfiltered(params) && fullShown && changesCover(since, answer)) {
            if (grid.patch(photos)) { listRows = grid.rows; showCount(listRows.length); renderJump(params); }
            syncList();
          } else if (changesCover(since, answer)) updateList(params, ids);
          else { listKey = null; loadList(params); }
        }
        // Chips' counts, people and albums: reloaded so they're never behind. Starting up, they have just come, as of this rev (/api/boot).
        if (!(fromBoot && newRev === knownRev)) refreshLists({ people: photos.length > 0 }).then(listsChanged).catch(() => {});
      }
    }
  } catch {}
}
let latestAsked = null; // the newest photo when it was last asked what is new to this person
/** The chips' counts, people or albums came back different: redraw what shows them. */
function listsChanged(did = true) {
  if (!did || !state.me) return;
  if (state.facets.latest_id !== latestAsked) { latestAsked = state.facets.latest_id; refreshSeen(); } // photos arrived (or went)
  noteNewest(state.facets.latest_id);
  updateDots();
  if (route().path === "/" && chipsBar) renderChips(route().params);
}
/**
 * A save of this tab's own changes to one photo went through (`r`, the server's answer; see saving.js). The answer
 * has the photo's list row and the new rev, so the tile and the "need info" / "questions" counts are updated here
 * without asking the server again; the next ordinary check corrects the counts if anything else moved them. Only if
 * other photos changed meanwhile is that check made now.
 */
function ownSave(id, r, changes, before) {
  if (!r) return;
  const d = countsDelta(before ? photoFacts(before) : rowFacts(grid?.byId?.get(id)), rowFacts(r.row));
  if (d.needs || d.questions) {
    state.facets.needs = Math.max(0, (state.facets.needs || 0) + d.needs);
    state.facets.questions = Math.max(0, (state.facets.questions || 0) + d.questions);
    if (route().path === "/" && chipsBar) renderChips(route().params);
  }
  if (r.row && grid?.byId?.has(id) && grid.patch([r.row])) { listRows = grid.rows; renderJump(route().params); syncList(); }
  // `others` only covers photos: people, albums and the like may have changed too, so the tab's rev isn't moved on to the
  // answer's (that would hide those changes from the next check); the next check simply sees this save again.
  if (r.others !== false) poll();
  else if (hasNeedsTabs(route().params)) { needsStale.add(id); rereadNeeds(); } // saved as the photo was closed, say
  if (changes.people) loadPeople().catch(() => {}); // new people, and everyone's photo counts
}

let lastReturn = Date.now(), returnTimer = 0;
/** Someone is back on this page: what changed meanwhile, and is there something new for them? At most every 15 seconds; sooner than that, once it has been that long. */
async function checkOnReturn() {
  clearTimeout(returnTimer);
  if (!state.me || !bootDone || !view?.isConnected || document.visibilityState !== "visible") return; // (nor under the sign-in card)
  const wait = recheckIn(Date.now(), lastReturn);
  if (wait) { returnTimer = setTimeout(checkOnReturn, wait); return; }
  lastReturn = Date.now();
  if (state.me.viewer && state.me.access === "requested") { // answered meanwhile?
    const now = await (await later.access()).pendingRequest();
    if (now && now !== "requested") return enterAgain();
  }
  await poll(); // the photos, people, albums and counts, and the admin's number
  refreshSeen();
  checkStreak();
}
document.addEventListener("visibilitychange", checkOnReturn);
window.addEventListener("focus", checkOnReturn);
window.addEventListener("pageshow", (e) => { if (e.persisted) checkOnReturn(); }); // Back to a page the browser had kept

// After this tab changes something (any successful POST/PUT that isn't background work), check once, shortly after.
window.addEventListener("changed-here", () => { clearTimeout(pollTimer); pollTimer = setTimeout(poll, 1500); });

// ---------- router ----------
/** The two pages the confirmation message links to: they work signed in or not (the one-use link is the credential). */
const emailLinkRoute = (path) => path === "/alerts/confirm" || path === "/alerts/never" || path === "/alerts/unsub";
let lastPath = null, lastListParams = null;
const RELATION_PARAMS = [...BRANCHES.map((k) => PARAM[k]), "partners"];
let pageToken = 0;
/** Open a page whose module is fetched on first use. A later navigation (or a failed load) means it is not drawn. */
function openPage(view, load, show) {
  const mine = pageToken;
  load().then((m) => { if (mine === pageToken && view.isConnected) show(m); },
    () => { if (mine === pageToken && view.isConnected) clear(view, h("div.page", h("h1", "Couldn't load this page"), h("p.muted", "Check the connection and try again."), h("a", { href: "#/" }, "Back to photos"))); });
}
/** The part of an admin or manage address after #/admin/ ("", "settings", "trash"): lib/admin-tabs.js and lib/manage-tabs.js say where it goes. */
const adminPath = (path) => path.split("/").slice(2).filter(Boolean).join("/");
let lastNonGalleryHash = null;
let returnToHash = null;
function onRoute() {
  if (!state.me) return;
  const { path, params } = route();
  document.body.classList.toggle("local-search", ["/people", "/albums", "/stories"].includes(path)); // these have a search of their own
  if (path === "/" && params.get("photo") && lastPath && lastPath !== "/") returnToHash = lastNonGalleryHash;
  else if (path !== "/" || !params.get("photo")) returnToHash = null;
  if (path !== "/") lastNonGalleryHash = location.hash;
  noteNewest(state.facets.latest_id); // keeps this visit going
  visitPing(); // going to Alerts or the gallery is a real visit (only when this tab is showing)
  // A branch of the family ("descendants of…") is a relation: for anyone not trusted the address loses it (the server refuses it too).
  if (path === "/" && !canSeeTree(state.me) && RELATION_PARAMS.some((k) => params.has(k))) {
    for (const k of RELATION_PARAMS) params.delete(k);
    location.replace(`#/${params.toString() ? `?${params}` : ""}`);
    return;
  }
  updateDots();
  document.querySelectorAll("[data-nav]").forEach((a) => a.classList.toggle("active",
    (a.dataset.nav === "photos" && path === "/" && !isAskedView(params)) || (a.dataset.nav === "needs" && path === "/" && isAskedView(params)) ||
    (a.dataset.nav === "admin" && (path === "/devices" || path === "/alerts" || path.startsWith("/more") || path.startsWith("/manage"))) || // My devices and Manage are behind the circle
    (a.dataset.nav === "albums" && /^\/stor(ies|y)/.test(path)) ||
    (a.dataset.nav !== "photos" && a.dataset.nav !== "needs" && path.startsWith(`/${a.dataset.nav}`))));
  const lq = listQuery(params);
  // Coming back to the gallery from another page: ask once whether the counts, people or albums changed (a 304 if not).
  if (path === "/" && lastPath && lastPath !== "/") { refreshLists().then(listsChanged).catch(() => {}); refreshSeen(); }
  if (path === "/") {
    pageToken++;
    if (lastPath !== "/" || lq + sortOf(params) !== lastListParams || !grid) {
      focusNew = isNewView(params) && lastPath !== null; // came by a tap, not by opening the page here
      renderPhotosView(params);
      listKey = null;
      loadList(params);
      if (searchInput && document.activeElement !== searchInput) searchInput.value = params.get("q") || "";
      if (lastPath === "/") window.scrollTo(0, 0);
    }
  } else {
    lightbox?.hide();
    // A share link (#/upload?claim=…, ?shared=…) opened in a tab that's already on Upload: same page, so tell it.
    if (path === "/upload" && lastPath === "/upload" && /[?&](shared|claim|share_error)=/.test(location.hash)) window.dispatchEvent(new CustomEvent("share-arrived"));
    dropGrid();
    renderSelBar(new Set());
    // Old family links (#/family, #/family?focus=…) now live under People.
    if (path === "/family") { const f = params.get("focus"); location.replace(f ? `#/people/family?focus=${f}` : "#/people/map"); return; }
    // Map and Family view are one page that moves between them itself.
    const familyView = (p) => p === "/people/map" || p === "/people/family";
    if (path !== lastPath && !(familyView(path) && familyView(lastPath)) || path.startsWith("/admin")) {
      if (state.me.viewer && path !== "/about" && !path.startsWith("/people") && path !== "/albums" && path !== "/stories" && !/^\/story\/\d+(\/print)?$/.test(path) && !/^\/album\/\d+\/print$/.test(path) && path !== "/print/photos" && !emailLinkRoute(path)) { location.replace("#/"); return; }
      pageToken++;
      const more = (tab) => openPage(view, later.more, (m) => m.renderMore(view, tab));
      if (path === "/about") openPage(view, later.aboutDialog, (m) => m.renderAboutSitePage(view));
      else if (path === "/people") openPage(view, later.people, (m) => m.renderPeoplePage(view));
      else if (familyView(path)) openPage(view, later.family, (m) => m.renderFamilyPage(view)); // for anyone not trusted it says why instead (family-page.js)
      else if (path === "/albums") renderAlbumsPage(view);
      else if (/^\/people\/\d+\/about\/print$/.test(path)) openPage(view, later.print, (m) => m.renderBioPrint(view, Number(path.split("/")[2])));
      else if (/^\/people\/\d+\/about(\/edit)?$/.test(path)) {
        if (state.me.viewer && path.endsWith("/edit")) { location.replace(path.replace(/\/edit$/, "").replace(/^/, "#")); return; } // reading only
        openPage(view, later.about, (m) => (path.endsWith("/edit") ? m.renderBioEditor : m.renderAboutPage)(view, Number(path.split("/")[2])));
      }
      else if (path === "/print/photos") openPage(view, later.print, (m) => m.renderPhotosPrint(view, params));
      else if (path === "/stories") openPage(view, later.stories, (m) => m.renderStoriesPage(view));
      else if (path === "/story/new") openPage(view, later.stories, (m) => m.renderStoryEditor(view, null, { photos: (route().params.get("photos") || "").split(",").map(Number).filter((n) => Number.isInteger(n) && n > 0) }));
      else if (/^\/story\/\d+\/edit$/.test(path)) openPage(view, later.stories, (m) => m.renderStoryEditor(view, Number(path.split("/")[2])));
      else if (/^\/story\/\d+\/print$/.test(path)) openPage(view, later.print, (m) => m.renderStoryPrint(view, Number(path.split("/")[2])));
      else if (/^\/album\/\d+\/print$/.test(path)) openPage(view, later.print, (m) => m.renderAlbumPrint(view, Number(path.split("/")[2])));
      else if (/^\/story\/\d+$/.test(path)) openPage(view, later.stories, (m) => m.renderStoryPage(view, Number(path.split("/")[2])));
      else if (path === "/upload") openPage(view, later.upload, (m) => m.renderUploadPage(view));
      else if (path === "/devices") more("devices");
      else if (path === "/alerts") more("alerts");
      else if (path.startsWith("/more")) more(path.split("/")[2] || ""); // "" is the list
      else if (path === "/manage" || path.startsWith("/manage/")) { // anyone who can upload; for everyone else there is no Manage
        if (!canManage(state.me)) { location.replace("#/more"); return; }
        openPage(view, later.manage, (m) => m.renderManagePage(view, adminPath(path)));
      }
      else if (path.startsWith("/admin") && !state.me.is_admin) { location.replace(nonAdminRoute(adminPath(path), params.get("open"), state.me)); return; }
      else if (emailLinkRoute(path)) openPage(view, later.alerts, (m) => m.renderEmailLink(view, path.split("/")[2], params, { signedIn: !state.me.viewer }));
      else if (path.startsWith("/admin")) openPage(view, later.admin, (m) => m.renderAdminPage(view, adminPath(path)));
      else clear(view, h("div.page", h("h1", "Not found"), h("a", { href: "#/" }, "Back to photos")));
      window.scrollTo(0, 0);
    }
  }
  lastPath = path;
  lastListParams = lq + (path === "/" ? sortOf(params) : "");
  rereadNeeds();
  // Lightbox
  const photo = Number(params.get("photo"));
  if (path === "/" && photo) {
    lightbox.show(photo);
  } else if (lightbox?.isOpen) lightbox.hide();
}

window.addEventListener("popstate", onRoute);
window.addEventListener("hashchange", onRoute);
window.addEventListener("me-changed", () => { renderShell(); lastPath = null; dropGrid(); onRoute(); });
window.addEventListener("signed-out", () => {
  const wasViewer = state.me?.viewer;
  state.me = null;
  forgetLists();
  renderLogin(wasViewer ? "This view-only link has been turned off, or the site is now private. Sign in with the family password, or ask for a new link." : "Please sign in again.");
});


/** Draw the app for state.me (the shell, the lightbox, the page the address asks for). */
function startApp() {
  renderShell();
  lightbox ||= new Lightbox({
    getIds: () => (grid ? grid.ids() : []),
    getHash: (id) => grid?.byId?.get(id)?.[R.hash],
    onNavigate: (id) => setParams({ photo: id }, { replace: true }),
    onClose: () => {
      // Return to the Story/Bio/Manage page if we jumped straight to a photo from there; else back/drop param.
      if (returnToHash) { const dest = returnToHash; returnToHash = null; location.hash = dest; return; }
      if (history.state?.lb) history.back(); else setParams({ photo: null }, { replace: true });
    },
    onChanged: () => poll(),
    onSaved: ownSave,
    askedView: () => isAskedView(route().params),
    wanted: () => neededField(route().params),
  });
  lastPath = null;
  noteNewest(state.facets.latest_id);
  updateDots();
  onRoute();
}

// The Service Worker only receives photos shared from Android's Share Sheet into the installed app (public/sw.js).
// It's a module worker (Chrome 91+); a browser that can't run one just doesn't get the share target.
let swAsked = false;
function registerServiceWorker() {
  if (swAsked || !("serviceWorker" in navigator)) return;
  swAsked = true;
  navigator.serviceWorker.register("/sw.js", { type: "module", scope: "/" }).catch(() => {});
}

// One request starts the page (/api/boot: site, who, people, counts, albums). If this browser kept the lists from its
// last visit, the page is drawn from them straight away and the answer then updates it.
let tookUp = false;
async function boot() {
  registerServiceWorker();
  const stored = showStored();
  const shown = stored ? state.me : null;
  const shownFormat = stored ? state.listFormat : null;
  if (stored) { document.title = state.site.title; startApp(); }
  try {
    await bootRequest();
  } catch (e) {
    const denied = e.status === 401 || e.status === 403;
    if (denied) { forgetLists(); state.me = null; }
    if (stored && !denied) return; // can't reach the server: what's drawn stays
    try { state.site = await api("/api/site"); document.title = state.site.title; setFavicons(state.site); } catch {}
    if (e.status === 401 && emailLinkRoute(route().path)) return (await later.alerts()).renderEmailLink(app, route().path.split("/")[2], route().params);
    if (e.status === 401) {
      const access = await later.access();
      const waiting = await access.pendingRequest(); // asked before: show where the request stands, even if requests have been turned off since
      if (waiting) return accessScreen({ status: waiting });
      return renderLogin();
    }
    if (e.status === 403) return clear(app, h("div.login", h("div.login-card", h("h1", "Blocked"), h("p", e.message))));
    return clear(app, h("div.login", h("div.login-card", h("h1", "Can't connect"), h("p.error", e.message))));
  }
  // Let in while this browser was looking at an open site or a shared link: take up the new access (once: the cookie is swapped by asking).
  if (state.me.access === "approved" && !tookUp) { tookUp = true; if ((await (await later.access()).pendingRequest()) === "approved") return enterAgain(); }
  document.title = state.site.title;
  latestAsked = state.facets.latest_id;
  settleSeen(state.facets.latest_id);
  if (!shown) startApp();
  else if (whoIs(shown) !== whoIs(state.me) || shellOf(shown) !== shellOf(state.me)) window.dispatchEvent(new CustomEvent("me-changed")); // not who the saved copy was for: draw it again
  else listsChanged();
  setWaiting(state.me.admin_waiting); // a page drawn from the saved copy shows last visit's count until now
  if (shown && shownFormat && state.listFormat && shownFormat !== state.listFormat) {
    forgetPhotoList();
    if (route().path === "/") { listKey = null; loadList(route().params); }
  } else if (state.bootRev && (!state.rev || state.bootRev > state.rev)) {
    // Reconcile the cached grid against bootRev without a redundant /api/rev or /api/admin/access/count round trip.
    poll({ knownRev: state.bootRev, fromBoot: true });
  } else if (!state.bootRev) {
    poll({ fromBoot: true });
  }
  visitPing();
  if (!state.me.viewer && !state.me.name) askName();
  sendLeftovers(); // changes a previous visit didn't get to save
  // Face crops of photos rotated since their faces were found are re-cut quietly (browsers that can upload).
  setTimeout(() => later.faces().then((m) => m.fixCrops()).catch(() => {}), 5000); // (no connection: next time)
  setTimeout(checkStreak, 2500);
}

// Your own uploads aren't news to you (the server leaves them out of the count); other people's stay new.
onUploaded(() => { clearTimeout(pollTimer); pollTimer = setTimeout(async () => { await poll(); await loadFacets().catch(() => {}); listsChanged(); }, 1500); });

/** What the navigation shows now (lib/marks.js decides; this only gathers what it needs). */
const marksNow = () => navMarks({ me: state.me, fresh: freshCount(), since: newSince(), change: hasNewChange(),
  points: !state.me.viewer && streakAtRisk(getScore(), weekStart(), seenPointsWeek()) });
/** Draw the dots and the admin's number, and point each button at what its dot is about. */
function updateDots() {
  if (!state.me) return;
  const m = marksNow();
  const mark = (sel, x) => document.querySelectorAll(sel).forEach((el) => {
    el.classList.toggle("has-dot", x.dot);
    el.setAttribute("aria-label", x.label);
    if (x.href && el.tagName === "A") el.setAttribute("href", x.href);
  });
  mark('[data-nav="photos"]', m.photos);
  mark('[data-nav="needs"]', m.needs);
  mark(".about-btn", m.about);
  drawCircles();
  document.querySelectorAll('[data-nav="admin"]').forEach((el) => {
    const face = el.querySelector(".you-face"), n = m.circle.count;
    el.setAttribute("aria-label", m.circle.label);
    face.classList.toggle("has-dot", m.circle.dot);
    if (n) face.append(h(`b.nav-count${n.length > 2 ? ".wide" : ""}`, n));
  });
}
window.addEventListener("news-changed", () => { updateDots(); if (state.me && route().path === "/" && chipsBar) renderChips(route().params); });
// Tapping Photos again after the new photos failed to load: the address is the same, so nothing would happen by itself.
document.addEventListener("click", (e) => { const a = e.target.closest?.('[data-nav="photos"]'); if (a && a.getAttribute("href") === location.hash && isNewView(route().params)) { listKey = null; loadList(route().params); } });
onScoreChange(updateDots);
/**
 * The points dot needs this week's points and streak, which only the board has. A browser that hasn't asked this week (the kept
 * score starts over on Monday), or is about to show the dot from an old answer (points earned on another device), asks once.
 */
function checkStreak() {
  if (!state.me || state.me.viewer || state.me.points_muted) return;
  if (getScore().synced && !(marksNow().circle.points && needsSync())) return;
  api("/api/leaderboard?range=all", { quiet: true }).then(syncFromBoard).catch(() => {});
}

boot();
