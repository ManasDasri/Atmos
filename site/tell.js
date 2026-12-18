// "Tell someone": one decision about tomorrow's air, as a picture for WhatsApp.
import { $, cat, clock, ist, store } from "./aqi.js";
import { drawCard } from "./card.js";
import { choices, days } from "./day.js";

const part = (h) => (h < 12 ? 0 : h < 16 ? 1 : h < 20 ? 2 : 3), h12 = (h) => h % 12 || 12;
const LANGS = {
  en: { label: "English", font: '"Instrument Serif", serif', leading: 0.98, date: "en-IN", at: clock },
  hi: { label: "हिन्दी", font: '"Tiro Devanagari Hindi", "Instrument Serif", serif', file: ["Tiro Devanagari Hindi", "tiro-hindi"], leading: 1.3, date: "hi-IN", at: (h) => `${["सुबह", "दोपहर", "शाम", "रात"][part(h)]} ${h12(h)} बजे` },
  kn: { label: "ಕನ್ನಡ", font: '"Tiro Kannada", "Instrument Serif", serif', file: ["Tiro Kannada", "tiro-kannada"], leading: 1.34, date: "kn-IN", at: (h) => `${["ಬೆಳಿಗ್ಗೆ", "ಮಧ್ಯಾಹ್ನ", "ಸಂಜೆ", "ರಾತ್ರಿ"][part(h)]} ${h12(h)} ಗಂಟೆಗೆ` },
};
// What each person is told: move it, go as usual, or skip it.
const WHO = {
  ma: ["Ma", {
    en: { move: (u, b) => `Ma, no walk at ${u} tomorrow. Go at ${b}. The air will be better.`, go: (u) => `Ma, the air is fine for your ${u} walk tomorrow. Go.`, skip: () => "Ma, skip the walk tomorrow. The air is bad all day." },
    hi: { move: (u, b) => `माँ, कल ${u} टहलने मत जाइएगा। ${b} जाइएगा, हवा बेहतर रहेगी।`, go: (u) => `माँ, कल ${u} टहलने जाइएगा। हवा ठीक रहेगी।`, skip: () => "माँ, कल टहलने मत जाइएगा। हवा दिन भर खराब रहेगी।" },
    kn: { move: (u, b) => `ಅಮ್ಮಾ, ನಾಳೆ ${u} ವಾಕಿಂಗ್ ಬೇಡ. ${b} ಹೋಗಿ, ಗಾಳಿ ಚೆನ್ನಾಗಿರುತ್ತೆ.`, go: (u) => `ಅಮ್ಮಾ, ನಾಳೆ ${u} ವಾಕಿಂಗ್ ಹೋಗಿ. ಗಾಳಿ ಚೆನ್ನಾಗಿರುತ್ತೆ.`, skip: () => "ಅಮ್ಮಾ, ನಾಳೆ ವಾಕಿಂಗ್ ಬೇಡ. ದಿನವಿಡೀ ಗಾಳಿ ಚೆನ್ನಾಗಿರಲ್ಲ." },
  }],
  run: ["Run group", {
    en: { move: (u, b) => `Not ${u}. ${b}. Let the air wake up first.`, go: (u) => `${u} is on. The air has no objections.`, skip: () => "No run tomorrow. Treadmill, or samosas." },
    hi: { move: (u, b) => `कल ${u} नहीं, ${b}। पहले हवा को जागने दो।`, go: (u) => `कल ${u} पक्का। हवा को कोई आपत्ति नहीं।`, skip: () => "कल दौड़ नहीं। ट्रेडमिल, या समोसे।" },
    kn: { move: (u, b) => `ನಾಳೆ ${u} ಬೇಡ, ${b}. ಮೊದಲು ಗಾಳಿ ಏಳಲಿ.`, go: (u) => `ನಾಳೆ ${u} ಪಕ್ಕಾ. ಗಾಳಿಯ ಅಭ್ಯಂತರವಿಲ್ಲ.`, skip: () => "ನಾಳೆ ಓಟ ಇಲ್ಲ. ಟ್ರೆಡ್‌ಮಿಲ್, ಇಲ್ಲವೇ ಸಮೋಸ." },
  }],
  boss: ["Boss", {
    en: { bad: (n, t) => `AQI ${n} at ${t} tomorrow. My lungs would like to work from home.`, fine: () => "The air is fine tomorrow. I have no excuse. See you at 9." },
    hi: { bad: (n, t) => `कल ${t} AQI ${n}। मेरे फेफड़े घर से काम करना चाहते हैं।`, fine: () => "कल हवा ठीक है। कोई बहाना नहीं। 9 बजे मिलते हैं।" },
    kn: { bad: (n, t) => `ನಾಳೆ ${t} AQI ${n}. ನನ್ನ ಶ್ವಾಸಕೋಶಕ್ಕೆ ವರ್ಕ್ ಫ್ರಮ್ ಹೋಮ್ ಬೇಕಂತೆ.`, fine: () => "ನಾಳೆ ಗಾಳಿ ಚೆನ್ನಾಗಿದೆ. ನೆಪ ಇಲ್ಲ. 9ಕ್ಕೆ ಸಿಗೋಣ." },
  }],
};
let pick = { who: "ma", lang: "en" };
try { pick = { ...pick, ...JSON.parse(localStorage.getItem("atmos:tell")) }; } catch { /* first time */ }
if (!WHO[pick.who] || !LANGS[pick.lang]) pick = { who: "ma", lang: "en" };

async function fonts({ font, file }, text) {
  if (file && ![...document.fonts].some((f) => f.family.includes(file[0]))) document.fonts.add(new FontFace(file[0], `url(${new URL(`fonts/${file[1]}.woff2`, import.meta.url)})`));
  await Promise.all([document.fonts.load(`90px ${font}`, text), document.fonts.load('600 34px "Atmos Sans"'), document.fonts.load('400 34px "Atmos Sans"')]).catch(() => {});
}

/** Whether there is a whole tomorrow to talk about. */
export const canTell = (est) => days(est).some((d) => !d.today);

/** Where a place lives on the site. Your own spot is rounded to about a kilometre before it goes to anyone. */
export function link({ lat, lon, name, admin, mine }) {
  const at = (v) => v.toFixed(mine ? 2 : 4);
  return `#${at(lat)},${at(lon)},${encodeURIComponent(mine ? admin || "Near me" : name)}`;
}

/** updated: when the readings came in, in seconds. */
export function openTell(place, est, updated) {
  const sheet = $("#tell"), tomorrow = days(est).find((d) => !d.today), hs = tomorrow.hours;
  const asOf = ist(updated * 1000), made = `${clock(asOf.getHours())}, ${asOf.toLocaleDateString("en-IN", { day: "numeric", month: "short" })}`;
  let go = null, says = "", turn = 0;

  async function draw(open) {
    const mineNow = ++turn, t = LANGS[pick.lang], words = WHO[pick.who][1][pick.lang], boss = pick.who === "boss";
    const usual = pick.who === "run" ? 6 : 7;
    const offers = choices(tomorrow, usual).filter((c) => c.less >= 10 && c.start !== usual);
    if (!offers.some((c) => c.start === go)) go = (offers.find((c) => c.less >= 20) ?? offers[0])?.start ?? null; // the earliest worthwhile one, not always mid-afternoon
    const cleanest = Math.min(...hs.slice(6, 22).map((h) => h.aqi)), worst = hs.slice(7, 21).reduce((a, b) => (b.aqi > a.aqi ? b : a)).t.getHours();
    const mood = cleanest > 300 ? "skip" : hs[usual].aqi > 100 && go != null ? "move" : hs[usual].aqi <= 200 ? "go" : "skip";
    says = boss ? (hs[worst].aqi > 200 ? words.bad(hs[worst].aqi, t.at(worst)) : words.fine()) : words[mood](t.at(usual), t.at(go));
    const marks = (boss ? [worst] : mood === "move" ? [usual, go] : [usual]).map((h) => ({ hour: h, label: clock(h) }));
    group("who", Object.entries(WHO).map(([k, v]) => [k, v[0]]), pick.who, (v) => { pick.who = v; });
    group("go", !boss && mood === "move" && offers.length > 1 ? offers.map((c) => [c.start, `${c.part} ${clock(c.start)}`]) : [], go, (v) => { go = +v; });
    group("lang", Object.entries(LANGS).map(([k, v]) => [k, v.label]), pick.lang, (v) => { pick.lang = v; });
    await fonts(t, says);
    const card = { hours: hs.map((h) => ({ aqi: h.aqi, key: cat(h.aqi).key })), marks, says, font: t.font, leading: t.leading, place: place.mine ? place.admin || place.name : place.name, made, date: tomorrow.date.toLocaleDateString(t.date, { weekday: "short", day: "numeric", month: "short" }) };
    const canvas = sheet.querySelector("canvas"), t0 = performance.now();
    canvas.setAttribute("aria-label", says);
    const frame = (now) => {
      if (turn !== mineNow) return;
      const p = open && !matchMedia("(prefers-reduced-motion: reduce)").matches ? Math.min(1, Math.max(0, now - t0) / 900) : 1;
      drawCard(canvas, { ...card, grow: p });
      if (p < 1) requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }
  function group(name, options, on, set) {
    const box = sheet.querySelector(`[data-set=${name}]`);
    box.hidden = !options.length;
    box.innerHTML = options.map(([v, label]) => `<button type="button" data-v="${v}" aria-pressed="${String(v) === String(on)}">${label}</button>`).join("");
    for (const b of box.children) b.onclick = () => { set(b.dataset.v); store("atmos:tell", JSON.stringify(pick)); draw(name !== "lang"); };
  }
  sheet.querySelector(".send").onclick = async () => {
    const blob = await new Promise((done) => sheet.querySelector("canvas").toBlob(done, "image/jpeg", 0.9)), file = new File([blob], "atmos.jpg", { type: "image/jpeg" });
    const text = `${says}\nhttps://atmos.nyxenn.xyz/${link(place)}`;
    if (navigator.canShare?.({ files: [file] })) navigator.share({ files: [file], text }).catch(() => {}); // closed without sending
    else open(`https://wa.me/?text=${encodeURIComponent(text)}`, "_blank", "noopener"); // no picture sharing here: the words and a link still get through
  };
  sheet.onclick = (e) => { if (e.target === sheet) sheet.close(); };
  sheet.querySelector(".close").onclick = () => sheet.close();
  sheet.showModal();
  draw(true);
}
