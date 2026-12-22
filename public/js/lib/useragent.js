// "Chrome on Mac": a coarse label for a browser, so people can tell their own apart and an admin everyone's. For the pages and the Worker.
// The first that is there wins, not the first in the text: an Android phone also says "Linux", and Edge also says "Chrome".
// (An Android tablet that asks for the desktop site says only Linux, and an iPad only Mac: nothing here can tell.)
const SYSTEMS = [["iPhone", "iPhone"], ["iPad", "iPad"], ["Android", "Android"], ["Mac OS X", "Mac"], ["Windows", "Windows"], ["Linux", "Linux"]];
const BROWSERS = [["Edg", "Edge"], ["Firefox", "Firefox"], ["CriOS", "Chrome"], ["Chrome", "Chrome"], ["Safari", "Safari"]];

export function shortUa(ua) {
  const name = (list) => list.find(([word]) => String(ua || "").includes(word))?.[1];
  return [name(BROWSERS), name(SYSTEMS)].filter(Boolean).join(" on ");
}
