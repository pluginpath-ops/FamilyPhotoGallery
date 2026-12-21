// One mock screen, drawn from the address: ?view=photos&who=linked&new=3 ... It is also clickable: tapping a dot does what the
// plan says it should. Invented people only; the photos and the face are drawings.
const q = new URLSearchParams(location.search);
const S = {
  view: q.get("view") || "photos",      // photos | new | empty | answers | needs | menu | about | profile
  who: q.get("who") || "linked",        // linked (chose their face) | offer (linked, not asked yet) | declined (linked, kept the initial) | member (not linked) | noname | viewer
  fresh: Number(q.get("new") || 0),     // new photos from other people
  change: Number(q.get("change") || 0), // unseen What's new entry
  answers: Number(q.get("answers") || 0),
  waiting: Number(q.get("waiting") || 0), // admin
  admin: q.get("admin") === "1" || Number(q.get("waiting") || 0) > 0,
  points: Number(q.get("points") || 0),
  old: q.get("old") === "1",            // today's More button, for the comparison
  tap: q.get("tap"),                    // draw a "tap here" ring on this element
};
let shown = S.view === "new" ? Number(q.get("list") || S.fresh || 3) : 0;
if (q.get("theme")) document.documentElement.dataset.theme = q.get("theme");
document.documentElement.classList.toggle("phone", innerWidth < 600);
document.documentElement.classList.toggle("today", S.old);

const P = {
  photos: "M4 5h16v14H4zM8 15l3-3 3 3 2-2 3 3", people: "M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zm-6 9c0-3 3-5 6-5s6 2 6 5m1-9a3 3 0 1 0 0-6m2 15c0-2-1-4-3-5",
  album: "M4 6h16v13H4zM7 3h10M9 10h6", upload: "M12 20V9m0 0l-4 4m4-4l4 4M5 4h14", menu: "M4 7h16M4 12h16M4 17h16", help: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6V14m0 3h.01",
  about: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 8h.01M11 12h1v5h1", search: "M11 18a7 7 0 1 1 0-14 7 7 0 0 1 0 14zm5-2l5 5", filter: "M4 6h16M7 12h10M10 18h4", sort: "M7 4v16m0 0l-3-3m3 3l3-3M17 20V4m0 0l-3 3m3-3l3 3",
  select: "M4 4h16v16H4zM8 12l3 3 5-6", close: "M6 6l12 12M18 6L6 18", left: "M15 5l-7 7 7 7", right: "M9 5l7 7-7 7", person: "M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm-7 9c0-3.5 3-6 7-6s7 2.5 7 6",
  face: "M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3M9 10v1M15 10v1M9.5 15.5a3.5 3.5 0 0 0 5 0", mail: "M3 6h18v12H3zM3 7l9 6 9-6", link: "M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1",
  star: "M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z", shield: "M12 3l8 3v6c0 5-4 8-8 9-4-1-8-4-8-9V6z", sparkle: "M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM19 16l.7 1.8 1.8.7-1.8.7L19 21l-.7-1.8-1.8-.7 1.8-.7z", check: "M5 12l5 5 9-10",
};
const ic = (n) => `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="${P[n]}"/></svg>`;
const FACE = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="#9cc3b5"/><path d="M12 64c0-14 9-20 20-20s20 6 20 20z" fill="#b5533c"/><path d="M14 34c-3-20 8-28 18-28s21 8 18 28c-1 8-4 12-4 12H18s-3-4-4-12z" fill="#5a3a28"/><ellipse cx="32" cy="31" rx="13" ry="16" fill="#f0c9a4"/><path d="M19 27c3-9 9-11 14-11 6 0 11 3 13 11-6-1-10-3-13-6-3 4-8 6-14 6z" fill="#5a3a28"/><circle cx="27" cy="32" r="1.7" fill="#2c2320"/><circle cx="37" cy="32" r="1.7" fill="#2c2320"/><path d="M27 39c3 3 7 3 10 0" stroke="#a04a3a" stroke-width="2" fill="none" stroke-linecap="round"/></svg>')}`;

// ---- drawn photos ----
const SKY = ["#a9cfe4", "#f0c28f", "#c9d8e2", "#e6b5a2", "#9fbfd9", "#dcd3b8"], LAND = ["#6d9367", "#8a7a55", "#4f7a78", "#a08a5c", "#5f7f9a", "#7a9a5a"];
const photo = (i, w) => {
  const s = SKY[i % 6], l = LAND[(i * 5 + 2) % 6], hill = 60 + (i * 13) % 20, x = (i * 37) % (w - 40) + 20;
  const man = (cx, c) => `<circle cx="${cx}" cy="66" r="7" fill="#e8bf9b"/><path d="M${cx - 9} 100v-16a9 9 0 0 1 18 0v16z" fill="${c}"/>`;
  return `<svg viewBox="0 0 ${w} 100" preserveAspectRatio="xMidYMid slice"><rect width="${w}" height="100" fill="${s}"/><circle cx="${w - x}" cy="24" r="9" fill="#fff" opacity=".55"/><path d="M0 ${hill}Q${w / 3} ${hill - 22} ${w * .6} ${hill}T${w} ${hill - 6}V100H0z" fill="${l}"/>${i % 3 ? man(x, ["#b5533c", "#39507a", "#e0d7c5"][i % 3]) + (i % 2 ? man(x + 20, "#4b4b57") : "") : ""}</svg>`;
};
const rows = (start, n, perRow) => {
  let out = "", i = start;
  while (i < start + n) {
    const ws = []; for (let k = 0; k < perRow && i < start + n; k++, i++) ws.push([i, [140, 75, 133, 150, 100][i % 5]]);
    const full = ws.length === perRow;
    const tot = ws.reduce((a, [, w]) => a + w, 0);
    out += `<div class="mrow">${ws.map(([j, w]) => `<div class="tile" style="flex:${full ? `${w} 1 0` : "none"};${full ? "" : `width:${w * (perRow > 3 ? .115 : .27)}%;`}aspect-ratio:${w}/100">${photo(j, w)}</div>`).join("")}</div>`;
  }
  return out;
};

// ---- the nav ----
const word = () => (S.admin ? "Admin" : "Profile");
const youLabel = () => `${word()}${S.who === "noname" ? "" : ", Anna"}${S.waiting ? `, ${S.waiting} waiting for you` : S.change || S.points ? ", something new" : ""}`;
const circle = (big = "", mark = true) => `<span class="you-face ${big} ${mark && !S.waiting && (S.change || S.points) ? "dot" : ""}">${S.who === "linked" ? `<img src="${FACE}" alt="">` : S.who === "noname" ? ic("person") : "A"}${mark && S.waiting ? `<b class="nav-count">${S.waiting}</b>` : ""}</span>`;
function nav(cls) {
  const on = (k) => ({ photos: ["photos", "new", "empty"], needs: ["answers", "needs"] })[k]?.includes(S.view) ? " active" : "";
  const item = (k, icn, label, dot = "", sr = "") => `<a href="#" data-go="${k}" class="${on(k)}${dot ? " has-dot" : ""}">${ic(icn)}<span>${label}</span>${sr ? `<span class="sr">, ${sr}</span>` : ""}</a>`;
  const v = S.who === "viewer";
  return `<nav class="${cls}">${item("photos", "photos", "Photos", S.fresh, S.fresh ? `${S.fresh} new` : "")}${item("people", "people", "People")}${item("albums", "album", "Library")}${v ? "" : item("needs", "help", "Needs info", S.answers, S.answers ? `${S.answers} answered` : "") + (cls === "side" ? item("upload", "upload", "Upload") : "")
    + (S.old ? `<a href="#">${ic("menu")}<span>More</span>${S.waiting ? `<b class="nav-count">${S.waiting}</b>` : ""}</a>` : `<button class="you${["menu", "about", "profile"].includes(S.view) ? " active" : ""}" data-go="menu" aria-haspopup="dialog" aria-label="${youLabel()}">${circle()}<span>${word()}</span></button>`)}</nav>`;
}
const top_ = () => `<header class="top"><a class="brand" href="#" data-go="all">${ic("photos")}<span>Our photos</span></a><form class="search">${ic("search")}<input type="search" placeholder="${innerWidth < 600 ? "Search photos…" : "Search people, places, years, tags…"}"></form>${nav("side")}${S.who !== "viewer" ? `<a class="icon-btn mobile-upload-btn" href="#" style="color:var(--fg)">${ic("upload")}</a>` : `<button class="icon-btn about-btn${S.change ? " has-dot" : ""}" data-go="about" aria-label="About this site${S.change ? ", something new" : ""}">${ic("about")}</button><button class="signin">Sign in</button>`}</header>`;

// ---- pages ----
const tools = (count, sort) => `<div class="tools"><span class="count">${count}</span><span class="spacer"></span><button class="tool">${ic("filter")}Filters</button><label class="tool">${ic("sort")}<select class="tool-select" style="width:${sort === "Shuffle" ? 6.2 : 8.4}em"><option>${sort}</option></select></label><button class="tool">${ic("select")}Select</button></div>`;
const chip = (t, icn, k) => `<span class="fchip">${icn ? ic(icn) : ""}${t}<button aria-label="Remove filter" data-go="${k}">${ic("close")}</button></span>`;
const sugg = (t, icn, k, id = "") => `<a class="fchip suggest-chip" href="#" data-go="${k}" ${id}>${icn ? ic(icn) : ""}${t}</a>`;
const wide = () => innerWidth >= 861;
const back = (label) => `<div class="context-bar"><a class="back" href="#" data-go="all">${ic("left")}All photos</a><span class="muted">·</span><strong>${label}</strong></div>`;
const head = (sec, n) => `<div class="sec-head upload-div ${n ? "" : "first"}"><h2>${sec[0]}</h2><span class="count">${sec[1]}</span></div>`;

const by = (n) => (S.who === "viewer" ? "" : ` · added by ${n}`); // view-only visitors never see who uploaded
const faceImg = () => `<span class="you-face big"><img src="${FACE}" alt=""></span>`;
const whoCard = () => ({
  member: `<p class="muted">Private to you. It is what the “I'm newly tagged” and “photos I'm in” alerts mean.</p><div class="sync-row"><select><option>Anna Example</option></select><button class="primary" data-go="link" data-id="thisisme">This is me</button></div>`,
  offer: `<p>You're Anna Example.</p><div class="face-offer"><h3>Show your face on your circle?</h3><p class="muted">Only you see it, on your own devices. You can change it here any time.</p><div class="face-choices"><button data-go="useface" data-id="useface">${faceImg()}Use my face</button><button data-go="keep">${'<span class="you-face big">A</span>'}Keep my initial</button></div></div><button>This isn't me</button>`,
}[S.who] || `<p>You're Anna Example.</p><div class="face-set"><div><strong id="sf">Show my face on my circle</strong><small class="muted">On all your joined devices. Off shows your initial.</small></div><span class="switch-group"><span class="switch-word is-off">Off</span><button class="switch" role="switch" aria-checked="${S.who === "linked"}" aria-labelledby="sf" data-go="${S.who === "linked" ? "keep" : "useface"}"><span class="switch-knob"></span></button><span class="switch-word is-on">On</span></span></div><button>This isn't me</button>`);
const pages = {
  profile: () => `<div class="page"><a class="context-bar back" style="color:var(--action-text);text-decoration:none;font-weight:600" href="#" data-go="menu">${ic("left")}${word()}</a><h1 style="margin:0 0 .75rem;font-size:var(--text-2xl)">Profile & Theme</h1><section class="card"><h2>Anna</h2><p class="muted">This device: ${S.admin ? "admin" : "trusted"}, can upload.</p><button>Change name</button></section><section class="card me-card"><h2>Who you are</h2>${whoCard()}</section></div>`,
  photos: () => `<div class="photos-head"><div class="chips-bar">${S.answers ? sugg(S.answers === 1 ? "One of your questions was answered" : `${S.answers} of your questions were answered`, "check", "answers") : ""}${S.fresh ? sugg(`${S.fresh} new since you last looked`, "sparkle", "new", 'data-id="chip"') : ""}${S.who === "viewer" ? "" : sugg("38 need info", "", "needs") + sugg("New since your last edits", "", "edits")}</div>${tools("2,418 photos", "Shuffle")}</div><div class="grid-wrap">${rows(20, wide() ? 24 : 18, wide() ? 6 : 3)}</div>`,
  new: () => `<div class="photos-head">${back(`${shown} new since Tue, Dec 15`)}<div class="chips-bar">${chip("New since you last looked", "sparkle", "all")}${S.who === "viewer" ? "" : sugg("Since your last edits", "", "edits")}</div>${tools(`${shown} photo${shown === 1 ? "" : "s"}`, "Upload: Oldest first")}</div><div class="grid-wrap">${head([`Thursday, Dec 17${by("Ben")}`, "2 photos"], 0)}${rows(3, 2, wide() ? 6 : 2)}${head([`Yesterday${by("Cora")}`, `${shown - 2} photo${shown === 3 ? "" : "s"}`], 1)}${rows(5, shown - 2, wide() ? 6 : 3)}</div>`,
  empty: () => `<div class="photos-head">${back("0 new since Tue, Dec 15")}<div class="chips-bar">${chip("New since you last looked", "sparkle", "all")}${sugg("Since your last edits", "", "edits")}</div>${tools("0 photos", "Upload: Oldest first")}</div><div class="new-empty"><h2>You're all caught up</h2><p>There's nothing new since you last looked on Tuesday, December 15.</p><button class="primary" data-go="all">See all photos</button><button class="link" data-go="edits">New since your last edits</button></div>`,
  answers: () => `<div class="photos-head"><div class="context-bar"><a class="back" href="#" data-go="needs">${ic("left")}Needs info</a><span class="muted">·</span><strong>Your questions, answered</strong></div><div class="chips-bar">${chip("Your questions, answered", "check", "all")}</div>${tools(`${S.answers || 1} photo${S.answers > 1 ? "s" : ""}`, "Shuffle")}</div><div class="grid-wrap">${rows(8, S.answers || 1, 2)}</div><div class="callout" style="background:var(--bg-2)"><strong>Open a photo to read its answer.</strong> It leaves this list once you've seen it.</div>`,
  needs: () => `<div class="photos-head"><div class="chips-bar">${chip("Needs info", "", "all")}</div>${tools("38 photos", "Shuffle")}</div><div class="callout needs-callout"><div><strong>Can you help?</strong> These photos are missing a date, place, or people. Even a rough guess helps.</div></div><div class="grid-wrap">${rows(30, wide() ? 18 : 12, wide() ? 6 : 3)}</div>`,
  about: () => `<div class="page about"><div class="page-head"><a class="back" href="#" data-go="all">${ic("left")}Back to photos</a><h1>About this site</h1></div><section class="about-sec whats-new"><h3>What's new</h3><div class="change"><div class="change-head"><strong>Dots that take you there</strong><span class="new-badge">New</span><small class="muted">Jan 4, 2027</small></div><ul><li>A dot on Photos opens just the photos added since you last looked.</li><li>More is now Profile: your initial, or your face if you choose, with your points, devices and settings behind it.</li></ul></div><div class="change"><div class="change-head"><strong>Points, weekly streaks, bounty albums and Looks right</strong><small class="muted">Dec 19, 2026</small></div><ul><li>The Leaderboard now shows unified points with a This week / All time toggle.</li></ul></div><details><summary>Earlier changes</summary></details></section><p class="about-lead">This is a private family website, not Google Photos, Facebook or iCloud.</p><section class="about-sec"><h3>The short version</h3><ul><li>No ads, no tracking, no analytics.</li><li>Nothing is sold or shared.</li></ul></section></div>`,
};
const row = (icn, label, end = "", k = "", id = "") => `<button class="more-row" data-go="${k}" ${id}>${ic(icn)}<span class="more-label">${label}</span>${end}${ic("right")}</button>`;
const menu = () => `<div class="fake-backdrop" data-go="close"></div><div class="fake-dlg" role="dialog" aria-label="${word()}"><div>
  <div class="more-menu">
  ${S.waiting || S.change || S.who === "offer" ? `<div class="for-you">${S.waiting ? row("shield", `${S.waiting - 1 || 1} browser${S.waiting > 2 ? "s" : ""} to trust`) + (S.waiting > 1 ? row("mail", "1 person asking to be let in") : "") : ""}${S.change ? row("sparkle", "What's new on this site", '<span class="new-badge">New</span>', "about", 'data-id="whatsnew"') : ""}${S.who === "offer" ? row("face", "You're linked to Anna Example. Choose your picture", "", "profile", 'data-id="choose"') : ""}</div>` : ""}
  <div class="more-menu-head"><div class="more-menu-id">${circle("big", false)}<div><strong>${S.who === "noname" ? "You" : "Anna"}</strong>${["linked", "declined", "offer"].includes(S.who) ? '<small class="muted">Anna Example · 2 devices</small>' : '<a href="#" data-go="profile" style="font-size:var(--text-sm)">Which person are you?</a>'}</div></div>
  <div class="me-pts-card" style="margin:0"><div class="me-pts-row"><strong>This week: ${S.points ? 35 : 120} pts</strong><span class="streak-badge">🔥 3 wk streak</span></div><div class="me-pts-bar"><span style="width:${S.points ? 35 : 100}%"></span></div><div class="me-pts-foot"><small class="muted">${S.points ? "65 to keep streak" : "Streak secured!"} · All time: 2,140</small></div><button class="more-menu-lb">${ic("star")}Leaderboard</button></div><div class="more-menu-quick"><button>Change name</button><button class="danger">Sign out</button></div></div>
  <div class="more-menu-sec"><h3 class="lbl">Your settings</h3>${row("face", "Profile & Theme", "", "profile")}${row("mail", "Alerts")}${row("people", "My devices")}${row("link", "Share links")}</div>
  <div class="more-menu-sec"><h3 class="lbl">Site</h3>${row("select", "Manage library")}${row("shield", S.waiting ? "Admin tools" : "Admin sign-in")}${row("about", "About", "", "about")}</div></div>
  <div class="dlg-actions"><button class="primary" data-go="close">Close</button></div></div></div>`;

// ---- behaviour ----
let under = "photos";
function draw() {
  const main = S.view === "menu" ? under : S.view;
  document.getElementById("app").innerHTML = `${top_()}<main id="view">${pages[main]()}</main>${nav("bottom")}${S.view === "menu" ? menu() : ""}`;
  if (S.tap) {
    const el = [...document.querySelectorAll(S.tap)].find((e) => e.getClientRects().length);
    if (el) { const r = el.getBoundingClientRect(); const t = document.createElement("i"); t.className = "tap"; t.style.cssText = `position:fixed;left:${r.left + r.width / 2}px;top:${r.top + (q.get("tapdy") ? Number(q.get("tapdy")) : r.height / 2)}px`; document.body.append(t); }
  }
}
document.addEventListener("click", (e) => {
  const el = e.target.closest("[data-go]");
  if (e.target.closest("a, button, form")) e.preventDefault();
  if (!el) return;
  document.querySelector(".tap")?.remove(); S.tap = null;
  let go = el.dataset.go;
  if (go === "photos" && S.fresh) go = "new";                 // the dot decides where Photos goes
  if (go === "needs" && S.answers && S.view !== "answers") go = "answers";
  if (go === "new") { shown = Math.max(3, S.fresh); S.fresh = 0; S.view = "new"; } // the list has arrived: the dot clears
  else if (go === "menu") { if (S.view !== "menu") under = ["about", "profile"].includes(S.view) ? "photos" : S.view; S.view = "menu"; S.points = 0; }
  else if (go === "close") S.view = under;
  else if (go === "link") { S.who = "offer"; S.view = "profile"; }
  else if (go === "useface" || go === "keep") { S.who = go === "keep" ? "declined" : "linked"; S.view = "profile"; }
  else if (go === "profile") S.view = "profile";
  else if (go === "about") { S.view = "about"; S.change = 0; }
  else if (["all", "photos"].includes(go)) S.view = "photos";
  else if (["needs", "answers"].includes(go)) S.view = go;
  else return;
  scrollTo(0, 0); draw();
});
draw();
