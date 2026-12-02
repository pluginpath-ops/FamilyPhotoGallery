// Approximate-date parsing for old photos, shared by the browser and the Worker.
// parseDate("summer 1978") -> { from: "1978-06-01", to: "1978-08-31", precision: "season", iso: "1978", label: "Jun–Aug 1978" }
// Precision is one of: day, month, season, year, circa, decade, range.
// `iso` is a partial ISO 8601 date for XMP photoshop:DateCreated, or null when the span is more than one year.

const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTH_RE = /^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?$/;
const SEASONS = { spring: [3, 5], summer: [6, 8], fall: [9, 11], autumn: [9, 11], winter: [12, 2] };
const FILLER = new Set(["of", "the", "in", "on", "at", "about", "around"]);

const pad = (n) => String(n).padStart(2, "0");
const lastDay = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const ymd = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
const span = (y1, m1, d1, y2, m2, d2) => ({ from: ymd(y1, m1, d1), to: ymd(y2, m2, d2 ?? lastDay(y2, m2)) });

function yearToken(t) {
  let m = /^(1[6-9]\d\d|20\d\d)$/.exec(t);
  if (m) return Number(m[1]);
  m = /^[''‘’](\d\d)$/.exec(t);
  if (m) return 1900 + Number(m[1]);
  return null;
}

function monthToken(t) {
  const m = MONTH_RE.exec(t);
  return m ? MONTH_NAMES.findIndex((n) => n.toLowerCase() === m[1]) + 1 : null;
}

function dayToken(t) {
  const m = /^(\d{1,2})(st|nd|rd|th)?,?$/.exec(t);
  const d = m ? Number(m[1]) : 0;
  return d >= 1 && d <= 31 ? d : null;
}

function parseDecade(s) {
  const m = /^(?:(early|mid|late)[\s-]+)?(?:the\s+)?[''‘’]?(1[6-9]|20)?(\d)0[''‘’]?s$/.exec(s);
  if (!m) return null;
  const start = Number(m[2] || "19") * 100 + Number(m[3]) * 10;
  let a = start, b = start + 9;
  if (m[1] === "early") b = start + 3;
  if (m[1] === "mid") { a = start + 3; b = start + 6; }
  if (m[1] === "late") a = start + 6;
  return { ...span(a, 1, 1, b, 12), precision: "decade" };
}

function parseSingle(s) {
  let m;
  if ((m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(s))) return day(+m[1], +m[2], +m[3]);
  if ((m = /^(\d{4})[-/.](\d{1,2})$/.exec(s)) && +m[2] >= 1 && +m[2] <= 12) return { ...span(+m[1], +m[2], 1, +m[1], +m[2]), precision: "month" };
  if ((m = /^(\d{1,2})[/.](\d{1,2})[/.](\d{4}|\d{2})$/.exec(s))) return day(m[3].length === 2 ? 1900 + +m[3] : +m[3], +m[1], +m[2]);
  const dec = parseDecade(s);
  if (dec) return dec;

  const tokens = s.split(/[\s,]+/).filter((t) => t && !FILLER.has(t));
  let year = null, month = null, dayN = null, season = null, qual = null, holiday = null;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    let v;
    if (year === null && (v = yearToken(t)) !== null) year = v;
    else if (month === null && (v = monthToken(t)) !== null) month = v;
    else if (dayN === null && (v = dayToken(t)) !== null) dayN = v;
    else if (!season && SEASONS[t]) season = t;
    else if (!qual && /^(early|mid|middle|late)$/.test(t)) qual = t === "middle" ? "mid" : t;
    else if (/^(christmas|xmas|x-mas)$/.test(t)) holiday = "christmas";
    else if (t === "thanksgiving") holiday = "thanksgiving";
    else if (t === "easter") holiday = "easter";
    else if (t === "halloween") holiday = "halloween";
    else if (/^new$/.test(t) && /^years?'?s?$/.test(tokens[i + 1] || "")) { holiday = "newyear"; i++; }
    else if (/^(eve|day)$/.test(t) && holiday) continue;
    else if (/^(4th|fourth)$/.test(t) && tokens[i + 1] === "july") { month = 7; dayN = 4; i++; }
    else return null;
  }
  if (year === null) return null;
  if (holiday) {
    if (holiday === "christmas") return { ...span(year, 12, 20, year, 12, 31), precision: "season", iso: `${year}-12` };
    if (holiday === "thanksgiving") return { ...span(year, 11, 20, year, 11, 30), precision: "season", iso: `${year}-11` };
    if (holiday === "easter") return { ...span(year, 3, 20, year, 4, 26), precision: "season" };
    if (holiday === "halloween") return day(year, 10, 31);
    if (holiday === "newyear") return { ...span(year - 1, 12, 31, year, 1, 2), precision: "season", iso: `${year}` };
  }
  if (season) {
    const [a, b] = SEASONS[season];
    if (season === "winter") return { ...span(year - 1, 12, 1, year, 2), precision: "season", iso: `${year}` };
    return { ...span(year, a, 1, year, b), precision: "season" };
  }
  if (month && dayN) return day(year, month, dayN);
  if (month) {
    if (qual) {
      const last = lastDay(year, month);
      const [a, b] = qual === "early" ? [1, 10] : qual === "mid" ? [11, 20] : [21, last];
      return { ...span(year, month, a, year, month, b), precision: "month" };
    }
    return { ...span(year, month, 1, year, month), precision: "month" };
  }
  if (dayN) return null; // a day without a month is meaningless
  if (qual) {
    const [a, b] = qual === "early" ? [1, 4] : qual === "mid" ? [5, 8] : [9, 12];
    return { ...span(year, a, 1, year, b), precision: "year" };
  }
  return { ...span(year, 1, 1, year, 12), precision: "year" };
}

function day(y, m, d) {
  if (m < 1 || m > 12 || d < 1 || d > lastDay(y, m)) return null;
  return { from: ymd(y, m, d), to: ymd(y, m, d), precision: "day" };
}

function parseRange(s) {
  const body = s.replace(/^(between|from)\s+/, "");
  const re = /\s+(?:-|to|until|and|through|thru)\s+|(?<=\S)-(?=\S)/g;
  let m;
  while ((m = re.exec(body))) {
    const left = body.slice(0, m.index).trim();
    let right = body.slice(m.index + m[0].length).trim();
    let b = parseSingle(right);
    if (!b) {
      // "1975-78": borrow the century from the left side.
      const short = /^[''‘’]?(\d\d)$/.exec(right);
      const ly = /(\d\d)\d\d\b/.exec(left);
      if (short && ly) b = parseSingle(ly[1] + short[1]);
    }
    if (!b) continue;
    let a = parseSingle(left);
    if (!a) a = parseSingle(`${left} ${b.from.slice(0, 4)}`); // "Jul-Aug 1978"
    if (!a || a.from > b.to) continue;
    return { from: a.from, to: b.to, precision: "range" };
  }
  return null;
}

function isoFor(r) {
  const [y1, m1] = r.from.split("-"), [y2, m2] = r.to.split("-");
  if (r.precision === "day") return r.from;
  if (y1 !== y2) return null;
  if (r.precision === "month" || (m1 === m2 && r.precision !== "year")) return `${y1}-${m1}`;
  return y1;
}

export function formatRange(from, to) {
  const [y1, m1, d1] = from.split("-").map(Number), [y2, m2, d2] = to.split("-").map(Number);
  const fullMonths = d1 === 1 && d2 === lastDay(y2, m2);
  if (from === to) return `${d1} ${MONTH_NAMES[m1 - 1]} ${y1}`;
  if (fullMonths && m1 === 1 && m2 === 12) return y1 === y2 ? `${y1}` : `${y1}–${y2}`;
  if (y1 === y2 && m1 === m2) return fullMonths ? `${MONTH_NAMES[m1 - 1]} ${y1}` : `${d1}–${d2} ${MONTH_NAMES[m1 - 1]} ${y1}`;
  if (y1 === y2) return `${MONTH_NAMES[m1 - 1]}–${MONTH_NAMES[m2 - 1]} ${y1}`;
  return `${MONTH_NAMES[m1 - 1]} ${y1} – ${MONTH_NAMES[m2 - 1]} ${y2}`;
}

export function parseDate(text) {
  if (!text || !String(text).trim()) return null;
  let s = String(text).toLowerCase().trim().replace(/[–—]/g, "-").replace(/\s+/g, " ");
  let circa = false;
  const c = /^(circa|approximately|approx\.?|about|around|abt\.?|ca\.?|c\.?|~)(?=[\s\d'‘’~]|$)\s*/.exec(s);
  if (c) { circa = true; s = s.slice(c[0].length); }
  if (/\?$/.test(s)) { circa = true; s = s.replace(/\s*\?$/, ""); }
  s = s.replace(/[.,]$/, "");
  let r = parseSingle(s) || parseRange(s);
  if (!r) return null;
  const label = (circa ? "c. " : "") + formatRange(r.from, r.to);
  if (circa) {
    const y1 = Number(r.from.slice(0, 4)), y2 = Number(r.to.slice(0, 4));
    const widen = r.precision === "decade" ? 2 : 3;
    r = { ...span(y1 - widen, 1, 1, y2 + widen, 12), precision: "circa", iso: y1 === y2 ? `${y1}` : null };
  }
  const iso = r.iso !== undefined ? r.iso : isoFor(r);
  return { from: r.from, to: r.to, precision: r.precision, iso, label };
}

/** Words that should find a photo dated from..to in full-text search: years and decades. */
export function dateSearchTerms(from, to) {
  if (!from || !to) return "";
  const y1 = Number(from.slice(0, 4)), y2 = Number(to.slice(0, 4));
  const words = new Set();
  if (y2 - y1 <= 12) for (let y = y1; y <= y2; y++) words.add(String(y));
  for (let d = Math.floor(y1 / 10) * 10; d <= y2; d += 10) {
    words.add(`${d}s`);
    words.add(`${String(d).slice(2)}s`);
  }
  const [, m1] = from.split("-"), [, m2] = to.split("-");
  if (y1 === y2 && m1 === m2) words.add(new Date(Date.UTC(y1, Number(m1) - 1, 1)).toLocaleString("en", { month: "long", timeZone: "UTC" }).toLowerCase());
  return [...words].join(" ");
}

/** Decade (e.g. 1970) that best represents a date range, or null. */
export function decadeOf(from, to) {
  if (!from) return null;
  const y1 = Number(from.slice(0, 4)), y2 = Number((to || from).slice(0, 4));
  return Math.floor(Math.round((y1 + y2) / 2) / 10) * 10;
}
