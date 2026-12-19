// App shell: sign-in, routing, the photo grid view, search and filters, live updates.
import { getScore, setUser, syncFromBoard, onScoreChange, needsSync } from "./provisional.js";
import { noteNewest, newSince, caughtUp, hasNewChange, reshuffle } from "./news.js";
import { api, state, imgUrl, photoCache, forgetPhotoList, nameHint, bootSettled, bootDone, loadPeople, loadFacets, loadCollections, refreshLists, showStored, bootRequest, forgetLists, remember, matchPeople, personName, albumName, groupName } from "./api.js";
import { whoIs, shellOf } from "./lib/listcache.js";
import { CACHE_VERSION, validEntry, planFor, changesCover, applyChanges, recordToSave } from "./lib/photocache.js";
import { setStars, setVote, addToAlbumDialog, moveToAlbumDialog, renderAlbumsPage, editAlbumDialog, groupDialog } from "./collections.js";
import { BRANCHES, PARAM, branchLabel, ruleFromParams } from "./lib/group.js";
import { h, clear, $, icon, siteLogo, setFavicons, iconButton, toast, dialog, confirmDialog, chipInput } from "./ui.js";
import { Grid, R } from "./grid.js";
import { loadGate } from "./lib/loadgate.js";
import { parseWhen, decadeOf } from "./lib/dates.js";
import { Lightbox } from "./lightbox.js";
import { bulkEdit, rotateMany } from "./editor.js";
import { flushAll, sendLeftovers } from "./saving.js";
import { rowFacts, photoFacts, countsDelta } from "./lib/pending.js";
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
import { NONE, withTotal, waitingHref, waitingLabel, waitingTitle } from "./lib/waiting.js";
import { shouldPing } from "./lib/visits.js";
import { canManage, canFix, canSeeTree } from "./lib/manage-tabs.js";
import { MAX_PRINT_PHOTOS } from "./lib/print-layout.js";
import { matchedName } from "./lib/pnames.js";
import { nonAdminRoute } from "./lib/admin-tabs.js";
import { watchViewport } from "./viewport.js";

const app = $("#app");
watchViewport(); // on-screen keyboard: keep the viewer and dialogs inside what is visible (see app.css, html.kb-up)
const LIST_PARAMS = ["q", "newer", "near", "dnear", "when", "person", "pmode", "descendants_of", "ancestors_of", "siblings_of", "tree_of", "partners", "group", "album", "story", "has", "starred", "down", "uploaded", "requests", "asked", "with", "added", "tag", "place", "decade", "needs", "batch", "sort", "trash"];
let listSince = null; // where the "uploaded since" filter starts, as the server worked it out
let grid, lightbox, view, listKey = null, listRows = [], pollTimer, searchInput, selBar, chipsBar, jumpBar, countEl, toolsEl;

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
    back ? h("button.link", { type: "button", onclick: () => { dropGrid(); renderShell(); lastPath = null; onRoute(); } }, "← Back to the photos") : null,
    state.site.request_access ? h("div.or-request", h("span", "or"),
      h("button", { type: "button", onclick: async () => (await later.access()).requestAccessScreen(app, state.site, { onApproved: boot, onBack: () => renderLogin("", { back }) }) }, "Request access")) : null,
    h("button.link.about-link", { type: "button", onclick: () => later.aboutDialog().then((m) => m.aboutDialog()) }, "How this site works, and your privacy"));
  clear(app, h("div.login", form));
  pw.focus();
}

async function askName(force = false) {
  if (state.me.name && !force) return;
  const input = h("input", { type: "text", value: state.me.name || "", placeholder: "e.g. Aunt Mary", autocomplete: "name", required: true });
  for (;;) {
    const ok = await dialog(force ? "Change your name" : "Welcome! What's your name?", h("div",
      h("p.muted", "It's shown next to the information you add, so everyone knows who to ask."), input),
      force ? [{ label: "Cancel", value: false }, { label: "Save", value: true, primary: true }] : [{ label: "Continue", value: true, primary: true }],
      { onOpen: () => input.focus() });
    if (!ok && force) return;
    const name = input.value.trim();
    if (!name) continue;
    try {
      const saved = await api("/api/me", { method: "POST", body: { name } });
      state.me.name = name;
      remember();
      if (saved?.taken) setTimeout(() => later.alerts().then((m) => m.nameTakenNotice(name)), 300);
      const me = $(".me");
      if (me) me.textContent = name[0].toUpperCase();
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
  return h(`nav.${cls}`,
    h("a", { href: "#/", "data-nav": "photos" }, icon("photos"), h("span", "Photos")),
    h("a", { href: "#/people", "data-nav": "people" }, icon("people"), h("span", "People")),
    h("a", { href: "#/albums", "data-nav": "albums" }, icon("album"), h("span", "Library")),
    h("a", { href: "#/?needs=1", "data-nav": "needs" }, icon("help"), h("span", "Needs info")),
    me.can_upload || me.is_admin ? h("a", { href: "#/upload", "data-nav": "upload" }, icon("upload"), h("span", "Upload")) : null,
    h("a", { href: waitingHref(me.admin_waiting), "data-nav": "admin" }, icon("shield"), h("span", "More"), waitingBadge(me.admin_waiting)));
}

/**
 * What needs the admin (access requests, photos flagged for deletion, browsers waiting for trust), as a count on the
 * More button. Tapping goes to the page holding the most urgent item, else to More. Admins only: others never get the data.
 */
const waitingBadge = (w) => (w?.total ? h(`b.nav-count${waitingLabel(w).length > 2 ? ".wide" : ""}`, { title: waitingTitle(w) }, waitingLabel(w)) : null);
function setWaiting(w) {
  if (!state.me?.is_admin || !w) return;
  state.me.admin_waiting = w;
  state.me.access_waiting = w.access;
  document.querySelectorAll('[data-nav="admin"]').forEach((a) => {
    a.querySelector(".nav-count")?.remove();
    a.setAttribute("href", waitingHref(w));
    const badge = waitingBadge(w);
    if (badge) a.append(badge);
  });
  window.dispatchEvent(new CustomEvent("admin-waiting-changed", { detail: w }));
}
/** A page that knows one count changed says so ({ access: 2 }); the sum and the tab are worked out here. */
window.addEventListener("admin-waiting", (e) => setWaiting(withTotal({ ...(state.me?.admin_waiting || NONE), ...e.detail })));

function renderShell() {
  searchInput = h("input", { type: "search", placeholder: "Search people, places, years, tags…", "aria-label": "Search", enterkeyhint: "search" });
  const suggest = h("ul.suggest", { hidden: true });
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
    clear(suggest, items.map((it) => h("li", { onmousedown: (e) => { e.preventDefault(); searchInput.value = ""; suggest.hidden = true; setParams(it.set); } }, h("small", it.kind), it.hint ? h("span", it.label, h("span.name-hint", ` · ${it.hint}`)) : it.label)));
    suggest.hidden = !items.length;
    // Stories match by their words too (asked of the server, so a little later than the rest).
    clearTimeout(storyTimer);
    const mine = ++storySeq;
    if (q.length >= 2) storyTimer = setTimeout(() => api(`/api/stories?q=${encodeURIComponent(q)}`).then((r) => {
      if (mine !== storySeq || searchInput.value.trim().toLowerCase() !== q) return;
      for (const s of r.stories.slice(0, 3)) suggest.append(h("li", { onmousedown: (e) => { e.preventDefault(); searchInput.value = ""; suggest.hidden = true; location.hash = `#/story/${s.id}`; } }, h("small", "Story"), s.title));
      suggest.hidden = !suggest.children.length;
    }).catch(() => {}), 250);
  };
  searchInput.addEventListener("input", () => {
    showSuggest();
    clearTimeout(t);
    t = setTimeout(() => { if (route().path === "/") setParams({ q: searchInput.value.trim() || null }, { replace: true }); }, 450);
  });
  searchInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      clearTimeout(t); suggest.hidden = true; searchInput.blur();
      const text = searchInput.value.trim();
      // Months, seasons and holidays (any year), or a month of a year: filter by date. Plain years and decades stay
      // a word search, which also finds them in captions and tags.
      const w = parseWhen(text);
      const set = w && (w.months || !/^\d{4}s?$|^'?\d0s$/.test(text.toLowerCase())) ? { when: text, q: null } : { q: text || null };
      if (set.when) searchInput.value = "";
      if (route().path !== "/") location.hash = `#/?${new URLSearchParams(Object.entries(set).filter(([, v]) => v)).toString()}`; else setParams(set);
    }
    if (e.key === "Escape") suggest.hidden = true;
  });
  searchInput.addEventListener("blur", () => setTimeout(() => (suggest.hidden = true), 150));

  const meBtn = state.me.viewer
    ? h("button.signin", { type: "button", onclick: () => renderLogin("", { back: true }), title: "Sign in with the family password to add names, dates and places" }, "Sign in")
    : h("button.me", { type: "button", "data-me-btn": "", onclick: meMenu, title: "You" }, (state.me.name || "?")[0].toUpperCase());
  if (!state.me.viewer) {
    setUser({ id: state.me.id, muted: !!state.me.points_muted });
    const syncDot = () => {
      const s = getScore();
      meBtn.classList.toggle("has-pts-dot", !s.muted && s.week < s.threshold);
    };
    syncDot();
    onScoreChange(syncDot);
  }
  const header = h("header.top",
    h("a.brand", { href: "#/" }, siteLogo(state.site), h("span", state.site.title)),
    h("form.search", { role: "search", onsubmit: (e) => e.preventDefault() }, icon("search"), searchInput, suggest),
    navLinks("side"),
    h("button.icon-btn.about-btn", { type: "button", onclick: () => later.aboutDialog().then((m) => m.aboutDialog()), title: "How this site works, and your privacy", "aria-label": "How this site works, and your privacy" }, icon("about")),
    meBtn);
  view = h("main#view");
  selBar = h("div.selbar", { hidden: true });
  clear(app, header, view, navLinks("bottom"), selBar);
}

async function meMenu() {
  const card = h("div.me-pts-card");
  let openBoard = false;
  const drawCard = () => {
    const s = getScore();
    if (s.muted) { card.hidden = true; return; }
    card.hidden = false;
    const pct = Math.min(100, Math.round((100 * s.week) / Math.max(1, s.threshold)));
    const rem = Math.max(0, s.threshold - s.week);
    clear(card,
      h("div.me-pts-row",
        h("strong", `This week: ${s.week.toLocaleString()} pts`),
        s.streakLen >= 1 ? h("span.streak-badge", `🔥 ${s.streakLen} wk streak`) : null),
      h("div.me-pts-bar", h("span", { style: { width: `${pct}%` } })),
      h("div.me-pts-foot",
        h("small.muted", rem > 0 ? `${rem} to keep streak · All time: ${s.all.toLocaleString()}` : `Streak secured!${s.streakBonus ? ` (+${s.streakBonus} bonus)` : ""} · All time: ${s.all.toLocaleString()}`),
        h("button.link", { type: "button", onclick: () => { openBoard = true; document.querySelector("dialog.dlg[open]")?.close(); } }, "Leaderboard")));
  };
  drawCard();
  // Refresh from the server at most every few minutes (its board is cached that long; `me` has both week and all time).
  if (!state.me.points_muted && needsSync()) {
    api("/api/leaderboard?range=all", { quiet: true }).then((d) => { syncFromBoard(d); drawCard(); }).catch(() => {});
  }

  const r = await dialog(state.me.name || "You", h("div",
    card,
    h("p.muted", `This browser: ${state.me.is_admin ? "admin" : state.me.status}${state.me.can_upload ? ", can upload" : ""}${state.me.warmup ? " (warm-up mode is on, so everyone signed in can upload, find faces and merge people)" : ""}.`)),
    [{ label: "Share a view-only link…", value: "share", row: 0, center: true, icon: "link" },
      { label: "Change name", value: "name", row: 1, center: true }, { label: "My devices…", value: "devices", row: 1, center: true },
      { label: "Alerts…", value: "alerts", row: 1, center: true },
      { label: "Sign out", value: "out", row: 2, start: true, danger: true }, { label: "Close", value: false, primary: true, row: 2 }], { backdropClose: true });
  if (openBoard) { later.people().then((m) => m.leaderboardDialog()); return; }
  if (r === "name") askName(true);
  if (r === "devices") location.hash = "#/devices";
  if (r === "alerts") location.hash = "#/alerts";
  if (r === "share") shareDialog();
  if (r === "out") signOut();
}

async function signOut() {
  if (!(await confirmDialog("Sign out?", "You'll need the family password to sign back in. Your edits stay.", "Sign out"))) return;
  await flushAll(); // changes still counting down
  await api("/api/logout", { method: "POST" });
  await clearShared().catch(() => {}); // photos shared into the app and not uploaded yet
  forgetLists(); // the saved people, counts and albums go with the sign-in
  await forgetPhotoList(); // and the saved photo list (finished before the page reloads)
  location.hash = "#/";
  location.reload();
}
// The More page (admin-page.js) holds the same things as this menu and asks for them with this event.
window.addEventListener("user-action", (e) => { if (e.detail === "name") askName(true); if (e.detail === "out") signOut(); });

// ---------- photos view ----------
function listQuery(params) {
  const q = new URLSearchParams();
  for (const k of LIST_PARAMS) for (const v of params.getAll(k)) q.append(k, v);
  q.sort();
  return q.toString();
}
const isUnfiltered = (params) => LIST_PARAMS.every((k) => k === "sort" || !params.get(k));
// The order: shuffled unless chosen; lists about uploads (new since your visit, a batch, around a photo) in upload order.
const SORTS = [["random", "Shuffle"], ["date", "Date: Oldest to Newest"], ["date_desc", "Date: Newest to Oldest"], ["upload", "Upload: Oldest to Newest"],
  ["added", "Upload: Newest to Oldest"], ["place", "Location: A → Z"], ["place_desc", "Location: Z → A"], ["people", "People: Most to Least"]];
const defaultSort = (params) => (params.get("newer") || params.get("batch") || params.get("near") ? "upload" : params.get("dnear") ? "date" : "random");
const SORT_VALUES = SORTS.map(([v]) => v);
const storage = () => { try { return window.localStorage; } catch { return null; } };
// Lists about uploads (or "taken around then") keep their own starting order; any other list opens in the order this browser last chose.
const sortOf = (params) => (SORT_VALUES.includes(params.get("sort")) ? params.get("sort")
  : params.get("newer") || params.get("batch") || params.get("near") || params.get("dnear") ? defaultSort(params) : savedSort(storage(), SORT_VALUES) || defaultSort(params));
const withoutSort = (params) => { const p = new URLSearchParams(params); p.delete("sort"); return p; };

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
    h("button.tool", { type: "button", onclick: filtersDialog, title: "Filter by people, place, when taken or when uploaded" }, icon("filter"), "Filters"),
    h("label.tool", icon("sort"), sortSel),
    sort === "random" ? h("button.tool.icon-only", { type: "button", title: "Shuffle again", "aria-label": "Shuffle again", onclick: () => { reshuffle(); grid?.setData(listRows, "random"); window.scrollTo(0, 0); } }, icon("shuffle")) : null,
    h("button.tool", { type: "button", onclick: () => grid.setSelecting(!grid.selecting), title: "Select photos" }, icon("select"), "Select"));
  const needs = (params.get("needs") || params.get("asked") === "open") && !state.me.viewer ? h("div.callout.needs-callout",
    h("div", h("strong", "Can you help?"), params.get("needs")
      ? " Someone has asked about the first ones (marked with a question mark). The rest are missing a date or the people in them. Even a guess like “early 60s” helps. Tap a photo to fill it in."
      : " Someone has asked about these. Tap a photo to see the question and fill it in. Even a guess helps."),
    h("button", { type: "button", onclick: () => later.people().then((m) => m.leaderboardDialog()) }, "🏆 Leaderboard")) : null;
  const container = h("div.grid-wrap");
  // The selection bar takes the place of the count/sort/select row while selecting, so it's right where you tapped Select.
  clear(view, h("div.photos-head", chipsBar, tools, selBar, jumpBar), matchesBox, aboutBox, needs, container);
  grid?.destroy();
  grid = new Grid(container, { onOpen: (id) => setParams({ photo: id }, { histState: { lb: true } }), onSelect: renderSelBar, askedFirst: isAskedView(params),
    empty: params.get("asked") === "open" ? "No questions right now. Use “Ask for help” in any photo's details to ask one."
      : params.get("asked") === "answered" ? "Nothing new: you've seen every answer to your questions." : undefined });
  renderSelBar(grid.selected);
  renderChips(params);
}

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
  if (params.get("newer")) chip("New since your last visit", "newer", undefined, "sparkle");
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
  if (persons.length) chips.push(h("button.fchip.add-chip", { type: "button", onclick: () => addPersonDialog(persons) }, "+ Add person"));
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
    if (!bioShown.has(pid)) api(`/api/people/${pid}/about`).then(() => true, () => false).then((ok) => { bioShown.set(pid, ok); if (ok && route().params.getAll("person").length === 1) renderChips(route().params); });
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
    chip(`Story: ${storyTitles.get(sid) || "…"}`, "story", undefined, "edit");
    if (!storyTitles.has(sid)) api(`/api/stories/${sid}`).then((r) => storyTitles.set(sid, r.story.title), () => storyTitles.set(sid, "Story")).then(() => { if (route().params.get("story") === String(sid)) renderChips(route().params); });
    else chips.push(h("a.fchip.add-chip", { href: `#/story/${sid}` }, "Read the story"));
  }
  if (params.get("has") === "raw") chip("Has a RAW file", "has", undefined, "file");
  if (params.get("starred") === "me") chip("My stars", "starred", undefined, "star");
  if (params.get("starred") === "any") chip("Starred by anyone", "starred", undefined, "star");
  if (params.get("uploaded") === "me") chip("Uploaded by me", "uploaded", undefined, "upload");
  if (params.get("down") === "any") chip("Voted down", "down", undefined, "down");
  if (params.get("down") === "me") chip("My thumbs down", "down", undefined, "down");
  if (params.get("down") === "hide") chip("Hiding thumbs down", "down");
  if (params.get("requests") === "open") chip("Better copy or original asked for", "requests", undefined, "wrench");
  if (params.get("asked") === "open") chip("Questions", "asked", undefined, "help");
  if (params.get("asked") === "answered") chip("Your questions, answered", "asked", undefined, "check");
  if (params.get("with") === "people") chip("With people", "with", undefined, "people");
  if (params.get("with") === "nobody") chip("No people named", "with");
  if (params.get("added")) chip(sinceLabel(params.get("added")), "added", undefined, "clock");
  if (params.get("place")) chip(params.get("place"), "place", undefined, "pin");
  if (params.get("tag")) chip(`# ${params.get("tag")}`, "tag");
  if (params.get("decade")) chip(`${params.get("decade")}s`, "decade");
  if (params.get("needs")) chip("Needs info", "needs");
  if (params.get("batch")) chip("Upload batch", "batch");
  if (params.get("trash")) chip("Trash", "trash");
  // New uploads since the last visit (counted from the list when it's the whole archive).
  const since = newSince();
  if (!chips.length && state.facets.latest_id > since) {
    const n = isUnfiltered(params) && listRows.length ? listRows.filter((r) => r[R.id] > since).length : 0;
    chips.push(h("a.fchip.suggest-chip.new-chip", { href: `#/?newer=${since}` }, icon("sparkle"), `${n ? `${n} new` : "New photos"} since your last visit`));
  }
  if (!chips.filter((c) => !c.classList.contains("new-chip")).length && state.facets.total && !state.me.viewer) {
    const needsN = state.facets.needs || 0;
    if (state.facets.questions) chips.push(h("a.fchip.suggest-chip", { href: "#/?asked=open" }, icon("help"), `${state.facets.questions} question${state.facets.questions === 1 ? "" : "s"}`));
    if (needsN) chips.push(h("a.fchip.suggest-chip", { href: "#/?needs=1" }, `${needsN} need info`));
    chips.push(h("a.fchip.suggest-chip", { href: "#/?added=edit" }, "New since your last edits"));
    if (state.facets.downs && (state.me.is_admin || state.me.can_upload)) chips.push(h("a.fchip.suggest-chip", { href: "#/?down=any" }, icon("down"), `${state.facets.downs} voted down`));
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

/** Under a search: the stories, albums and people whose names or words match, above the photos. Each opens its own page or list. */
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
    ...(q.length >= 2 ? foundBios.list.filter((b) => foundBios.q === q && !matchPeople(low).slice(0, 6).some((p) => p.id === b.id)).slice(0, 4).map((b) => ["Biography", b.name, `#/people/${b.id}/about`]) : [])];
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
    suggest: (q) => matchPeople(q).filter((p) => !persons.includes(String(p.id))).map((p) => ({ id: p.id, label: p.name, hint: nameHint(p, q) })),
    onAdd: (it) => { picked = it; dlg?.close(""); }, onRemove: () => {} });
  await dialog("Add a person", h("div", h("p.muted", `Photos with ${persons.map((id) => personName(Number(id))).join(route().params.get("pmode") === "any" ? " or " : ", ")} ${route().params.get("pmode") === "any" ? "or" : "and"}…`), picker),
    [{ label: "Cancel", value: false }], { onOpen: (d) => { dlg = d; setTimeout(() => d.querySelector(".chip-input input")?.focus(), 50); } });
  if (picked) setParams({ person: [...persons, picked.id] });
}

/** Filters: everyone in the photo (together), with or without people, place, and when it was uploaded. */
async function filtersDialog() {
  const { params } = route();
  let people = params.getAll("person").map(Number).map((id) => ({ id, label: personName(id) }));
  const pickerWrap = h("div");
  const redraw = () => { clear(pickerWrap, chipInput({ values: people, placeholder: people.length ? "And…" : "Add a person",
    suggest: (q) => matchPeople(q).filter((p) => !people.some((x) => x.id === p.id)).map((p) => ({ id: p.id, label: p.name, hint: nameHint(p, q) })),
    onAdd: (it) => { people = [...people, { id: it.id, label: it.label }]; redraw(); pickerWrap.querySelector("input")?.focus(); },
    onRemove: (it) => { people = people.filter((x) => x.id !== it.id); redraw(); } })); };
  redraw();
  const sel = (options, value) => h("select", options.map(([v, label]) => h("option", { value: v, selected: v === (value || "") }, label)));
  const withSel = sel([["", "Anyone or no one"], ["people", "With people named"], ["nobody", "No people named"]], params.get("with"));
  const placeSel = sel([["", "Anywhere"], ...state.facets.places.map((p) => [p.v, `${p.v} (${p.n})`])], params.get("place"));
  const addedSel = sel([["", "Any time"], ...ADDED], params.get("added"));
  const modeSel = sel([["", "All of them together"], ["any", "Any of them"]], params.get("pmode"));
  const groupSel = sel([["", "No group"], ...state.collections.groups.map((g) => [String(g.id), g.name])], params.get("group"));
  const albumSel = sel([["", "Any album or none"], ...state.collections.albums.map((a) => [String(a.id), `${a.name} (${a.n})`])], params.get("album"));
  const starSel = sel([["", "Starred or not"], ["me", "My stars"], ["any", "Starred by anyone"]], params.get("starred"));
  const downSel = sel([["", "Show them"], ["hide", "Hide them"], ["any", "Only those (anyone's)"], ["me", "Only my thumbs down"]], params.get("down"));
  const upSel = sel([["", "Anyone"], ["me", "Me (on any of my browsers)"]], params.get("uploaded"));
  const whenHint = h("small.muted.when-hint");
  const showWhen = () => { const w = parseWhen(whenIn.value); whenHint.textContent = !whenIn.value.trim() ? "" : w ? `→ ${w.label}` : "Not a date I understand"; };
  const whenIn = h("input", { type: "text", value: params.get("when") || "", placeholder: "June, summer, August 1993, Christmas in the 80s…", autocomplete: "off", oninput: showWhen });
  showWhen();
  const r = await dialog("Filters", h("div.filters-form",
    h("label.field", h("span.lbl", "These people"), pickerWrap),
    h("label.field", h("span.lbl", "Photos with"), modeSel),
    state.collections.groups.length ? h("label.field", h("span.lbl", "People group (anyone in it)"), groupSel) : null,
    h("label.field", h("span.lbl", "People"), withSel),
    h("label.field", h("span.lbl", "Place"), placeSel),
    h("label.field", h("span.lbl", "When taken"), whenIn, whenHint),
    state.collections.albums.length ? h("label.field", h("span.lbl", "Album"), albumSel) : null,
    state.me.viewer ? null : h("label.field", h("span.lbl", "Stars"), starSel),
    state.me.viewer ? null : h("label.field", h("span.lbl", "Thumbs down"), downSel),
    h("label.field", h("span.lbl", "Uploaded"), addedSel),
    state.me.viewer || !(state.me.is_admin || state.me.can_upload) ? null : h("label.field", h("span.lbl", "Uploaded by"), upSel),
    h("p.muted", "“Since my last edits” counts from your last edit made more than a day ago, on any browser signed in with your name.")),
  [{ label: "Clear all", value: "clear" }, { label: "Cancel", value: false }, { label: "Show photos", value: true, primary: true }]);
  if (r === "clear") return setParams({ person: null, pmode: null, descendants_of: null, ancestors_of: null, siblings_of: null, tree_of: null, partners: null, group: null, album: null, story: null, has: null, starred: null, down: null, uploaded: null, requests: null, asked: null, with: null, place: null, when: null, dnear: null, added: null, tag: null, decade: null, needs: null, q: null });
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
  const fresh = entry && entry.who === who && Date.now() - (entry.checked || 0) < RECHECK_MS;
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
async function loadList(params) {
  const key = listQuery(params);
  if (key === listKey) return;
  listKey = key;
  const current = listGate.start();
  fullShown = false;
  countEl.textContent = "Loading…";
  try {
    const whole = isUnfiltered(params);
    let data = whole ? await heldList() : null;
    if (!current()) return;
    if (data) data = { ...data, photos: data.rows, since: null };
    else {
      const res = await fetch(`/api/photos?${key}`, { credentials: "same-origin", cache: "no-cache" });
      if (res.status === 401) return window.dispatchEvent(new CustomEvent("signed-out"));
      data = await res.json();
      if (data.error) throw new Error(data.error);
      if (!current()) return;
      if (whole) keepList(data.photos, data.rev, true);
    }
    fullShown = whole;
    listRows = data.photos;
    if (JSON.stringify(data.since) !== JSON.stringify(listSince) || (isUnfiltered(params) && state.facets.latest_id > newSince())) { listSince = data.since; renderChips(params); }
    state.rev = data.rev; // what this list is current as of (a poll that ran meanwhile waited, so nothing newer is lost)
    grid.setData(listRows, sortOf(params));
    loadBatches(params);
    countEl.textContent = `${listRows.length.toLocaleString()} photo${listRows.length === 1 ? "" : "s"}`;
    renderJump(params);
    const centre = params.get("near") || params.get("dnear");
    if (centre) grid.scrollToPhoto(Number(params.get("photo") || centre), Number(centre));
    if (lightbox?.isOpen) lightbox.updateNav(); // the list it steps through has just arrived
    // ?select=all (from the Upload page's "Review this batch"): start with every photo selected, ready to edit.
    if (params.get("select") === "all" && listRows.length && !state.me.viewer) {
      grid.setSelecting(true);
      grid.selectAll(listRows);
      setParams({ select: null }, { replace: true });
    }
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
    [{ label: "Cancel", value: false }, { label: "↺ Left", value: -1 }, { label: "180°", value: 2 }, { label: "↻ Right", value: 1, primary: true }]);
  if (!delta) return;
  rotating = true;
  toast(`Rotating 0 of ${n}…`, { ms: 600000 });
  try {
    const done = await rotateMany(list, delta, (i) => toast(`Rotating ${i} of ${n}…`, { ms: 600000 }));
    if (done === n) toast(`Rotated ${done} photo${done === 1 ? "" : "s"}`);
  } finally { rotating = false; poll(); }
}

/** Faces for the selected photos: look again (adds missed faces, keeps names) or bring back dismissed faces. */
async function facesSelected(list) {
  const n = list.length;
  const how = await dialog(`Faces in ${n} photo${n === 1 ? "" : "s"}`,
    h("p.muted", "Looking again only adds faces that were missed (for example in a photo that was sideways). Names, confirmed faces and dismissed faces stay as they are."),
    [{ label: "Cancel", value: false }, { label: "Bring back dismissed faces", value: "restore" }, { label: "Look for faces again", value: "again", primary: true }]);
  if (how === "again") { if (await (await later.faces()).redetect(list)) poll(); }
  if (how === "restore") { if (await (await later.faces()).restoreFacesNow({ photos: list })) poll(); }
}

function renderSelBar(selected) {
  if (!grid?.selecting) { selBar.hidden = true; if (toolsEl) toolsEl.hidden = false; document.body.classList.remove("has-selbar"); return; }
  selBar.hidden = false;
  if (toolsEl) toolsEl.hidden = true;
  document.body.classList.add("has-selbar");
  const ids = () => [...selected];
  const none = !selected.size;
  clear(selBar,
    iconButton("close", "Done selecting", () => grid.setSelecting(false)),
    h("strong", `${selected.size} selected`),
    h("span.spacer"),
    state.me.viewer ? null : h("button", { type: "button", disabled: none, onclick: async () => { if (await bulkEdit(ids())) poll(); } }, icon("edit"), h("span", "Edit")),
    state.me.viewer ? null : h("button", { type: "button", disabled: none, title: "Star these for yourself", onclick: async () => {
      const r = await setStars(ids(), true);
      if (r) { toast(`Starred ${selected.size} photo${selected.size === 1 ? "" : "s"}`); poll(); }
    } }, icon("star"), h("span", "Star")),
    state.me.viewer ? null : h("button", { type: "button", disabled: none, title: "Thumbs down: nobody needs these", onclick: async () => {
      const r = await setVote("down", ids(), true);
      if (r) { toast(`Gave ${selected.size} photo${selected.size === 1 ? "" : "s"} a thumbs down`); poll(); }
    } }, icon("down"), h("span", "Nobody needs")),
    state.me.viewer ? null : h("button", { type: "button", disabled: none, onclick: async () => { if (await addToAlbumDialog(ids())) { grid.setSelecting(false); poll(); } } }, icon("album"), h("span", "Album")),
    !state.me.viewer && (state.me.can_upload || state.me.is_admin || state.me.status === "trusted") ? h("button", { type: "button", disabled: none, title: "Add these to a story, or start one", onclick: async () => {
      const r = await (await later.stories()).addToStoryDialog(ids());
      if (r && !r.made) { grid.setSelecting(false); poll(); }
    } }, icon("edit"), h("span", "Story")) : null,
    state.me.can_upload || state.me.is_admin ? h("button", { type: "button", disabled: none, title: "Rotate these", onclick: () => rotateSelected(ids()) }, icon("rotr"), h("span", "Rotate")) : null,
    canFix(state.me) ? h("button", { type: "button", disabled: none, title: "Look for faces again, or bring back dismissed faces", onclick: () => facesSelected(ids()) }, icon("people"), h("span", "Faces")) : null,
    !state.me.viewer && route().params.get("album") ? h("button", { type: "button", disabled: none, onclick: async () => {
      const n = selected.size;
      try {
        await api(`/api/albums/${route().params.get("album")}/photos`, { method: "POST", body: { remove: ids() } });
        toast(`Took ${n} photo${n === 1 ? "" : "s"} out of ${albumName(route().params.get("album"))}`);
        grid.setSelecting(false); loadCollections().catch(() => {}); poll();
      } catch (e) { toast(e.message, { error: true }); }
    }, title: "Take these out of the album" }, icon("close"), h("span", "Remove from album")) : null,
    !state.me.viewer && route().params.get("album") ? h("button", { type: "button", disabled: none, title: "Move these to another album", onclick: async () => {
      if (await moveToAlbumDialog(ids(), route().params.get("album"))) { grid.setSelecting(false); poll(); }
    } }, icon("move"), h("span", "Move")) : null,
    h("button", { type: "button", disabled: none, title: "Print or save these photos as PDF", onclick: async () => {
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
    } }, icon("print"), h("span", "Print")),
    h("button", { type: "button", disabled: none, onclick: async () => {
      const how = await dialog(`Download ${selected.size} photos`, h("p.muted", "Each file has its date, people, place, caption and tags written into it. metadata.json and metadata.csv are included."),
        [{ label: "Cancel", value: false }, { label: "Separate files", value: "files" }, { label: "ZIP", value: "zip", primary: true }]);
      if (how === "zip") (await later.download()).downloadZip(ids());
      if (how === "files") (await later.download()).downloadFiles(ids());
    } }, icon("download"), h("span", "Download")),
    state.me.viewer ? null : h("button.danger", { type: "button", disabled: none, onclick: async () => {
      const n = selected.size;
      if (!(await confirmDialog(`Delete ${n} photo${n === 1 ? "" : "s"}?`, state.me.status === "trusted" ? `They go to the trash, where ${state.site.admin} can restore them.` : `They'll be flagged for deletion. ${cap(state.site.admin)} decides.`, "Delete", true))) return;
      const list = ids();
      try {
        for (let i = 0; i < list.length; i += 100) await api("/api/edit", { method: "POST", body: { ids: list.slice(i, i + 100), changes: { deleted: { value: true } } } });
        toast("Deleted");
        grid.setSelecting(false);
        poll();
      } catch (e) { toast(e.message, { error: true }); }
    } }, icon("trash"), h("span", "Delete")));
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
// No background polling: a tab picks up changes when the page loads, and right after it changes something itself
// (saving, rotating, deleting, uploading, naming faces...). Changes made elsewhere show on the next page load.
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
            if (grid.patch(photos)) { listRows = grid.rows; countEl.textContent = `${listRows.length.toLocaleString()} photos`; renderJump(params); }
            syncList();
          } else { listKey = null; loadList(params); }
        }
        // Chips' counts, people and albums: reloaded so they're never behind.
        refreshLists({ people: photos.length > 0 }).then(listsChanged).catch(() => {});
      }
    }
  } catch {}
}
/** The chips' counts, people or albums came back different: redraw what shows them. */
function listsChanged(did = true) {
  if (!did || !state.me) return;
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
  if (changes.people) loadPeople().catch(() => {}); // new people, and everyone's photo counts
}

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
function onRoute() {
  if (!state.me) return;
  const { path, params } = route();
  noteNewest(state.facets.latest_id); // keeps this visit going
  visitPing(); // going to Alerts or the gallery is a real visit (only when this tab is showing)
  // A branch of the family ("descendants of…") is a relation: for anyone not trusted the address loses it (the server refuses it too).
  if (path === "/" && !canSeeTree(state.me) && RELATION_PARAMS.some((k) => params.has(k))) {
    for (const k of RELATION_PARAMS) params.delete(k);
    location.replace(`#/${params.toString() ? `?${params}` : ""}`);
    return;
  }
  if (path === "/" && params.get("newer")) caughtUp(state.facets.latest_id); // looking at the new ones
  updateDots();
  document.querySelectorAll("[data-nav]").forEach((a) => a.classList.toggle("active",
    (a.dataset.nav === "photos" && path === "/" && !isAskedView(params)) || (a.dataset.nav === "needs" && path === "/" && isAskedView(params)) ||
    (a.dataset.nav === "admin" && (path === "/devices" || path === "/alerts" || path.startsWith("/more") || path.startsWith("/manage"))) || // My devices and Manage live under More
    (a.dataset.nav === "albums" && /^\/stor(ies|y)/.test(path)) ||
    (a.dataset.nav !== "photos" && a.dataset.nav !== "needs" && path.startsWith(`/${a.dataset.nav}`))));
  const lq = listQuery(params);
  // Coming back to the gallery from another page: ask once whether the counts, people or albums changed (a 304 if not).
  if (path === "/" && lastPath && lastPath !== "/") refreshLists().then(listsChanged).catch(() => {});
  if (path === "/") {
    pageToken++;
    if (lastPath !== "/" || lq + sortOf(params) !== lastListParams || !grid) {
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
      if (state.me.viewer && !path.startsWith("/people") && path !== "/albums" && path !== "/stories" && !/^\/story\/\d+(\/print)?$/.test(path) && !/^\/album\/\d+\/print$/.test(path) && path !== "/print/photos" && !emailLinkRoute(path)) { location.replace("#/"); return; }
      pageToken++;
      const more = (tab) => openPage(view, later.more, (m) => m.renderMore(view, tab));
      if (path === "/people") openPage(view, later.people, (m) => m.renderPeoplePage(view));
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

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/** Draw the app for state.me (the shell, the lightbox, the page the address asks for). */
function startApp() {
  renderShell();
  lightbox ||= new Lightbox({
    getIds: () => (grid ? grid.ids() : []),
    getHash: (id) => grid?.byId?.get(id)?.[R.hash],
    onNavigate: (id) => setParams({ photo: id }, { replace: true }),
    onClose: () => {
      // Go back if we pushed the photo onto history; otherwise just drop the parameter.
      if (history.state?.lb) history.back(); else setParams({ photo: null }, { replace: true });
    },
    onChanged: () => poll(),
    onSaved: ownSave,
    askedView: () => isAskedView(route().params),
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
      if (waiting) return access.requestAccessScreen(app, state.site, { status: waiting, onApproved: boot, onBack: () => renderLogin() });
      return renderLogin();
    }
    if (e.status === 403) return clear(app, h("div.login", h("div.login-card", h("h1", "Blocked"), h("p", e.message))));
    return clear(app, h("div.login", h("div.login-card", h("h1", "Can't connect"), h("p.error", e.message))));
  }
  document.title = state.site.title;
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
  setTimeout(() => later.faces().then((m) => m.fixCrops()), 5000);
}

// Your own uploads aren't news to you.
onUploaded(() => { clearTimeout(pollTimer); pollTimer = setTimeout(async () => { await poll(); await loadFacets().catch(() => {}); caughtUp(state.facets.latest_id); updateDots(); }, 1500); });

/** Red dots: Photos when photos have arrived since your last visit, ⓘ when there's a new What's new entry. */
function updateDots() {
  if (!state.me) return;
  const newPhotos = state.facets.latest_id > newSince();
  document.querySelectorAll('[data-nav="photos"]').forEach((a) => a.classList.toggle("has-dot", newPhotos));
  document.querySelectorAll(".about-btn").forEach((b) => b.classList.toggle("has-dot", hasNewChange()));
  document.querySelectorAll('[data-nav="needs"]').forEach((a) => a.classList.toggle("has-dot", !!state.me.answered));
}
window.addEventListener("news-changed", updateDots);

boot();
