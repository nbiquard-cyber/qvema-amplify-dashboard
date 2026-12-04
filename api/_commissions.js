// QVEMA Amplify — Commissions de la société Closers (job quotidien, appelé par /api/seo-cron?job=commissions).
// Fichier préfixé "_" => pas une route Vercel (limite de 12 fonctions du plan Hobby).
//
// Règles (décision du 02/12/2026) :
//  - Une commission par vente « Canal de vente = Closers » (table Clients), jamais deux : la table
//    « Commissions Closers » porte la clé « Clé vente » = ID de la fiche Clients.
//  - Délai de rétractation : 14 jours calendaires après le jour du paiement (heure de Paris).
//    Commission due à partir du lendemain de « Fin rétractation ». QVEMA ne rembourse jamais après 14 jours :
//    tout « Remboursé » vu avant facturation => Annulé (rétractation) ; après facturation => alerte (avoir à demander).
//  - Taux (décision du 02/12/2026) : on regarde le dernier rendez-vous Calendly (organisation QVEMA, non annulé)
//    RÉSERVÉ avant le paiement. Lien « Webi » (calendly.com/admission-qvema/entretien-d-admission-bootcamp-qvema)
//    => 15 % du HT. Lien « Setting » (…-qvema-1), autre type de rdv, ou aucun rdv => 23 %. HT = TTC ÷ 1,2. Paiement en plusieurs fois : commission sur le montant global.
//  - Statuts : En rétractation -> À facturer (ou Annulé (rétractation)). Le passage « À facturer » ->
//    « Facturé » est fait par l'automatisation Airtable des 1er et 15 du mois (envoi de l'e-mail).
//  - Le job ne modifie jamais une ligne « Facturé » (sauf pour poser une alerte) ni la case « RDV Calendly »
//    après création (elle peut être corrigée à la main).

const BASE = process.env.AIRTABLE_BASE || "appUjhN2jh25MBAAl";
const TOKEN = () => process.env.AIRTABLE_WRITE_TOKEN || process.env.AIRTABLE_TOKEN || "";
const CAL_TOKEN = () => process.env.CALENDLY_TOKEN || "";
const CAL_ORG = "https://api.calendly.com/organizations/10937e19-f2f2-426a-85be-9ea6b62fde98";
const TYPE_WEBI = "b5656ff9-2eaa-45a9-82a3-4ffd67bea2ef";   // …/entretien-d-admission-bootcamp-qvema   -> 15 %
const TYPE_SETTING = "81e22495-ff7c-449f-baaa-e6b4a67ca1b0"; // …/entretien-d-admission-bootcamp-qvema-1 -> 23 %
const DEPUIS = "2026-11-23"; // le champ « Canal de vente » est rempli par Make depuis cette date
const TVA = 1.2;
const DELAI = 14;

const T_CLIENTS = "tblalRhenwmZZgenq";
const C = {
  prenom: "fldt7kTeP5g1CytHq", nom: "fldeqQYwBwv8SY9mO", promo: "fldQxES8oMKXUWeG7", email: "fldi38mWslhXpaIKH",
  email2: "fldTNaWZ1OCAHXAcz", montant: "fldZmCUYC2iBIc1oN", mode: "fldkp7VrlMJVvyljH", datePaiement: "fld32xfGM0MJmk172",
  created: "fldMGxa1UrIg0ZR8p", statut: "fldsglp25jahWeLiH", canal: "fldbJKZBKNTQCyiQU", produit: "fldQEe1liPpnYuYnw",
};
const T_COM = "tblbTD1VaQfXZEBEE";
const K = {
  verif: "fldhO72EOjpc5pNp9", apprenant: "fldhjLl9lQRDefpaN", vente: "fldKNkALEJvchxF1i", cle: "fldBupxaGpVW68IhW", email: "fldMakuG2gPUI4rR6",
  produit: "fldADRkYsfxSMbB2g", mode: "fldiMPYgm8AyHt5Pz", datePaiement: "fldL0x9MFMlITJFTB", fin: "fldf3nnl65fzfWQeD",
  ttc: "fld9omPANSYGc7HMf", ht: "fld4LdLrwUWdooMFA", rdv: "fldokE7TF3sSpqC5g", rdvDetail: "fld33iT9cZaRVM7jP",
  statut: "fldKYtnfgT4fqfTyR", factureLe: "fld2sxDKQnWuLuXf0", alerte: "fldgpvds1A2jZRHyZ",
};
const A_SEPA = "Prélèvement SEPA pas encore encaissé — en attente du statut Payé";
const A_SEPA_KO = "Prélèvement SEPA refusé";
const S = { retract: "En rétractation", afacturer: "À facturer", facture: "Facturé", annule: "Annulé (rétractation)" };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const str = (v) => (v == null ? "" : typeof v === "object" ? String(v.name || "") : String(v)).trim();
const r2 = (n) => Math.round(n * 100) / 100;

// Date du jour (calendaire) à Paris, au format AAAA-MM-JJ.
const parisDay = (d) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
const addDays = (ymd, n) => { const d = new Date(ymd + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const frDateTime = (iso) => new Intl.DateTimeFormat("fr-FR", { timeZone: "Europe/Paris", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));

async function at(method, path, body) {
  for (let i = 0; i < 6; i++) {
    const r = await fetch("https://api.airtable.com/v0/" + BASE + "/" + path, {
      method, headers: { Authorization: "Bearer " + TOKEN(), "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (r.status === 429 || r.status >= 500) { await sleep(700 * 2 ** i); continue; }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error("Airtable " + method + " " + path.split("?")[0] + " " + r.status + " : " + JSON.stringify(j).slice(0, 200));
    return j;
  }
  throw new Error("Airtable indisponible (" + path.split("?")[0] + ")");
}
async function listAll(table, fields) {
  const out = []; let offset = "";
  do {
    const q = new URLSearchParams({ pageSize: "100", returnFieldsByFieldId: "true" });
    fields.forEach((f) => q.append("fields[]", f));
    if (offset) q.set("offset", offset);
    const j = await at("GET", table + "?" + q);
    out.push(...(j.records || [])); offset = j.offset || "";
  } while (offset);
  return out;
}
async function inBatches(method, table, records) {
  for (let i = 0; i < records.length; i += 10) {
    await at(method, table, { records: records.slice(i, i + 10), typecast: true });
    await sleep(250);
  }
}

// Rendez-vous Calendly (organisation QVEMA) réservé AVANT le paiement, pour l'un des e-mails de l'acheteur.
async function rdvAvant(emails, paidMs) {
  const tok = CAL_TOKEN();
  if (!tok) return { ok: false, error: "CALENDLY_TOKEN absent" };
  let best = null;
  for (const em of emails) {
    const q = new URLSearchParams({ organization: CAL_ORG, invitee_email: em, count: "100", status: "active" });
    let r = null;
    for (let i = 0; i < 4; i++) {
      r = await fetch("https://api.calendly.com/scheduled_events?" + q, { headers: { Authorization: "Bearer " + tok } }).catch(() => null);
      if (r && r.status !== 429 && r.status < 500) break;
      await sleep(800 * 2 ** i);
    }
    if (!r || !r.ok) return { ok: false, error: "Calendly HTTP " + (r ? r.status : "réseau") };
    const j = await r.json();
    for (const e of j.collection || []) {
      const booked = Date.parse(e.created_at) || 0;
      if (!booked || booked >= paidMs) continue;
      if (!best || booked > best.booked) best = { booked, e };
    }
  }
  if (!best) return { ok: true, rdv: false, detail: "Aucun rdv Calendly avant le paiement → 23 %" };
  const e = best.e, host = ((e.event_memberships || [])[0] || {}).user_name || "?";
  const type = String(e.event_type || "").split("/").pop();
  const lien = type === TYPE_WEBI ? "lien Webi → 15 %" : type === TYPE_SETTING ? "lien Setting (-1) → 23 %" : "autre type de rdv (" + (e.name || "?") + ") → 23 %";
  // « rdv » = case 15 % : uniquement le lien Webi.
  return { ok: true, rdv: type === TYPE_WEBI, detail: lien + " · réservé le " + frDateTime(e.created_at) + " · rdv du " + frDateTime(e.start_time) + " avec " + host };
}

async function run({ dry = false, recalc = false, now = new Date() } = {}) {
  if (!dry && now.getTime() > Date.now() + 3600000) throw new Error("Date simulée interdite hors simulation (dry=1)");
  if (!TOKEN()) throw new Error("AIRTABLE_TOKEN absent");
  const today = parisDay(now);
  const [clients, rows] = await Promise.all([
    listAll(T_CLIENTS, Object.values(C)),
    listAll(T_COM, [K.cle, K.statut, K.alerte, K.apprenant, K.ttc]),
  ]);
  const byKey = new Map();
  const doublons = [];
  for (const r of rows) {
    const k = str(r.fields[K.cle]);
    if (!k) continue;
    if (byKey.has(k)) doublons.push(k); else byKey.set(k, r);
  }

  const creates = [], updates = [], log = [], erreurs = [];
  const nowIso = now.toISOString();
  for (const c of clients) {
    const f = c.fields;
    if (str(f[C.canal]) !== "Closers") continue;
    if (/test/i.test(str(f[C.promo]))) continue;
    const paidIso = f[C.datePaiement] || f[C.created] || c.createdTime;
    const paidMs = Date.parse(paidIso) || 0;
    if (!paidMs || parisDay(new Date(paidMs)) < DEPUIS) continue;
    const statut = str(f[C.statut]);
    const fin = addDays(parisDay(new Date(paidMs)), DELAI);
    const delaiPasse = today > fin; // commission due à partir du lendemain de la fin du délai
    const nom = [str(f[C.prenom]), str(f[C.nom])].filter(Boolean).join(" ");
    const email = str(f[C.email]).toLowerCase();
    const existing = byKey.get(c.id);

    if (!existing) {
      let st = null;
      let alerteInit = "";
      if (statut === "Payé") st = delaiPasse ? S.afacturer : S.retract;
      else if (statut === "Prélèvement en cours") { st = S.retract; if (delaiPasse) alerteInit = A_SEPA; } // SEPA pas encore encaissé : jamais « À facturer » avant « Payé »
      else if (statut === "Remboursé") st = S.annule; // QVEMA ne rembourse jamais après 14 j : tout remboursement = rétractation
      if (!st) { log.push({ email, action: "ignorée (statut " + (statut || "vide") + ")" }); continue; }
      const emails = [...new Set([email, str(f[C.email2]).toLowerCase()].filter((x) => x && /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(x)))];
      const cal = st === S.annule ? { ok: true, rdv: false } : await rdvAvant(emails, paidMs);
      // Calendly indisponible pour CETTE vente : on ne crée pas sa ligne (taux inconnu), on réessaie la nuit suivante, le reste continue.
      if (!cal.ok) { erreurs.push({ email, erreur: "Calendly : " + cal.error }); continue; }
      const ttc = Number(f[C.montant]) || 0;
      const fields = {
        [K.apprenant]: nom ? nom + " — " + email : email, [K.vente]: [c.id], [K.cle]: c.id, [K.email]: email || null,
        [K.produit]: str(f[C.produit]), [K.mode]: str(f[C.mode]), [K.datePaiement]: new Date(paidMs).toISOString(), [K.fin]: fin,
        [K.ttc]: ttc, [K.ht]: r2(ttc / TVA), [K.rdv]: !!cal.rdv, [K.rdvDetail]: cal.detail || "", [K.statut]: st,
      };
      fields[K.verif] = nowIso;
      if (alerteInit) fields[K.alerte] = alerteInit;
      else if (!ttc) fields[K.alerte] = "Montant vide dans Clients : à vérifier";
      creates.push({ fields });
      log.push({ email, action: "créée", statut: st, rdv: !!cal.rdv, ht: r2(ttc / TVA), commission: r2((ttc / TVA) * (cal.rdv ? 0.15 : 0.23)) });
      continue;
    }

    const cur = str(existing.fields[K.statut]);
    const alerte = str(existing.fields[K.alerte]);
    const upd = {};
    if (cur === S.retract) {
      // « À facturer » seulement si : délai passé + pas remboursé + Statut Paiement exactement « Payé » (décision du 04/12/2026).
      if (statut === "Remboursé") upd[K.statut] = S.annule;
      else if (statut === "Échec") { upd[K.statut] = S.annule; if (alerte !== A_SEPA_KO) upd[K.alerte] = A_SEPA_KO; }
      else if (statut === "Payé" && delaiPasse) { upd[K.statut] = S.afacturer; if (alerte === A_SEPA) upd[K.alerte] = null; }
      else if (statut === "Payé" && alerte === A_SEPA) upd[K.alerte] = null;
      else if (statut === "Prélèvement en cours" && delaiPasse && alerte !== A_SEPA) upd[K.alerte] = A_SEPA;
    } else if (cur === S.afacturer && statut === "Remboursé") {
      // Pas encore facturé : un remboursement (forcément une rétractation, traitée tard) annule la commission.
      upd[K.statut] = S.annule;
    } else if (cur === S.facture && statut === "Remboursé") {
      if (!alerte) upd[K.alerte] = "Remboursé après facturation";
    }
    // ?recalc=1 : recalcule le taux (lien Calendly) des lignes pas encore facturées (changement de règle).
    if (recalc && (cur === S.retract || cur === S.afacturer)) {
      const emails = [...new Set([email, str(f[C.email2]).toLowerCase()].filter((x) => x && /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(x)))];
      const cal = await rdvAvant(emails, paidMs);
      if (!cal.ok) erreurs.push({ email, erreur: "Calendly (recalc) : " + cal.error });
      else { upd[K.rdv] = !!cal.rdv; upd[K.rdvDetail] = cal.detail || ""; }
    }
    // Montant corrigé dans Clients tant que la commission n'est pas facturée : on suit.
    if (cur === S.retract || cur === S.afacturer) {
      const ttc = Number(f[C.montant]) || 0;
      if (ttc && ttc !== Number(existing.fields[K.ttc] || 0)) {
        upd[K.ttc] = ttc; upd[K.ht] = r2(ttc / TVA);
        if (/^Montant vide/.test(alerte)) upd[K.alerte] = null;
      }
      upd[K.verif] = nowIso; // preuve que le job tourne (contrôlée dans l'e-mail du 1er/15)
    }
    const changed = Object.keys(upd).filter((k) => k !== K.verif);
    if (!changed.length) { if (upd[K.verif]) updates.push({ id: existing.id, fields: upd }); continue; }
    {
      updates.push({ id: existing.id, fields: upd }); log.push({ email, action: "mise à jour", champs: Object.fromEntries(changed.map((k) => [k, upd[k]])) }); }
  }

  if (!dry) {
    if (creates.length) await inBatches("POST", T_COM, creates);
    if (updates.length) await inBatches("PATCH", T_COM, updates);
  }
  return { ok: erreurs.length === 0, dry, today, crees: creates.length, majs: updates.length, doublons, erreurs, log };
}

module.exports = { run };
