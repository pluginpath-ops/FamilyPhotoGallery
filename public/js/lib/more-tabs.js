// The page behind the circle (Profile, or Admin on an admin's browser; #/more): the one place for everything about you and the site. A grouped list you tap into on a phone, a sidebar on a wide
// screen, with the same pages for everyone and the pages a browser may not use left out: your own settings for all, Manage for
// anyone who can upload, the admin's pages for admins, and (for everyone else) the way to become an admin. Pure, so the tests
// can run it. Addresses: personal pages #/more/<page> (and #/alerts, #/devices), Manage #/manage, admin pages #/admin/<page>.
import { ADMIN_GROUPS } from "./admin-tabs.js";
import { canManage } from "./manage-tabs.js";

/** The personal pages: [key, label, icon, address]. Their keys differ from the admin pages' ("devices" is Browsers & devices). */
const YOU = [["me", "Profile & Theme", "face", "#/more/you"], ["alerts-me", "Alerts", "mail", "#/alerts"], ["devices-me", "My devices", "people", "#/devices"], ["share", "Share links", "link", "#/more/share"], ["about", "About", "about", "#/about"]];
/** The old More tab names (#/more/<tab>) and the page each opens. */
export const MORE_TABS = { you: "me", alerts: "alerts-me", devices: "devices-me", share: "share", admin: "elevate" };

/** [group, [[page, label, icon, address], …]] for this browser. Everyone gets Your settings; uploaders and admins get Manage (first in Library); admins the rest; others "Admin" to sign in. */
export function moreGroups(me) {
  const admin = !!me?.is_admin;
  const groups = [["Your settings", YOU]];
  for (const [group, items] of ADMIN_GROUPS) {
    const list = admin ? items.map(([k, label, icon]) => [k, label, icon, `#/admin/${k}`]) : [];
    if (group === "Library" && canManage(me)) list.unshift(["manage", "Manage", "wrench", "#/manage"]);
    if (list.length) groups.push([group, list]);
  }
  if (!admin) groups.push(["Admin", [["elevate", "Admin sign-in", "shield", "#/more/admin"]]]);
  return groups;
}
export const morePages = (me) => moreGroups(me).flatMap(([, items]) => items.map(([k]) => k));
/** The page opened beside the list on a wide screen when the address is just #/more (a phone shows the list). */
export const FIRST_PAGE = "me";
export const pageLabel = (me, page) => moreGroups(me).flatMap(([, items]) => items).find(([k]) => k === page)?.[1] || "Profile";

/** One line under each page's title. */
export const LEADS = {
  me: "Your name, who you are in the family, the theme, and signing out of this device.",
  "alerts-me": "What you hear about by email, and who you follow.",
  "devices-me": "Link your own phones and computers so they count as one person.",
  share: "Let someone look at the photos without the family password.",
  about: "How this site works, privacy details, and what's new.",
  manage: "Looking after the library. Some tools need a trusted device or the admin.",
  elevate: "Enter the admin password to make this device an admin.",
  devices: "Every browser that has signed in: trust, uploads, and undoing what one did.",
  access: "People without the password who asked to be let in, and people asking to be linked to a person (“This is me”).",
  edits: "Every change, newest first. Revert one that was a mistake.",
  trash: "Photos and files people deleted (hidden) or flagged (still visible). Restore them, or delete them for good.",
  files: "Every file attached to a story: who added it, what is waiting for your OK, and the trash.",
  tools: "Rarely needed jobs for the whole site.",
  family: "Bring in a family tree from a GEDCOM file, or take one out.",
  settings: "Who can do what on this site.",
  sharing: "Who can view the photos, and the view-only links.",
  alerts: "Email alerts: the switch, mail status and previews.",
  appearance: "The site's own colours, kept readable in light and dark.",
};

/**
 * Where a #/more address goes. `tab` is the path after #/more/ ("", "you", "share", "dupes"). Returns { page, home, redirect }:
 * home is the list (a phone) or the first page beside it (a wide screen); an admin has no "Admin sign-in" to open; the old
 * Duplicates and Requests tabs live on Manage (lib/manage-tabs.js says where).
 */
export function moreRoute(tab = "", me = null, moved = null) {
  if (!tab) return { page: null, home: true, redirect: null };
  if (moved) return { page: null, home: false, redirect: moved };
  const page = MORE_TABS[tab];
  if (!page) return { page: null, home: true, redirect: "#/more" };
  if (page === "elevate" && me?.is_admin) return { page: null, home: true, redirect: "#/more" };
  return { page, home: false, redirect: null };
}
