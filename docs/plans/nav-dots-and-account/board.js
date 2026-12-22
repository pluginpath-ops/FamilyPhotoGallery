// The boards: rows of screens with captions. index.html shows all of them; board.html?b=<name> shows one (for the pictures in the plan).
const PH = [375, 700], TALL = [375, 812], DT = [1240, 430];
const BOARDS = {
  "1-nav-today-and-proposed": { title: "The nav today, and proposed", cols: 1, items: [
    ["Today. The person's own things are behind a hamburger called More. Dots go to the ordinary pages; the points dot is set but never drawn.", [1240, 56], "old=1&new=3&answers=1&points=1"],
    ["Proposed: your initial, called Profile, last in the bar.", [1240, 56], "who=member"],
    ["Linked to a person, and chose to show their face. Photos, Needs info and Profile each have a dot.", [1240, 56], "who=linked&new=3&answers=1&points=1"],
    ["On an admin's browser the same circle is called Admin. Here 2 things are waiting.", [1240, 56], "who=member&waiting=2"],
    ["Admin, with a face, in dark.", [1240, 56], "who=linked&new=3&waiting=2&theme=dark"],
    ["A view-only visitor has no circle: Photos may have a dot, and the ⓘ has the What's new dot.", [1240, 56], "who=viewer&new=3&change=1"] ] },
  "2-circle-states": { title: "The bottom bar on a phone, every state", cols: 3, crop: "bottom", items: [
    ["Today", [375, 72], "old=1&new=3&answers=1&points=1"], ["Profile, initial (not linked, or said no to the face)", [375, 72], "who=member"], ["Profile, face (linked and said yes)", [375, 72], "who=linked"],
    ["Initial, dot (points or What's new)", [375, 72], "who=member&change=1"], ["Face, dot", [375, 72], "who=linked&points=1"], ["No name yet: the person icon", [375, 72], "who=noname"],
    ["Admin, nothing waiting", [375, 72], "who=member&admin=1"], ["Admin, 2 waiting: the number replaces the dot", [375, 72], "who=member&waiting=2&points=1"], ["Admin, face, 2 waiting", [375, 72], "who=linked&waiting=2"],
    ["Admin, only news: a dot", [375, 72], "who=member&admin=1&change=1"], ["Profile is the open page", [375, 72], "who=linked&view=about"], ["View-only: no circle at all", [375, 72], "who=viewer&new=3"],
    ["Dark, Profile, dots", [375, 72], "who=linked&new=3&points=1&theme=dark"], ["Dark, initial", [375, 72], "who=member&theme=dark"], ["Dark, Admin", [375, 72], "who=member&waiting=2&theme=dark"] ] },
  "3-photos-dot-phone": { title: "Anna taps the Photos dot (phone)", cols: 3, items: [
    ["1. Three photos were added since Anna last looked. Photos has a dot; the chip says how many.", PH, "new=3&tap=nav.bottom [data-go=photos]"],
    ["2. She sees only those three, grouped by upload. The list has arrived, so the dot is gone.", PH, "view=new&list=3&tap=.context-bar .back"],
    ["3. “All photos”, the chip's ✕, or Photos again: back to the whole library. No dot, no chip.", PH, ""] ] },
  "4-photos-dot-desktop": { title: "The same on a computer", cols: 1, items: [
    ["Before the tap.", DT, "new=8&tap=nav.side [data-go=photos]"],
    ["After it: the new photos only, with three ways out (All photos, ✕, Photos).", DT, "view=new&list=8"] ] },
  "5-nothing-new": { title: "Nothing new: the empty state", cols: 2, items: [
    ["Only if the new photos were deleted between the dot being drawn and Anna's tap.", PH, "view=empty"],
    ["The same in dark.", PH, "view=empty&theme=dark"] ] },
  "6-whats-new": { title: "The What's new dot", cols: 3, items: [
    ["1. A new entry: the dot is on the circle.", TALL, "change=1&tap=nav.bottom .you"],
    ["2. The menu says what the dot was about, first.", TALL, "view=menu&change=1&tap=[data-id=whatsnew]"],
    ["3. The About page with What's new moved to the top. Drawing it clears the dot.", TALL, "view=about"] ] },
  "7-answers": { title: "The Needs info dot", cols: 3, items: [
    ["1. Someone answered Anna's question.", PH, "answers=1&tap=nav.bottom [data-go=needs]"],
    ["2. The answered photo, not the 38 that need info. It clears when she opens the photo.", PH, "view=answers&answers=1&tap=.context-bar .back"],
    ["3. “‹ Needs info” goes to the usual list.", PH, "view=needs"] ] },
  "8-menu": { title: "The menu behind the circle: Profile, and Admin", cols: 3, items: [
    ["Profile. Linked, with a face; the streak isn't safe yet this week.", TALL, "view=menu&points=1"],
    ["Profile, not linked: the initial, and one quiet link to say who you are.", TALL, "view=menu&who=member"],
    ["Admin. What is waiting comes first. Everything in Profile is still here, Profile & Theme included.", TALL, "view=menu&waiting=2"] ] },
  "9-view-only": { title: "View-only visitors", cols: 2, items: [
    ["Three tabs, ⓘ and Sign in, as today. No circle: there is no account behind it.", PH, "who=viewer&new=3&change=1"],
    ["The Photos dot works for them too (remembered in this browser only). They never see who uploaded.", PH, "who=viewer&view=new&list=3"] ] },
  "10-face-choice": { title: "Choosing your picture when you're linked", cols: 3, items: [
    ["1. Anna says who she is (Profile & Theme).", TALL, "view=profile&who=member&tap=[data-id=thisisme]"],
    ["2. She's linked, and is asked. Until she answers, the circle keeps her initial.", TALL, "view=profile&who=offer&tap=[data-id=useface]"],
    ["3. “Use my face”: the circle changes at once. The question becomes a switch.", TALL, "view=profile&who=linked"],
    ["If an admin approved the link later: the menu asks at the top until she answers. No dot for this.", TALL, "view=menu&who=offer&tap=[data-id=choose]"],
    ["“Keep my initial”: the switch is Off, and nobody asks again.", TALL, "view=profile&who=declined"],
    ["The question in dark.", TALL, "view=profile&who=offer&theme=dark"] ] },
};
function board(name) {
  const b = BOARDS[name], el = document.createElement("section");
  el.id = name;
  el.innerHTML = `<h2>${b.title}</h2><div class="items" style="grid-template-columns:repeat(${b.cols},max-content)">${b.items.map(([cap, [w, h], query]) => {
    const [fw, fh] = b.crop === "bottom" ? [w, 700] : h === 56 ? [w, 400] : [w, h];
    return `<figure style="width:${w}px"><div class="scr" style="width:${w}px;height:${h}px"><iframe src="screen.html?${query}" style="width:${fw}px;height:${fh}px;${b.crop === "bottom" ? `margin-top:${h - fh}px` : ""}" title="${cap}"></iframe></div><figcaption>${cap}</figcaption></figure>`;
  }).join("")}</div>`;
  return el;
}
