// Family photo archive: one Worker + D1 + R2 per site (several sites can share this code; see wrangler.example.jsonc).
// Static files in ./public are served directly; this Worker handles /api/* and /img/*.
import { HttpError, json, body } from "./util.js";
import { login, logout, elevate, requireDevice, setFamilyPassword } from "./auth.js";
import * as shares from "./shares.js";
import * as photos from "./photos.js";
import * as people from "./people.js";
import * as gamification from "./gamification.js";
import * as admin from "./admin.js";
import * as requests from "./requests.js";
import * as questions from "./questions.js";
import * as faces from "./faces.js";
import * as points from "./points.js";
import * as family from "./family.js";
import * as circles from "./circles.js";
import * as stories from "./stories.js";
import * as print from "./print.js";
import * as bios from "./bios.js";
import * as albumAbout from "./album-about.js";
import * as files from "./files.js";
import * as rawArchive from "./rawarchive.js";
import * as dupes from "./dupes.js";
import * as coll from "./collections.js";
import * as share from "./share.js";
import * as access from "./access.js";
import * as sync from "./sync.js";
import * as alerts from "./alerts.js";
import * as alertEmail from "./alertemail.js";
import * as alertPrefs from "./alertprefs.js";
import * as alertMe from "./alertme.js";
import { cleanAskedFrom } from "./asking.js";
import * as alertUnsub from "./alertunsub.js";
import * as sweepJob from "./sweep.js";
import { manifestResponse, iconResponse, siteColors, siteColorsStyle, siteColorsTag } from "./webapp.js";
import * as assets from "./assets.js";
import { VERSION_PREFIX } from "./assets.js";
import { boot, siteInfo, whoAmI } from "./boot.js";
import * as seen from "./seen.js";

/**
 * [method, pattern, handler(ctx, ...captures), view?] — handlers get { request, env, ctx, url, device }.
 * Only routes marked VIEW are open to view-only visitors (share links, public site); everything else needs the password.
 */
const VIEW = true;
const routes = [
  ["GET", /^\/api\/me$/, async ({ env, device }) => json(await whoAmI(env, device)), VIEW],
  ["GET", /^\/api\/boot$/, ({ env, device, url }) => boot(env, device, url), VIEW],
  ["POST", /^\/api\/me$/, ({ request, env, device }) => sync.renameMe(request, env, device)],
  // What this person has already seen, for the dots (seen.js).
  ["GET", /^\/api\/seen$/, ({ env, device }) => seen.getSeen(env, device)],
  ["POST", /^\/api\/seen$/, ({ request, env, device }) => seen.putSeen(request, env, device)],
  ["POST", /^\/api\/elevate$/, ({ request, env, device, ctx }) => elevate(request, env, device, ctx)],

  ["GET", /^\/api\/photos$/, ({ request, env, device, url }) => photos.listPhotos(request, env, device, url), VIEW],
  ["GET", /^\/api\/photos\/count$/, ({ env, device, url }) => photos.countPhotos(env, device, url), VIEW],
  ["POST", /^\/api\/photos$/, ({ request, env, device }) => photos.registerPhoto(request, env, device)],
  ["GET", /^\/api\/rev$/, ({ env }) => photos.revision(env), VIEW],
  ["GET", /^\/api\/changes$/, ({ env, device, url }) => photos.changes(env, device, url), VIEW],
  ["GET", /^\/api\/facets$/, ({ request, env }) => photos.facets(request, env), VIEW],
  ["GET", /^\/api\/photos\/copies$/, ({ env, device, url }) => photos.photoCopies(env, device, url), VIEW],
  ["GET", /^\/api\/photos\/(\d+)$/, ({ env, device }, id) => photos.getPhoto(env, device, Number(id)), VIEW],
  ["GET", /^\/api\/photos\/(\d+)\/history$/, ({ env, device }, id) => photos.getPhotoHistory(env, device, Number(id)), VIEW],
  ["POST", /^\/api\/photos\/(\d+)\/edit$/, ({ request, env, device, url }, id) => photos.editPhotos(request, env, device, Number(id), url)],
  ["POST", /^\/api\/edit$/, ({ request, env, device }) => photos.editPhotos(request, env, device, null)],
  ["POST", /^\/api\/edit\/current$/, ({ request, env, device }) => photos.currentValues(request, env, device)],
  // The save pill's Undo: this browser takes back its own edits from the last few minutes (see admin.undoOwnEdits).
  ["POST", /^\/api\/edits\/undo$/, ({ request, env, device }) => admin.undoOwnEdits(request, env, device)],
  // Manage → My edits: the same browser's own edits from the last day, each marked whether that Undo would take it.
  ["GET", /^\/api\/edits\/mine$/, ({ env, device }) => admin.listOwnEdits(env, device)],
  ["POST", /^\/api\/photos\/(\d+)\/take-over$/, ({ request, env, device }, id) => photos.takeOver(request, env, device, Number(id))],
  ["GET", /^\/api\/upload-batches$/, ({ request, env, device }) => photos.uploadBatches(request, env, device), VIEW],
  // The raw archive (rawarchive.js): the archived RAW as a download; the admin's offline script records what it uploaded.
  ["GET", /^\/api\/photos\/(\d+)\/raw-archive$/, ({ env, device }, id) => rawArchive.downloadRawArchive(env, device, Number(id)), VIEW],
  ["POST", /^\/api\/admin\/raw-archive$/, ({ request, env, device }) => rawArchive.recordRawArchive(request, env, device)],
  ["GET", /^\/api\/photos\/(\d+)\/download$/, ({ env, ctx, device, url }, id) => photos.download(env, ctx, device, Number(id), url), VIEW],
  ["POST", /^\/api\/upload\/check$/, ({ request, env, device }) => photos.uploadCheck(request, env, device)],
  ["POST", /^\/api\/upload\/convert$/, ({ request, env, device }) => photos.convertSource(request, env, device)],
  ["POST", /^\/api\/upload\/discard$/, ({ request, env, device }) => photos.discardSource(request, env, device)],
  ["POST", /^\/api\/upload\/check-names$/, ({ request, env, device }) => photos.uploadCheckNames(request, env, device)],
  ["PUT", /^\/api\/upload\/([osdmtf])\/([0-9a-f]{64})$/, ({ request, env, device }, kind, sha) => photos.uploadBlob(request, env, device, kind, sha)],
  ["GET", /^\/api\/mid\/todo$/, ({ env, device, url }) => photos.midTodo(env, device, url)],
  ["GET", /^\/api\/mid\/sample$/, ({ env, device, url }) => photos.midSample(env, device, url)],
  ["POST", /^\/api\/photos\/(\d+)\/mid$/, ({ request, env, device }, id) => photos.saveMid(request, env, device, Number(id))],
  ["GET", /^\/api\/upload\/batch$/, () => json({ batch_id: photos.newBatchId() })],
  ["GET", /^\/api\/export$/, ({ request, env, device }) => photos.exportMetadata(request, env, device)],
  ["POST", /^\/api\/export$/, ({ request, env, device }) => photos.exportMetadata(request, env, device), VIEW],

  ["GET", /^\/api\/faces\/clusters$/, ({ env, device }) => faces.listClusters(env, device)],
  ["GET", /^\/api\/faces\/clusters\/(\d+)$/, ({ env }, id) => faces.clusterFaces(env, Number(id))],
  ["GET", /^\/api\/faces\/todo$/, ({ env, device, url }) => faces.todo(env, device, url)],
  ["GET", /^\/api\/faces\/recrop$/, ({ env, device }) => faces.recropTodo(env, device)],
  ["POST", /^\/api\/faces\/recrop$/, ({ request, env, device }) => faces.saveRecrop(request, env, device)],
  ["GET", /^\/api\/faces\/groups$/, ({ env, url }) => faces.groups(env, url)],
  ["POST", /^\/api\/photos\/(\d+)\/faces$/, ({ request, env, device }, id) => faces.saveFaces(request, env, device, Number(id))],
  ["GET", /^\/api\/faces\/recheck$/, ({ env, device, url }) => faces.recheckList(env, device, url)],
  ["GET", /^\/api\/faces\/photos$/, ({ env, device, url }) => faces.photosFaces(env, device, url)],
  ["GET", /^\/api\/photos\/(\d+)\/set-aside$/, ({ env, device }, id) => faces.setAsideFaces(env, device, Number(id))],
  ["POST", /^\/api\/faces\/restore$/, ({ request, env, device }) => faces.restoreFaces(request, env, device)],
  ["POST", /^\/api\/faces\/name$/, ({ request, env, device }) => faces.nameFaces(request, env, device)],
  ["POST", /^\/api\/faces\/reject$/, ({ request, env, device }) => faces.rejectFaces(request, env, device)],
  ["POST", /^\/api\/faces\/no-one$/, ({ request, env, device }) => faces.noOneBatch(request, env, device)],
  ["POST", /^\/api\/faces\/split$/, ({ request, env, device }) => faces.splitFaces(request, env, device)],
  ["GET", /^\/api\/faces\/learn$/, ({ env, device, url }) => faces.learnData(env, device, url)],
  ["POST", /^\/api\/photos\/(\d+)\/points$/, ({ request, env, device }, id) => points.setPoint(request, env, device, Number(id))],
  ["POST", /^\/api\/faces\/regroup$/, ({ request, env, device }) => faces.saveRegroup(request, env, device)],

  ["GET", /^\/api\/dupes\/fingerprints$/, ({ request, env, device }) => dupes.fingerprints(request, env, device)],
  ["GET", /^\/api\/dupes\/todo$/, ({ env, device, url }) => dupes.todo(env, device, url)],
  ["POST", /^\/api\/photos\/(\d+)\/dupes$/, ({ request, env, device }, id) => dupes.saveDupes(request, env, device, Number(id))],
  ["GET", /^\/api\/dupes$/, ({ env, device }) => dupes.listPairs(env, device)],
  ["POST", /^\/api\/dupes\/keep$/, ({ request, env, device }) => dupes.keepBoth(request, env, device)],

  ["GET", /^\/api\/people$/, ({ request, env, url, device }) => people.listPeople(request, env, url, device), VIEW],
  ["GET", /^\/api\/people\/names$/, ({ env, device }) => people.peopleNames(env, device)],
  ["GET", /^\/api\/people\/(\d+)\/faces$/, ({ env }, id) => people.personFaces(env, Number(id))],
  ["GET", /^\/api\/leaderboard$/, ({ env, url, device }) => gamification.leaderboard(env, url.searchParams.get("range"), device)],
  ["POST", /^\/api\/photos\/(\d+)\/vouch$/, ({ request, env, device }, id) => gamification.vouchField(request, env, device, Number(id))],
  ["GET", /^\/api\/collections$/, ({ request, env, device }) => coll.collections(request, env, device), VIEW],
  ["POST", /^\/api\/star$/, ({ request, env, device }) => coll.vote(request, env, device, "star")],
  ["POST", /^\/api\/down$/, ({ request, env, device }) => coll.vote(request, env, device, "down")],
  ["POST", /^\/api\/photos\/(\d+)\/requests$/, ({ request, env, device }, id) => requests.addRequest(request, env, device, Number(id))],
  ["POST", /^\/api\/photos\/(\d+)\/requests\/state$/, ({ request, env, device }, id) => requests.setRequestState(request, env, device, Number(id))],
  ["POST", /^\/api\/requests\/(\d+)\/withdraw$/, ({ env, device }, id) => requests.withdrawRequest(env, device, Number(id))],
  ["POST", /^\/api\/photos\/(\d+)\/questions$/, ({ request, env, device }, id) => questions.ask(request, env, device, Number(id))],
  ["POST", /^\/api\/photos\/(\d+)\/questions\/seen$/, ({ env, device }, id) => questions.seen(env, device, Number(id))],
  ["POST", /^\/api\/questions\/(\d+)\/withdraw$/, ({ env, device }, id) => questions.withdraw(env, device, Number(id))],
  ["GET", /^\/api\/questions\/answered$/, async ({ env, device }) => json({ answered: await questions.answeredCount(env, device) }), VIEW],
  ["GET", /^\/api\/requests$/, ({ env, device }) => requests.listRequests(env, device)],
  ["POST", /^\/api\/photos\/file-dates$/, ({ request, env, device }) => photos.useFileDates(request, env, device)],
  ["POST", /^\/api\/photos\/(\d+)\/replace$/, ({ request, env, device }, id) => photos.replacePhoto(request, env, device, Number(id))],
  ["POST", /^\/api\/albums$/, ({ request, env, device }) => coll.createAlbum(request, env, device)],
  ["POST", /^\/api\/albums\/(\d+)$/, ({ request, env, device }, id) => coll.editAlbum(request, env, device, Number(id))],
  ["GET", /^\/api\/albums\/(\d+)\/about$/, ({ env, device }, id) => albumAbout.getAlbumAbout(env, device, Number(id)), VIEW],
  ["POST", /^\/api\/albums\/(\d+)\/about$/, ({ env, device }, id) => albumAbout.startAlbumAbout(env, device, Number(id))],
  ["POST", /^\/api\/albums\/(\d+)\/delete$/, ({ env, device }, id) => coll.deleteAlbum(env, device, Number(id))],
  ["POST", /^\/api\/albums\/(\d+)\/photos$/, ({ request, env, device }, id) => coll.albumPhotos(request, env, device, Number(id))],
  ["GET", /^\/api\/stories$/, ({ env, device, url }) => stories.listStories(env, device, url), VIEW],
  ["POST", /^\/api\/stories$/, ({ request, env, device }) => stories.createStory(request, env, device)],
  ["GET", /^\/api\/stories\/(\d+)$/, ({ env, device }, id) => stories.getStory(env, device, Number(id)), VIEW],
  ["POST", /^\/api\/stories\/(\d+)$/, ({ request, env, device }, id) => stories.editStory(request, env, device, Number(id))],
  ["GET", /^\/api\/print\/story\/(\d+)$/, ({ env, device }, id) => print.getStoryPrint(env, device, Number(id)), VIEW],
  ["GET", /^\/api\/print\/album\/(\d+)$/, ({ env, device }, id) => print.getAlbumPrint(env, device, Number(id)), VIEW],
  ["GET", /^\/api\/print\/person\/(\d+)$/, ({ env, device }, id) => print.getBioPrint(env, device, Number(id)), VIEW],
  ["GET", /^\/api\/print\/photos$/, ({ env, device, url }) => print.getPhotosPrint(env, device, url), VIEW],
  // A person's biography (bios.js): a field of the person, saved through the edit log.
  ["GET", /^\/api\/people\/(\d+)\/about$/, ({ env, device }, id) => bios.getAbout(env, device, Number(id)), VIEW],
  ["POST", /^\/api\/people\/(\d+)\/bio$/, ({ request, env, device }, id) => bios.editBio(request, env, device, Number(id))],
  ["POST", /^\/api\/people\/(\d+)\/bio-optin$/, ({ request, env, ctx, device }, id) => bios.setBioOptin(request, env, device, Number(id), ctx)],
  ["GET", /^\/api\/bios\/ids$/, ({ env, device }) => bios.bioIds(env, device), VIEW],
  ["GET", /^\/api\/bios$/, ({ env, device, url }) => bios.searchBios(env, device, url), VIEW],
  // Files that aren't photos (files.js): the bytes are PUT once, then attached to stories (and people) as edits.
  ["PUT", /^\/api\/files\/([0-9a-f]{64})$/, ({ request, env, device }, sha) => files.uploadFile(request, env, device, sha)],
  ["GET", /^\/api\/files$/, ({ env, device, url }) => files.listFiles(env, device, url), VIEW],
  ["POST", /^\/api\/files\/purge-marked$/, ({ env, device }) => files.purgeMarked(env, device)],
  ["GET", /^\/api\/files\/(\d+)\/download$/, ({ env, device }, id) => files.downloadFile(env, device, Number(id)), VIEW],
  ["POST", /^\/api\/files\/(\d+)$/, ({ request, env, device }, id) => files.editFile(request, env, device, Number(id))],
  ["POST", /^\/api\/files\/(\d+)\/admin$/, ({ request, env, device }, id) => files.adminFile(request, env, device, Number(id))],
  ["POST", /^\/api\/file-links$/, ({ request, env, device }) => files.linkFiles(request, env, device)],
  ["POST", /^\/api\/groups$/, ({ request, env, device }) => coll.createGroup(request, env, device)],
  ["POST", /^\/api\/groups\/(\d+)$/, ({ request, env, device }, id) => coll.editGroup(request, env, device, Number(id))],
  ["POST", /^\/api\/groups\/(\d+)\/delete$/, ({ env, device }, id) => coll.deleteGroup(env, device, Number(id))],
  ["POST", /^\/api\/people$/, ({ request, env, device }) => people.addPerson(request, env, device)],
  ["POST", /^\/api\/people\/(\d+)$/, ({ request, env, ctx, device }, id) => people.editPerson(request, env, device, Number(id), ctx)],
  ["POST", /^\/api\/people\/(\d+)\/delete$/, ({ env, device }, id) => people.deletePerson(env, device, Number(id))],
  ["GET", /^\/api\/people\/(\d+)\/life$/, ({ env, device }, id) => family.getLife(env, device, Number(id))],
  ["GET", /^\/api\/family$/, ({ request, env, device }) => family.getFamily(request, env, device), VIEW],
  ["POST", /^\/api\/family\/links$/, ({ request, env, device }) => family.setLink(request, env, device)],
  ["POST", /^\/api\/family\/circle$/, ({ request, env, device }) => circles.saveCircle(request, env, device)],
  ["GET", /^\/api\/family\/together$/, ({ request, env, device }) => family.getTogether(request, env, device)],
  ["POST", /^\/api\/family\/dismiss$/, ({ request, env, device }) => family.dismissSuggestion(request, env, device)],
  ["GET", /^\/api\/admin\/family\/refs$/, ({ env, device }) => family.importedRefs(env, device)],
  ["GET", /^\/api\/admin\/family\/imports$/, ({ env, device }) => family.listImports(env, device)],
  ["POST", /^\/api\/admin\/family\/import\/people$/, ({ request, env, device }) => family.importPeople(request, env, device)],
  ["POST", /^\/api\/admin\/family\/import\/links$/, ({ request, env, device }) => family.importLinks(request, env, device)],
  ["POST", /^\/api\/admin\/family\/import\/undo$/, ({ request, env, device }) => family.undoImport(request, env, device)],
  // Merge: the admin or a trusted uploader (people.js). The old /api/admin address stays for pages still open on the old code.
  ["POST", /^\/api\/(?:admin\/)?people\/merge$/, ({ request, env, device }) => people.mergePeople(request, env, device)],

  ["POST", /^\/api\/share\/codes$/, ({ request, env, device }) => share.createCode(request, env, device)],
  ["GET", /^\/api\/share\/codes$/, ({ env, device }) => share.listCodes(env, device)],
  ["POST", /^\/api\/share\/codes\/(\d+)\/revoke$/, ({ env, device }, id) => share.revokeCode(env, device, Number(id))],
  ["GET", /^\/api\/share\/claims\/([0-9a-f]{32})$/, ({ env, device }, id) => share.getClaim(env, device, id)],
  ["GET", /^\/api\/share\/claims\/([0-9a-f]{32})\/(\d{1,3})$/, ({ env, device }, id, n) => share.claimFile(env, device, id, Number(n))],
  ["POST", /^\/api\/share\/claims\/([0-9a-f]{32})\/done$/, ({ env, device }, id) => share.finishClaim(env, device, id)],

  ["POST", /^\/api\/shares$/, ({ request, env, device }) => shares.createShare(request, env, device)],
  ["GET", /^\/api\/shares$/, ({ env, device }) => shares.myShares(env, device)],
  ["POST", /^\/api\/shares\/(\d+)\/revoke$/, ({ env, device }, id) => shares.revokeShare(env, device, Number(id))],
  ["GET", /^\/api\/admin\/shares$/, ({ env, device }) => shares.allShares(env, device)],

  ["GET", /^\/api\/sync$/, ({ env, device }) => sync.getSync(env, device)],
  ["POST", /^\/api\/sync\/pair\/start$/, ({ request, env, device }) => sync.startPairing(request, env, device)],
  ["POST", /^\/api\/sync\/pair\/join$/, ({ request, env, device }) => sync.joinWithCode(request, env, device)],
  ["POST", /^\/api\/sync\/leave$/, ({ env, device }) => sync.leave(env, device)],
  ["GET", /^\/api\/alerts$/, ({ env, device }) => alertEmail.getAlerts(env, device)],
  ["POST", /^\/api\/alerts\/email$/, ({ request, env, device }) => alertEmail.requestEmail(request, env, device)],
  ["POST", /^\/api\/alerts\/email\/cancel$/, ({ env, device }) => alertEmail.cancelPending(env, device)],
  ["POST", /^\/api\/alerts\/email\/delete$/, ({ env, device }) => alertEmail.deleteEmail(env, device)],
  ["POST", /^\/api\/visit$/, ({ env, device }) => alertPrefs.noteVisit(env, device)],
  ["POST", /^\/api\/alerts\/prefs$/, ({ request, env, device }) => alertPrefs.putPrefs(request, env, device)],
  ["POST", /^\/api\/alerts\/me\/request$/, ({ request, env, device }) => alertMe.requestLink(request, env, device)],
  ["POST", /^\/api\/alerts\/me\/request\/cancel$/, ({ env, device }) => alertMe.cancelLink(env, device)],
  ["GET", /^\/api\/admin\/alerts\/links$/, ({ env, device }) => alertMe.listLinks(env, device)],
  ["POST", /^\/api\/admin\/alerts\/links\/([0-9]+)$/, ({ request, env, device }, id) => alertMe.decideLink(request, env, device, id)],
  ["GET", /^\/api\/me\/person$/, ({ env, device }) => alertMe.myPerson(env, device)],
  ["POST", /^\/api\/me\/face$/, ({ request, env, device }) => alertMe.setFace(request, env, device)],
  ["POST", /^\/api\/alerts\/me$/, ({ request, env, ctx, device }) => alertPrefs.putMe(request, env, device, ctx)],
  ["POST", /^\/api\/alerts\/follows$/, ({ request, env, device }) => alertPrefs.putFollows(request, env, device)],
  ["POST", /^\/api\/alerts\/test$/, ({ request, env, device }) => alertPrefs.sendMyTest(request, env, device)],
  ["POST", /^\/api\/admin\/sync\/group$/, ({ request, env, device }) => sync.adminGroup(request, env, device)],
  ["POST", /^\/api\/admin\/sync\/separate$/, ({ request, env, device }) => sync.adminSeparate(request, env, device)],
  ["GET", /^\/api\/admin\/devices\/idle$/, ({ env, device, url }) => admin.idleDevices(env, device, url)],
  ["POST", /^\/api\/admin\/devices\/remove-idle$/, ({ request, env, device }) => admin.removeIdleDevices(request, env, device)],
  ["GET", /^\/api\/admin\/devices\/script-duplicates$/, ({ env, device }) => admin.scriptDuplicateDevices(env, device)],
  ["POST", /^\/api\/admin\/devices\/remove-script-duplicates$/, ({ env, device }) => admin.removeScriptDuplicateDevices(env, device)],
  ["GET", /^\/api\/admin\/devices$/, ({ env, device }) => admin.listDevices(env, device)],
  ["POST", /^\/api\/admin\/devices\/([0-9a-f]+)$/, ({ request, env, ctx, device }, id) => admin.deviceAction(request, env, device, id, ctx)],
  ["POST", /^\/api\/admin\/devices\/([0-9a-f]+)\/points$/, ({ request, env, device }, id) => gamification.updateDevicePoints(request, env, device, id)],
  ["GET", /^\/api\/admin\/access$/, ({ env, device }) => access.listAccess(env, device)],
  ["GET", /^\/api\/admin\/access\/count$/, ({ env, device }) => access.accessCount(env, device)],
  ["POST", /^\/api\/admin\/access\/([0-9a-f]+)$/, ({ request, env, device }, id) => access.decideAccess(request, env, device, id)],
  ["GET", /^\/api\/admin\/edits$/, ({ env, device, url }) => admin.listEdits(env, device, url)],
  ["POST", /^\/api\/admin\/edits\/(\d+)\/accept$/, ({ env, device }, id) => admin.acceptEdit(env, device, Number(id))],
  ["POST", /^\/api\/admin\/edits\/(\d+)\/revert$/, ({ env, device }, id) => admin.revertEdit(env, device, Number(id))],
  ["GET", /^\/api\/admin\/alerts$/, ({ env, device }) => alerts.getAlerts(env, device)],
  ["POST", /^\/api\/admin\/alerts$/, ({ request, env, device }) => alerts.putAlerts(request, env, device)],
  ["POST", /^\/api\/admin\/alerts\/test$/, ({ request, env, device }) => alerts.sendTest(request, env, device)],
  ["GET", /^\/api\/admin\/alerts\/preview$/, ({ request, env, device }) => alerts.preview(request, env, device)],
  ["GET", /^\/api\/admin\/settings$/, ({ env, device }) => admin.getSettings(env, device)],
  ["POST", /^\/api\/admin\/settings$/, ({ request, env, device }) => admin.putSettings(request, env, device)],
  ["POST", /^\/api\/admin\/family-password$/, ({ request, env, device }) => setFamilyPassword(request, env, device)],
  ["POST", /^\/api\/photos\/(\d+)\/restore$/, ({ env, device }, id) => admin.restorePhoto(env, device, Number(id))],
  ["POST", /^\/api\/admin\/photos\/(\d+)\/purge$/, ({ request, env, device }, id) => admin.purgePhoto(request, env, device, Number(id))],
  ["POST", /^\/api\/admin\/reindex$/, ({ request, env, device }) => admin.reindex(request, env, device)],
];

async function handleApi(request, env, ctx, url) {
  const method = request.method;
  // Photos shared from a phone (Android's Share Sheet, or the iPhone Shortcut): a plain form post that can't carry the
  // header below, so it makes its own checks (see sharer in src/share.js).
  if (url.pathname === "/api/share-upload" && method === "POST") return share.shareUpload(request, env, ctx);
  // The mail provider's one-click unsubscribe (List-Unsubscribe-Post) is a plain POST that can't carry the header below; the signed
  // token in its address is the credential and can only turn email off (see src/alertunsub.js). A GET just opens the page with the button.
  if (url.pathname === "/api/alerts/public/one-click") {
    if (method === "POST") return alertUnsub.oneClickRoute(request, env, url);
    if (method === "GET") return alertUnsub.oneClickPage(url);
  }
  // Simple CSRF guard on top of SameSite=Lax: state-changing requests must come from our own scripts.
  if (method !== "GET" && method !== "HEAD" && request.headers.get("x-requested-with") !== "photos") {
    throw new HttpError(403, "Missing X-Requested-With header");
  }
  // Public: the site's name for the sign-in page (set per site with `vars` in wrangler.jsonc).
  // Public (no sign-in): what the sign-in page and "How this site works" need. upload_exif: whether uploads keep the camera's date and location.
  if (url.pathname === "/api/site" && method === "GET") return json(await siteInfo(env));
  if (url.pathname === "/api/login" && method === "POST") return login(request, env, ctx);
  // Public: ask to be let in without the password (when the admin has turned that on), and check how the request stands.
  if (url.pathname === "/api/access/request" && method === "POST") return access.requestAccessRoute(request, env, ctx);
  if (url.pathname === "/api/access/status" && method === "GET") return access.accessStatus(request, env);
  if (url.pathname === "/api/logout" && method === "POST") return logout(request, env);
  // Public: the buttons on the pages the confirmation message links to (the one-use link is the credential, see src/alertemail.js).
  if (url.pathname === "/api/alerts/public/confirm" && method === "POST") return alertEmail.confirmEmail(request, env);
  if (url.pathname === "/api/alerts/public/never" && method === "POST") return alertEmail.neverEmail(request, env);
  if (url.pathname === "/api/alerts/public/unsub" && method === "POST") return alertUnsub.unsubRoute(request, env);
  // Public: the installable app's manifest and icons (browsers fetch them without the cookie), and the iPhone Shortcut.
  if (url.pathname === "/api/app/manifest.webmanifest" && method === "GET") return manifestResponse(env, (await admin.colorSettings(env)).action);
  const icon = /^\/api\/app\/icon-(\d+)\.png$/.exec(url.pathname);
  if (icon && method === "GET") return iconResponse(env, Number(icon[1]), request, (await admin.colorSettings(env)).action);
  if (url.pathname === "/api/share/shortcut" && (method === "GET" || method === "HEAD")) return share.shortcut(env, method);
  for (const [m, re, handler, viewOk] of routes) {
    if (m !== method) continue;
    const match = re.exec(url.pathname);
    if (!match) continue;
    const device = await requireDevice(request, env);
    if (device.viewer && !viewOk) throw new HttpError(403, "View only. Sign in with the family password to make changes.");
    return handler({ request, env, ctx, url, device }, ...match.slice(1));
  }
  throw new HttpError(404, "Not found");
}

/** The site's colours for the app shell: a <style> for its <head> (none for the defaults) and a tag for its ETag. */
async function shellColors(env) {
  const colors = siteColors(env, await admin.colorSettings(env));
  return { head: siteColorsStyle(colors), tag: siteColorsTag(colors) };
}

/** Apply baseline security headers (plus HSTS on https) to every response. */
function withSecurityHeaders(res, local) {
  const out = new Response(res.body, res);
  if (!local) out.headers.set("strict-transport-security", "max-age=31536000");
  if (!out.headers.has("x-content-type-options")) out.headers.set("x-content-type-options", "nosniff");
  if (!out.headers.has("x-frame-options")) out.headers.set("x-frame-options", "DENY");
  if (!out.headers.has("referrer-policy")) out.headers.set("referrer-policy", "no-referrer");
  if (!out.headers.has("permissions-policy")) out.headers.set("permissions-policy", "camera=(), microphone=(), geolocation=(), payment=()");
  return out;
}

/** Daily: delete shared photos nobody took in time, and pairing codes and email links that ran out. */
const dailyJob = (env) => Promise.all([share.cleanup(env, Date.now(), 500), sync.cleanup(env), cleanAskedFrom(env.DB), alertEmail.cleanup(env), sweepJob.cleanup(env)]);
/**
 * Hourly (the entry `17 * * * *`): the alerts sweep, and at 03:xx UTC the daily jobs too (so one trigger per site covers both).
 * A failed sweep never stops the daily jobs, and the other way round.
 */
/** The leaderboard's weekly freeze: one settings read when nothing is due, so it works once a week (Monday 08:17 UTC). */
const freezeJob = (env) => gamification.freezeWeeks(env).catch(() => console.error("gamification: freeze failed"));
const hourlyJob = async (env, event) => {
  const hour = new Date(event?.scheduledTime ?? Date.now()).getUTCHours();
  const jobs = [sweepJob.sweep(env).catch(() => console.error("alerts: sweep failed")), freezeJob(env)];
  if (hour === 3) jobs.push(dailyJob(env));
  await Promise.all(jobs);
};
/** cron expression (as written in the Wrangler config) -> job. An expression nobody listed runs the daily job, as before (a site still on the old daily line has no alerts sweep). */
const dailyOnly = (env) => Promise.all([dailyJob(env), freezeJob(env)]); // a site still on the old daily line
export const CRON_JOBS = { "17 3 * * *": dailyOnly, "17 * * * *": hourlyJob };
export const runCron = (event, env) => (CRON_JOBS[event?.cron] || dailyOnly)(env, event);

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    // Plain http would send the password unencrypted, and browsers turn off the crypto the uploader needs.
    // (`wrangler dev` presents local requests as http://<your domain>, so .dev.vars sets ALLOW_HTTP=1.)
    const local = env.ALLOW_HTTP === "1";
    if (url.protocol === "http:" && !local) {
      url.protocol = "https:";
      return new Response(null, { status: ["GET", "HEAD"].includes(request.method) ? 301 : 308, headers: { location: url.href } });
    }
    const secure = (r) => withSecurityHeaders(r, local);
    try {
      if (url.pathname.startsWith("/img/")) return secure(await photos.serveImage(request, env, url.pathname));
      const mod = url.pathname.startsWith(VERSION_PREFIX) ? await assets.serveVersioned(request, env, url) : null;
      if (mod) return secure(mod);
      if (url.pathname.startsWith("/api/")) return secure(await handleApi(request, env, ctx, url));
      const link = /^\/s\/([^/]+)\/?$/.exec(url.pathname);
      if (link && request.method === "GET") return secure(await shares.visitShare(request, env, link[1]));
      if (url.pathname === "/" || url.pathname === "/index.html") return secure(await assets.serveShell(request, env, url, await shellColors(env)));
      return secure(await env.ASSETS.fetch(request));
    } catch (e) {
      if (e instanceof HttpError) return secure(json({ error: e.message }, { status: e.status }));
      console.error(e);
      return secure(json({ error: "Something went wrong" }, { status: 500 }));
    }
  },
  // Cron triggers (see wrangler.example.jsonc), told apart by `event.cron`. Without a trigger, the daily job's
  // cleanup runs whenever someone shares. Later jobs (alerts) get their own entry in CRON_JOBS.
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runCron(event, env));
  },
};

