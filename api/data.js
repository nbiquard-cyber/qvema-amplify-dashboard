// QVEMA Amplify — Live dashboard data API
// Aggregates Airtable (CRM) + Stripe (paiements) and returns JSON.
// Read-only. Auth via token cockpit (Authorization: Bearer) + permissions par vue.
const auth = require("./_auth.js");

const CONFIG = {
  airtableToken: process.env.AIRTABLE_TOKEN || "",
  airtableBase: process.env.AIRTABLE_BASE || "appUjhN2jh25MBAAl",
  stripeKey: process.env.STRIPE_KEY || "",
  password: process.env.DASHBOARD_PASSWORD || "",
};

// Airtable table ids
const T = {
  clients: "tblalRhenwmZZgenq", // Bootcamp
  connect: "tblRnZSfcOqww83ua", // Amplify connect (payeurs)
  candidatures: "tblRZz5ZmEMRymltB", // Candidatures Amplify Connect
  accueil: "tbl50HZE7JH2E24xv", // Accueil Bootcamp (onboarding : secteur d'activité)
};

// Stripe amount buckets (in cents / centimes)
const BOOTCAMP_1X = [129000, 99000, 149000, 139000]; // paiement 1 fois (1290€, ancien 990€, PROMO 2 = 1490€, offre PROMO 4 = 1390€)
const BOOTCAMP_4X = [32250, 46666, 37250, 27250]; // mensualité plan 4x (322,50€, ancien 466,66€, PROMO 2 = 372,50€ = 1490/4, offre PROMO 4 = 272,50€ = 1090/4)
const AMPLIFY = [100000]; // Amplify Connect (1000€) - jamais compté dans le bootcamp

// Libellés de promo saisis dans Airtable → promo du dashboard (l'option « PROMO 5 » a été renommée « WEBI 25/11/26 »).
const PROMO_ALIAS = { "WEBI 25/11/26": "PROMO 5", [(process.env.P6_PROMO_ALIAS || "WEBI 02/12/26").trim()]: "PROMO 6", [(process.env.P7_PROMO_ALIAS || "WEBI 09/12/26").trim()]: "PROMO 7" };
// Promos où un prélèvement SEPA « en cours » compte déjà comme un inscrit / une vente (décision du 06/12/2026).
const SEPA_EN_COURS_PROMOS = ["PROMO 5", "PROMO 6", "PROMO 7"];
// Airtable limite à 5 requêtes/s par base : le Pilotage charge plusieurs tables en parallèle (et d'autres
// onglets/jobs tapent la même base), d'où des 429 « RATE_LIMIT_REACHED » qui faisaient échouer toute la page.
// On plafonne les appels simultanés et on relance sur 429 / 5xx avec un délai croissant.
const AT_MAX = 4;
let _atActive = 0;
const _atQueue = [];
const _atSleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function atFetch(url, init) {
  if (_atActive >= AT_MAX) await new Promise((r) => _atQueue.push(r));
  _atActive++;
  try {
    for (let i = 0; ; i++) {
      const r = await fetch(url, init);
      if ((r.status === 429 || r.status >= 500) && i < 6) { await _atSleep(Math.min(8000, 600 * 2 ** i)); continue; }
      return r;
    }
  } finally {
    _atActive--;
    const next = _atQueue.shift();
    if (next) next();
  }
}
async function airtableAll(table, fields) {
  const out = [];
  let offset = null;
  do {
    const url = new URL(`https://api.airtable.com/v0/${CONFIG.airtableBase}/${table}`);
    url.searchParams.set("pageSize", "100");
    if (fields) fields.forEach((f) => url.searchParams.append("fields[]", f));
    if (offset) url.searchParams.set("offset", offset);
    const r = await atFetch(url, {
      headers: { Authorization: `Bearer ${CONFIG.airtableToken}` },
    });
    if (!r.ok) throw new Error(`Airtable ${table} ${r.status}: ${await r.text()}`);
    const j = await r.json();
    out.push(...j.records);
    offset = j.offset;
  } while (offset);
  for (const r of out) {
    const p = r.fields && typeof r.fields["Promo"] === "string" ? r.fields["Promo"].trim() : null;
    if (p && PROMO_ALIAS[p]) r.fields["Promo"] = PROMO_ALIAS[p];
  }
  return out;
}

async function stripeList(resource, params = {}) {
  const out = [];
  let startingAfter = null;
  do {
    const url = new URL(`https://api.stripe.com/v1/${resource}`);
    url.searchParams.set("limit", "100");
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    if (startingAfter) url.searchParams.set("starting_after", startingAfter);
    const r = await fetch(url, {
      headers: { Authorization: `Bearer ${CONFIG.stripeKey}` },
    });
    if (!r.ok) throw new Error(`Stripe ${resource} ${r.status}: ${await r.text()}`);
    const j = await r.json();
    out.push(...j.data);
    if (j.has_more && j.data.length) startingAfter = j.data[j.data.length - 1].id;
    else startingAfter = null;
  } while (startingAfter);
  return out;
}

function bucket(amount) {
  if (BOOTCAMP_1X.includes(amount)) return "b1x";
  if (BOOTCAMP_4X.includes(amount)) return "b4x";
  if (AMPLIFY.includes(amount)) return "amplify";
  return "other";
}

// --- Stockage partagé de l'agenda des lives (table "Agenda Lives", 1 enreg. Clé=store) ---
const AGENDA_TABLE = "tblyw8J0NEPRXQARb";
const AGENDA_WRITE_TOKEN = process.env.AIRTABLE_WRITE_TOKEN || CONFIG.airtableToken;
function readBody(req) {
  if (req.body && typeof req.body === "object") return Promise.resolve(req.body);
  return new Promise((resolve) => {
    let d = ""; req.on("data", (c) => (d += c));
    req.on("end", () => { try { resolve(JSON.parse(d || "{}")); } catch (e) { resolve({}); } });
    req.on("error", () => resolve({}));
  });
}
async function agendaRecord() {
  const url = "https://api.airtable.com/v0/" + CONFIG.airtableBase + "/" + AGENDA_TABLE +
    "?maxRecords=1&filterByFormula=" + encodeURIComponent("{Clé}='store'");
  const r = await fetch(url, { headers: { Authorization: "Bearer " + AGENDA_WRITE_TOKEN } });
  if (!r.ok) throw new Error("agenda read " + r.status);
  const j = await r.json();
  return (j.records && j.records[0]) || null;
}
function agendaEvents(rec) { try { return rec ? (JSON.parse(rec.fields.Data || "{}") || {}) : {}; } catch (e) { return {}; } }
async function agendaWrite(events, rec) {
  const fields = { "Clé": "store", Data: JSON.stringify(events), Updated: new Date().toISOString() };
  const base = "https://api.airtable.com/v0/" + CONFIG.airtableBase + "/" + AGENDA_TABLE;
  const opt = rec
    ? { url: base + "/" + rec.id, method: "PATCH", body: JSON.stringify({ fields }) }
    : { url: base, method: "POST", body: JSON.stringify({ records: [{ fields }] }) };
  const r = await fetch(opt.url, { method: opt.method, headers: { Authorization: "Bearer " + AGENDA_WRITE_TOKEN, "Content-Type": "application/json" }, body: opt.body });
  if (!r.ok) throw new Error("agenda write " + r.status + ": " + (await r.text()).slice(0, 150));
}

// --- Stockage du Rétroplanning de diffusion (table "Rétroplanning Amplify", 1 enreg. Clé=store) ---
const RETRO_TABLE = "tbl7sw24uJoCJp1N4";
async function retroRecord() {
  const url = "https://api.airtable.com/v0/" + CONFIG.airtableBase + "/" + RETRO_TABLE +
    "?maxRecords=1&filterByFormula=" + encodeURIComponent("{Clé}='store'");
  const r = await fetch(url, { headers: { Authorization: "Bearer " + AGENDA_WRITE_TOKEN } });
  if (!r.ok) throw new Error("retro read " + r.status);
  const j = await r.json();
  return (j.records && j.records[0]) || null;
}
function retroData(rec) { try { return rec ? (JSON.parse(rec.fields.Data || "{}") || {}) : {}; } catch (e) { return {}; } }
async function retroWrite(data, rec) {
  const fields = { "Clé": "store", Data: JSON.stringify(data), Updated: new Date().toISOString() };
  const base = "https://api.airtable.com/v0/" + CONFIG.airtableBase + "/" + RETRO_TABLE;
  const opt = rec
    ? { url: base + "/" + rec.id, method: "PATCH", body: JSON.stringify({ fields }) }
    : { url: base, method: "POST", body: JSON.stringify({ records: [{ fields }] }) };
  const r = await fetch(opt.url, { method: opt.method, headers: { Authorization: "Bearer " + AGENDA_WRITE_TOKEN, "Content-Type": "application/json" }, body: opt.body });
  if (!r.ok) throw new Error("retro write " + r.status + ": " + (await r.text()).slice(0, 150));
}

// --- Stockage du CRM Partenariats (table "Partners CRM", JSON) ---
// Un champ texte long Airtable est limité à 100 000 caractères : le JSON est découpé en morceaux
// stockés dans plusieurs enregistrements Clé = "store", "store#2", "store#3"… relus dans l'ordre.
const PARTNERS_TABLE = "tbl6VzJSI0MbLCUdt";
const PARTNERS_CHUNK = 90000;
const partnersKeyIdx = (k) => (k === "store" ? 1 : Number(String(k).split("#")[1]) || 0);
async function partnersRecord() {
  const url = "https://api.airtable.com/v0/" + CONFIG.airtableBase + "/" + PARTNERS_TABLE +
    "?filterByFormula=" + encodeURIComponent("OR({Clé}='store',FIND('store#',{Clé})=1)");
  const r = await fetch(url, { headers: { Authorization: "Bearer " + AGENDA_WRITE_TOKEN } });
  if (!r.ok) throw new Error("partners read " + r.status);
  const j = await r.json();
  const recs = (j.records || []).filter((x) => partnersKeyIdx(x.fields["Clé"]) > 0)
    .sort((x, y) => partnersKeyIdx(x.fields["Clé"]) - partnersKeyIdx(y.fields["Clé"]));
  return recs.length ? recs : null;
}
function partnersData(recs) {
  try { return recs ? (JSON.parse(recs.map((x) => x.fields.Data || "").join("") || "{}") || {}) : {}; } catch (e) { return {}; }
}
async function partnersWrite(data, recs) {
  const json = JSON.stringify(data);
  const parts = [];
  for (let i = 0; i < json.length; i += PARTNERS_CHUNK) parts.push(json.slice(i, i + PARTNERS_CHUNK));
  if (!parts.length) parts.push("{}");
  const base = "https://api.airtable.com/v0/" + CONFIG.airtableBase + "/" + PARTNERS_TABLE;
  const byIdx = {}; for (const x of recs || []) byIdx[partnersKeyIdx(x.fields["Clé"])] = x;
  const maxIdx = Math.max(parts.length, ...Object.keys(byIdx).map(Number));
  const now = new Date().toISOString();
  for (let i = 1; i <= maxIdx; i++) {
    const fields = { "Clé": i === 1 ? "store" : "store#" + i, Data: parts[i - 1] || "", Updated: now };
    const ex = byIdx[i];
    if (!ex && !parts[i - 1]) continue;
    const opt = ex
      ? { url: base + "/" + ex.id, method: "PATCH", body: JSON.stringify({ fields }) }
      : { url: base, method: "POST", body: JSON.stringify({ records: [{ fields }] }) };
    const r = await fetch(opt.url, { method: opt.method, headers: { Authorization: "Bearer " + AGENDA_WRITE_TOKEN, "Content-Type": "application/json" }, body: opt.body });
    if (!r.ok) throw new Error("partners write " + r.status + ": " + (await r.text()).slice(0, 150));
  }
}

// --- Démographie : département (code postal) -> région française ---
// La feuille Clients n'a pas de champ Région : on le déduit du code postal.
const REGION_BY_DEPT = (() => {
  const map = {};
  const src = {
    "Auvergne-Rhône-Alpes": "01 03 07 15 26 38 42 43 63 69 73 74",
    "Bourgogne-Franche-Comté": "21 25 39 58 70 71 89 90",
    "Bretagne": "22 29 35 56",
    "Centre-Val de Loire": "18 28 36 37 41 45",
    "Corse": "20 2A 2B",
    "Grand Est": "08 10 51 52 54 55 57 67 68 88",
    "Hauts-de-France": "02 59 60 62 80",
    "Île-de-France": "75 77 78 91 92 93 94 95",
    "Normandie": "14 27 50 61 76",
    "Nouvelle-Aquitaine": "16 17 19 23 24 33 40 47 64 79 86 87",
    "Occitanie": "09 11 12 30 31 32 34 46 48 65 66 81 82",
    "Pays de la Loire": "44 49 53 72 85",
    "Provence-Alpes-Côte d'Azur": "04 05 06 13 83 84",
  };
  for (const [region, depts] of Object.entries(src))
    for (const d of depts.split(" ")) map[d] = region;
  return map;
})();

function regionFromFields(f) {
  const pays = (f["Pays"] || "").toString().trim();
  if (pays && !/^(france|fr)$/i.test(pays)) return "Étranger";
  const cp = (f["Code postal"] || "").toString().trim().replace(/\s+/g, "");
  if (!cp) return "Non renseigné";
  const d2 = cp.slice(0, 2);
  if (d2 === "97" || d2 === "98") return "Outre-Mer"; // DOM-TOM
  return REGION_BY_DEPT[d2] || "Non renseigné";
}

// Centroïdes (lng, lat) des départements métropolitains + Corse — pour la carte Amplify.
const DEPT_CENTROIDS = {"10":[4.161,48.305],"11":[2.414,43.103],"12":[2.679,44.281],"13":[5.086,43.543],"14":[-0.362,49.1],"15":[2.669,45.051],"16":[0.203,45.719],"17":[-0.654,45.766],"18":[2.491,47.066],"19":[1.878,45.357],"21":[4.773,47.426],"22":[-2.865,48.44],"23":[2.018,46.091],"24":[0.741,45.105],"25":[6.363,47.166],"26":[5.164,44.679],"27":[0.996,49.114],"28":[1.37,48.388],"29":[-4.057,48.261],"30":[4.18,43.994],"31":[1.175,43.359],"32":[0.453,43.693],"33":[-0.583,44.839],"34":[3.369,43.579],"35":[-1.634,48.151],"36":[1.576,46.778],"37":[0.691,47.258],"38":[5.574,45.264],"39":[5.697,46.729],"40":[-0.784,43.966],"41":[1.428,47.617],"42":[4.165,45.728],"43":[3.806,45.128],"44":[-1.679,47.363],"45":[2.344,47.912],"46":[1.606,44.625],"47":[0.461,44.368],"48":[3.5,44.517],"49":[-0.559,47.39],"50":[-1.329,49.081],"51":[4.239,48.95],"52":[5.226,48.11],"53":[-0.657,48.147],"54":[6.162,48.788],"55":[5.381,48.991],"56":[-2.804,47.855],"57":[6.661,49.038],"58":[3.504,47.116],"59":[3.216,50.449],"60":[2.425,49.41],"61":[0.128,48.623],"62":[2.289,50.493],"63":[3.14,45.726],"64":[-0.758,43.257],"65":[0.166,43.051],"66":[2.521,42.599],"67":[7.552,48.671],"68":[7.274,47.859],"69":[4.641,45.871],"70":[6.087,47.641],"71":[4.543,46.645],"72":[0.223,47.995],"73":[6.443,45.478],"74":[6.428,46.035],"75":[2.343,48.857],"76":[1.027,49.655],"77":[2.934,48.627],"78":[1.841,48.815],"79":[-0.318,46.557],"80":[2.276,49.958],"81":[2.166,43.786],"82":[1.282,44.086],"83":[6.244,43.444],"84":[5.185,43.994],"85":[-1.288,46.673],"86":[0.459,46.565],"87":[1.235,45.892],"88":[6.38,48.196],"89":[3.563,47.841],"90":[6.929,47.632],"91":[2.243,48.523],"92":[2.246,48.848],"93":[2.478,48.918],"94":[2.469,48.777],"95":[2.131,49.083],"01":[5.349,46.1],"02":[3.559,49.561],"03":[3.188,46.394],"04":[6.245,44.106],"05":[6.265,44.664],"06":[7.116,43.938],"2A":[8.987,41.864],"2B":[9.206,42.395],"07":[4.426,44.753],"08":[4.641,49.616],"09":[1.504,42.921]};

// Répartition par région + points carte (par département) pour une liste Amplify.
function computeAmplifyGeo(list) {
  const regions = {};
  const byDept = {};
  let horsCarte = 0;
  const titlecase = (s) =>
    s.toLowerCase().replace(/(^|[\s\-'])([a-zà-ÿ])/g, (m, a, b) => a + b.toUpperCase());
  for (const c of list) {
    const rg = regionFromFields(c.fields);
    regions[rg] = (regions[rg] || 0) + 1;
    const pays = (c.fields["Pays"] || "").toString().trim();
    const cp = (c.fields["Code postal"] || "").toString().trim().replace(/\s+/g, "");
    const ville = (c.fields["Ville"] || "").toString().trim().replace(/\s+/g, " ");
    if ((pays && !/^(fr|france)$/i.test(pays)) || !cp) { horsCarte++; continue; }
    let dept = cp.slice(0, 2);
    if (dept === "20") dept = parseInt(cp, 10) < 20200 ? "2A" : "2B";
    const cen = DEPT_CENTROIDS[dept];
    if (!cen) { horsCarte++; continue; } // Outre-mer / inconnu : pas sur la carte métropole
    const e = byDept[dept] || (byDept[dept] = { dept, lng: cen[0], lat: cen[1], count: 0, region: REGION_BY_DEPT[dept] || rg, villes: {} });
    e.count++;
    if (ville) { const v = titlecase(ville); e.villes[v] = (e.villes[v] || 0) + 1; }
  }
  const points = Object.values(byDept).map((p) => ({
    dept: p.dept, lat: p.lat, lng: p.lng, count: p.count, region: p.region,
    villes: Object.keys(p.villes).sort((a, b) => p.villes[b] - p.villes[a]).slice(0, 6),
  }));
  return { regions, map: { points, horsCarte, total: list.length } };
}

// Répartition H/F, âge moyen (+ tranches) et régions pour une liste de clients.
function computeDemographics(list) {
  let Homme = 0, Femme = 0, nonRenseigne = 0;
  const ages = [];
  const tranches = { "< 30 ans": 0, "30–39 ans": 0, "40–49 ans": 0, "50–59 ans": 0, "60 ans et +": 0 };
  const regions = {};
  for (const c of list) {
    const sx = (c.fields["Sexe"] || "").toString().trim();
    if (sx === "Homme") Homme++;
    else if (sx === "Femme") Femme++;
    else nonRenseigne++;

    const age = Number(c.fields["Age"]);
    if (Number.isFinite(age) && age > 0 && age < 120) {
      ages.push(age);
      if (age < 30) tranches["< 30 ans"]++;
      else if (age < 40) tranches["30–39 ans"]++;
      else if (age < 50) tranches["40–49 ans"]++;
      else if (age < 60) tranches["50–59 ans"]++;
      else tranches["60 ans et +"]++;
    }

    const rg = regionFromFields(c.fields);
    regions[rg] = (regions[rg] || 0) + 1;
  }
  const ageMoyen = ages.length
    ? Math.round((ages.reduce((a, b) => a + b, 0) / ages.length) * 10) / 10
    : null;
  return {
    effectif: list.length,
    genre: { Homme, Femme, nonRenseigne },
    age: {
      moyen: ageMoyen,
      renseignes: ages.length,
      min: ages.length ? Math.min(...ages) : null,
      max: ages.length ? Math.max(...ages) : null,
      tranches,
    },
    regions,
  };
}

// Cache mémoire court (instance chaude) : évite de ré-agréger Airtable + Stripe
// à chaque appel rapproché. Non partagé entre instances, mais absorbe les rafales.
let _cache = { at: 0, data: null };
const _CACHE_TTL = 60000;

module.exports = async (req, res) => {
  const user = auth.authFromRequest(req);
  if (!user) {
    res.statusCode = 401;
    res.setHeader("Content-Type", "application/json");
    return res.end(JSON.stringify({ error: "unauthorized" }));
  }
  // Sous-routes hébergées sur /api/data (limite Hobby : pas de nouvelle fonction serverless).
  const only = (req.query && req.query.only) || require("url").parse(req.url, true).query.only;
  // ?fresh=1 : force le recalcul (bypass du cache chaud de 60 s) — bouton « Rafraîchir ».
  const fresh = !!((req.query && req.query.fresh) || require("url").parse(req.url, true).query.fresh);

  // POST : crée/MET À JOUR un live (brouillon) dans Circle depuis l'agenda. Accès agenda/bootcamp/amplify.
  if (req.method === "POST" && (only === "create-live-draft" || only === "update-live-draft")) {
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    if (!auth.has(user.perms, "agenda") && !auth.has(user.perms, "bootcamp") && !auth.has(user.perms, "amplify")) {
      res.statusCode = 403;
      return res.end(JSON.stringify({ ok: false, error: "forbidden" }));
    }
    try {
      const body = await readBody(req);
      const circle = require("./_circle.js");
      const r = only === "update-live-draft" ? await circle.updateLiveDraft(body) : await circle.createLiveDraft(body);
      res.statusCode = 200;
      return res.end(JSON.stringify(r));
    } catch (e) {
      res.statusCode = 502;
      return res.end(JSON.stringify({ ok: false, error: String((e && e.message) || e) }));
    }
  }

  // Agenda des lives — stockage PARTAGÉ (lecture/écriture). Accès : agenda, bootcamp ou amplify.
  if (only === "agenda-events" || only === "agenda-save" || only === "agenda-delete" || only === "agenda-set-all") {
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    if (!auth.has(user.perms, "agenda") && !auth.has(user.perms, "bootcamp") && !auth.has(user.perms, "amplify")) {
      res.statusCode = 403; return res.end(JSON.stringify({ ok: false, error: "forbidden" }));
    }
    try {
      const rec = await agendaRecord();
      if (req.method !== "POST" && only === "agenda-events") {
        res.statusCode = 200;
        return res.end(JSON.stringify({ ok: true, events: agendaEvents(rec), seeded: !!rec }));
      }
      const body = await readBody(req);
      let events = agendaEvents(rec);
      if (only === "agenda-set-all") { events = (body.events && typeof body.events === "object") ? body.events : {}; }
      else if (only === "agenda-save") { const ev = body.event; if (!ev || ev.id == null) throw new Error("event.id requis"); events[ev.id] = ev; }
      else if (only === "agenda-delete") { if (body.id != null) delete events[body.id]; }
      else { throw new Error("action agenda invalide"); }
      await agendaWrite(events, rec);
      res.statusCode = 200;
      return res.end(JSON.stringify({ ok: true, count: Object.keys(events).length }));
    } catch (e) {
      res.statusCode = 502; return res.end(JSON.stringify({ ok: false, error: String((e && e.message) || e) }));
    }
  }

  // CRM Partenariats de marque — stockage JSON partagé (lecture + écriture complète du CRM).
  // Accès dédié : permission "partners" (ou Admin), indépendant de Bootcamp/Amplify.
  if (only === "partners" || only === "partners-save") {
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    if (!auth.has(user.perms, "partners")) {
      res.statusCode = 403; return res.end(JSON.stringify({ ok: false, error: "forbidden" }));
    }
    try {
      const rec = await partnersRecord();
      if (req.method !== "POST" && only === "partners") {
        const d = partnersData(rec);
        const arr = (k) => (Array.isArray(d[k]) ? d[k] : []);
        res.statusCode = 200;
        return res.end(JSON.stringify({
          ok: true, seeded: !!rec,
          companies: arr("companies"), contacts: arr("contacts"), opportunities: arr("opportunities"),
          activities: arr("activities"), notes: arr("notes"), formats: arr("formats"),
          stages: Array.isArray(d.stages) ? d.stages : null,
          partnershipTypes: Array.isArray(d.partnershipTypes) ? d.partnershipTypes : null,
        }));
      }
      const body = await readBody(req);
      const A = (k) => (Array.isArray(body[k]) ? body[k] : []);
      const data = {
        companies: A("companies"), contacts: A("contacts"), opportunities: A("opportunities"),
        activities: A("activities"), notes: A("notes"),
        // Catalogue des formats : un client qui n'envoie pas la clé (onglet ouvert avant la mise à jour) ne l'efface pas.
        formats: Array.isArray(body.formats) ? body.formats : (Array.isArray(partnersData(rec).formats) ? partnersData(rec).formats : []),
      };
      if (Array.isArray(body.stages)) data.stages = body.stages;
      if (Array.isArray(body.partnershipTypes)) data.partnershipTypes = body.partnershipTypes;
      await partnersWrite(data, rec);
      res.statusCode = 200;
      return res.end(JSON.stringify({ ok: true, counts: { companies: data.companies.length, opportunities: data.opportunities.length } }));
    } catch (e) {
      res.statusCode = 502;
      return res.end(JSON.stringify({ ok: false, error: String((e && e.message) || e) }));
    }
  }

  // Liste des utilisateurs du cockpit (nom + email des actifs), pour affecter un
  // « responsable interne » dans le CRM Partenariats. Accessible à tout utilisateur connecté
  // ayant accès au CRM (partners) ou au business — jamais de mot de passe renvoyé.
  if (only === "cockpit-users") {
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    if (!auth.has(user.perms, "partners") && !auth.has(user.perms, "bootcamp") && !auth.has(user.perms, "amplify")) {
      res.statusCode = 403; return res.end(JSON.stringify({ ok: false, error: "forbidden" }));
    }
    try {
      const users = await auth.fetchUsers();
      const out = users.filter((u) => u.actif && (u.name || u.email)).map((u) => ({ name: u.name || "", email: u.email || "" }));
      out.sort((a, b) => (a.name || a.email).localeCompare(b.name || b.email, "fr"));
      res.statusCode = 200;
      return res.end(JSON.stringify({ ok: true, users: out }));
    } catch (e) {
      res.statusCode = 502;
      return res.end(JSON.stringify({ ok: false, error: String((e && e.message) || e) }));
    }
  }

  // Accès aux données business (toutes les autres routes) : nécessite Bootcamp ou Amplify (ou Admin).
  // Exception : l'accès "stats" (page Stats apprenants / démographie) ouvre UNIQUEMENT la route
  // principale (payload par défaut, filtré plus bas) et only=progression — PAS les diagnostics
  // financiers (mensualites, charges, find-charge, etc.), qui restent réservés à bootcamp/amplify.
  const statsAllowedHere = auth.has(user.perms, "stats") && (!only || only === "progression");
  if (!auth.has(user.perms, "bootcamp") && !auth.has(user.perms, "amplify") && !statsAllowedHere) {
    res.statusCode = 403;
    res.setHeader("Content-Type", "application/json");
    return res.end(JSON.stringify({ error: "forbidden" }));
  }

  // DIAGNOSTIC Stripe (lecture seule) : retrouve un client par e-mail, ses cartes et abonnements.
  if (only === "stripe-customer") {
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    try {
      const email = (req.query && req.query.email) || require("url").parse(req.url, true).query.email;
      if (!email) throw new Error("email requis");
      const sget = async (path) => {
        const r = await fetch("https://api.stripe.com/v1/" + path, { headers: { Authorization: `Bearer ${CONFIG.stripeKey}` } });
        const j = await r.json();
        if (!r.ok) throw new Error("Stripe " + path.split("?")[0] + " " + r.status + ": " + JSON.stringify(j.error || j));
        return j;
      };
      const custs = (await sget("customers?email=" + encodeURIComponent(email) + "&limit=10")).data || [];
      const out = [];
      const pmInfo = (p) => ({ id: p.id, type: p.type, brand: p.card && p.card.brand, last4: p.card && p.card.last4, exp: p.card ? (p.card.exp_month + "/" + p.card.exp_year) : null });
      for (const c of custs) {
        const defPmId = (c.invoice_settings && c.invoice_settings.default_payment_method) || null;
        const pmsAll = (await sget("customers/" + c.id + "/payment_methods?limit=20")).data || [];
        let defPm = null; if (defPmId) { try { defPm = await sget("payment_methods/" + defPmId); } catch (_) {} }
        const subs = (await sget("subscriptions?customer=" + c.id + "&status=all&limit=25")).data || [];
        out.push({
          id: c.id, email: c.email, name: c.name, created: c.created, currency: c.currency,
          defaultPaymentMethod: defPmId,
          defaultPaymentMethodDetail: defPm ? pmInfo(defPm) : null,
          defaultSource: c.default_source || null,
          allPaymentMethods: pmsAll.map(pmInfo),
          subscriptions: subs.map((s) => { let prod = null; try { prod = s.items.data[0].price.product; } catch (_) {} return { id: s.id, status: s.status, product: prod, cancel_at_period_end: s.cancel_at_period_end, current_period_end: s.current_period_end, default_payment_method: s.default_payment_method, latest_invoice: s.latest_invoice }; }),
        });
      }
      res.statusCode = 200;
      return res.end(JSON.stringify({ email, count: custs.length, customers: out }, null, 2));
    } catch (e) {
      res.statusCode = 502;
      return res.end(JSON.stringify({ error: String((e && e.message) || e) }));
    }
  }

  // DIAGNOSTIC (lecture seule) : retrouve les charges d'un montant donné à une date donnée (e-mails).
  if (only === "find-charge") {
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    try {
      const q = require("url").parse(req.url, true).query;
      const cents = Math.round(parseFloat(q.amount || "0") * 100);
      const day = (q.date || "").slice(0, 10);
      const charges = await stripeList("charges");
      const out = charges.filter((c) => {
        const d = new Date((c.created || 0) * 1000).toISOString().slice(0, 10);
        return (!cents || c.amount === cents) && (!day || d === day);
      }).map((c) => ({
        date: new Date((c.created || 0) * 1000).toISOString().slice(0, 16).replace("T", " "),
        amount: c.amount / 100, status: c.status, paid: !!c.paid,
        billing_email: (c.billing_details && c.billing_details.email) || null,
        receipt_email: c.receipt_email || null, customer: c.customer || null,
        desc: c.description || "",
      }));
      res.statusCode = 200;
      return res.end(JSON.stringify({ count: out.length, charges: out }, null, 2));
    } catch (e) { res.statusCode = 502; return res.end(JSON.stringify({ error: String((e && e.message) || e) })); }
  }

  // DIAGNOSTIC (lecture seule) : regroupe tous les paiements Stripe réussis par description + montant.
  if (only === "charges-scan") {
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    try {
      const charges = await stripeList("charges");
      const g = {};
      for (const c of charges) {
        if (c.status !== "succeeded" || !c.paid) continue;
        const desc = ((c.description || "(sans description)")).toString().trim();
        const amt = Math.round(c.amount) / 100;
        const key = desc + " @@ " + amt;
        const e = g[key] || (g[key] = { desc, amount: amt, count: 0, netTotal: 0 });
        e.count++; e.netTotal += Math.round(c.amount - (c.amount_refunded || 0)) / 100;
      }
      const rows = Object.values(g).sort((a, b) => b.netTotal - a.netTotal);
      res.statusCode = 200;
      return res.end(JSON.stringify({ groupes: rows.length, rows }, null, 2));
    } catch (e) {
      res.statusCode = 502;
      return res.end(JSON.stringify({ error: String((e && e.message) || e) }));
    }
  }

  // DIAGNOSTIC Stripe (lecture seule) : TVA d'un client (factures + taux) + taux de taxe du compte.
  if (only === "stripe-tax") {
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    try {
      const email = (req.query && req.query.email) || require("url").parse(req.url, true).query.email;
      if (!email) throw new Error("email requis");
      const sget = async (path) => {
        const r = await fetch("https://api.stripe.com/v1/" + path, { headers: { Authorization: `Bearer ${CONFIG.stripeKey}` } });
        const j = await r.json();
        if (!r.ok) throw new Error("Stripe " + path.split("?")[0] + " " + r.status + ": " + JSON.stringify(j.error || j));
        return j;
      };
      const custs = (await sget("customers?email=" + encodeURIComponent(email) + "&limit=5")).data || [];
      const out = [];
      for (const c of custs) {
        const invs = (await sget("invoices?customer=" + c.id + "&limit=12")).data || [];
        let taxIds = []; try { taxIds = ((await sget("customers/" + c.id + "/tax_ids?limit=5")).data || []).map((t) => ({ type: t.type, value: t.value })); } catch (_) {}
        out.push({
          id: c.id, email: c.email, name: c.name,
          address: c.address, taxLocation: c.tax && c.tax.location, tax_ids: taxIds,
          invoices: invs.map((inv) => ({
            number: inv.number, created: inv.created, status: inv.status,
            subtotal: (inv.subtotal || 0) / 100, tax: (inv.tax || 0) / 100, total: (inv.total || 0) / 100,
            autoTax: inv.automatic_tax && inv.automatic_tax.status,
            taxAmounts: (inv.total_tax_amounts || []).map((t) => ({ amount: t.amount / 100, inclusive: t.inclusive, rate: t.tax_rate })),
            defaultTaxRates: (inv.default_tax_rates || []).map((r) => (r && r.id) || r),
          })),
        });
      }
      const rates = (await sget("tax_rates?limit=100")).data || [];
      let taxSettings = null, taxRegs = [];
      try { taxSettings = await sget("tax/settings"); } catch (e) { taxSettings = { error: String(e.message || e) }; }
      try { taxRegs = (await sget("tax/registrations?limit=100&status=all")).data || []; } catch (e) { taxRegs = [{ error: String(e.message || e) }]; }
      res.statusCode = 200;
      return res.end(JSON.stringify({
        email, customers: out,
        accountTaxRates: rates.map((r) => ({ id: r.id, display_name: r.display_name, percentage: r.percentage, inclusive: r.inclusive, country: r.country, state: r.state, jurisdiction: r.jurisdiction, tax_type: r.tax_type, active: r.active })),
        taxSettings: taxSettings && !taxSettings.error ? { status: taxSettings.status, defaults: taxSettings.defaults, head_office: taxSettings.head_office } : taxSettings,
        taxRegistrations: taxRegs.map((r) => r.error ? r : ({ id: r.id, country: r.country, status: r.status, active_from: r.active_from, type: (r.country_options && Object.keys(r.country_options)) || null })),
      }, null, 2));
    } catch (e) {
      res.statusCode = 502;
      return res.end(JSON.stringify({ error: String((e && e.message) || e) }));
    }
  }

  // DIAGNOSTIC (lecture seule) : clients d'une promo par statut et par jour de 1er paiement
  // (statuts confondus, remboursés inclus). ?only=promo-day&promo=PROMO%203&day=2026-09-16
  if (only === "promo-day") {
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    try {
      const q = require("url").parse(req.url, true).query;
      const promo = String(q.promo || "").trim().toUpperCase(), day = String(q.day || "").trim();
      const clients = await airtableAll(T.clients, ["Promo", "Statut Paiement", "Date Paiement"]);
      const parStatut = {}, parJour = {};
      for (const c of clients) {
        if (String(c.fields["Promo"] || "").trim().toUpperCase() !== promo) continue;
        const st = String(c.fields["Statut Paiement"] || "(vide)").trim();
        const d = String(c.fields["Date Paiement"] || "").slice(0, 10) || "(sans date)";
        (parJour[d] = parJour[d] || {})[st] = (parJour[d][st] || 0) + 1;
        if (d === day) parStatut[st] = (parStatut[st] || 0) + 1;
      }
      res.statusCode = 200;
      return res.end(JSON.stringify({ promo, day, total: Object.values(parStatut).reduce((a, b) => a + b, 0), parStatut, parJour }, null, 2));
    } catch (e) { res.statusCode = 502; return res.end(JSON.stringify({ error: String((e && e.message) || e) })); }
  }

  // DIAGNOSTIC (lecture seule) : participants d'une promo (Payé/OFFERT, défaut PROMO 3) n'ayant pas rempli le formulaire Accueil.
  if (only === "p3-accueil-missing" || only === "accueil-missing") {
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    try {
      const norm = (s) => (s || "").toString().trim();
      const lower = (s) => norm(s).toLowerCase();
      const promoQ = (((req.url || "").match(/[?&]promo=([^&]+)/) || [])[1] || "PROMO 3");
      const promoWanted = decodeURIComponent(promoQ.replace(/\+/g, " ")).trim().toUpperCase();
      const isP3 = (v) => norm(v).toUpperCase() === promoWanted;
      const nameKey = (p, n) => [p, n].map((x) => String(x || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "")).filter(Boolean).sort().join("|");
      const [clients, accueil] = await Promise.all([
        airtableAll(T.clients, ["Email", "Promo", "Statut Paiement", "Prénom", "Nom", "Date de naissance", "Age"]),
        airtableAll(T.accueil, ["Adresse mail", "Promo", "Prénom", "Nom", "Date de naissance"]),
      ]);
      const accEmails = new Set(), accNames = new Set(), accDob = {};
      for (const a of accueil) {
        if (!isP3(a.fields["Promo"])) continue;
        const e = lower(a.fields["Adresse mail"]); if (e) { accEmails.add(e); if (a.fields["Date de naissance"]) accDob[e] = a.fields["Date de naissance"]; }
        const k = nameKey(a.fields["Prénom"], a.fields["Nom"]); if (k) accNames.add(k);
      }
      const participants = clients.filter((c) => isP3(c.fields["Promo"]) && ["Payé", "OFFERT"].includes(norm(c.fields["Statut Paiement"])));
      const missing = [], nameOnly = [];
      for (const c of participants) {
        const e = lower(c.fields["Email"]);
        const k = nameKey(c.fields["Prénom"], c.fields["Nom"]);
        const row = { email: norm(c.fields["Email"]), nom: (norm(c.fields["Prénom"]) + " " + norm(c.fields["Nom"])).trim() };
        if (e && accEmails.has(e)) continue;               // a rempli (match e-mail)
        if (k && accNames.has(k)) { nameOnly.push(row); continue; } // rempli mais e-mail différent (typo)
        missing.push(row);
      }
      res.statusCode = 200;
      return res.end(JSON.stringify({
        promo: promoWanted, participants: participants.length, remplis: participants.length - missing.length - nameOnly.length,
        manquants: missing.length, missing,
        remplisAvecEmailDifferent: nameOnly,
        emailsCCI: missing.map((r) => r.email).join("; "),
        // Contrôle âge : participants ayant rempli Accueil -> DOB Accueil / DOB + Age Clients
        ages: participants.filter((c) => accEmails.has(lower(c.fields["Email"]))).map((c) => ({
          email: norm(c.fields["Email"]), statut: norm(c.fields["Statut Paiement"]),
          dobAccueil: accDob[lower(c.fields["Email"])] || null,
          dobClients: c.fields["Date de naissance"] || null, age: c.fields["Age"] ?? null,
        })),
      }, null, 2));
    } catch (e) {
      res.statusCode = 502;
      return res.end(JSON.stringify({ error: String((e && e.message) || e) }));
    }
  }

  // DIAGNOSTIC (lecture seule) : mode de paiement 1x/4x par client Promo 3 (source Stripe) + plan de MAJ.
  if (only === "p3-modes" || only === "modes") {
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    try {
      const norm = (s) => (s || "").toString().trim();
      const lower = (s) => norm(s).toLowerCase();
      const [clients, charges] = await Promise.all([
        airtableAll(T.clients, ["Email", "Promo", "Mode de paiement", "Prénom", "Nom", "Email paiement"]),
        stripeList("charges"),
      ]);
      const promoWanted = decodeURIComponent(((((req.url || "").match(/[?&]promo=([^&]+)/) || [])[1]) || "PROMO 3").replace(/\+/g, " ")).trim().toUpperCase();
      const p3 = clients.filter((c) => norm(c.fields["Promo"]).toUpperCase() === promoWanted);
      const INST = BOOTCAMP_4X, FULL = BOOTCAMP_1X;
      const chargeEmail = (c) => lower((c.billing_details && c.billing_details.email) || c.receipt_email || "");
      const byEmail = {};
      for (const c of charges) {
        const em = chargeEmail(c); if (!em) continue;
        if (!(c.status === "succeeded" && c.paid)) continue;
        const b = byEmail[em] || (byEmail[em] = { full: 0, inst: 0 });
        if (FULL.includes(c.amount)) b.full++; else if (INST.includes(c.amount)) b.inst++;
        (b.amounts || (b.amounts = [])).push(c.amount / 100);
      }
      const plan = p3.map((c) => {
        const emails = [lower(c.fields["Email"]), lower(c.fields["Email paiement"])].filter(Boolean);
        let full = 0, inst = 0;
        const amounts = [];
        for (const e of emails) { const b = byEmail[e]; if (b) { full += b.full; inst += b.inst; amounts.push(...(b.amounts || [])); } }
        const computed = full > 0 ? "1x" : (inst > 0 ? "4x" : "?");
        const cur = norm(c.fields["Mode de paiement"]) || null;
        return { id: c.id, nom: (norm(c.fields["Prénom"]) + " " + norm(c.fields["Nom"])).trim(), email: emails[0] || "", current: cur, computed, full, inst, conflict: full > 0 && inst > 0, amounts, needsUpdate: computed !== "?" && !(full > 0 && inst > 0) && cur !== computed };
      });
      res.statusCode = 200;
      return res.end(JSON.stringify({ count: plan.length, plan }));
    } catch (e) {
      res.statusCode = 502;
      return res.end(JSON.stringify({ error: String((e && e.message) || e) }));
    }
  }

  // Rétroplanning de diffusion — stockage éditable depuis le dashboard (lecture + écriture).
  if (only === "retro" || only === "retro-save") {
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    try {
      const rec = await retroRecord();
      if (req.method !== "POST" && only === "retro") {
        const d = retroData(rec);
        res.statusCode = 200;
        return res.end(JSON.stringify({ ok: true, rows: d.rows || null, textes: d.textes || null, seeded: !!rec }));
      }
      const body = await readBody(req);
      const data = { rows: Array.isArray(body.rows) ? body.rows : [], textes: (body.textes && typeof body.textes === "object") ? body.textes : {} };
      await retroWrite(data, rec);
      res.statusCode = 200;
      return res.end(JSON.stringify({ ok: true, count: data.rows.length }));
    } catch (e) {
      res.statusCode = 502;
      return res.end(JSON.stringify({ ok: false, error: String((e && e.message) || e) }));
    }
  }

  if (only === "progression") {
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    try {
      // Population = inscrits PAYÉS (table Clients, hors tests), rapprochés de Circle par e-mail.
      const normP = (s) => (s || "").toString().trim();
      const cl = await airtableAll(T.clients, ["Email", "Email paiement", "Promo", "Statut Paiement"]);
      const paid = cl
        .filter((c) => normP(c.fields["Statut Paiement"]) === "Payé" && !/test/i.test(normP(c.fields["Promo"])))
        .map((c) => ({
          promo: normP(c.fields["Promo"]) || "Sans promo",
          emails: [c.fields["Email"], c.fields["Email paiement"]].map((e) => normP(e).toLowerCase()).filter(Boolean),
        }));
      const prog = await require("./_circle.js").progression(paid);
      res.statusCode = 200;
      return res.end(JSON.stringify(prog));
    } catch (e) {
      res.statusCode = 502;
      return res.end(JSON.stringify({ ok: false, error: String((e && e.message) || e) }));
    }
  }

  // Diagnostic : tous les paiements Stripe d'un email. ?only=charges&email=...
  if (only === "charges") {
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    try {
      const norm = (s) => (s || "").toString().trim();
      const lower = (s) => norm(s).toLowerCase();
      const q = lower((req.query && req.query.email) || require("url").parse(req.url, true).query.email);
      if (!q) { res.statusCode = 400; return res.end(JSON.stringify({ ok: false, error: "email requis" })); }
      const charges = await stripeList("charges");
      const chargeEmail = (c) => lower((c.billing_details && c.billing_details.email) || c.receipt_email || "");
      const mine = charges.filter((c) => chargeEmail(c) === q).map((c) => ({
        date: new Date((c.created || 0) * 1000).toISOString().slice(0, 10),
        montant: c.amount / 100, status: c.status, paid: !!c.paid,
        rembourse: (c.amount_refunded || 0) / 100, desc: c.description || "",
      })).sort((a, b) => (a.date < b.date ? -1 : 1));
      const net = mine.filter((c) => c.status === "succeeded" && c.paid).reduce((s, c) => s + (c.montant - c.rembourse), 0);
      res.statusCode = 200;
      return res.end(JSON.stringify({ ok: true, email: q, count: mine.length, totalNetPaye: Math.round(net * 100) / 100, charges: mine }));
    } catch (e) {
      res.statusCode = 502;
      return res.end(JSON.stringify({ ok: false, error: String((e && e.message) || e) }));
    }
  }

  // Diagnostic mensualités : croise la liste Airtable d'une promo (payés) avec Stripe,
  // échéance par échéance, pour vérifier la 2e mensualité des payeurs 4x. ?only=mensualites&promo=PROMO%202
  if (only === "mensualites") {
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    try {
      const norm = (s) => (s || "").toString().trim();
      const lower = (s) => norm(s).toLowerCase();
      const promoWanted = ((req.query && req.query.promo) || require("url").parse(req.url, true).query.promo || "PROMO 2").toUpperCase();
      const [clients, charges] = await Promise.all([
        airtableAll(T.clients, ["Promo", "Statut Paiement", "Email", "Prénom", "Nom"]),
        stripeList("charges"),
      ]);
      const wanted = clients.filter((c) => norm(c.fields["Promo"]).toUpperCase() === promoWanted && norm(c.fields["Statut Paiement"]) === "Payé");
      const chargeEmail = (c) => lower((c.billing_details && c.billing_details.email) || c.receipt_email || "");
      const INST = BOOTCAMP_4X, FULL = BOOTCAMP_1X; // mensualités 4x (toutes promos) / paiements 1x
      const byEmail = {};
      for (const c of charges) {
        const em = chargeEmail(c); if (!em) continue;
        const b = byEmail[em] || (byEmail[em] = { paid: [], failed: [], oneShot: false });
        const ok = c.status === "succeeded" && c.paid;
        if (ok) b.firstOk = Math.min(b.firstOk == null ? Infinity : b.firstOk, (c.created || 0) * 1000); // 1ère charge réussie (INST ou 1x) = date d'inscription
        if (INST.includes(c.amount)) { if (ok) b.paid.push((c.created || 0) * 1000); else if (c.status === "failed") b.failed.push((c.created || 0) * 1000); }
        else if (FULL.includes(c.amount) && ok) b.oneShot = true;
      }
      const NOW = Date.now(), DAY = 86400000, MONTH = 30.44 * DAY, GRACE = 7 * DAY;
      const d = (ts) => (ts ? new Date(ts).toISOString().slice(0, 10) : null);
      const echuesOf = (first) => { let e = 0; for (let k = 0; k < 4; k++) if (first + k * MONTH + GRACE <= NOW) e++; return e; };
      const rows = wanted.map((c) => {
        const em = lower(c.fields["Email"]);
        const b = byEmail[em] || { paid: [], failed: [], oneShot: false };
        const inst = b.paid.slice().sort((a, z) => a - z);
        const n = inst.length, first = inst[0] || null;
        const echues = first ? echuesOf(first) : 0;
        return {
          nom: (norm(c.fields["Prénom"]) + " " + norm(c.fields["Nom"])).trim(), email: em,
          mode: b.oneShot ? "1x" : (n ? "4x" : "?"),
          paye: n, dates: inst.map(d), echues, retard: Math.max(0, echues - n),
          troisiemePayee: n >= 3, troisiemeDate: d(inst[2] || null),
          troisiemeDue: first ? first + 2 * MONTH + GRACE <= NOW : false,
          failedAttempts: b.failed.length, lastFailed: d(b.failed.slice().sort((a, z) => z - a)[0] || null),
          signup: d(b.firstOk != null && isFinite(b.firstOk) ? b.firstOk : null),
        };
      });
      const four = rows.filter((r) => r.mode === "4x");
      const cnt = { 1: 0, 2: 0, 3: 0, 4: 0 };
      four.forEach((r) => { const k = Math.min(4, r.paye) || 1; cnt[k] = (cnt[k] || 0) + 1; });
      const out = {
        ok: true, promo: promoWanted, totalPayes: wanted.length,
        quatreFois: four.length, unFois: rows.filter((r) => r.mode === "1x").length,
        sansMatchStripe: rows.filter((r) => r.mode === "?").map((r) => ({ nom: r.nom, email: r.email })),
        repartitionMensualitesPayees: cnt,
        troisiemePayeeCount: four.filter((r) => r.troisiemePayee).length,
        troisiemeDueNonPayee: four.filter((r) => !r.troisiemePayee && r.troisiemeDue),
        enRetardCalendaire: four.filter((r) => r.retard > 0),
        withFailedAttempts: four.filter((r) => r.failedAttempts > 0),
        rows: rows,
      };
      res.statusCode = 200;
      return res.end(JSON.stringify(out));
    } catch (e) {
      res.statusCode = 502;
      return res.end(JSON.stringify({ ok: false, error: String((e && e.message) || e) }));
    }
  }

  try {
    // Cache chaud : réponse quasi instantanée si les données ont < 60 s (sauf ?fresh=1).
    if (_cache.data && Date.now() - _cache.at < _CACHE_TTL && !fresh) {
      const out = { ..._cache.data };
      if (!auth.has(user.perms, "bootcamp")) delete out.bootcamp;
      if (!auth.has(user.perms, "amplify")) delete out.amplify;
      res.statusCode = 200;
      res.setHeader("Content-Type", "application/json");
      res.setHeader("Cache-Control", "no-store");
      return res.end(JSON.stringify(out));
    }

    // ---------- AIRTABLE ----------
    const [clientsRaw, connect, candidatures, accueilRaw] = await Promise.all([
      airtableAll(T.clients, ["Promo", "Montant", "Statut Paiement", "Produit", "Date Paiement", "Email", "Email paiement", "Mensualités hors Stripe", "Sexe", "Age", "Code postal", "Pays", "Région", "Mode de paiement", "Prénom", "Nom", "Canal de vente", "Paywall", "Moyen de paiement", "URL checkout"]),
      airtableAll(T.connect, ["Email", "Nom complet", "Montant", "Statut Paiement", "Date Paiement", "Mode Paiement", "Saison QVEMA", "Statut Membre", "Code postal", "Ville", "Pays", "Notes"]),
      airtableAll(T.candidatures, ["Statut Candidature", "Statut Membre", "Mode de paiement", "Date Candidature", "Sous-cercle d'intérêt", "Saison"]),
      airtableAll(T.accueil, ["Promo", "Secteur d'activité", "Stade d'avancement", "Région", "Adresse mail", "Horodatage", "Sexe"]),
    ]);

    const norm = (s) => (s || "").toString().trim();
    const lower = (s) => norm(s).toLowerCase();
    const promoOf = (c) => norm(c.fields["Promo"]) || "Sans promo";

    // Exclusion des TESTS INTERNES (Promo contenant "test") : ne doivent jamais
    // apparaître ni fausser les stats (inscrits, CA, démographie, secteurs/stades…).
    const isTestInterne = (rec) => /test/i.test(norm(rec.fields["Promo"]));
    const clients = clientsRaw.filter((c) => !isTestInterne(c));
    const accueil = accueilRaw.filter((a) => !isTestInterne(a));

    // ----- Bootcamp (Clients) -----
    // Inscrits = « Payé », + « Prélèvement en cours » (SEPA pas encore encaissé) pour les promos 5, 6 et 7.
    const isInscrit = (c) => { const st = norm(c.fields["Statut Paiement"]); return st === "Payé" || (st === "Prélèvement en cours" && SEPA_EN_COURS_PROMOS.includes(promoOf(c))); };
    const bcPaid = clients.filter(isInscrit);
    // Nombre d'échéances d'un plan : 2x / 3x lus dans « Mode de paiement » ; sinon 4 (comportement historique 1x/4x inchangé).
    const nbEcheances = (c) => { const m = /^([23])x$/i.exec(norm(c.fields["Mode de paiement"])); return m ? Number(m[1]) : 4; };

    // byPromo (comparatif global : inscrits + CA généré par promo)
    const byPromo = {};
    for (const c of bcPaid) {
      const p = promoOf(c);
      const m = Number(c.fields["Montant"]) || 0;
      byPromo[p] = byPromo[p] || { count: 0, montant: 0 };
      byPromo[p].count++;
      byPromo[p].montant += m;
    }

    // Remboursements (global + par promo)
    const refunds = clients.filter((c) => norm(c.fields["Statut Paiement"]) === "Remboursé");
    const caRembourse = refunds.reduce((a, c) => a + (Number(c.fields["Montant"]) || 0), 0);
    const refundByPromo = {};
    for (const c of refunds) {
      const p = promoOf(c);
      const m = Number(c.fields["Montant"]) || 0;
      refundByPromo[p] = refundByPromo[p] || { count: 0, montant: 0 };
      refundByPromo[p].count++;
      refundByPromo[p].montant += m;
    }

    // Statuts de paiement par promo + global
    const statutGlobal = {};
    const statutByPromo = {};
    for (const c of clients) {
      const s = norm(c.fields["Statut Paiement"]) || "Inconnu";
      const p = promoOf(c);
      statutGlobal[s] = (statutGlobal[s] || 0) + 1;
      statutByPromo[p] = statutByPromo[p] || {};
      statutByPromo[p][s] = (statutByPromo[p][s] || 0) + 1;
    }

    // Emails d'un client : l'email d'inscription + l'éventuel "Email paiement" (alias Stripe).
    // Permet de rattacher un paiement Stripe fait avec un email différent (nom, promo, impayés).
    const emailsOf = (c) => [lower(c.fields["Email"]), lower(c.fields["Email paiement"])].filter(Boolean);
    // email -> promo (parmi les inscrits payés) pour attribuer les paiements Stripe
    const emailToPromo = {};
    for (const c of bcPaid) { for (const em of emailsOf(c)) emailToPromo[em] = promoOf(c); }
    // email -> promo pour TOUS les clients (dont remboursés) : attribution des refunds Stripe
    const emailToPromoAll = {};
    for (const c of clients) { for (const em of emailsOf(c)) emailToPromoAll[em] = promoOf(c); }

    // ----- Amplify Connect (payeurs Airtable) -----
    const acMembers = connect;
    const acCaAirtable = acMembers.reduce((a, c) => a + (Number(c.fields["Montant"]) || 0), 0);
    // Deux populations (champ "Statut Membre") : alumni de l'émission QVEMA (payants) / alumni du Bootcamp (inscrits, 1er paiement en 2027 : pas encore de CA).
    const isAcBootcamp = (c) => /bootcamp/i.test(norm(c.fields["Statut Membre"]));
    const acQvema = acMembers.filter((c) => !isAcBootcamp(c));
    const acBootcamp = acMembers.filter(isAcBootcamp);
    const acPayants = acMembers.filter((c) => (Number(c.fields["Montant"]) || 0) > 0);
    // Promo Bootcamp d'un alumni : fiche Clients (par e-mail), sinon la mention "PROMO N" des Notes.
    const acBootcampByPromo = {};
    for (const c of acBootcamp) {
      const em = lower(c.fields["Email"]);
      const cl = clients.find((x) => emailsOf(x).includes(em));
      const m = norm(c.fields["Notes"]).match(/PROMO\s*(\d+)/i);
      const p = cl ? promoOf(cl).toUpperCase() : (m ? "PROMO " + m[1] : "Promo inconnue");
      acBootcampByPromo[p] = (acBootcampByPromo[p] || 0) + 1;
    }
    const acBySaison = {};
    const acByMode = {};
    for (const c of acQvema) {
      // "Saison 6" / "S4" -> "6" / "4" (saisie libre)
      const s = norm(c.fields["Saison QVEMA"]).replace(/^(saison|s)\s*/i, "") || "—";
      const mode = norm(c.fields["Mode Paiement"]) || "—";
      acBySaison[s] = (acBySaison[s] || 0) + 1;
      acByMode[mode] = (acByMode[mode] || 0) + 1;
    }
    const candByStatut = {};
    const candByMode = {};
    const candBySousCercle = {};
    for (const c of candidatures) {
      const s = norm(c.fields["Statut Candidature"]) || "—";
      const mode = norm(c.fields["Mode de paiement"]) || "—";
      const sc = norm(c.fields["Sous-cercle d'intérêt"]) || "—";
      candByStatut[s] = (candByStatut[s] || 0) + 1;
      candByMode[mode] = (candByMode[mode] || 0) + 1;
      candBySousCercle[sc] = (candBySousCercle[sc] || 0) + 1;
    }

    // ---------- STRIPE ----------
    let stripeOk = true;
    let stripeError = null;
    let charges = [];
    let subs = [];
    try {
      [charges, subs] = await Promise.all([
        stripeList("charges"),
        stripeList("subscriptions", { status: "all" }),
      ]);
    } catch (e) {
      stripeOk = false;
      stripeError = e.message;
    }

    const succeeded = charges.filter((c) => c.status === "succeeded" && c.paid);
    const chargeEmail = (c) => lower((c.billing_details && c.billing_details.email) || c.receipt_email || "");

    // Attribution des paiements bootcamp (par promo via e-mail) + set des payeurs 4x
    let caEncGlobal = 0;
    let instGlobal = 0; // nb de mensualités 4x encaissées
    const caEncByPromo = {};
    const instByPromo = {};
    const instByEmail = {}; // email -> { count, amount(cts), last(ms) } pour les impayés
    const emails4x = new Set();
    // Montant RÉELLEMENT remboursé (Stripe amount_refunded), pas la valeur du contrat.
    let refundEncGlobal = 0;
    const refundEncByPromo = {};
    for (const c of succeeded) {
      const b = bucket(c.amount);
      if (b !== "b1x" && b !== "b4x") continue; // Amplify & autres exclus du bootcamp
      const em = chargeEmail(c);
      const promo = em && emailToPromo[em] ? emailToPromo[em] : null;
      // NB : le CA encaissé n'est PLUS cumulé ici. L'ancien calcul n'additionnait que les
      // montants b1x/b4x standards : il excluait les SOLDES payés en une fois ("Solde
      // Bootcamp…", bucket "other") et les virements hors Stripe, d'où un "reste à encaisser"
      // surévalué. Il est désormais recalculé de façon robuste juste après cette boucle.
      if (b === "b4x") {
        instGlobal++;
        if (em) emails4x.add(em);
        if (promo) instByPromo[promo] = (instByPromo[promo] || 0) + 1;
        // Suivi par personne pour le calcul des impayés (recouvrement).
        if (em) {
          const ie = (instByEmail[em] = instByEmail[em] || { count: 0, amount: c.amount, first: Infinity, last: 0, refunded: false });
          ie.count++; ie.amount = c.amount;
          if ((c.amount_refunded || 0) > 0) ie.refunded = true; // mensualité remboursée => pas un impayé
          const cr = (c.created || 0) * 1000;
          if (cr > ie.last) ie.last = cr;
          if (cr && cr < ie.first) ie.first = cr;
        }
      }
      // Refund réel (une ou plusieurs mensualités selon le cas)
      const refd = (c.amount_refunded || 0) / 100;
      if (refd > 0) {
        refundEncGlobal += refd;
        const rp = em && emailToPromoAll[em] ? emailToPromoAll[em] : null;
        if (rp) refundEncByPromo[rp] = (refundEncByPromo[rp] || 0) + refd;
      }
    }

    // Tentatives de mensualité 4x ÉCHOUÉES dans Stripe (par email, la plus récente).
    const lastFailedByEmail = {};
    for (const c of charges) {
      if (c.status === "failed" && bucket(c.amount) === "b4x") {
        const em = chargeEmail(c);
        if (em) { const ts = (c.created || 0) * 1000; if (ts > (lastFailedByEmail[em] || 0)) lastFailedByEmail[em] = ts; }
      }
    }
    // Total net encaissé par email sur le bootcamp (mensualités + solde payé en une fois, ex.
    // "Solde Bootcamp…"), hors produit Amplify (1000€) : sert à détecter les plans 4x SOLDÉS.
    const bcNetByEmail = {};
    // Dernier paiement bootcamp RÉUSSI par e-mail (n'importe quel montant : mensualité, solde,
    // ou demi-mensualité d'un arrangement). Sert à lever le flag « échec » quand un paiement a
    // réussi après l'échec, même si ce n'est pas une mensualité standard de 322,50/372,50 €.
    const lastPaidBcByEmail = {};
    for (const c of succeeded) {
      if (bucket(c.amount) === "amplify") continue;
      const em = chargeEmail(c);
      if (!em) continue;
      bcNetByEmail[em] = (bcNetByEmail[em] || 0) + (c.amount - (c.amount_refunded || 0)) / 100;
      const cr = (c.created || 0) * 1000;
      if (cr > (lastPaidBcByEmail[em] || 0)) lastPaidBcByEmail[em] = cr;
    }

    // --- CA ENCAISSÉ (robuste) : tout l'argent réellement encaissé sur le Bootcamp =
    //     mensualités 4x + paiements 1x + SOLDES payés en une fois ("Solde Bootcamp…",
    //     bucket "other"), net des remboursements. Hors produit Amplify (1000€) et hors
    //     Coaching (réinjecté séparément par buildScope via coach.ca, sinon double compte).
    //     Rattachement à la promo par e-mail d'inscription OU "Email paiement" (emailToPromoAll),
    //     ce qui récupère les paiements faits sous une carte/e-mail pro distinct.
    const encByEmail = {}; // e-mail (rattaché à un Payé) -> net encaissé Stripe : sert au détail par canal / par sales
    for (const c of succeeded) {
      if (bucket(c.amount) === "amplify") continue;
      if (/coaching/i.test(c.description || "")) continue;
      const em = chargeEmail(c);
      // Rattaché à un client PAYÉ (e-mail d'inscription OU "Email paiement", via emailToPromo
      // qui n'indexe que les Payés) : symétrie avec le CA généré, qui ne compte que les Payés.
      // Les paiements non rattachés à un Payé (statut Remboursé/En attente/Échec, ou e-mail
      // tiers inconnu de la fiche) sont exclus — sinon le CA encaissé dépasse le généré.
      const promo = em && emailToPromo[em] ? emailToPromo[em] : null;
      if (!promo) continue;
      const net = (c.amount - (c.amount_refunded || 0)) / 100;
      caEncGlobal += net;
      caEncByPromo[promo] = (caEncByPromo[promo] || 0) + net;
      encByEmail[em] = (encByEmail[em] || 0) + net;
    }
    // Mensualités réglées HORS Stripe (virements), clients PAYÉS uniquement : argent encaissé,
    // compté dans le CA encaissé (mensualité = Montant du contrat / 4). Symétrique du crédit
    // déjà appliqué aux impayés.
    for (const c of bcPaid) {
      const n = Number(c.fields["Mensualités hors Stripe"]) || 0;
      if (n <= 0) continue;
      const mens = (Number(c.fields["Montant"]) || 0) / nbEcheances(c);
      if (mens <= 0) continue;
      const add = n * mens;
      const promo = promoOf(c);
      caEncGlobal += add;
      if (promo) caEncByPromo[promo] = (caEncByPromo[promo] || 0) + add;
    }

    // ----- Impayés (recouvrement) : payeurs 4x en retard sur l'échéancier OU dont une
    // mensualité a échoué dans Stripe (tentative échouée après le dernier paiement réussi).
    // Les remboursés sont exclus. Montant impayé = échéances non réglées x montant mensuel.
    const nameByEmail = {};
    for (const c of clients) { const nm = (norm(c.fields["Prénom"]) + " " + norm(c.fields["Nom"])).trim(); for (const e of emailsOf(c)) nameByEmail[e] = nm; }
    const refundedSet = new Set();
    for (const c of refunds) { for (const e of emailsOf(c)) refundedSet.add(e); }
    // Mensualités payées HORS Stripe (virement…) — ajoutées au décompte Stripe pour les impayés.
    const manualByEmail = {};
    for (const c of clients) { const n = Number(c.fields["Mensualités hors Stripe"]) || 0; if (n > 0) for (const e of emailsOf(c)) manualByEmail[e] = n; }
    // Fusion des paiements faits sous un "Email paiement" DIFFÉRENT de l'e-mail d'inscription
    // (ex. carte pro / e-mail de facturation distinct). On rapatrie les mensualités de l'alias
    // dans l'e-mail principal pour ne pas scinder un même apprenant en deux (impayés faussés).
    for (const c of clients) {
      const primary = lower(c.fields["Email"]), alias = lower(c.fields["Email paiement"]);
      if (!primary || !alias || alias === primary) continue;
      const a = instByEmail[alias]; if (!a) continue;
      const p = (instByEmail[primary] = instByEmail[primary] || { count: 0, amount: a.amount, first: Infinity, last: 0, refunded: false });
      p.count += a.count; p.amount = a.amount || p.amount;
      p.first = Math.min(p.first, a.first); p.last = Math.max(p.last, a.last);
      p.refunded = p.refunded || a.refunded;
      delete instByEmail[alias];
    }
    const NOW = Date.now(), DAY = 86400000, MONTH = 30.44 * DAY, GRACE = 7 * DAY;
    const impayesByPromo = {}, impayesAll = [];
    for (const e in instByEmail) {
      const info = instByEmail[e];
      if (refundedSet.has(e) || info.refunded) continue; // remboursé => pas un impayé
      const manual = manualByEmail[e] || 0; // mensualités réglées HORS Stripe (virement)
      const paye = info.count + manual;      // décompte effectif = Stripe + hors Stripe
      if (paye >= 4) continue; // plan 4x soldé (4 mensualités)
      // Solde payé en une fois (Stripe) : total net encaissé >= mensualité × 4 (tolérance 1€) => à jour.
      if ((bcNetByEmail[e] || 0) >= (info.amount / 100) * 4 - 1) continue;
      const first = isFinite(info.first) ? info.first : info.last;
      // Mensualités DÉJÀ ÉCHUES : 1 à la souscription puis 1 par mois CALENDAIRE (dates réelles,
      // pas d'approximation 30,44j). Comparaison au niveau du JOUR (indépendante de l'heure) :
      // une échéance compte comme due dès que son jour est passé (hier ou avant). On ne flague
      // donc pas le jour même du prélèvement, mais une échéance passée non réglée n'est plus
      // masquée par une tolérance de 7j.
      const today0 = new Date(NOW); today0.setHours(0, 0, 0, 0); const todayMs = today0.getTime();
      let echues = 0;
      for (let k = 0; k < 4; k++) {
        const due = new Date(first); due.setMonth(due.getMonth() + k); due.setHours(0, 0, 0, 0);
        if (due.getTime() < todayMs) echues++;
      }
      let retard = Math.max(0, echues - paye); // échéances passées non réglées (calendrier)
      // Échec Stripe : tentative échouée APRÈS le dernier paiement réussi. On ne le force QUE si
      // rien n'a été réglé depuis — ni hors Stripe (virement), ni via un paiement Stripe réussi
      // ultérieur (même une demi-mensualité d'un arrangement : la charge a résolu l'échec).
      const lf = lastFailedByEmail[e] || 0;
      const lastPaid = Math.max(info.last || 0, lastPaidBcByEmail[e] || 0);
      const echecStripe = lf > lastPaid;
      const flagEchec = echecStripe && manual === 0;
      if (flagEchec) retard = Math.max(retard, 1);
      if (retard < 1) continue; // à jour : aucune échéance due non réglée, aucun échec non résolu
      // Reste RÉELLEMENT dû = contrat (mensualité × 4) − argent encaissé (Stripe net + hors Stripe).
      // Plafonne le montant impayé : un paiement partiel (ex. demi-mensualité) réduit l'impayé
      // sans jamais afficher plus que ce qui reste à payer. (Sous-estimer l'encaissé ne fait que
      // laisser le montant = échéances×mensualité : jamais de réduction erronée.)
      const contractTotal = (info.amount / 100) * 4;
      const encaisse = (bcNetByEmail[e] || 0) + manual * (info.amount / 100);
      const reste = Math.round((contractTotal - encaisse) * 100) / 100;
      if (reste <= 1 && !flagEchec) continue; // soldé (tolérance 1 €) et aucun échec non résolu
      const montant = Math.min(retard * (info.amount / 100), Math.max(0, reste));
      const dernierPaiementMs = lastPaid || info.last || 0;
      const perso = {
        email: e, nom: nameByEmail[e] || "", promo: emailToPromoAll[e] || "Sans promo",
        paye, echues: Math.max(echues, paye + (flagEchec ? 1 : 0)), retard,
        mensualite: Math.round((info.amount / 100) * 100) / 100,
        montant: Math.round(montant * 100) / 100,
        dernierPaiement: dernierPaiementMs ? new Date(dernierPaiementMs).toISOString().slice(0, 10) : null,
        echecStripe: flagEchec, dernierEchec: flagEchec ? new Date(lf).toISOString().slice(0, 10) : null,
      };
      (impayesByPromo[perso.promo] = impayesByPromo[perso.promo] || []).push(perso);
      impayesAll.push(perso);
    }
    const impayeScope = (list) => {
      const arr = (list || []).slice().sort((a, b) => b.montant - a.montant);
      return { count: arr.length, montant: Math.round(arr.reduce((s, x) => s + x.montant, 0) * 100) / 100, personnes: arr };
    };

    // Santé des abonnements bootcamp (global)
    const subProduct = (s) => { try { return s.items.data[0].price.product; } catch (_) { return null; } };
    const BOOTCAMP_PRODUCTS = ["prod_UZ1KUTItSVpKvk", "prod_UVLeGAeB6HXrRD"];
    const bcSubs = subs.filter((s) => BOOTCAMP_PRODUCTS.includes(subProduct(s)));
    const bcSubsByStatus = {};
    for (const s of bcSubs) bcSubsByStatus[s.status] = (bcSubsByStatus[s.status] || 0) + 1;

    // --- Coaching individuel (produit additionnel) : paiements Stripe dont la description
    //     contient "coaching". Compté PAR PERSONNE (e-mail unique), CA = somme nette encaissée.
    //     Rattaché à la promo de l'acheteur (via e-mail) ; ajouté au CA généré ET encaissé.
    const coachEmailsG = new Set(), coachEmailsByPromo = {};
    let coachCaG = 0; const coachCaByPromo = {};
    for (const c of succeeded) {
      if (!/coaching/i.test(c.description || "")) continue;
      const net = (c.amount - (c.amount_refunded || 0)) / 100;
      const em = chargeEmail(c);
      const promo = (em && emailToPromoAll[em]) || "Sans promo";
      coachCaG += net; if (em) coachEmailsG.add(em);
      coachCaByPromo[promo] = (coachCaByPromo[promo] || 0) + net;
      (coachEmailsByPromo[promo] = coachEmailsByPromo[promo] || new Set()); if (em) coachEmailsByPromo[promo].add(em);
    }
    const coachGlobal = { count: coachEmailsG.size, ca: Math.round(coachCaG * 100) / 100 };
    const coachByPromo = {};
    for (const p of Object.keys(coachCaByPromo)) coachByPromo[p] = { count: (coachEmailsByPromo[p] || new Set()).size, ca: Math.round(coachCaByPromo[p] * 100) / 100 };
    // Cohérence du comparatif « CA généré par promo » : on y ajoute aussi le coaching.
    for (const p of Object.keys(coachByPromo)) if (byPromo[p]) byPromo[p].montant += coachByPromo[p].ca;

    // Construit un objet d'indicateurs pour une liste d'inscrits payés
    const buildScope = (list, caEnc, installments, statutCounts, coach) => {
      coach = coach || { count: 0, ca: 0 };
      let caGenere = 0;
      const byDay = {};
      let nb4x = 0;
      for (const c of list) {
        caGenere += Number(c.fields["Montant"]) || 0;
        const d = c.fields["Date Paiement"];
        if (d) { const day = d.slice(0, 10); byDay[day] = (byDay[day] || 0) + 1; }
        // 4x/1x : on se base sur le champ Airtable "Mode de paiement" (1x / 4x).
        // Fallback sur les charges Stripe (emails4x) uniquement quand le mode n'est
        // pas renseigné (ex. promos où le champ n'est pas encore saisi), pour ne pas
        // casser leur décompte historique.
        const mode = norm(c.fields["Mode de paiement"]).toLowerCase();
        const em = lower(c.fields["Email"]);
        const is4x = mode === "4x" ? true : mode === "1x" ? false : (em && emails4x.has(em));
        if (is4x) nb4x++;
      }
      const nb1x = Math.max(0, list.length - nb4x);
      // Modes 1x/2x/3x/4x (champ Airtable, repli historique 4x/1x via Stripe) + mensualité moyenne = Montant réel / nb d'échéances.
      const modes = { "1x": { count: 0, total: 0 }, "2x": { count: 0, total: 0 }, "3x": { count: 0, total: 0 }, "4x": { count: 0, total: 0 } };
      const moyens = {};
      for (const c of list) {
        const raw = norm(c.fields["Mode de paiement"]).toLowerCase();
        const em = lower(c.fields["Email"]);
        const k = modes[raw] ? raw : (em && emails4x.has(em) ? "4x" : "1x");
        modes[k].count++; modes[k].total += Number(c.fields["Montant"]) || 0;
        const mo = norm(c.fields["Moyen de paiement"]) || "Non renseigné";
        moyens[mo] = (moyens[mo] || 0) + 1;
      }
      const modesOut = {};
      for (const [k, v] of Object.entries(modes)) {
        const n = Number(k[0]);
        modesOut[k] = { count: v.count, mensualite: v.count ? Math.round((v.total / v.count / n) * 100) / 100 : null };
      }
      const caGenTot = caGenere + coach.ca;        // coaching ajouté au CA généré
      const caEncTot = caEnc + coach.ca;           // et au CA encaissé (payé en 1 fois)
      return {
        totalInscrits: list.length,
        caGenere: Math.round(caGenTot * 100) / 100,
        caEncaisse: stripeOk ? Math.round(caEncTot * 100) / 100 : null,
        caRestantAEncaisser: stripeOk ? Math.round((caGenTot - caEncTot) * 100) / 100 : null,
        coaching: coach,                            // { count, ca } — produit Coaching individuel
        paiement: { un_fois: nb1x, quatre_fois: nb4x, installments_collectees: installments, modes: modesOut, moyens },
        statutCounts,
        byDay,
        demographics: computeDemographics(list),
      };
    };

    // Secteur d'activité (source : Accueil Bootcamp) — global + par promo.
    // La promo Accueil ("Promo 1") est normalisée en MAJ pour matcher les scopes ("PROMO 1").
    const secteurGlobal = {};
    const secteurByPromo = {};
    const stadeGlobal = {};
    const stadeByPromo = {};
    // Une réponse par apprenant payé : formulaire le plus récent par e-mail, rattaché à la promo du client
    // (les doublons de formulaire et les répondants non inscrits ne sont pas comptés).
    const accLatest = new Map();
    for (const a of accueil) {
      const em = lower(a.fields["Adresse mail"]); if (!em) continue;
      const prev = accLatest.get(em);
      if (!prev || norm(a.fields["Horodatage"]) > norm(prev.fields["Horodatage"])) accLatest.set(em, a);
    }
    const accPaid = [];
    for (const c of bcPaid) {
      const a = accLatest.get(lower(c.fields["Email"])) || accLatest.get(lower(c.fields["Email paiement"]));
      if (a) accPaid.push({ fields: { ...a.fields, Promo: promoOf(c) } });
    }
    for (const a of accPaid) {
      const p = norm(a.fields["Promo"]).toUpperCase();
      const sec = norm(a.fields["Secteur d'activité"]);
      if (sec) {
        secteurGlobal[sec] = (secteurGlobal[sec] || 0) + 1;
        secteurByPromo[p] = secteurByPromo[p] || {};
        secteurByPromo[p][sec] = (secteurByPromo[p][sec] || 0) + 1;
      }
      const st = norm(a.fields["Stade d'avancement"]);
      if (st) {
        stadeGlobal[st] = (stadeGlobal[st] || 0) + 1;
        stadeByPromo[p] = stadeByPromo[p] || {};
        stadeByPromo[p][st] = (stadeByPromo[p][st] || 0) + 1;
      }
    }

    // Accueil dédupliqué par e-mail (formulaire le plus récent) : source Sexe + Région par apprenant.
    const accByEmail = new Map();
    for (const a of accueil) {
      const em = lower(a.fields["Adresse mail"]); if (!em) continue;
      const ts = norm(a.fields["Horodatage"]);
      const prev = accByEmail.get(em);
      if (!prev || ts > prev.ts) accByEmail.set(em, { region: norm(a.fields["Région"]), sexe: norm(a.fields["Sexe"]), ts });
    }
    // Genre + régions d'une liste d'apprenants via Accueil (repli sur les champs Clients ; défaut "Non renseigné").
    const demoFromAccueil = (list) => {
      let Homme = 0, Femme = 0, nonRenseigne = 0; const regions = {};
      for (const c of list) {
        const em = lower(c.fields["Email"]); const acc = em && accByEmail.get(em);
        const sx = (acc && acc.sexe) || norm(c.fields["Sexe"]);
        if (sx === "Homme") Homme++; else if (sx === "Femme") Femme++; else nonRenseigne++;
        const rg = (acc && acc.region) || regionFromFields(c.fields) || "Non renseigné";
        regions[rg] = (regions[rg] || 0) + 1;
      }
      return { genre: { Homme, Femme, nonRenseigne }, regions };
    };

    // Région par apprenant : Accueil (formulaire) -> code postal Clients -> adresse de facturation Stripe.
    // Libellés harmonisés (PACA, DOM-TOM… -> noms officiels) pour que toutes les sources s'additionnent.
    const canonRegion = (r) => {
      const k = norm(r).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z]/g, "");
      if (!k) return "";
      const MAP = { paca: "Provence-Alpes-Côte d'Azur", provencealpescotedazur: "Provence-Alpes-Côte d'Azur", domtom: "Outre-Mer", outremer: "Outre-Mer", drom: "Outre-Mer", dromcom: "Outre-Mer",
        iledefrance: "Île-de-France", idf: "Île-de-France", auvergnerhonealpes: "Auvergne-Rhône-Alpes", bourgognefranchecomte: "Bourgogne-Franche-Comté", bretagne: "Bretagne",
        centrevaldeloire: "Centre-Val de Loire", corse: "Corse", grandest: "Grand Est", hautsdefrance: "Hauts-de-France", normandie: "Normandie", nouvelleaquitaine: "Nouvelle-Aquitaine",
        occitanie: "Occitanie", paysdelaloire: "Pays de la Loire", etranger: "Étranger", national: "Autre", autre: "Autre" };
      return MAP[k] || norm(r);
    };
    const stripeGeoByEmail = new Map(); // e-mail -> { cp, country } (charge réussie la plus récente avec une adresse)
    for (const c of [...charges].sort((a, b) => (a.created || 0) - (b.created || 0))) {
      if (c.status !== "succeeded") continue;
      const ad = (c.billing_details && c.billing_details.address) || {};
      const cp = norm(ad.postal_code).replace(/\s+/g, ""), country = norm(ad.country).toUpperCase();
      if (!cp && !country) continue;
      const em = chargeEmail(c); if (em) stripeGeoByEmail.set(em, { cp, country });
    }
    // Région par apprenant, priorité à l'ADRESSE (fiche Clients) sur la région déclarée dans l'Accueil :
    // 1) champ Clients « Région » (déduit du code postal ; nom du pays si à l'étranger),
    // 2) code postal / pays Clients, 3) adresse de facturation Stripe, 4) Accueil (déclaratif).
    const PAYS_ISO = { CH: "Suisse", BE: "Belgique", LU: "Luxembourg", MC: "Monaco", AD: "Andorre", ES: "Espagne", PT: "Portugal", IT: "Italie", DE: "Allemagne", GB: "Royaume-Uni", NL: "Pays-Bas", CA: "Canada", US: "États-Unis", AU: "Australie", MA: "Maroc", TN: "Tunisie", DZ: "Algérie", SN: "Sénégal", CI: "Côte d'Ivoire" };
    const OUTRE_MER = /^(RE|PF|GP|MQ|GF|YT|NC|PM|WF|BL|MF)$/;
    const regionOf = (c) => {
      const em = lower(c.fields["Email"]);
      const fromField = canonRegion(c.fields["Région"]);
      if (fromField && fromField !== "Autre") return fromField;
      const pays = norm(c.fields["Pays"]);
      if (pays && !/^(france|fr)$/i.test(pays)) return /r[ée]union|polyn[ée]sie|guadeloupe|martinique|guyane|mayotte|cal[ée]donie/i.test(pays) ? "Outre-Mer" : pays;
      const fromClients = regionFromFields(c.fields);
      if (fromClients !== "Non renseigné") return fromClients;
      const g = stripeGeoByEmail.get(em) || stripeGeoByEmail.get(lower(c.fields["Email paiement"]));
      if (g) {
        if (g.country && OUTRE_MER.test(g.country)) return "Outre-Mer";
        if (g.country && g.country !== "FR") return PAYS_ISO[g.country] || g.country;
        if (g.cp) return regionFromFields({ "Code postal": g.cp });
      }
      const acc = em && accByEmail.get(em);
      const fromAcc = acc && canonRegion(acc.region);
      if (fromAcc && fromAcc !== "Autre") return fromAcc;
      return "Non renseigné";
    };
    const regionsOf = (list) => { const r = {}; for (const c of list) { const k = regionOf(c); r[k] = (r[k] || 0) + 1; } return r; };

    // Géo Amplify Connect : code postal de la fiche Connect, sinon fiche Clients (alumni Bootcamp), sinon adresse Stripe.
    const acWithGeo = (c) => {
      if (norm(c.fields["Code postal"]) || norm(c.fields["Pays"])) return c;
      const em = lower(c.fields["Email"]);
      const cl = clients.find((x) => emailsOf(x).includes(em));
      if (cl && (norm(cl.fields["Code postal"]) || norm(cl.fields["Pays"]))) return { fields: { ...c.fields, "Code postal": cl.fields["Code postal"], Pays: cl.fields["Pays"] } };
      const g = stripeGeoByEmail.get(em);
      if (g) return { fields: { ...c.fields, "Code postal": g.cp, Pays: g.country && g.country !== "FR" ? g.country : "" } };
      return c;
    };
    const acGeo = computeAmplifyGeo(acMembers.map(acWithGeo)); // { regions, map:{points,horsCarte,total} }
    const acGeoQvema = computeAmplifyGeo(acQvema.map(acWithGeo));
    const acGeoBootcamp = computeAmplifyGeo(acBootcamp.map(acWithGeo));

    // ----- Canal de vente (Closers / Site / Autre) : champ rempli par Make depuis le 23/11/2026 -----
    // Vide + fiche de moins de 15 min = « En attente d'attribution » ; vide sinon = « Non attribué » (dont promos 1-4).
    const CANAL_DEPUIS = "2026-11-23";
    const canalOf = (c) => {
      const v = norm(c.fields["Canal de vente"]);
      if (v === "Closers") return "sales";
      if (v === "Site") return "site";
      if (v) return "autre";
      const ct = Date.parse(c.createdTime || "");
      return ct && Date.now() - ct < 15 * 60000 ? "attente" : "nonAttribue";
    };
    // Encaissé d'un client = même méthode que le CA encaissé des cartes (Stripe net rattaché par e-mail + mensualités hors Stripe).
    const encOf = (c) => {
      let e = 0; const seenEm = new Set();
      for (const em of emailsOf(c)) { if (seenEm.has(em)) continue; seenEm.add(em); e += encByEmail[em] || 0; }
      const n = Number(c.fields["Mensualités hors Stripe"]) || 0;
      if (n > 0) e += n * ((Number(c.fields["Montant"]) || 0) / nbEcheances(c));
      return e;
    };
    const salesNameOf = (c) => {
      const u = norm(c.fields["URL checkout"]); let v = "";
      try { v = new URL(u).searchParams.get("utm_content") || ""; } catch (_) { const m = /[?&]utm_content=([^&#]*)/i.exec(u); if (m) { try { v = decodeURIComponent(m[1].replace(/\+/g, " ")); } catch (_) { v = m[1]; } } }
      v = v.trim();
      return v ? v.charAt(0).toUpperCase() + v.slice(1).toLowerCase() : "Non renseigné";
    };
    const r2c = (x) => Math.round(x * 100) / 100;
    const canalScope = (all) => {
      const paidL = all.filter(isInscrit);
      const refL = all.filter((c) => norm(c.fields["Statut Paiement"]) === "Remboursé");
      const keys = ["sales", "site", "autre", "nonAttribue", "attente"];
      const canaux = {};
      for (const k of keys) canaux[k] = { inscrits: 0, caGenere: 0, caEncaisse: 0, rembourses: 0 };
      for (const c of paidL) { const x = canaux[canalOf(c)]; x.inscrits++; x.caGenere += Number(c.fields["Montant"]) || 0; x.caEncaisse += encOf(c); }
      for (const c of refL) canaux[canalOf(c)].rembourses++;
      for (const k of keys) {
        const x = canaux[k];
        x.caGenere = r2c(x.caGenere);
        x.caEncaisse = stripeOk ? r2c(x.caEncaisse) : null;
        x.resteAEncaisser = stripeOk ? r2c(x.caGenere - x.caEncaisse) : null;
        const den = x.inscrits + x.rembourses;
        x.tauxRemboursement = den ? Math.round((x.rembourses / den) * 1000) / 10 : 0;
      }
      // Performance par sales (Canal = Closers) : prénom = utm_content de l'URL de checkout.
      const bySales = {};
      const ensureS = (n) => bySales[n] || (bySales[n] = { nom: n, ventes: 0, caGenere: 0, caEncaisse: 0, rembourses: 0, modes: { "1x": 0, "2x": 0, "3x": 0, "4x": 0 } });
      for (const c of paidL) {
        if (canalOf(c) !== "sales") continue;
        const s = ensureS(salesNameOf(c));
        s.ventes++; s.caGenere += Number(c.fields["Montant"]) || 0; s.caEncaisse += encOf(c);
        const md = norm(c.fields["Mode de paiement"]).toLowerCase(); if (s.modes[md] != null) s.modes[md]++;
      }
      for (const c of refL) if (canalOf(c) === "sales") ensureS(salesNameOf(c)).rembourses++;
      const sales = Object.values(bySales).map((s) => ({ ...s, caGenere: r2c(s.caGenere), caEncaisse: stripeOk ? r2c(s.caEncaisse) : null }))
        .sort((a, b) => b.ventes - a.ventes || b.caGenere - a.caGenere || a.nom.localeCompare(b.nom));
      return { depuis: CANAL_DEPUIS, canaux, sales, sepa: paidL.filter((c) => norm(c.fields["Moyen de paiement"]) === "SEPA").length };
    };

    const scopes = {};
    scopes["Toutes"] = buildScope(bcPaid, caEncGlobal, instGlobal, statutGlobal, coachGlobal);
    scopes["Toutes"].ventes = canalScope(clients);
    scopes["Toutes"].secteurs = secteurGlobal;
    scopes["Toutes"].stades = stadeGlobal;
    scopes["Toutes"].impayes = impayeScope(impayesAll);
    // Promos à toujours afficher même sans client payé (préparation du lancement) : l'onglet
    // existe dès maintenant dans Pilotage & Stats apprenants et se remplit à la 1ʳᵉ vente.
    const ALWAYS_PROMOS = ["PROMO 4", "PROMO 5", "PROMO 6", "PROMO 7"];
    const promoList = [...new Set([...bcPaid.map(promoOf), ...ALWAYS_PROMOS])];
    for (const p of promoList) {
      const list = bcPaid.filter((c) => promoOf(c) === p);
      scopes[p] = buildScope(list, caEncByPromo[p] || 0, instByPromo[p] || 0, statutByPromo[p] || {}, coachByPromo[p] || { count: 0, ca: 0 });
      scopes[p].secteurs = secteurByPromo[p] || {};
      scopes[p].stades = stadeByPromo[p] || {};
      scopes[p].impayes = impayeScope(impayesByPromo[p]);
      scopes[p].ventes = canalScope(clients.filter((c) => promoOf(c) === p));
      // Promos 3 & 4 : genre + régions depuis Accueil Bootcamp (champs Clients non renseignés pour une promo récente ;
      // demoFromAccueil retombe sur les champs Clients si l'e-mail n'est pas dans Accueil).
      if (["PROMO 3", "PROMO 4", "PROMO 5", "PROMO 6", "PROMO 7"].includes(p) && scopes[p].demographics) {
        const dd = demoFromAccueil(list);
        scopes[p].demographics.genre = dd.genre;
        scopes[p].demographics.regions = dd.regions;
      }
    }
    // Régions de toutes les vues (Toutes + chaque promo) : une ligne par apprenant payé, sources fusionnées.
    if (scopes["Toutes"].demographics) scopes["Toutes"].demographics.regions = regionsOf(bcPaid);
    for (const p of promoList) {
      if (scopes[p] && scopes[p].demographics) scopes[p].demographics.regions = regionsOf(bcPaid.filter((c) => promoOf(c) === p));
    }
    // Remboursements par scope : nombre (Airtable), montant réel (Stripe amount_refunded), taux.
    const attachRefund = (scopeObj, count, montantReel, montantContrat) => {
      const denom = scopeObj.totalInscrits + count; // ventes = payés restants + remboursés
      scopeObj.refund = {
        count,
        montant: stripeOk ? Math.round(montantReel * 100) / 100 : null,
        montantContrat: Math.round(montantContrat * 100) / 100,
        taux: denom ? Math.round((count / denom) * 1000) / 10 : 0,
      };
    };
    attachRefund(scopes["Toutes"], refunds.length, refundEncGlobal, caRembourse);
    for (const p of promoList) {
      const r = refundByPromo[p] || { count: 0, montant: 0 };
      attachRefund(scopes[p], r.count, refundEncByPromo[p] || 0, r.montant);
    }
    // Ordre des boutons : Toutes puis promos (PROMO 1, PROMO 2, ...), on masque "Test interne"
    const promoOrder = ["Toutes", ...promoList.filter((p) => p !== "Test interne").sort()];

    const result = {
      generatedAt: new Date().toISOString(),
      stripe: { ok: stripeOk, error: stripeError, nbCharges: charges.length, nbSubscriptions: subs.length },
      bootcamp: {
        scopes,
        promoOrder,
        byPromo,
        alumniBootcampByPromo: acBootcampByPromo,
        caRembourse,
        nbRembourses: refunds.length,
        subsByStatus: bcSubsByStatus,
        prixUnitaire: 1490, // défaut (Promo 2/3/4)
        prixByPromo: { "PROMO 1": 1290, "PROMO 2": 1490, "PROMO 3": 1490, "PROMO 4": 1490, "PROMO 5": 1490, "PROMO 6": Number(process.env.P6_PRIX) || 1490, "PROMO 7": Number(process.env.P7_PRIX) || 1490 },
        // Date du webinaire de lancement par promo (affichée sous « Inscrits payés » ; mêmes dates que l'onglet Acquisition).
        webiByPromo: { "PROMO 1": "10/06/2026", "PROMO 2": "22/07/2026", "PROMO 5": "25/11/2026", "PROMO 6": process.env.P6_WEBI_DATE || "02/12/2026", "PROMO 7": process.env.P7_WEBI_DATE || "09/12/2026" },
      },
      amplify: {
        membresPayants: acPayants.length,
        alumniQvema: acQvema.length,
        alumniBootcamp: acBootcamp.length,
        bootcampByPromo: acBootcampByPromo,
        caEncaisse: acCaAirtable,
        caAirtable: acCaAirtable,
        abonnementsActifs: acPayants.length,
        arr: acCaAirtable,
        prixAbonnement: acPayants.length ? Math.round(acCaAirtable / acPayants.length) : 0,
        bySaison: acBySaison,
        byMode: acByMode,
        regions: acGeo.regions,
        map: acGeo.map,
        mapQvema: acGeoQvema.map,
        mapBootcamp: acGeoBootcamp.map,
        candidatures: {
          total: candidatures.length,
          byStatut: candByStatut,
          byMode: candByMode,
          bySousCercle: candBySousCercle,
        },
      },
    };

    _cache = { at: Date.now(), data: result };

    // Filtrage par permissions (copie, pour ne pas altérer le cache).
    const out = { ...result };
    if (!auth.has(user.perms, "bootcamp")) {
      // Accès "stats" seul : on sert une version RÉDUITE du bootcamp = démographie uniquement
      // (Stats apprenants), SANS les données financières (CA, impayés, remboursements, paiements).
      if (auth.has(user.perms, "stats")) {
        const bc = JSON.parse(JSON.stringify(result.bootcamp)); // deep copy (ne pas altérer le cache)
        delete bc.byPromo; delete bc.caRembourse; delete bc.nbRembourses;
        delete bc.subsByStatus; delete bc.prixUnitaire; delete bc.prixByPromo;
        for (const k of Object.keys(bc.scopes || {})) {
          const s = bc.scopes[k];
          delete s.caGenere; delete s.caEncaisse; delete s.caRestantAEncaisser;
          delete s.coaching; delete s.paiement; delete s.statutCounts; delete s.ventes;
          delete s.byDay; delete s.impayes; delete s.refund;
          // conservés : totalInscrits, demographics, secteurs, stades
        }
        out.bootcamp = bc;
      } else {
        delete out.bootcamp;
      }
    }
    if (!auth.has(user.perms, "amplify")) delete out.amplify;

    res.statusCode = 200;
    res.setHeader("Content-Type", "application/json");
    res.setHeader("Cache-Control", "no-store");
    return res.end(JSON.stringify(out));
  } catch (e) {
    res.statusCode = 500;
    res.setHeader("Content-Type", "application/json");
    return res.end(JSON.stringify({ error: e.message }));
  }
};
