// QVEMA Amplify — Acquisition data API (bilan ads & funnel par promo)
// Même pattern que data.js : auth cockpit + Airtable live, cache court.
// - Dépense Meta / campagnes P1 & P2 = CONSTANTES validées (exports Ads Manager consolidés,
//   comptes bloqués → pas d'API fiable). Sources : CSV 24/06→23/07 (3 comptes P2),
//   exports Le Cab + MON ASSOCIE FACTORY (P1). Attribution = UTM (source de vérité).
// - PROMO 1 : bilan FIGÉ (post-mortem validé, cascade premier-contact incl. lead form).
// - PROMO 2 : inscrits & ventes par canal recalculés LIVE depuis Airtable
//   (cascade : ① UTM checkout → ② match e-mail opt-in → ③ Direct).
// - PROMO 3 : funnel LIVE Airtable + dépense Meta LIVE (Marketing API via api/_meta.js, 2 comptes :
//   MON ASSOCIE FACTORY principal + Bootcamp QVEMA back-up). Périmètre = campagnes « Septembre 2026 ».
const auth = require("./_auth.js");
const { fetchCampaignSpend, fetchAdSpend, scrub, DEFAULT_VERSION } = require("./_meta.js");

const CONFIG = {
  airtableToken: process.env.AIRTABLE_TOKEN || "",
  airtableBase: process.env.AIRTABLE_BASE || "appUjhN2jh25MBAAl",
  // Meta Marketing API (dépense P3). Comptes : MON ASSOCIE FACTORY 3220696111443286 (principal) + Bootcamp QVEMA 854328590746337 (back-up).
  metaToken: process.env.META_ACCESS_TOKEN || "",
  metaAccounts: [...new Set((process.env.META_AD_ACCOUNTS || "3220696111443286,854328590746337").split(",").map((s) => s.trim().replace(/^act_/, "")).filter(Boolean))],
  p3Since: process.env.P3_META_SINCE || "2026-08-01", // début de la fenêtre dépense P3 (until = aujourd'hui, Europe/Paris) ; le périmètre par nom évite toute fuite P2
  apiVersion: process.env.META_API_VERSION || DEFAULT_VERSION,
};
const T = { optin: "tblLFSHiUudhDSvM9", clients: "tblalRhenwmZZgenq" };

const COLORS = {
  "Paid Meta (ads)": "#3ecf8e",
  "Direct / Site": "#8a94a6",
  "Newsletter / Email": "#ffce3a",
  "WhatsApp": "#a779ff",
  "Réseaux sociaux": "#5b8def",
  "Partenaires": "#ff9f1c",
  "Direct / organique": "#8a94a6",
};

// ---------- PROMO 1 — bilan figé (validé au 17/06, base "réalisé au live") ----------
const PROMO1 = {
  fenetre: "3 → 10 juin 2026",
  liveDate: "10/06/2026",
  spend: { total: 17233.11, acquisition: 17233.11, rtg: 0,
    note: "2 comptes : MON ASSOCIE FACTORY 4 006 € (chauffe + lead form) + Le Cab 13 227 € (vidéos créateurs)." },
  inscrits: 4171,
  channels: [
    { name: "Paid Meta (ads)", ins: 2421, ventes: 59, fac: 76110, enc: 40312.5 },
    { name: "Direct / organique", ins: 1037, ventes: 75, fac: 96750, enc: 47407.5 },
    { name: "Partenaires", ins: 366, ventes: 6, fac: 7740, enc: 2902.5 },
    { name: "Newsletter / Email", ins: 347, ventes: 17, fac: 21930, enc: 11288 },
  ],
  byDay: [
    { d: "03/06", ch: { "Paid Meta (ads)": 151, "Direct / organique": 241 } },
    { d: "04/06", ch: { "Paid Meta (ads)": 97, "Newsletter / Email": 52, "Direct / organique": 135 } },
    { d: "05/06", ch: { "Paid Meta (ads)": 126, "Newsletter / Email": 47, "Direct / organique": 104 } },
    { d: "06/06", ch: { "Paid Meta (ads)": 145, "Newsletter / Email": 12, "Direct / organique": 101 } },
    { d: "07/06", ch: { "Paid Meta (ads)": 285, "Newsletter / Email": 13, "Direct / organique": 77 } },
    { d: "08/06", ch: { "Paid Meta (ads)": 556, "Newsletter / Email": 16, "Partenaires": 41, "Direct / organique": 129 } },
    { d: "09/06", ch: { "Paid Meta (ads)": 733, "Newsletter / Email": 120, "Partenaires": 287, "Direct / organique": 158 } },
    { d: "10/06", ch: { "Paid Meta (ads)": 328, "Newsletter / Email": 87, "Partenaires": 38, "Direct / organique": 92 } },
  ],
  campaigns: [
    { name: "ACQ - Marc", ins: 1000, spend: 5149.42 },
    { name: "ACQ - Alice", ins: 750, spend: 4595.52 },
    { name: "ACQ - JMK", ins: 158, spend: 1522.21 },
    { name: "ACQ - Eric", ins: 75, spend: 953.93 },
    { name: "ACQ - Sarah", ins: 42, spend: 434.39 },
    { name: "ACQ - Lead form (FACTORY)", ins: 360, spend: 3948.0 },
  ],
  notes: [
    "Attribution premier-contact validée (cascade UTM → lead form Meta → opt-in → identité), dédoublonnée.",
    "Le lead form (1 462 e-mails captés à 2,70 €) a généré 360 inscriptions conf (10,97 €/inscr.) et 23 ventes.",
    "Compte MON ASSOCIE FACTORY bloqué en cours de campagne → bascule sur Le Cab.",
  ],
};

// ---------- PROMO 2 — dépense & campagnes figées (CSV), funnel live Airtable ----------
const P2_META = {
  fenetre: "13 → 22 juillet 2026",
  liveDate: "22/07/2026",
  spend: { total: 18327.91, acquisition: 18071.3, rtg: 256.61,
    note: "3 comptes : principal 17 245 € (bloqué) + relais 672 € (Marc chaud + RTG) + chauffe 411 €. RTG post-webi encore actif." },
  campaigns: [
    { name: "ACQ - Marc (cpt 1)", spend: 7938.93, match: /Marc(?!.*26\b)/ },
    { name: "ACQ - Alice", spend: 5043.26, match: /Alice/ },
    { name: "ACQ - JMK", spend: 3839.4, match: /JMK/ },
    { name: "ACQ - Marc chaud (cpt 2)", spend: 415.02, match: /Marc.*Juillet\s*26(?!\d)/ },
    { name: "ACQ - Chauffe (cpt 3)", spend: 410.91, match: /Chauffe/ },
    { name: "ACQ - Eric", spend: 305.62, match: /Eric/ },
    { name: "ACQ - Instit", spend: 118.16, match: /Instit/ },
  ],
  notes: [
    "Attribution UTM (source de vérité) : ① UTM checkout → ② match e-mail opt-in (1ᵉʳ contact) → ③ Direct.",
    "Pas de lead form en P2. WhatsApp désormais tracké (grp-wa). Early-bird 5→8/07 à 1 290 € (18 ventes).",
    "Compte principal bloqué en cours de campagne (comme en P1) → 3 comptes consolidés via exports Ads Manager.",
    "Participants au live du 22/07 : en attente de la donnée (funnel show-up à venir).",
  ],
};

// ---------- PROMO 3 — dépense LIVE (Meta Marketing API via api/_meta.js), funnel live Airtable ----------
// Env : META_ACCESS_TOKEN (sans lui : dépense 0 + note), META_AD_ACCOUNTS, P3_META_SINCE, META_API_VERSION (cf. CONFIG),
//       P3_LIVE_DATE, P3_META_MATCH, P3_META_INCLUDE_IDS, P3_META_ALIASES (ci-dessous). Rien ne touche P1 / P2.
// Règle de périmètre : texte littéral (espaces/insécables tolérants, insensible à la casse) ou /regex/ explicite.
const envRe = (v, d) => {
  try {
    const m = /^\/(.+)\/([a-z]*)$/.exec(v || "");
    if (m) return new RegExp(m[1], m[2].includes("i") ? m[2] : m[2] + "i");
    return new RegExp((v || d).replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s*"), "i");
  } catch (_) { return new RegExp(d.replace(/\s+/g, "\\s*"), "i"); }
};
const envJson = (v) => { try { return JSON.parse(v || "{}") || {}; } catch (_) { return {}; } };
const P3_META = {
  liveDate: process.env.P3_LIVE_DATE || "16/09/2026",
  // PÉRIMÈTRE (règle opérateur) : une campagne Meta appartient à la P3 ssi son nom contient « Septembre 2026 »…
  match: envRe(process.env.P3_META_MATCH, "Septembre 2026"),
  matchLabel: process.env.P3_META_MATCH || "Septembre 2026", // libellé humain de la règle (notes)
  // …ou si son id est forcé (ex. 52607628596514 = « ACQ - Instit - Compte back up » sur Bootcamp QVEMA, nom sans « Septembre 2026 »).
  includeIds: (process.env.P3_META_INCLUDE_IDS || "").split(",").map((s) => s.trim()).filter(Boolean),
  rtgMatch: /RTG|retarget|remarketing/i,
  // Nom de campagne Meta -> valeur UTM campaign quand ils diffèrent, ex. {"ACQ - Instit - Septembre 2026":"ACQ - Instit"}.
  aliases: envJson(process.env.P3_META_ALIASES),
  accountNames: { "3220696111443286": "MON ASSOCIE FACTORY", "854328590746337": "Bootcamp QVEMA" }, // libellés dans les notes
};
const accLabel = (id) => P3_META.accountNames[id] || (id === "*" ? "tous comptes" : "act_" + id);
// Dernière lecture Meta réussie par compte (par instance) : si un compte tombe (P1/P2 : compte principal bloqué en cours
// de campagne), on réutilise ses dernières lignes plutôt que d'afficher une dépense fausse ; sans repli => dépense PARTIELLE.
let _lastMeta = {};

// ---------- PROMO 4 — même mécanique que P3 (vue Airtable « Inscrits Webi 4 » + clients {Promo}='PROMO 4').
// La dépense Meta P4 reste DÉSACTIVÉE tant que P4_META_MATCH n'est pas défini (sinon on double-compterait
// le spend P3). Pour l'activer : définir dans Vercel P4_META_MATCH (nom de campagne, ex. « Novembre 2026 »)
// + P4_META_SINCE (début de fenêtre, AAAA-MM-JJ), et au besoin P4_META_INCLUDE_IDS / P4_META_ALIASES / P4_LIVE_DATE.
const P4_META = {
  liveDate: process.env.P4_LIVE_DATE || "27/10/2026",
  // Périmètre P4 : campagnes Meta nommées « Octobre 2026 » (distinct de « Septembre 2026 » = P3,
  // donc aucun double-comptage). Surchargeable via P4_META_MATCH (texte ou /regex/, ex. « Octobre 2026|Novembre 2026 »).
  match: envRe(process.env.P4_META_MATCH, "Octobre 2026"),
  matchLabel: process.env.P4_META_MATCH || "Octobre 2026",
  includeIds: (process.env.P4_META_INCLUDE_IDS || "").split(",").map((s) => s.trim()).filter(Boolean),
  rtgMatch: /RTG|retarget|remarketing/i,
  aliases: envJson(process.env.P4_META_ALIASES),
  accountNames: P3_META.accountNames,
};

// ---------- PROMO 5 — même mécanique (vue Airtable « Inscrits Webi 5 » + clients {Promo}='PROMO 5').
// Périmètre Meta par défaut : campagnes nommées « Novembre 2026 » ou « Décembre 2026 » (distinct de
// « Septembre 2026 » = P3 et « Octobre 2026 » = P4 → aucun double-comptage). Surchargeable via P5_META_MATCH
// (texte ou /regex/), P5_META_SINCE, P5_META_INCLUDE_IDS, P5_META_ALIASES, P5_LIVE_DATE, P5_OPEN_TEXT.
const P5_META = {
  liveDate: process.env.P5_LIVE_DATE || "25/11/2026", // webi Promo 5
  match: envRe(process.env.P5_META_MATCH || "/Novembre\\s*2026|D[ée]cembre\\s*2026/i", "Novembre 2026"),
  matchLabel: process.env.P5_META_MATCH || "Novembre 2026 ou Décembre 2026",
  includeIds: (process.env.P5_META_INCLUDE_IDS || "").split(",").map((s) => s.trim()).filter(Boolean),
  rtgMatch: /RTG|retarget|remarketing/i,
  aliases: envJson(process.env.P5_META_ALIASES),
  accountNames: P3_META.accountNames,
};

// ---------- PROMO 6 — préparée sur le modèle de la P5. Tout est réglable dans Vercel, sans toucher au code :
//  · P6_WEBI_VIEW   vue Airtable des opt-ins (défaut « Inscrits Webi 6 ») ; tant qu'elle n'existe pas, repli sur
//                   les opt-ins créés depuis P6_OPTIN_SINCE (défaut 2026-11-26, lendemain du webi P5).
//  · P6_META_MATCH  nom des campagnes Meta P6 (défaut : mêmes que la P5) ; P5 et P6 se partagent la dépense par date
//                   (P5_META_UNTIL = 26/11, P6_META_SINCE = 27/11) : aucun double-comptage.
//  · P6_META_SINCE, P6_META_INCLUDE_IDS, P6_META_ALIASES, P6_OPEN_TEXT.
//  · P6_WEBI_DATE   date du webi (JJ/MM/AAAA) : active le bloc « Présence au webinaire » (tags AC Webi_*_JJ/MM/AA).
//  · P6_RDV_SINCE   date ISO d'ouverture des RDV Calendly P6 : active le bloc RDV P6 et arrête celui de la P5 à cette date.
// PROMO 6 = webi du 02/12/2026, option Clients « WEBI 02/12/26 » (valeurs par défaut, surchargeables dans Vercel).
const P6_OPTIN_SINCE = process.env.P6_OPTIN_SINCE || "2026-11-27"; // lendemain de la fin de fenêtre P5 (26/11)
const P6_META = {
  liveDate: process.env.P6_WEBI_DATE || "02/12/2026",
  // Mêmes campagnes que la P5 (« Novembre 2026 » / « Décembre 2026 ») : le partage P5/P6 se fait par DATE (P5 ≤ 26/11, P6 ≥ 27/11).
  match: envRe(process.env.P6_META_MATCH || "/Novembre\\s*2026|D[ée]cembre\\s*2026/i", "Novembre 2026"),
  matchLabel: process.env.P6_META_MATCH || "Novembre 2026 ou Décembre 2026",
  includeIds: (process.env.P6_META_INCLUDE_IDS || "").split(",").map((s) => s.trim()).filter(Boolean),
  rtgMatch: /RTG|retarget|remarketing/i,
  aliases: envJson(process.env.P6_META_ALIASES),
  accountNames: P3_META.accountNames,
};

// ---------- PROMO 7 = webi du 09/12/2026 (vue « Inscrits Webi 7 » : opt-ins du 03/12 au 10/12), option Clients « WEBI 09/12/26 ».
// Décision du 06/12/2026 : l'acquisition P6 (dépense Meta, inscrits…) s'arrête le MERCREDI 02/12 INCLUS ; la P7 démarre le JEUDI 03/12.
// Réglable dans Vercel : P7_WEBI_DATE, P7_PROMO_ALIAS, P7_WEBI_VIEW, P7_META_SINCE, P7_META_MATCH, P7_RDV_SINCE, P6_META_UNTIL.
const P7_OPTIN_SINCE = process.env.P7_OPTIN_SINCE || "2026-12-03";
const P7_META = {
  liveDate: process.env.P7_WEBI_DATE || "09/12/2026",
  // Mêmes campagnes que la P6 (« Décembre 2026 », puis « Janvier 2027 ») : partage P6/P7 par DATE (P6 ≤ 02/12, P7 ≥ 03/12).
  match: envRe(process.env.P7_META_MATCH || "/Novembre\\s*2026|D[ée]cembre\\s*2026|Janvier\\s*2027/i", "Décembre 2026"),
  matchLabel: process.env.P7_META_MATCH || "Novembre 2026, Décembre 2026 ou Janvier 2027",
  includeIds: (process.env.P7_META_INCLUDE_IDS || "").split(",").map((s) => s.trim()).filter(Boolean),
  rtgMatch: /RTG|retarget|remarketing/i,
  aliases: envJson(process.env.P7_META_ALIASES),
  accountNames: P3_META.accountNames,
};

// Airtable limite à 5 requêtes/s par base : avec 6 promos chargées en parallèle, des 429 faisaient tomber
// silencieusement une vue d'inscrits à 0. On plafonne les appels simultanés et on relance sur 429 / 5xx.
const AT_MAX = 4;
let _atActive = 0;
const _atQueue = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function atFetch(url) {
  if (_atActive >= AT_MAX) await new Promise((r) => _atQueue.push(r));
  _atActive++;
  try {
    for (let i = 0; ; i++) {
      const r = await fetch(url, { headers: { Authorization: `Bearer ${CONFIG.airtableToken}` } });
      if ((r.status === 429 || r.status >= 500) && i < 5) { await sleep(Math.min(8000, 600 * 2 ** i)); continue; }
      return r;
    }
  } finally {
    _atActive--;
    const next = _atQueue.shift();
    if (next) next();
  }
}

async function airtableAll(table, fields, filterByFormula, view) {
  const out = [];
  let offset = null;
  do {
    const url = new URL(`https://api.airtable.com/v0/${CONFIG.airtableBase}/${table}`);
    url.searchParams.set("pageSize", "100");
    if (fields) fields.forEach((f) => url.searchParams.append("fields[]", f));
    if (filterByFormula) url.searchParams.set("filterByFormula", filterByFormula);
    if (view) url.searchParams.set("view", view);
    if (offset) url.searchParams.set("offset", offset);
    const r = await atFetch(url);
    if (!r.ok) throw new Error(`Airtable ${table} ${r.status}: ${await r.text()}`);
    const j = await r.json();
    out.push(...j.records);
    offset = j.offset;
  } while (offset);
  return out;
}

const norm = (s) => (s || "").toString().trim();
const lower = (s) => norm(s).toLowerCase();

// utm_source -> canal (tagging propre P2)
function chanFromSrc(src) {
  const s = lower(src);
  if (s === "meta" || s === "fb") return "Paid Meta (ads)";
  if (s === "ac") return "Newsletter / Email";
  if (s === "rs") return "Réseaux sociaux";
  if (s === "grp-wa") return "WhatsApp";
  if (s === "btn-site" || s === "") return "Direct / Site";
  return "Direct / Site"; // partenaires isolés etc. fondus dans Direct
}

// Canaux ORGANIQUES (plan organique conférence) : utm_source -> libellé. Le reste (meta/fb = ads,
// btn-site/"" = direct) n'est pas de l'organique par intervenant.
const ORGANIC_CHAN = {
  linkedin: "LinkedIn", instagram: "Instagram", insta: "Instagram",
  facebook: "Facebook", short: "YouTube Short", youtube: "YouTube", yt: "YouTube",
  newsletter: "Newsletter", tiktok: "TikTok", snapchat: "Snapchat", snap: "Snapchat",
  x: "X (Twitter)", twitter: "X (Twitter)", threads: "Threads",
};

function decode(c) {
  try { return decodeURIComponent((c || "").replace(/\+/g, " ")); } catch (_) { return c || ""; }
}
// Répare un UTM « cassé » : lien publié avec « &amp; » au lieu de « & » → toute la query atterrit dans
// utm_source, ex. « linkedinamp;utm_medium=elarchevequeamp;utm_campaign=amplify-oct-2026 ».
// On recompose source / medium / campaign. Sans effet sur un UTM propre.
function fixUtm(rawSrc, rawMed, rawCamp) {
  let source = decode(rawSrc).trim(), medium = decode(rawMed).trim(), campaign = decode(rawCamp).trim();
  if (/(amp;|&|;)utm_/i.test(source)) {
    const parts = source.replace(/amp;/gi, "&").split(/[&;]/);
    source = parts[0].trim();
    for (const p of parts.slice(1)) {
      const m = /^utm_(source|medium|campaign)=(.*)$/i.exec(p.trim());
      if (!m || !m[2].trim()) continue;
      const k = m[1].toLowerCase(), v = m[2].trim();
      if (k === "medium") medium = v; else if (k === "campaign") campaign = v; else source = v;
    }
  }
  // medium seul cassé (« elarchevequeamp;utm_campaign=… ») : on coupe au premier séparateur.
  if (/(amp;|&|;)utm_/i.test(medium)) medium = medium.split(/amp;|&|;/i)[0].trim();
  return { source, medium, campaign };
}
// Aujourd'hui à Paris en YYYY-MM-DD (fr-CA = format ISO) : borne « until » de la fenêtre Meta P3.
const todayParis = () => new Intl.DateTimeFormat("fr-CA", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const ddmm = (iso) => norm(iso).slice(8, 10) + "/" + norm(iso).slice(5, 7);
const hhmm = (t) => new Intl.DateTimeFormat("fr-FR", { timeZone: "Europe/Paris", hour: "2-digit", minute: "2-digit" }).format(new Date(t));
const r2 = (v) => Math.round(v * 100) / 100;
const EUR0 = (v) => Math.round(v).toLocaleString("fr-FR") + " €";

async function buildPromo2() {
  // Inscrits P2 : SOURCE DE VÉRITÉ = vue Airtable "Inscrits Webi 2" (liste canonique,
  // évite les doublons d'une somme par canal). Repli sur un filtre date si la vue est renommée.
  const OPTIN_FIELDS = ["Email", "Created", "UTM Source", "UTM Campaign"];
  const optinsP = airtableAll(T.optin, OPTIN_FIELDS, null, "Inscrits Webi 2")
    .catch(() => airtableAll(T.optin, OPTIN_FIELDS, `IS_AFTER({Created}, '2026-06-15')`));
  const [optins, clients] = await Promise.all([
    optinsP,
    airtableAll(T.clients, ["Email", "UTM Source", "Montant", "Mode de paiement", "Statut Paiement", "Promo", "Date Paiement"],
      `TRIM(UPPER({Promo})) = 'PROMO 2'`),
  ]);

  // Inscrits : dédoublonnés par e-mail (premier opt-in conservé)
  const seen = new Map();
  for (const r of optins) {
    const em = lower(r.fields["Email"]);
    const key = em || r.id;
    if (!seen.has(key)) seen.set(key, r);
  }
  const uniq = [...seen.values()];

  const channels = {};
  const byDayMap = {};
  const campIns = {};
  const emailChan = {};
  for (const r of uniq) {
    const chan = chanFromSrc(r.fields["UTM Source"]);
    channels[chan] = channels[chan] || { ins: 0, ventes: 0, fac: 0, enc: 0 };
    channels[chan].ins++;
    const em = lower(r.fields["Email"]);
    if (em) emailChan[em] = chan;
    const created = norm(r.fields["Created"]).slice(0, 10);
    if (created >= "2026-07-13") {
      const d = created.slice(8, 10) + "/" + created.slice(5, 7);
      byDayMap[d] = byDayMap[d] || {};
      byDayMap[d][chan] = (byDayMap[d][chan] || 0) + 1;
    }
    if (chan === "Paid Meta (ads)") {
      const c = decode(r.fields["UTM Campaign"]);
      const hit = P2_META.campaigns.find((k) => k.match.test(c));
      const key = hit ? hit.name : (/Chauffe/i.test(c) ? "ACQ - Chauffe (cpt 3)" : "(UTM cassé)");
      campIns[key] = (campIns[key] || 0) + 1;
    }
  }

  // Ventes : cascade ① UTM checkout → ② opt-in e-mail → ③ Direct. "En attente" exclu.
  let ventes = 0, caFac = 0, caEnc = 0, refunds = 0;
  for (const c of clients) {
    if (norm(c.fields["Statut Paiement"]) === "En attente" || norm(c.fields["Statut Paiement"]) === "Échec") continue;
    const m = Number(c.fields["Montant"]) || 0;
    const mode = lower(c.fields["Mode de paiement"]);
    const src = norm(c.fields["UTM Source"]);
    const em = lower(c.fields["Email"]);
    let chan = src ? chanFromSrc(src) : (em && emailChan[em]) || "Direct / Site";
    channels[chan] = channels[chan] || { ins: 0, ventes: 0, fac: 0, enc: 0 };
    channels[chan].ventes++;
    channels[chan].fac += m;
    channels[chan].enc += mode === "4x" ? m / 4 : m;
    ventes++; caFac += m; caEnc += mode === "4x" ? m / 4 : m;
    if (norm(c.fields["Statut Paiement"]) === "Remboursé") refunds++;
  }

  const channelList = Object.entries(channels)
    .map(([name, v]) => ({ name, ...v }))
    .sort((a, b) => b.ins - a.ins);
  const inscrits = channelList.reduce((a, c) => a + c.ins, 0);
  const metaIns = (channels["Paid Meta (ads)"] || {}).ins || 0;
  const metaFac = (channels["Paid Meta (ads)"] || {}).fac || 0;
  const metaVentes = (channels["Paid Meta (ads)"] || {}).ventes || 0;

  const days = Object.keys(byDayMap).sort((a, b) => (a.slice(3) + a.slice(0, 2)).localeCompare(b.slice(3) + b.slice(0, 2)));
  return {
    fenetre: P2_META.fenetre, liveDate: P2_META.liveDate, spend: P2_META.spend,
    inscrits, channels: channelList,
    byDay: days.map((d) => ({ d, ch: byDayMap[d] })),
    campaigns: P2_META.campaigns.map((k) => ({ name: k.name, spend: k.spend, ins: campIns[k.name] || 0 })),
    utmCasses: campIns["(UTM cassé)"] || 0,
    kpis: {
      ventes, caFac, caEnc, refunds,
      cpl: metaIns ? P2_META.spend.acquisition / metaIns : null,
      roasMeta: metaFac / P2_META.spend.total,
      roasBlended: caFac / P2_META.spend.total,
      cac: metaVentes ? P2_META.spend.total / metaVentes : null,
      conv: inscrits ? (ventes / inscrits) * 100 : null,
    },
    notes: P2_META.notes,
  };
}

// PROMO 3 : même chemin que P2 (vue Airtable "Inscrits Webi 3" + clients {Promo}='PROMO 3'),
// mais dépense Meta LIVE (Marketing API, 2 comptes, périmètre « Septembre 2026 ») au lieu de CSV figés.
// Sans META_ACCESS_TOKEN : comportement d'avant (dépense 0, CPL/ROAS/CAC null) + note explicite.
// Builder générique d'une promo LIVE (funnel Airtable + dépense Meta optionnelle).
// cfg = { promoLabel, promoFilter, webiView, webiLabel, openText, since, meta, metaEnabled, metaOffNote }
async function buildPromoLive(cfg) {
  const META = cfg.meta;
  const OPTIN_FIELDS = ["Email", "Created", "UTM Source", "UTM Medium", "UTM Campaign", "UTM Content", "First Name", "Last name", "Phone"];
  // Fenêtre : since → min(cfg.until, aujourd'hui). cfg.until clôt une promo terminée (ex. P5 au 26/11, la P6 prend le relais le 27/11).
  const today = todayParis(), since = cfg.since, until = cfg.until && cfg.until < today ? cfg.until : today;
  // Vue absente (ex. promo pas encore lancée) : repli sur une formule (cfg.webiFallback) si fournie, sinon aucun inscrit.
  let optinError = null;
  const optinsP = airtableAll(T.optin, OPTIN_FIELDS, null, cfg.webiView)
    .catch((e) => { if (!cfg.webiFallback) throw e; return airtableAll(T.optin, OPTIN_FIELDS, cfg.webiFallback); })
    .catch((e) => { optinError = String(e.message || e).slice(0, 160); return []; });
  // Dépense Meta en parallèle des 2 appels Airtable ; null si désactivée pour cette promo (fallback = funnel seul).
  const metaP = cfg.metaEnabled
    ? fetchCampaignSpend({ token: CONFIG.metaToken, accounts: CONFIG.metaAccounts, since, until, apiVersion: CONFIG.apiVersion })
        .catch((e) => ({ rows: [], errors: [{ account: "*", error: scrub(e, CONFIG.metaToken) }] }))
    : Promise.resolve(null);
  // Dépense par PUBLICITÉ (détail par juré / créa) : facultative, n'impacte jamais les totaux campagne.
  const adsP = cfg.metaEnabled
    ? fetchAdSpend({ token: CONFIG.metaToken, accounts: CONFIG.metaAccounts, since, until, apiVersion: CONFIG.apiVersion }).catch(() => null)
    : Promise.resolve(null);
  const [optins, clients, meta, ads] = await Promise.all([
    optinsP,
    airtableAll(T.clients, ["Email", "UTM Source", "Montant", "Mode de paiement", "Statut Paiement", "Promo", "Date Paiement",
      "Email paiement", "Email opt-in", "Prénom", "Nom", "Téléphone"], cfg.promoFilter)
      .catch(() => airtableAll(T.clients, ["Email", "UTM Source", "Montant", "Mode de paiement", "Statut Paiement", "Promo", "Date Paiement"], cfg.promoFilter)),
    metaP,
    adsP,
  ]);
  // Repli par compte : compte en erreur => dernières lignes connues (stale) si on en a, sinon dépense PARTIELLE (KPIs masqués).
  const stale = [], missing = [];
  const LK = (a) => cfg.promoLabel + "|" + a; // clé de repli Meta par promo (évite tout mélange P3/P4)
  if (meta) {
    const failed = new Set(meta.errors.map((e) => e.account));
    for (const a of CONFIG.metaAccounts) {
      if (!failed.has(a) && !failed.has("*")) { _lastMeta[LK(a)] = { rows: meta.rows.filter((r) => r.account === a), at: Date.now() }; continue; }
      const lg = _lastMeta[LK(a)];
      if (lg) { meta.rows.push(...lg.rows); stale.push(accLabel(a) + " (figé à " + hhmm(lg.at) + ")"); } else missing.push(a);
    }
  }
  const partial = !!meta && missing.length > 0;

  const seen = new Map();
  for (const r of optins) { const em = lower(r.fields["Email"]); const key = em || r.id; if (!seen.has(key)) seen.set(key, r); }
  const uniq = [...seen.values()];

  const channels = {}, byDayMap = {}, emailChan = {}, campIns = {}, orgMap = {}, emailOrg = {}, emailCamp = {}, campVentes = {};
  const creaIns = {}, creaVentes = {}, emailCrea = {}; // détail par publicité (UTM content = {{ad.name}})
  for (const r of uniq) {
    const u = fixUtm(r.fields["UTM Source"], r.fields["UTM Medium"], r.fields["UTM Campaign"]); // UTM réparé si lien « &amp; »
    const chan = chanFromSrc(u.source);
    channels[chan] = channels[chan] || { ins: 0, ventes: 0, fac: 0, enc: 0 };
    channels[chan].ins++;
    const em = lower(r.fields["Email"]); if (em) emailChan[em] = chan;
    const created = norm(r.fields["Created"]).slice(0, 10);
    if (created) { const d = created.slice(8, 10) + "/" + created.slice(5, 7); byDayMap[d] = byDayMap[d] || {}; byDayMap[d][chan] = (byDayMap[d][chan] || 0) + 1; }
    // Campagne via l'UTM : nom Meta encodé ({{campaign.name}} → « ACQ+-+Marc+-+Septembre+2026 ») OU id numérique ({{campaign.id}}).
    // Vide / « {{campaign.name}} » non résolu = UTM cassé (compté à part, comme en P2).
    if (chan === "Paid Meta (ads)") { const c = u.campaign; const key = !c || /\{\{|\}\}/.test(c) ? "(UTM cassé)" : c; campIns[key] = (campIns[key] || 0) + 1; if (em) emailCamp[em] = key;
      const ct = decode(r.fields["UTM Content"]).replace(/[\u00a0\u202f]/g, " ").replace(/\s+/g, " ").trim();
      const ck = !ct || /\{\{|\}\}/.test(ct) ? "(sans nom de pub)" : ct;
      creaIns[ck] = (creaIns[ck] || 0) + 1; if (em) emailCrea[em] = ck; }
    // Organique par intervenant × canal (utm_source organique + utm_medium = la personne qui poste).
    const orgLabel = ORGANIC_CHAN[lower(u.source)];
    if (orgLabel) {
      const med = u.medium || "(sans intervenant)";
      const key = med + " | " + orgLabel;
      (orgMap[key] = orgMap[key] || { intervenant: med, canal: orgLabel, ins: 0, ventes: 0 }).ins++;
      if (em) emailOrg[em] = key; // pour attribuer la vente au même intervenant×canal que l'inscrit
    }
  }

  // ---- Rapprochement acheteur → opt-in quand l'e-mail de paiement diffère de celui de l'inscription :
  //      1) champ Clients « Email opt-in » (saisie manuelle), 2) Email, 3) Email paiement,
  //      4) téléphone (9 derniers chiffres), 5) prénom + nom (uniquement si un seul opt-in porte ce nom).
  const optEmails = new Set(), byPhone = {}, byNom = {};
  const tel9 = (v) => { const d = String(v || "").replace(/\D/g, ""); return d.length >= 9 ? d.slice(-9) : ""; };
  const nm = (a, b) => { const k = (String(a || "") + " " + String(b || "")).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z]+/g, " ").trim(); return k.includes(" ") ? k : ""; };
  for (const r of uniq) {
    const em = lower(r.fields["Email"]); if (!em) continue; optEmails.add(em);
    const t = tel9(r.fields["Phone"]); if (t) (byPhone[t] = byPhone[t] || new Set()).add(em);
    for (const k of [nm(r.fields["First Name"], r.fields["Last name"]), nm(r.fields["Last name"], r.fields["First Name"])]) if (k) (byNom[k] = byNom[k] || new Set()).add(em);
  }
  const one = (set) => (set && set.size === 1 ? [...set][0] : null);
  const rapprochements = []; let sansOptin = 0;
  const optinOf = (c) => {
    const f = c.fields, direct = lower(f["Email"]);
    const manual = lower(f["Email opt-in"]);
    if (manual) return { em: manual, via: optEmails.has(manual) ? "Email opt-in (manuel)" : null };
    if (direct && optEmails.has(direct)) return { em: direct, via: "email" };
    const pay = lower(f["Email paiement"]); if (pay && optEmails.has(pay)) return { em: pay, via: "e-mail de paiement" };
    const t = one(byPhone[tel9(f["Téléphone"])]); if (t) return { em: t, via: "téléphone" };
    const n = one(byNom[nm(f["Prénom"], f["Nom"])]); if (n) return { em: n, via: "prénom + nom" };
    return { em: direct, via: null };
  };

  let ventes = 0, caFac = 0, caEnc = 0, refunds = 0;
  for (const c of clients) {
    const st = norm(c.fields["Statut Paiement"]);
    if (st === "En attente" || st === "Échec") continue;
    const m = Number(c.fields["Montant"]) || 0;
    const mode = lower(c.fields["Mode de paiement"]);
    const src = fixUtm(c.fields["UTM Source"]).source; // même réparation côté checkout
    const o = optinOf(c), em = o.em;
    if (!o.via) sansOptin++;
    else if (o.via !== "email") rapprochements.push({ client: (norm(c.fields["Prénom"]) + " " + norm(c.fields["Nom"])).trim() || lower(c.fields["Email"]), emailAchat: lower(c.fields["Email"]), emailOptin: em, via: o.via, canal: emailChan[em] || null, campagne: emailCamp[em] ? decode(emailCamp[em]).slice(0, 80) : null, crea: emailCrea[em] ? String(emailCrea[em]).slice(0, 80) : null });
    const chan = src ? chanFromSrc(src) : (em && emailChan[em]) || "Direct / Site";
    channels[chan] = channels[chan] || { ins: 0, ventes: 0, fac: 0, enc: 0 };
    channels[chan].ventes++; channels[chan].fac += m; channels[chan].enc += mode === "4x" ? m / 4 : m;
    ventes++; caFac += m; caEnc += mode === "4x" ? m / 4 : m;
    if (st === "Remboursé") refunds++;
    // Attribution organique de la vente : même intervenant×canal que l'inscrit (via match e-mail opt-in).
    const oKey = em && emailOrg[em];
    if (oKey && orgMap[oKey]) orgMap[oKey].ventes++;
    // Attribution de la vente à la campagne Meta (via campagne de l'opt-in, même base que les inscrits).
    if (chan === "Paid Meta (ads)") { const ck = em && emailCamp[em]; if (ck) campVentes[ck] = (campVentes[ck] || 0) + 1;
      const cr = em && emailCrea[em]; if (cr) creaVentes[cr] = (creaVentes[cr] || 0) + 1; }
  }

  const channelList = Object.entries(channels).map(([name, v]) => ({ name, ...v })).sort((a, b) => b.ins - a.ins);
  const inscrits = channelList.reduce((a, c) => a + c.ins, 0);
  const metaIns = (channels["Paid Meta (ads)"] || {}).ins || 0;
  const metaFac = (channels["Paid Meta (ads)"] || {}).fac || 0;
  const metaVentes = (channels["Paid Meta (ads)"] || {}).ventes || 0;
  const days = Object.keys(byDayMap).sort((a, b) => (a.slice(3) + a.slice(0, 2)).localeCompare(b.slice(3) + b.slice(0, 2)));

  // ---- Dépense Meta : périmètre P3 (nom « Septembre 2026 » ou id forcé), fusion par nom normalisé
  //      (même campagne sur 2 comptes = 1 ligne). Hors périmètre avec dépense > 0 => signalé dans la note.
  const norm2 = (s) => decode(s).replace(/[\u00a0\u202f]/g, " ").replace(/[\u2010-\u2015\u2212]/g, "-").replace(/\s+/g, " ").trim().toLowerCase();
  const clean = (s) => String(s || "").replace(/[\u00a0\u202f]/g, " ").replace(/\s+/g, " ").trim(); // nom affiché
  const rows = {}, excl = {}, badCur = [];
  for (const m of (meta && meta.rows) || []) {
    if (m.currency && m.currency !== "EUR") { if (m.spend > 0) badCur.push(clean(m.name) + " (" + m.currency + ")"); continue; } // devise non gérée : jamais sommée
    const ok = META.match.test(norm2(m.name)) || META.includeIds.includes(String(m.campaignId));
    if (!ok && !(m.spend > 0)) continue;
    const bucket = ok ? rows : excl, k = norm2(m.name);
    const row = bucket[k] || (bucket[k] = { name: clean(m.name), spend: 0, ids: [], ins: 0, ventes: 0 });
    row.spend += m.spend;
    if (m.campaignId && !row.ids.includes(m.campaignId)) row.ids.push(m.campaignId);
  }
  // ---- Rattachement UTM → campagne Meta : clé numérique = campaign_id, sinon nom exact normalisé (alias possible).
  //      Plusieurs clés UTM (id + nom) résolues vers la même campagne = 1 ligne, nommée comme dans Meta.
  const byId = {}, byName = {}, aliasByNorm = {};
  for (const [k, v] of Object.entries(META.aliases)) aliasByNorm[norm2(k)] = v;
  for (const row of Object.values(rows)) {
    row.ids.forEach((id) => { byId[id] = row; });
    byName[norm2(row.name)] = row;
    const al = aliasByNorm[norm2(row.name)]; if (al) byName[norm2(al)] = row;
  }
  const campaigns = [];
  for (const [key, ins] of Object.entries(campIns)) {
    if (key === "(UTM cassé)") continue;
    const v = campVentes[key] || 0;
    const row = /^\d+$/.test(key) ? byId[key] : byName[norm2(key)];
    if (row) { row.ins += ins; row.ventes += v; } else campaigns.push({ name: clean(key).replace(/[<>]/g, "").slice(0, 80), ins, ventes: v, spend: null }); // UTM non rattaché : dépense inconnue (—), balises retirées
  }
  for (const row of Object.values(rows)) campaigns.push({ name: row.name, ins: row.ins, ventes: row.ventes || 0, spend: r2(row.spend) }); // ins 0 possible : la dépense compte quand même
  campaigns.sort((a, b) => ((b.spend || 0) - (a.spend || 0)) || (b.ins - a.ins));

  // ---- Détail par juré / créa : dépense Meta niveau publicité (même périmètre de campagnes) × inscrits UTM content.
  //      Juré = texte avant le 1er « - » du nom de pub (« Marc - Mais vous avez peur » → Marc).
  // Juré seulement si le nom a la forme « Prénom - accroche » (préfixe de 1 à 2 mots) ; sinon pub sans juré (affichée à plat).
  // Juré : « Prénom - accroche » ou « Prénom -accroche » (tiret sans espace d'un côté) ; « Jean-Marc » (sans espace) n'est pas coupé.
  const jureOf = (n) => { const p = clean(n).split(/\s+-\s*|\s*-\s+/); if (p.length < 2) return null; const j = p[0].trim();
    return j && j.split(/\s+/).length <= 2 ? j.charAt(0).toUpperCase() + j.slice(1) : null; };
  const adKey = (n) => norm2(n).replace(/\s*-\s*copie(\s*\d+)?$/i, ""); // « … - Copie » = même pub dupliquée
  const adMap = {}, adById = {};
  for (const a of (ads && ads.rows) || []) {
    if (a.currency && a.currency !== "EUR") continue;
    const ok = META.match.test(norm2(a.name)) || META.includeIds.includes(String(a.campaignId));
    if (!ok) continue;
    const k = adKey(a.adName);
    const row = adMap[k] || (adMap[k] = { name: clean(a.adName).replace(/\s*-\s*copie(\s*\d+)?$/i, ""), spend: 0, ins: 0, ventes: 0 });
    row.spend += a.spend;
    if (a.adId) adById[a.adId] = row;
  }
  for (const [k, ins] of Object.entries(creaIns)) {
    const row = (/^\d+$/.test(k) && adById[k]) || adMap[adKey(k)]
      || (adMap[adKey(k)] = { name: clean(k).replace(/[<>]/g, "").replace(/\s*-\s*copie(\s*\d+)?$/i, "").slice(0, 80), spend: null, ins: 0, ventes: 0 });
    row.ins += ins; row.ventes += creaVentes[k] || 0;
    (row.keys = row.keys || []).push(k); // clés UTM content -> rattachement des rdv Calendly (handler)
  }
  const jures = {};
  for (const ad of Object.values(adMap)) {
    if (!(ad.spend > 0) && !ad.ins) continue;
    const jr = ad.name === "(sans nom de pub)" ? null : jureOf(ad.name);
    const jn = jr || ad.name; // sans juré : une ligne par pub
    const j = jures[jn] || (jures[jn] = { jure: jn, flat: !jr, spend: 0, hasSpend: false, ins: 0, ventes: 0, ads: [] });
    if (ad.spend != null) { j.spend += ad.spend; j.hasSpend = true; }
    j.ins += ad.ins; j.ventes += ad.ventes;
    const adOut = { name: ad.name, ins: ad.ins, ventes: ad.ventes, spend: ad.spend == null ? null : r2(ad.spend) };
    Object.defineProperty(adOut, "_keys", { value: ad.keys || [], enumerable: false }); // non sérialisé
    j.ads.push(adOut);
  }
  const creas = Object.values(jures).map((j) => ({ jure: j.jure, flat: j.flat, ins: j.ins, ventes: j.ventes, spend: j.hasSpend ? r2(j.spend) : null,
    ads: j.ads.sort((a, b) => ((b.spend || 0) - (a.spend || 0)) || (b.ins - a.ins)) }))
    .sort((a, b) => ((b.spend || 0) - (a.spend || 0)) || (b.ins - a.ins));
  const creasOk = !!ads && !(ads.errors || []).length;

  const scope = Object.values(rows);
  const total = r2(scope.reduce((a, c) => a + c.spend, 0));
  const rtg = r2(scope.filter((c) => META.rtgMatch.test(c.name)).reduce((a, c) => a + c.spend, 0));
  const spend = { total, rtg, acquisition: r2(total - rtg), note: "", partial };
  const fenetre = ddmm(since) + " → " + ddmm(until);
  const notes = [
    "Attribution UTM (source de vérité) : ① UTM checkout → ② match e-mail opt-in (1ᵉʳ contact) → ③ Direct. Inscrits = vue Airtable « " + cfg.webiLabel + " » (" + cfg.openText + ").",
  ];
  if (optinError) notes.unshift("⚠ Inscrits non chargés (vue « " + cfg.webiLabel + " » : " + optinError + ") — inscrits, CPL et conversion faux sur cet affichage, recharger dans une minute.");
  if (!meta) {
    spend.note = cfg.metaOffNote;
    notes.push(cfg.metaOffNote + " : CPL, ROAS et CAC s'afficheront une fois branchés.");
  } else {
    const errs = meta.errors.map((e) => "compte " + accLabel(e.account) + " indisponible : " + e.error);
    const dropped = Object.values(excl).sort((a, b) => b.spend - a.spend).map((c) => c.name + " " + EUR0(c.spend));
    const perim = "nom sans « " + META.matchLabel + " »";
    spend.note = (partial ? "⚠ DÉPENSE PARTIELLE · " : "") + "Live Meta API · " + CONFIG.metaAccounts.length + " compte(s) · fenêtre " + fenetre
      + (stale.length ? " · dernière valeur connue : " + stale.join(", ") : "")
      + (errs.length ? " · " + errs.join(" · ") : "")
      + (dropped.length ? " · Hors périmètre " + cfg.promoLabel + " (" + perim + ") : " + dropped.join(", ") : "")
      + (badCur.length ? " · devise non gérée (exclu) : " + badCur.join(", ") : "");
    notes.push("Dépense Meta LIVE (Marketing API) : " + CONFIG.metaAccounts.map(accLabel).join(" + ") + " · périmètre " + cfg.promoLabel + " = campagnes dont le nom contient « " + META.matchLabel + " »"
      + (META.includeIds.length ? " + ids forcés " + META.includeIds.join(", ") : "") + " · fenêtre " + fenetre + " · rafraîchi toutes les 60 s.");
    notes.push("Campagnes rattachées par UTM campaign (nom Meta encodé ou id numérique) ; UTM vides ou « {{campaign.name}} » non résolus comptés en UTM cassé ; une campagne Meta sans inscrit reste affichée (0) pour que la dépense totale soit juste.");
    if (stale.length) notes.push("Compte(s) Meta indisponible(s), dépense figée à la dernière lecture réussie : " + stale.join(", ") + ".");
    if (partial) notes.push("⚠ " + errs.join(" · ") + " — dépense PARTIELLE : CPL, ROAS et CAC masqués (ils seraient faux) ; la dépense affichée ne couvre pas tous les comptes.");
    else if (errs.length) notes.push("⚠ " + errs.join(" · "));
    if (badCur.length) notes.push("Campagne(s) dans une devise autre que EUR, exclue(s) du total : " + badCur.join(", ") + ".");
    if (dropped.length) notes.push("Hors périmètre " + cfg.promoLabel + " (" + perim + "), dépense ignorée : " + dropped.join(", ") + ".");
  }
  const out = {
    promoLabel: cfg.promoLabel, fenetre, liveDate: META.liveDate, spend, incomplete: !!optinError,
    inscrits, channels: channelList,
    byDay: days.map((d) => ({ d, ch: byDayMap[d] })),
    // Campagnes : dépense Meta live (périmètre P3) + inscrits via UTM ; spend null = UTM non rattaché (colonnes Dépense/CPL vides).
    campaigns,
    // Organique : inscrits par intervenant × canal (UTM medium × source), 0 masqué (construit depuis les inscrits réels).
    organique: Object.values(orgMap).map((o) => ({ ...o, conv: o.ins ? (o.ventes / o.ins) * 100 : null })).sort((a, b) => b.ins - a.ins || a.canal.localeCompare(b.canal) || a.intervenant.localeCompare(b.intervenant)),
    utmCasses: campIns["(UTM cassé)"] || 0,
    // Détail par juré → publicités (UTM content) ; spend null = pub sans dépense Meta retrouvée sur la fenêtre.
    creas, creasSpendOk: creasOk, rapprochements, sansOptin,
    kpis: {
      ventes, caFac, caEnc, refunds,
      cpl: !partial && metaIns && spend.acquisition > 0 ? spend.acquisition / metaIns : null,
      roasMeta: !partial && spend.total > 0 ? metaFac / spend.total : null,
      roasBlended: !partial && spend.total > 0 ? caFac / spend.total : null,
      cac: !partial && metaVentes && spend.total > 0 ? spend.total / metaVentes : null,
      conv: inscrits ? (ventes / inscrits) * 100 : null,
    },
    notes,
  };
  Object.defineProperty(out, "_emailCrea", { value: emailCrea, enumerable: false }); // e-mail opt-in -> pub (non sérialisé)
  Object.defineProperty(out, "_emailChan", { value: emailChan, enumerable: false }); // e-mail opt-in -> canal (non sérialisé)
  return out;
}

// PROMO 3 : funnel live (vue « Inscrits Webi 3 ») + dépense Meta LIVE (périmètre « Septembre 2026 »).
function buildPromo3() {
  return buildPromoLive({
    promoLabel: "PROMO 3",
    promoFilter: `TRIM(UPPER({Promo})) = 'PROMO 3'`,
    webiView: "Inscrits Webi 3",
    webiLabel: "Inscrits Webi 3",
    openText: "inscriptions ouvertes le 05/09",
    since: CONFIG.p3Since,
    until: process.env.P3_META_UNTIL || "2026-09-30", // fin de la P3 : la P4 démarre le 01/10
    meta: P3_META,
    metaEnabled: !!CONFIG.metaToken,
    metaOffNote: "Dépense Meta non branchée (META_ACCESS_TOKEN manquant)",
  });
}

// PROMO 4 : même chemin (vue « Inscrits Webi 4 » + clients 'PROMO 4'). Dépense Meta désactivée tant que
// P4_META_MATCH n'est pas défini (sinon double-comptage du spend P3) ; funnel/ventes/organique restent live.
function buildPromo4() {
  return buildPromoLive({
    promoLabel: "PROMO 4",
    promoFilter: `TRIM(UPPER({Promo})) = 'PROMO 4'`,
    webiView: "Inscrits Webi 4",
    webiLabel: "Inscrits Webi 4",
    openText: process.env.P4_OPEN_TEXT || "inscriptions webi 4",
    since: process.env.P4_META_SINCE || "2026-10-01",
    until: process.env.P4_META_UNTIL || "2026-10-31", // fin de la P4 : la P5 démarre le 01/11
    meta: P4_META,
    metaEnabled: !!CONFIG.metaToken, // périmètre P4 défini (« Octobre 2026 ») : dépense Meta LIVE comme la P3
    metaOffNote: "Dépense Meta non branchée (META_ACCESS_TOKEN manquant)",
  });
}

// PROMO 5 : même chemin (vue « Inscrits Webi 5 » + clients 'PROMO 5'), dépense Meta LIVE (périmètre P5_META).
function buildPromo5() {
  return buildPromoLive({
    promoLabel: "PROMO 5",
    promoFilter: `OR(TRIM(UPPER({Promo})) = 'PROMO 5', TRIM({Promo}) = 'WEBI 25/11/26')`, // option « PROMO 5 » renommée « WEBI 25/11/26 » dans Airtable
    webiView: "Inscrits Webi 5",
    webiLabel: "Inscrits Webi 5",
    openText: process.env.P5_OPEN_TEXT || "inscriptions webi 5",
    since: process.env.P5_META_SINCE || "2026-11-01",
    until: process.env.P5_META_UNTIL || "2026-11-26", // fin de la P5 : la dépense à partir du 27/11 va à la P6
    meta: P5_META,
    metaEnabled: !!CONFIG.metaToken,
    metaOffNote: "Dépense Meta non branchée (META_ACCESS_TOKEN manquant)",
  });
}

// PROMO 6 : même chemin que la P5. Clients {Promo} = 'PROMO 6' (ou libellé « WEBI … » via P6_PROMO_ALIAS).
const P6_ALIAS = (process.env.P6_PROMO_ALIAS || "WEBI 02/12/26").trim();
const P6_FILTER = P6_ALIAS ? `OR(TRIM(UPPER({Promo})) = 'PROMO 6', TRIM({Promo}) = '${P6_ALIAS.replace(/'/g, "\\'")}')` : `TRIM(UPPER({Promo})) = 'PROMO 6'`;
function buildPromo6() {
  const view = process.env.P6_WEBI_VIEW || "Inscrits Webi 6";
  return buildPromoLive({
    promoLabel: "PROMO 6",
    promoFilter: P6_FILTER,
    webiView: view,
    webiLabel: view,
    webiFallback: `IS_AFTER({Created}, DATEADD('${P6_OPTIN_SINCE}', -1, 'days'))`,
    openText: process.env.P6_OPEN_TEXT || "opt-ins depuis le " + P6_OPTIN_SINCE.split("-").reverse().join("/"),
    since: process.env.P6_META_SINCE || P6_OPTIN_SINCE,
    until: process.env.P6_META_UNTIL || "2026-12-02", // fin de la P6 (webi du 02/12 inclus) : la dépense à partir du 03/12 va à la P7
    meta: P6_META,
    metaEnabled: !!CONFIG.metaToken,
    metaOffNote: "Dépense Meta non branchée (META_ACCESS_TOKEN manquant)",
  });
}

// PROMO 7 : même chemin que la P6. Clients {Promo} = 'PROMO 7' ou « WEBI 09/12/26 » (P7_PROMO_ALIAS).
const P7_ALIAS = (process.env.P7_PROMO_ALIAS || "WEBI 09/12/26").trim();
const P7_FILTER = P7_ALIAS ? `OR(TRIM(UPPER({Promo})) = 'PROMO 7', TRIM({Promo}) = '${P7_ALIAS.replace(/'/g, "\\'")}')` : `TRIM(UPPER({Promo})) = 'PROMO 7'`;
function buildPromo7() {
  const view = process.env.P7_WEBI_VIEW || "Inscrits Webi 7";
  return buildPromoLive({
    promoLabel: "PROMO 7",
    promoFilter: P7_FILTER,
    webiView: view,
    webiLabel: view,
    webiFallback: `IS_AFTER({Created}, DATEADD('${P7_OPTIN_SINCE}', -1, 'days'))`,
    openText: process.env.P7_OPEN_TEXT || "opt-ins depuis le " + P7_OPTIN_SINCE.split("-").reverse().join("/"),
    since: process.env.P7_META_SINCE || P7_OPTIN_SINCE,
    until: process.env.P7_META_UNTIL || undefined,
    meta: P7_META,
    metaEnabled: !!CONFIG.metaToken,
    metaOffNote: "Dépense Meta non branchée (META_ACCESS_TOKEN manquant)",
  });
}

// ---------- Présence au webinaire (tags ActiveCampaign posés par WebinarJam) — PROMO 5 uniquement ----------
// LIVE si AC_API_URL (ex. https://<compte>.api-us1.com) + AC_API_KEY sont définis dans Vercel ;
// sinon dernier relevé connu (SNAPSHOT, lu via le connecteur ActiveCampaign).
const WEBI5_AC = {
  date: "25/11/2026", search: "25/11/26",
  tags: { inscrits: "Webi_Inscrit_25/11/26", live: "Webi_Attend_Live_25/11/26", absents: "Webi_Missed_Live_25/11/26",
          replay: "Webi_Attend_Replay_25/11/26", partisTot: "Webi_Left_Early_25/11/26", clients: "Client_Bootcamp_Webi_25/11/26" },
  snapshot: { at: "2026-11-25T22:35:00+01:00", inscrits: 1723, live: 773, absents: 473, replay: 0, partisTot: 107, clients: 12 },
};
async function fetchWebiPresence(cfg) {
  const url = (process.env.AC_API_URL || "").replace(/\/+$/, ""), key = process.env.AC_API_KEY || "";
  if (!url || !key) return { source: "snapshot", at: cfg.snapshot.at, ...cfg.snapshot };
  try {
    const r = await fetch(url + "/api/3/tags?search=" + encodeURIComponent(cfg.search) + "&limit=100", { headers: { "Api-Token": key } });
    if (!r.ok) throw new Error("ActiveCampaign HTTP " + r.status);
    const j = await r.json();
    const byName = {}; for (const t of j.tags || []) byName[t.tag] = Number(t.subscriber_count) || 0;
    const out = { source: "live", at: new Date().toISOString() };
    for (const [k, name] of Object.entries(cfg.tags)) out[k] = byName[name] != null ? byName[name] : null;
    return out;
  } catch (e) {
    return { source: "snapshot", at: cfg.snapshot.at, ...cfg.snapshot, error: String(e.message || e).slice(0, 120) };
  }
}

// PROMO 6 : actif seulement quand P6_WEBI_DATE (JJ/MM/AAAA) est défini ; tags WebinarJam au même format que la P5.
const P6_WD = (process.env.P6_WEBI_DATE || "02/12/2026").trim();
const P6_WS = /^\d{2}\/\d{2}\/\d{4}$/.test(P6_WD) ? P6_WD.slice(0, 6) + P6_WD.slice(8) : null; // 27/01/2027 -> 27/01/27
const WEBI6_AC = P6_WS ? {
  date: P6_WD, search: P6_WS,
  tags: { inscrits: "Webi_Inscrit_" + P6_WS, live: "Webi_Attend_Live_" + P6_WS, absents: "Webi_Missed_Live_" + P6_WS,
          replay: "Webi_Attend_Replay_" + P6_WS, partisTot: "Webi_Left_Early_" + P6_WS, clients: "Client_Bootcamp_Webi_" + P6_WS },
  snapshot: { at: null, inscrits: null, live: null, absents: null, replay: null, partisTot: null, clients: null },
} : null;

// PROMO 7 : tags WebinarJam Webi_*_09/12/26 (P7_WEBI_DATE).
const P7_WD = (process.env.P7_WEBI_DATE || "09/12/2026").trim();
const P7_WS = /^\d{2}\/\d{2}\/\d{4}$/.test(P7_WD) ? P7_WD.slice(0, 6) + P7_WD.slice(8) : null;
const WEBI7_AC = P7_WS ? {
  date: P7_WD, search: P7_WS,
  tags: { inscrits: "Webi_Inscrit_" + P7_WS, live: "Webi_Attend_Live_" + P7_WS, absents: "Webi_Missed_Live_" + P7_WS,
          replay: "Webi_Attend_Replay_" + P7_WS, partisTot: "Webi_Left_Early_" + P7_WS, clients: "Client_Bootcamp_Webi_" + P7_WS },
  snapshot: { at: null, inscrits: null, live: null, absents: null, replay: null, partisTot: null, clients: null },
} : null;

// ---------- RDV sales (Calendly, équipe « Admission QVEMA ») — PROMO 5 uniquement ----------
// LIVE si CALENDLY_TOKEN (Personal Access Token Calendly) est défini dans Vercel ; sinon dernier relevé connu.
// Types d'événement : « Entretien d'admission – Bootcamp QVEMA » (note « Webi » = réservé après la conférence,
// note « Setting » = réservé par un setter). Annulations motivées « test » ignorées.
const P6_RDV_SINCE = (process.env.P6_RDV_SINCE || "2026-12-02T19:00:00Z").trim(); // début du webi P6 (20h Paris) : rdv RÉSERVÉ après = P6, avant = P5
const RDV5 = {
  org: "https://api.calendly.com/organizations/10937e19-f2f2-426a-85be-9ea6b62fde98",
  // Rattachement par DATE DE RÉSERVATION : un rdv réservé avant le début du webi P6 reste P5, même s'il a lieu après.
  since: "2026-11-25T00:00:00Z", bookedBefore: P6_RDV_SINCE || null, labels: ["PROMO 5", "WEBI 25/11/26"],
  types: { "b5656ff9-2eaa-45a9-82a3-4ffd67bea2ef": "Webi", "81e22495-ff7c-449f-baaa-e6b4a67ca1b0": "Setting" },
  snapshot: { at: "2026-11-25T22:45:00+01:00", rdv: 16, annules: 0, passes: 0, aVenir: 16, parSource: { Webi: 16, Setting: 0 }, parSales: {
    "Sacha AUDBERT": 5, "Alycia CIOLY": 3, "Ophélie GERMAIN": 2, "Julien JENNY": 2, "Anthony GROSVALET": 1, "Maxime DONNE": 1, "Valentin JAZOULI": 1, "Clément SOUM": 0 } },
};
// RDV réservés après le début du webi P7 (09/12 20h Paris) = P7 ; avant = P6 (même s'ils ont lieu après).
const P7_RDV_SINCE = (process.env.P7_RDV_SINCE || "2026-12-09T19:00:00Z").trim();
const RDV6 = P6_RDV_SINCE ? { ...RDV5, since: P6_RDV_SINCE, bookedBefore: P7_RDV_SINCE || null, bookedFrom: P6_RDV_SINCE, labels: ["PROMO 6", ...(P6_ALIAS ? [P6_ALIAS] : [])],
  snapshot: { at: null, rdv: 0, annules: 0, passes: 0, aVenir: 0, parSource: { Webi: 0, Setting: 0 }, parSales: {} } } : null;
const RDV7 = P7_RDV_SINCE ? { ...RDV5, since: P7_RDV_SINCE, bookedBefore: null, bookedFrom: P7_RDV_SINCE, labels: ["PROMO 7", ...(P7_ALIAS ? [P7_ALIAS] : [])],
  snapshot: { at: null, rdv: 0, annules: 0, passes: 0, aVenir: 0, parSource: { Webi: 0, Setting: 0 }, parSales: {} } } : null;
let _calInv = {}; // uri d'événement -> { emails, at } (les invités ne changent pas : cache 30 min)
async function calGet(url, token) {
  const r = await fetch(url, { headers: { Authorization: "Bearer " + token } });
  if (!r.ok) throw new Error("Calendly HTTP " + r.status);
  return r.json();
}
async function fetchRdvSales(cfg, promoFilter) {
  const token = process.env.CALENDLY_TOKEN || "";
  const snap = { source: "snapshot", ...cfg.snapshot, ventesApresRdv: null, conversion: null };
  if (!token) return snap;
  try {
    const q = { organization: cfg.org, min_start_time: cfg.since, count: "100", sort: "start_time:asc" };
    let url = "https://api.calendly.com/scheduled_events?" + new URLSearchParams(q);
    const events = [];
    for (let i = 0; url && i < 20; i++) { const j = await calGet(url, token); events.push(...(j.collection || [])); url = j.pagination && j.pagination.next_page; }
    const typeOf = (e) => cfg.types[String(e.event_type || "").split("/").pop()];
    const bookedAt = (e) => Date.parse(e.created_at) || 0;
    const inWindow = (e) => (!cfg.bookedBefore || bookedAt(e) < Date.parse(cfg.bookedBefore)) && (!cfg.bookedFrom || bookedAt(e) >= Date.parse(cfg.bookedFrom));
    const mine = events.filter((e) => typeOf(e) && inWindow(e));
    const isTest = (e) => e.status === "canceled" && /test/i.test((e.cancellation && e.cancellation.reason) || "");
    const now = Date.now();
    // Invités (e-mail + date de réservation) des rdv actifs — cache 30 min par événement.
    const actifsAll = mine.filter((e) => e.status === "active");
    await Promise.all(actifsAll.map(async (e) => {
      const c = _calInv[e.uri];
      if (c && now - c.at < 1800000) return;
      try {
        const j = await calGet(e.uri + "/invitees?count=100", token);
        const list = (j.collection || []).filter((x) => x.status !== "canceled")
          .map((x) => ({ email: String(x.email || "").trim().toLowerCase(), name: String(x.name || "").trim(), booked: Date.parse(x.created_at) || Date.parse(e.created_at) || now, noShow: !!x.no_show }))
          .filter((x) => x.email);
        _calInv[e.uri] = { inv: list, at: now };
      } catch (_) { _calInv[e.uri] = { inv: [], at: now - 1700000 }; }
    }));
    // Clients payés (toutes promos) : e-mail -> date de paiement la plus ancienne + flag PROMO 5.
    const promoOf = (c) => String(c.fields["Promo"] || "").trim().toUpperCase();
    const labels = (cfg.labels || []).map((x) => String(x).trim().toUpperCase());
    const isP5 = (c) => labels.includes(promoOf(c)); // « P5 » = promo suivie par ce bloc RDV (cfg.labels)
    const clients = await airtableAll(T.clients, ["Email", "Email paiement", "Email opt-in", "Prénom", "Nom", "Statut Paiement", "Date Paiement", "Promo", "Canal de vente"]).catch(() => []);
    const paidAt = new Map(); // email -> { at, p5 }
    // Rdv pris avec un e-mail inconnu des fiches Clients : rattachement par prénom + nom (Calendly) si un seul client porte ce nom.
    const nk = (v) => String(v || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z]+/g, " ").trim().split(" ").filter(Boolean).sort().join(" ");
    const byName = new Map(); // nom normalisé -> e-mail clé dans paidAt (null si homonymes)
    for (const c of clients) {
      // Vente = payé, ou prélèvement SEPA en cours (même règle que les ventes du tableau de bord).
      if (!["Payé", "Prélèvement en cours"].includes(String(c.fields["Statut Paiement"] || "").trim()) || /test/i.test(promoOf(c))) continue;
      const at = Date.parse(c.fields["Date Paiement"] || c.createdTime || "") || 0;
      const k = nk(String(c.fields["Prénom"] || "") + " " + String(c.fields["Nom"] || ""));
      const key0 = String(c.fields["Email"] || "").trim().toLowerCase();
      if (k && k.includes(" ") && key0) byName.set(k, byName.has(k) && byName.get(k) !== key0 ? null : key0);
      for (const m of [c.fields["Email"], c.fields["Email paiement"], c.fields["Email opt-in"]].map((x) => String(x || "").trim().toLowerCase()).filter(Boolean)) {
        const prev = paidAt.get(m);
        // « HORS WEBI » / vide : Make n'a pas reconnu l'inscrit (paiement avec un autre e-mail que l'opt-in) ;
        // s'il a pris un rdv dans la fenêtre de cette promo avant de payer, c'est bien une vente de cette promo.
        const hors = !promoOf(c) || promoOf(c) === "HORS WEBI";
        // Payé via le lien des closers (champ « Canal de vente » rempli par Make) : seule condition pour une « vente après RDV ».
        const closer = String(c.fields["Canal de vente"] || "").trim() === "Closers";
        if (!prev || at < prev.at) paidAt.set(m, { at, p5: isP5(c) || (prev && prev.p5), hors: hors || (prev && prev.hors), closer: closer || (prev && prev.closer), rec: closer ? c.id : (prev && prev.closer ? prev.rec : c.id) });
        else { if (isP5(c)) prev.p5 = true; if (hors) prev.hors = true; if (closer) { prev.closer = true; prev.rec = c.id; } }
      }
    }
    const payOf = (x) => paidAt.get(x.email) || (() => { const m = byName.get(nk(x.name)); return m ? paidAt.get(m) : null; })();
    // Un rdv pris par quelqu'un qui avait DÉJÀ payé n'est pas un rdv de vente : il sort de tous les compteurs.
    const dejaClient = (e) => ((_calInv[e.uri] || {}).inv || []).some((x) => { const p = payOf(x); return p && p.at && p.at <= x.booked; });
    const exclus = actifsAll.filter(dejaClient);
    // Une personne = un rdv : si quelqu'un a réservé plusieurs créneaux (re-réservation sans annuler l'ancien), on garde le plus récent.
    const parPersonne = new Map();
    for (const e of actifsAll.filter((e) => !dejaClient(e))) {
      const k = (((_calInv[e.uri] || {}).inv || [])[0] || {}).email || e.uri;
      const prev = parPersonne.get(k);
      if (!prev || Date.parse(e.start_time) > Date.parse(prev.start_time)) parPersonne.set(k, e);
    }
    const doublons = actifsAll.filter((e) => !dejaClient(e)).length - parPersonne.size;
    const actifs = [...parPersonne.values()], annules = mine.filter((e) => e.status === "canceled" && !isTest(e));
    const parSource = { Webi: 0, Setting: 0 }, parSales = {};
    for (const e of actifs) {
      parSource[typeOf(e)] = (parSource[typeOf(e)] || 0) + 1;
      const host = ((e.event_memberships || [])[0] || {}).user_name || "?";
      parSales[host] = (parSales[host] || 0) + 1;
    }
    // Vente après RDV = acheteur de la promo, payé via le LIEN DES CLOSERS (Canal de vente = Closers), après sa réservation.
    // Un achat sur le site (même après la prise de rdv) n'est pas une vente closer (décision user 10/12/2026).
    const emails = new Set(); let ventesApresRdv = 0; const vus = new Set(); const horsWebi = [];
    for (const e of actifs) for (const x of (_calInv[e.uri] || {}).inv || []) {
      emails.add(x.email);
      const p = payOf(x);
      if (p && p.closer && (p.p5 || p.hors) && p.at > x.booked && !vus.has(p.rec)) {
        vus.add(p.rec); ventesApresRdv++;
        if (!p.p5) horsWebi.push(x.email); // vente rattachée par le rdv, fiche Clients encore en « HORS WEBI »
      }
    }
    // Passé = heure du rdv dépassée ; « absent » = invité marqué no-show dans Calendly par le sales (non compté comme réalisé).
    const noShow = (e) => ((_calInv[e.uri] || {}).inv || []).some((x) => x.noShow);
    const passesAll = actifs.filter((e) => Date.parse(e.end_time) < now);
    const absents = passesAll.filter(noShow).length, passes = passesAll.length - absents;
    const rdvOut = { source: "live", at: new Date().toISOString(), rdv: actifs.length, annules: annules.length, passes, absents, doublons, aVenir: actifs.length - passesAll.length,
      parSource, parSales, emailsRdv: emails.size, dejaClients: exclus.length, ventesApresRdv, ventesHorsWebi: horsWebi.length, horsWebiEmails: horsWebi,
      conversion: passes ? Math.round((ventesApresRdv / passes) * 1000) / 10 : null };
    Object.defineProperty(rdvOut, "_emails", { value: [...emails], enumerable: false }); // personnes ayant un rdv actif (non sérialisé)
    return rdvOut;
  } catch (e) {
    return { ...snap, error: String(e.message || e).slice(0, 120) };
  }
}

// « RDV pris » par juré / publicité : personne ayant un rdv Calendly actif (bloc RDV de la promo) dont l'e-mail
// correspond à un opt-in Meta → UTM content de cet opt-in. Rdv pris avec un e-mail inconnu des opt-ins Meta = non rattaché.
function attachRdvToCreas(scope, rdv) {
  if (!scope || !rdv || !Array.isArray(rdv._emails)) return;
  // Par canal (tableau « Ventes & CA par canal ») : canal de l'opt-in de la promo portant le même e-mail.
  if (scope._emailChan && Array.isArray(scope.channels)) {
    const byChan = {}; let rc = 0;
    for (const em of rdv._emails) { const c = scope._emailChan[em]; if (c) { byChan[c] = (byChan[c] || 0) + 1; rc++; } }
    for (const c of scope.channels) c.rdv = byChan[c.name] || 0;
    scope.chanRdv = { rattaches: rc, total: rdv._emails.length };
  }
  if (!scope._emailCrea || !Array.isArray(scope.creas)) return;
  const byKey = {}; let rattaches = 0;
  for (const em of rdv._emails) { const k = scope._emailCrea[em]; if (k) { byKey[k] = (byKey[k] || 0) + 1; rattaches++; } }
  for (const j of scope.creas) {
    j.rdv = 0;
    for (const a of j.ads || []) { a.rdv = (a._keys || []).reduce((t, k) => t + (byKey[k] || 0), 0); j.rdv += a.rdv; }
  }
  scope.creasRdv = { rattaches, total: rdv._emails.length };
}

function promo1Scope() {
  const inscrits = PROMO1.inscrits;
  const caFac = PROMO1.channels.reduce((a, c) => a + c.fac, 0);
  const caEnc = PROMO1.channels.reduce((a, c) => a + c.enc, 0);
  const ventes = PROMO1.channels.reduce((a, c) => a + c.ventes, 0);
  const meta = PROMO1.channels.find((c) => c.name === "Paid Meta (ads)");
  return {
    fenetre: PROMO1.fenetre, liveDate: PROMO1.liveDate, spend: PROMO1.spend,
    inscrits, channels: PROMO1.channels, byDay: PROMO1.byDay,
    campaigns: PROMO1.campaigns, utmCasses: 0,
    kpis: {
      ventes, caFac, caEnc, refunds: 9,
      cpl: PROMO1.spend.acquisition / meta.ins,
      roasMeta: meta.fac / PROMO1.spend.total,
      roasBlended: caFac / PROMO1.spend.total,
      cac: PROMO1.spend.total / meta.ventes,
      conv: (ventes / inscrits) * 100,
    },
    notes: PROMO1.notes,
    fige: true,
  };
}

let _cache = { at: 0, data: null };
let _inflight = null; // reconstruction en cours (les requêtes concurrentes la partagent)
const _TTL = 60000;

module.exports = async (req, res) => {
  const user = auth.authFromRequest(req);
  if (!user) { res.statusCode = 401; res.setHeader("Content-Type", "application/json"); return res.end(JSON.stringify({ error: "unauthorized" })); }
  if (!auth.has(user.perms, "bootcamp")) { res.statusCode = 403; res.setHeader("Content-Type", "application/json"); return res.end(JSON.stringify({ error: "forbidden" })); }
  const only = (req.query && req.query.only) || require("url").parse(req.url, true).query.only;
  if (only === "webi-overlap") {
    res.setHeader("Content-Type", "application/json"); res.setHeader("Cache-Control", "no-store");
    try {
      const [w2, w3] = await Promise.all([
        airtableAll(T.optin, ["Email"], null, "Inscrits Webi 2"),
        airtableAll(T.optin, ["Email"], null, "Inscrits Webi 3"),
      ]);
      const set2 = new Set(w2.map((r) => lower(r.fields["Email"])).filter(Boolean));
      const uniq3 = new Set(w3.map((r) => lower(r.fields["Email"])).filter(Boolean));
      let overlap = 0; for (const e of uniq3) if (set2.has(e)) overlap++;
      res.statusCode = 200;
      return res.end(JSON.stringify({
        webi2_lignes: w2.length, webi2_uniques: set2.size,
        webi3_lignes: w3.length, webi3_uniques: uniq3.size,
        deja_inscrits_webi2: overlap, nouveaux_webi3: uniq3.size - overlap,
      }));
    } catch (e) { res.statusCode = 502; return res.end(JSON.stringify({ error: String(e.message || e) })); }
  }
  if (only === "p4-diag") {
    res.setHeader("Content-Type", "application/json"); res.setHeader("Cache-Control", "no-store");
    try {
      const rows = await airtableAll(T.optin, ["Email", "Created", "UTM Source", "UTM Medium", "UTM Campaign"], null, "Inscrits Webi 4");
      const emails = rows.map((r) => lower(r.fields["Email"]));
      const withEmail = emails.filter(Boolean);
      const uniq = new Set(withEmail);
      // distribution des utm_source (décodés) + mapping canal/organique
      const bySrc = {};
      for (const r of rows) {
        const rawSrc = decode(r.fields["UTM Source"]).trim();
        const s = lower(rawSrc);
        const e = bySrc[s] || (bySrc[s] = { source: rawSrc || "(vide)", n: 0, canal: chanFromSrc(rawSrc), organique: ORGANIC_CHAN[s] || null, mediums: {} });
        e.n++;
        const med = decode(r.fields["UTM Medium"]).trim() || "(vide)";
        e.mediums[med] = (e.mediums[med] || 0) + 1;
      }
      const srcList = Object.values(bySrc).sort((a, b) => b.n - a.n);
      // lignes mentionnant larcheveque/linkedin (source OU medium OU campaign)
      const hit = rows.filter((r) => /larchev|linkedin/i.test(decode(r.fields["UTM Source"]) + " " + decode(r.fields["UTM Medium"]) + " " + decode(r.fields["UTM Campaign"])))
        .map((r) => ({ source: decode(r.fields["UTM Source"]), medium: decode(r.fields["UTM Medium"]), campaign: decode(r.fields["UTM Campaign"]) }));
      const hitAgg = {};
      for (const h of hit) { const k = h.source + " | " + h.medium + " | " + h.campaign; hitAgg[k] = (hitAgg[k] || 0) + 1; }
      res.statusCode = 200;
      return res.end(JSON.stringify({
        lignes_vue: rows.length, emails_uniques: uniq.size, lignes_sans_email: rows.length - withEmail.length,
        doublons_email: withEmail.length - uniq.size,
        inscrits_dashboard: uniq.size + (rows.length - withEmail.length),
        sources: srcList,
        larcheveque_linkedin: { lignes: hit.length, detail: hitAgg },
      }, null, 2));
    } catch (e) { res.statusCode = 502; return res.end(JSON.stringify({ error: String(e.message || e) })); }
  }
  if (only === "p3-meta-signups") {
    res.setHeader("Content-Type", "application/json"); res.setHeader("Cache-Control", "no-store");
    try {
      const [optins, clients] = await Promise.all([
        airtableAll(T.optin, ["Email", "Created", "UTM Source"], null, "Inscrits Webi 3"),
        airtableAll(T.clients, ["Email", "UTM Source", "Statut Paiement", "Promo"], `TRIM(UPPER({Promo})) = 'PROMO 3'`),
      ]);
      const seen = new Map();
      for (const r of optins) { const em = lower(r.fields["Email"]); const key = em || r.id; if (!seen.has(key)) seen.set(key, r); }
      const emailChan = {}, emailCreated = {};
      for (const r of seen.values()) { const em = lower(r.fields["Email"]); if (!em) continue; emailChan[em] = chanFromSrc(r.fields["UTM Source"]); emailCreated[em] = norm(r.fields["Created"]).slice(0, 10); }
      const rows = [];
      for (const c of clients) {
        const st = norm(c.fields["Statut Paiement"]); if (st === "En attente" || st === "Échec") continue;
        const src = norm(c.fields["UTM Source"]), em = lower(c.fields["Email"]);
        const chan = src ? chanFromSrc(src) : (em && emailChan[em]) || "Direct / Site";
        if (chan !== "Paid Meta (ads)") continue;
        rows.push({ email: em, webiCreated: emailCreated[em] || null, statut: st });
      }
      const after = (d) => rows.filter((r) => r.webiCreated && r.webiCreated > d).length;
      const sansDate = rows.filter((r) => !r.webiCreated).length;
      res.statusCode = 200;
      return res.end(JSON.stringify({
        paid_meta_payes: rows.length,
        avec_date_webi: rows.length - sansDate, sans_date_webi: sansDate,
        apres_samedi_12_09: after("2026-09-12"), // inscription webi le 13/09 ou après
        apres_dimanche_13_09: after("2026-09-13"), // inscription webi le 14/09 ou après
        detail: rows.slice().sort((a, b) => String(a.webiCreated).localeCompare(String(b.webiCreated))),
      }));
    } catch (e) { res.statusCode = 502; return res.end(JSON.stringify({ error: String(e.message || e) })); }
  }
  try {
    if (!_cache.data || Date.now() - _cache.at > _TTL) {
      if (!_inflight) _inflight = (async () => {
        const [p2, p3, p4, p5, w5, r5, p6, w6, r6, p7, w7, r7] = await Promise.all([buildPromo2(), buildPromo3(), buildPromo4(), buildPromo5(), fetchWebiPresence(WEBI5_AC),
          fetchRdvSales(RDV5, `OR(TRIM(UPPER({Promo})) = 'PROMO 5', TRIM({Promo}) = 'WEBI 25/11/26')`),
          buildPromo6().catch((e) => ({ promoLabel: "PROMO 6", error: String(e.message || e), kpis: {}, channels: [], campaigns: [], organique: [], creas: [], byDay: [], notes: ["Promo 6 indisponible : " + String(e.message || e)] })),
          WEBI6_AC ? fetchWebiPresence(WEBI6_AC) : null,
          RDV6 ? fetchRdvSales(RDV6, P6_FILTER) : null,
          buildPromo7().catch((e) => ({ promoLabel: "PROMO 7", error: String(e.message || e), kpis: {}, channels: [], campaigns: [], organique: [], creas: [], byDay: [], notes: ["Promo 7 indisponible : " + String(e.message || e)] })),
          WEBI7_AC ? fetchWebiPresence(WEBI7_AC) : null,
          RDV7 ? fetchRdvSales(RDV7, P7_FILTER) : null]);
        p5.webi = { date: WEBI5_AC.date, ...w5 };
        p5.rdv = r5;
        if (w6) p6.webi = { date: WEBI6_AC.date, ...w6 };
        if (r6) p6.rdv = r6;
        if (w7) p7.webi = { date: WEBI7_AC.date, ...w7 };
        if (r7) p7.rdv = r7;
        attachRdvToCreas(p5, r5); attachRdvToCreas(p6, r6); attachRdvToCreas(p7, r7);
        return {
          generatedAt: new Date().toISOString(),
          colors: COLORS,
          promoOrder: ["PROMO 1", "PROMO 2", "PROMO 3", "PROMO 4", "PROMO 5", "PROMO 6", "PROMO 7"],
          scopes: { "PROMO 1": promo1Scope(), "PROMO 2": p2, "PROMO 3": p3, "PROMO 4": p4, "PROMO 5": p5, "PROMO 6": p6, "PROMO 7": p7 },
        };
      })().finally(() => { _inflight = null; });
      const data = await _inflight;
      // Résultat incomplet (vue d'inscrits en échec) : on le sert mais on ne le garde pas en cache.
      const incomplete = Object.values(data.scopes).some((x) => x && x.incomplete);
      _cache = { at: incomplete ? 0 : Date.now(), data };
    }
    res.statusCode = 200;
    res.setHeader("Content-Type", "application/json");
    res.setHeader("Cache-Control", "no-store");
    return res.end(JSON.stringify(_cache.data));
  } catch (e) {
    res.statusCode = 500;
    res.setHeader("Content-Type", "application/json");
    return res.end(JSON.stringify({ error: e.message }));
  }
};

// Export pour tests hors-ligne (p3-selftest) : n'altère pas le handler Vercel.
module.exports._test = { buildPromo3, buildPromo4, buildPromo5, buildPromo6, buildPromo7, buildPromo2, promo1Scope };
