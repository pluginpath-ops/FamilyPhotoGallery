// Print preview and @media print layouts for stories, albums, biographies and selected photos (#100).
// Option C: flexible print sheet with a non-printing toolbar (layout switch, orientation-aware Best fit ordering,
// photo quality, captions/about/portrait toggles) and lightly serifed paper typography.
import { api, state, imgUrl } from "./api.js";
import { h, clear, icon } from "./ui.js";
import { renderMarkdown } from "./lib/markdown-dom.js";
import { nameLine } from "./lib/pnames.js";
import { photoOrientation, bestFitRows, bestFitLargeRows, MAX_PRINT_PHOTOS } from "./lib/print-layout.js";
import { when } from "./stories-page.js";
import { addToAlbumDialog } from "./collections.js";

const LARGE_COUNT_HINT = 60;
const SELECTION_STORE_PREFIX = "print-sel:";

/** Store a large photo selection in sessionStorage and return a short hash URL for #/print/photos. */
export function buildPhotosPrintHash(ids, title = "") {
  const sp = new URLSearchParams();
  if (title) sp.set("title", title);
  if (ids.length <= 60) {
    sp.set("ids", ids.join(","));
  } else {
    const key = String(Date.now());
    try { sessionStorage.setItem(SELECTION_STORE_PREFIX + key, ids.join(",")); sp.set("key", key); }
    catch { sp.set("ids", ids.join(",")); }
  }
  return `#/print/photos?${sp.toString()}`;
}

/** Build a segmented control following docs/design.md (.seg with role="radiogroup"). */
function segControl(label, options, value, onChange) {
  const btns = options.map((opt) => {
    const b = h("button", {
      type: "button",
      role: "radio",
      "aria-checked": opt.value === value ? "true" : "false",
      onclick: () => {
        if (b.getAttribute("aria-checked") === "true") return;
        for (const x of btns) x.setAttribute("aria-checked", x === b ? "true" : "false");
        onChange(opt.value);
      },
    }, opt.label);
    return b;
  });
  return h("div.print-ctrl",
    h("span.print-ctrl-lbl", label),
    h("div.seg", { role: "radiogroup", "aria-label": label }, btns));
}

/** Pick the image URL for a photo given the chosen quality ("standard" = mid-size or display; "original" = original or display). */
const photoSrc = (p, quality) => imgUrl(quality === "original" ? (p.orig || p.display) : (p.mid || p.display));

/** Quiet metadata line under a photo: date · place · people. */
function photoMeta(p) {
  const parts = [];
  if (p.when) parts.push(p.when);
  if (p.place) parts.push(p.place);
  if (p.people?.length) parts.push(p.people.join(", "));
  return parts.join(" · ");
}

/** A single printable photo figure (uncropped image + optional caption & details). */
function photoFigure(p, { quality, details, wide = false, hero = false, images }) {
  const img = h("img", {
    src: photoSrc(p, quality),
    alt: p.caption || "",
    decoding: "async",
  });
  images.push({ img, photo: p });
  const meta = photoMeta(p);
  const hasCap = details && (p.caption || meta);
  const cls = hero ? "figure.print-fig.print-hero"
    : wide ? "figure.print-fig.print-wide"
    : "figure.print-fig";
  return h(cls,
    h("div.print-frame", img),
    hasCap
      ? h("figcaption.print-cap",
          p.caption ? h("span.print-cap-text", p.caption) : null,
          meta ? h("span.print-cap-meta", meta) : null)
      : null);
}

/** Render photos into block-level rows (.print-row) so Firefox, Chrome and Safari never slice a photo or caption across a page break. */
function renderPhotoGrid(photos, { order, isKeepsake = false, quality, details, images }) {
  let rows;
  if (order === "best_fit") {
    rows = bestFitRows(photos);
  } else {
    rows = [];
    let pending = [];
    const flush = () => {
      if (!pending.length) return;
      rows.push({ kind: pending.length === 2 ? "pair" : "single", photos: pending });
      pending = [];
    };
    for (const p of photos) {
      if (isKeepsake && photoOrientation(p) === "wide") {
        flush();
        rows.push({ kind: "wide", photos: [p] });
      } else {
        pending.push(p);
        if (pending.length === 2) flush();
      }
    }
    flush();
  }

  return h("div.print-grid", rows.map((row) => {
    if (row.kind === "wide" || (row.kind === "single" && isKeepsake)) {
      return h("div.print-row.print-row-wide", photoFigure(row.photos[0], { quality, details, wide: true, images }));
    }
    if (row.kind === "single") {
      return h("div.print-row",
        photoFigure(row.photos[0], { quality, details, images }),
        h("div.print-fig-spacer", { "aria-hidden": "true" }));
    }
    return h("div.print-row", row.photos.map((p) => photoFigure(p, { quality, details, images })));
  }));
}

/** Render photos into Large (2 / page) plates; under Best fit, paired portraits sit side by side cleanly. */
function renderLargePlates(photos, { order, quality, details, images }) {
  if (order === "best_fit") {
    const rows = bestFitLargeRows(photos);
    const children = [];
    for (const row of rows) {
      if (row.kind === "pair" && row.orientation === "portrait") {
        children.push(h("div.print-portrait-pair", row.photos.map((p) => photoFigure(p, { quality, details, images }))));
      } else {
        for (const p of row.photos) children.push(photoFigure(p, { quality, details, images }));
      }
    }
    return h("section.print-plates", children);
  }
  return h("section.print-plates", photos.map((p) => photoFigure(p, { quality, details, images })));
}

/** Format story byline for print: "by Ann · Published Jan 3, 2026" (omits author for view-only visitors). */
function storyByline(s) {
  return [
    s.author ? `by ${s.author}` : null,
    s.published ? `Published ${when(s.published)}` : s.draft ? "Draft" : null,
  ].filter(Boolean).join(" · ");
}

/** Set document.title for a clean Save-as-PDF filename and restore it when leaving the print view. */
function makePrintTitle(initial) {
  const prev = document.title;
  const site = state.site?.title || "Family Photos";
  const set = (t) => { document.title = t ? `${t} — ${site}` : site; };
  set(initial);
  const restore = () => { document.title = prev; window.removeEventListener("hashchange", restore); };
  window.addEventListener("hashchange", restore, { once: true });
  return set;
}

/** Shared shell: toolbar (.no-print) + paper sheet (.print-sheet) + image readiness tracker. */
function renderPrintShell(root, {
  backHref, backLabel, layoutOptions, defaultLayout,
  orderOptions = null, defaultOrder = "default",
  extraChecks = [], extraBarRow = null, extraAction = null,
  photoCount = 0, buildSheet, docTitle,
}) {
  const setTitle = makePrintTitle(docTitle);

  let layout = defaultLayout;
  let order = defaultOrder;
  let quality = "standard";
  let details = true;
  const flags = Object.fromEntries(extraChecks.map((c) => [c.key, c.defaultValue ?? true]));

  let pendingImages = [];
  let loadedCount = 0;
  let totalCount = 0;
  let waitPrint = false;

  const statusEl = h("span.print-status.muted", { role: "status", "aria-live": "polite" });
  const printBtn = h("button.primary", {
    type: "button",
    onclick: () => {
      if (totalCount > 0 && loadedCount < totalCount) {
        waitPrint = true;
        statusEl.textContent = `Waiting for ${totalCount - loadedCount} photo${totalCount - loadedCount === 1 ? "" : "s"}…`;
        return;
      }
      window.print();
    },
  }, icon("print"), "Print / Save PDF");

  const sheetWrap = h("div.print-stage");

  const updateStatus = () => {
    if (!totalCount || loadedCount >= totalCount) {
      statusEl.textContent = "";
      if (waitPrint) {
        waitPrint = false;
        requestAnimationFrame(() => window.print());
      }
    } else {
      statusEl.textContent = `Loading photos (${loadedCount}/${totalCount})…`;
    }
  };

  const trackImages = (list) => {
    pendingImages = list;
    totalCount = list.length;
    loadedCount = 0;
    const myList = list;
    const bump = () => {
      if (pendingImages !== myList) return;
      loadedCount++;
      updateStatus();
    };
    for (const { img } of list) {
      if (img.complete) { loadedCount++; continue; }
      img.addEventListener("load", bump, { once: true });
      img.addEventListener("error", bump, { once: true });
    }
    updateStatus();
  };

  const redraw = () => {
    const images = [];
    const sheet = buildSheet({ layout, order, quality, details, flags, images, setTitle });
    clear(sheetWrap, sheet);
    trackImages(images);
  };

  const detailsChk = h("label.print-check",
    h("input", { type: "checkbox", checked: true, onchange: (e) => { details = e.target.checked; redraw(); } }),
    "Captions & details");

  const moreChecks = extraChecks.map((c) => h("label.print-check",
    h("input", { type: "checkbox", checked: !!flags[c.key], onchange: (e) => { flags[c.key] = e.target.checked; redraw(); } }),
    c.label));

  const hintEl = photoCount >= LARGE_COUNT_HINT
    ? h("p.print-hint.muted", `${photoCount} photos — Standard quality is recommended so your browser prints smoothly.`)
    : null;

  const bar = h("div.print-bar.no-print",
    h("div.print-bar-top",
      h("a.back", { href: backHref }, backLabel),
      h("div.print-bar-acts", statusEl, extraAction, printBtn)),
    extraBarRow ? extraBarRow({ redraw, setTitle }) : null,
    h("div.print-bar-opts",
      segControl("Layout", layoutOptions, layout, (v) => { layout = v; redraw(); }),
      orderOptions ? segControl("Order", orderOptions, order, (v) => { order = v; redraw(); }) : null,
      segControl("Photo quality", [
        { value: "standard", label: "Standard" },
        { value: "original", label: "Original" },
      ], quality, (v) => { quality = v; redraw(); }),
      h("div.print-checks", detailsChk, moreChecks)),
    hintEl);

  clear(root, h("div.print-page", bar, sheetWrap));
  redraw();
}

// ---------- Story print ----------
export async function renderStoryPrint(root, id) {
  clear(root, h("div.page", h("p.muted", "Preparing print preview…")));
  let data;
  try { data = await api(`/api/print/story/${id}`); }
  catch (e) {
    clear(root, h("div.page", h("h1", "Story not found"), h("p.muted", e.message), h("a", { href: "#/stories" }, "‹ Stories")));
    return;
  }
  const { story: s, photos, links } = data;
  const siteTitle = state.site?.title || "Family Photos";

  renderPrintShell(root, {
    backHref: `#/story/${id}`,
    backLabel: "‹ Back to story",
    docTitle: s.title,
    photoCount: photos.length,
    layoutOptions: [
      { value: "keepsake", label: "Keepsake" },
      { value: "compact", label: "Compact" },
    ],
    defaultLayout: "keepsake",
    orderOptions: photos.length >= 3
      ? [{ value: "default", label: "Story order" }, { value: "best_fit", label: "Best fit" }]
      : null,
    buildSheet: ({ layout, order, quality, details, images }) => {
      const isKeepsake = layout === "keepsake";
      const leadPhoto = isKeepsake && photos.length ? photos[0] : null;
      const restPhotos = leadPhoto ? photos.slice(1) : photos;
      const by = storyByline(s);
      const footerBits = [
        links.people.length ? `People: ${links.people.join(", ")}` : null,
        links.albums.length ? `Albums: ${links.albums.join(", ")}` : null,
        links.stories.length ? `Related stories: ${links.stories.join(", ")}` : null,
      ].filter(Boolean);

      return h(`article.print-sheet.print-story.print-layout-${layout}`,
        h("header.print-mast",
          h("span.print-site", siteTitle),
          s.when ? h("span.print-when", s.when) : null),
        h("div.print-title-block",
          h("h1.print-title", s.title),
          by ? h("p.print-byline", by) : null),
        leadPhoto ? photoFigure(leadPhoto, { quality, details, hero: true, images }) : null,
        s.body.trim() ? h("div.print-prose", renderMarkdown(s.body)) : null,
        restPhotos.length
          ? h("section.print-photos",
              h("h2.print-sec-head", leadPhoto ? "More photos" : `Photos (${restPhotos.length})`),
              renderPhotoGrid(restPhotos, { order, isKeepsake, quality, details, images }))
          : null,
        footerBits.length
          ? h("footer.print-foot", footerBits.map((line) => h("p", line)))
          : null);
    },
  });
}

// ---------- Album print ----------
export async function renderAlbumPrint(root, id) {
  clear(root, h("div.page", h("p.muted", "Preparing print preview…")));
  let data;
  try { data = await api(`/api/print/album/${id}`); }
  catch (e) {
    clear(root, h("div.page", h("h1", "Album not found"), h("p.muted", e.message), h("a", { href: "#/albums" }, "‹ Albums")));
    return;
  }
  const { album: a, about, photos } = data;
  const siteTitle = state.site?.title || "Family Photos";
  const hasAbout = !!(about && about.body.trim());
  const countLine = [
    `${photos.length} photo${photos.length === 1 ? "" : "s"}`,
    a.span || null,
  ].filter(Boolean).join(" · ");

  renderPrintShell(root, {
    backHref: `#/?album=${id}`,
    backLabel: "‹ Back to album",
    docTitle: a.name,
    photoCount: photos.length,
    layoutOptions: [
      { value: "grid", label: "Grid (4 / page)" },
      { value: "large", label: "Large (2 / page)" },
    ],
    defaultLayout: "grid",
    orderOptions: photos.length >= 3
      ? [{ value: "default", label: "Chronological" }, { value: "best_fit", label: "Best fit" }]
      : null,
    extraChecks: hasAbout ? [{ key: "about", label: "Include About text", defaultValue: true }] : [],
    buildSheet: ({ layout, order, quality, details, flags, images }) => {
      const isLarge = layout === "large";
      const showAbout = hasAbout && flags.about;
      const coverPhoto = isLarge && photos.length ? photos[0] : null;
      const platePhotos = coverPhoto ? photos.slice(1) : photos;

      if (isLarge) {
        return h("article.print-sheet.print-album.print-layout-large",
          h("section.print-cover",
            h("header.print-mast",
              h("span.print-site", siteTitle),
              a.span ? h("span.print-when", a.span) : null),
            h("div.print-title-block",
              h("h1.print-title", a.name),
              h("p.print-byline", countLine)),
            coverPhoto ? photoFigure(coverPhoto, { quality, details, hero: true, images }) : null,
            showAbout ? h("div.print-prose.print-about-prose", renderMarkdown(about.body)) : null),
          platePhotos.length
            ? renderLargePlates(platePhotos, { order, quality, details, images })
            : !photos.length ? h("p.print-empty", "No photos in this album yet.") : null);
      }

      return h("article.print-sheet.print-album.print-layout-grid",
        h("header.print-mast",
          h("span.print-site", siteTitle),
          h("span.print-when", countLine)),
        h("div.print-title-block",
          h("h1.print-title", a.name)),
        showAbout ? h("div.print-prose.print-about-prose", renderMarkdown(about.body)) : null,
        photos.length
          ? h("section.print-photos", renderPhotoGrid(photos, { order, quality, details, images }))
          : h("p.print-empty", "No photos in this album yet."));
    },
  });
}

// ---------- Biography print ----------
export async function renderBioPrint(root, id) {
  clear(root, h("div.page", h("p.muted", "Preparing print preview…")));
  let data;
  try { data = await api(`/api/print/person/${id}`); }
  catch (e) {
    clear(root, h("div.page", h("h1", "Not found"), h("p.muted", e.message), h("a", { href: "#/people" }, "‹ People")));
    return;
  }
  if (data.merged_into) { location.replace(`#/people/${data.merged_into}/about/print`); return; }
  const { person: p, bio, photos, links } = data;
  const siteTitle = state.site?.title || "Family Photos";
  const subName = nameLine(p) || (p.aliases ? `aka ${p.aliases}` : "");
  const extraChecks = [];
  if (p.cover) extraChecks.push({ key: "portrait", label: "Portrait", defaultValue: true });
  if (links.stories.length) extraChecks.push({ key: "stories", label: "Related stories list", defaultValue: true });

  renderPrintShell(root, {
    backHref: `#/people/${p.id}/about`,
    backLabel: `‹ Back to ${p.name}`,
    docTitle: p.name,
    photoCount: photos.length,
    layoutOptions: [
      { value: "keepsake", label: "Keepsake" },
      { value: "compact", label: "Compact" },
    ],
    defaultLayout: "keepsake",
    orderOptions: photos.length >= 3
      ? [{ value: "default", label: "Linked order" }, { value: "best_fit", label: "Best fit" }]
      : null,
    extraChecks,
    buildSheet: ({ layout, order, quality, details, flags, images }) => {
      const isKeepsake = layout === "keepsake";
      const showPortrait = !!p.cover && flags.portrait;
      const portraitImg = showPortrait ? h("img", { src: imgUrl(p.cover), alt: "", decoding: "async" }) : null;
      if (portraitImg) images.push({ img: portraitImg, photo: null });

      const footerBits = [
        links.people.length ? `People: ${links.people.join(", ")}` : null,
        links.albums.length ? `Albums: ${links.albums.join(", ")}` : null,
        flags.stories && links.stories.length
          ? `Stories mentioning ${p.name}: ${links.stories.map((s) => (s.when ? `${s.title} (${s.when})` : s.title)).join(" · ")}`
          : null,
      ].filter(Boolean);

      return h(`article.print-sheet.print-bio.print-layout-${layout}`,
        h("header.print-mast",
          h("span.print-site", siteTitle),
          h("span.print-when", "Biography")),
        h("div.print-bio-head",
          portraitImg ? h("div.print-bio-portrait", portraitImg) : null,
          h("div.print-bio-id",
            h("h1.print-title", p.name),
            subName ? h("p.print-bio-names", subName) : null,
            p.life ? h("p.print-byline", p.life) : null)),
        bio.body.trim()
          ? h("div.print-prose", renderMarkdown(bio.body))
          : h("p.print-empty", `Nothing written about ${p.name} yet.`),
        photos.length
          ? h("section.print-photos",
              h("h2.print-sec-head", `Photos (${photos.length})`),
              renderPhotoGrid(photos, { order, isKeepsake, quality, details, images }))
          : null,
        footerBits.length
          ? h("footer.print-foot", footerBits.map((line) => h("p", line)))
          : null);
    },
  });
}

// ---------- Arbitrary photo selection print ----------
export async function renderPhotosPrint(root, params) {
  clear(root, h("div.page", h("p.muted", "Preparing print preview…")));
  let rawIds = params.get("ids") || "";
  if (!rawIds && params.get("key")) {
    try { rawIds = sessionStorage.getItem(SELECTION_STORE_PREFIX + params.get("key")) || ""; } catch {}
  }
  const selectedOrder = [...new Set(rawIds.split(",").map((x) => Number(x.trim())).filter((n) => Number.isInteger(n) && n > 0))];
  if (!selectedOrder.length) {
    clear(root, h("div.page", h("h1", "No photos selected"), h("p.muted", "Choose photos in the gallery using Select, then tap Print."), h("a", { href: "#/" }, "‹ Photos")));
    return;
  }
  if (selectedOrder.length > MAX_PRINT_PHOTOS) {
    clear(root, h("div.page", h("h1", "Too many photos"), h("p.muted", `You can print up to ${MAX_PRINT_PHOTOS} photos at a time. Choose fewer.`), h("a", { href: "#/" }, "‹ Photos")));
    return;
  }

  let data;
  try { data = await api(`/api/print/photos?ids=${selectedOrder.join(",")}`); }
  catch (e) {
    clear(root, h("div.page", h("h1", "Could not load photos"), h("p.muted", e.message), h("a", { href: "#/" }, "‹ Photos")));
    return;
  }

  const chronoPhotos = data.photos;
  const byId = new Map(chronoPhotos.map((p) => [p.id, p]));
  const asSelectedPhotos = selectedOrder.map((id) => byId.get(id)).filter(Boolean);
  const siteTitle = state.site?.title || "Family Photos";
  let customTitle = (params.get("title") || "").trim();
  const countLine = [
    `${chronoPhotos.length} photo${chronoPhotos.length === 1 ? "" : "s"}`,
    data.span || null,
  ].filter(Boolean).join(" · ");

  let titleHeadingEl = null;
  let titleBlockEl = null;

  const saveAsAlbum = !state.me.viewer && chronoPhotos.length
    ? h("button.link", {
        type: "button",
        onclick: () => addToAlbumDialog(chronoPhotos.map((p) => p.id)),
      }, "Save as album…")
    : null;

  renderPrintShell(root, {
    backHref: "#/",
    backLabel: "‹ Back to photos",
    docTitle: customTitle || "Selected photos",
    photoCount: chronoPhotos.length,
    layoutOptions: [
      { value: "grid", label: "Grid (4 / page)" },
      { value: "large", label: "Large (2 / page)" },
    ],
    defaultLayout: "grid",
    orderOptions: chronoPhotos.length >= 2
      ? [
          { value: "default", label: "Chronological" },
          { value: "selected", label: "As selected" },
          { value: "best_fit", label: "Best fit" },
        ]
      : null,
    extraAction: saveAsAlbum,
    extraBarRow: ({ setTitle }) => {
      const inp = h("input", {
        type: "text",
        value: customTitle,
        maxlength: 100,
        placeholder: "Optional title for this printout…",
        "aria-label": "Printout title",
        oninput: (e) => {
          customTitle = e.target.value.trim();
          setTitle(customTitle || "Selected photos");
          if (titleHeadingEl && titleBlockEl) {
            titleHeadingEl.textContent = customTitle;
            titleBlockEl.hidden = !customTitle;
          }
        },
      });
      return h("div.print-title-edit",
        h("label.print-ctrl-lbl", { for: "print-custom-title" }, "Title"),
        Object.assign(inp, { id: "print-custom-title" }));
    },
    buildSheet: ({ layout, order, quality, details, images }) => {
      const isLarge = layout === "large";
      const list = order === "selected" ? asSelectedPhotos : chronoPhotos;
      const effOrder = order === "best_fit" ? "best_fit" : "default";

      titleHeadingEl = h("h1.print-title", customTitle);
      titleBlockEl = h("div.print-title-block", { hidden: !customTitle }, titleHeadingEl);

      return h(`article.print-sheet.print-selection.print-layout-${layout}`,
        h("header.print-mast",
          h("span.print-site", siteTitle),
          h("span.print-when", countLine)),
        titleBlockEl,
        list.length
          ? (isLarge
              ? renderLargePlates(list, { order: effOrder, quality, details, images })
              : h("section.print-photos", renderPhotoGrid(list, { order: effOrder, quality, details, images })))
          : h("p.print-empty", "None of those photos are available to print."));
    },
  });
}
