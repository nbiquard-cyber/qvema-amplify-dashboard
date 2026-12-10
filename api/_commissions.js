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
//  - Paiement en plusieurs fois (2x, 3x, 4x… — décision du 10/12/2026) : la commission est réglée au même rythme
//    que l'apprenant. UNE LIGNE PAR ÉCHÉANCE (champ « Échéance » = « k/N », clé « idClients » pour la 1re,
//    « idClients#k » pour les suivantes), montant = Montant ÷ N, même taux. Échéance 1 : règle habituelle
//    (Payé + 14 j). Échéance k ≥ 2 : « En attente de paiement » jusqu'à ce que l'argent encaissé (Stripe net des
//    remboursements, hors Amplify / Party / coaching, + « Mensualités hors Stripe ») atteigne k × échéance.
//    Remboursé / Échec : toutes les échéances non facturées sont annulées.

const BASE = process.env.AIRTABLE_BASE || "appUjhN2jh25MBAAl";
const TOKEN = () => process.env.AIRTABLE_WRITE_TOKEN || process.env.AIRTABLE_TOKEN || "";
const CAL_TOKEN = () => process.env.CALENDLY_TOKEN || "";
const STRIPE_KEY = () => process.env.STRIPE_KEY || "";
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
  emailPaiement: "fldfaJTWkS522AmTe", horsStripe: "fldiWT7HtuzECcGTi",
};
const T_COM = "tblbTD1VaQfXZEBEE";
const K = {
  verif: "fldhO72EOjpc5pNp9", apprenant: "fldhjLl9lQRDefpaN", vente: "fldKNkALEJvchxF1i", cle: "fldBupxaGpVW68IhW", email: "fldMakuG2gPUI4rR6",
  produit: "fldADRkYsfxSMbB2g", mode: "fldiMPYgm8AyHt5Pz", datePaiement: "fldL0x9MFMlITJFTB", fin: "fldf3nnl65fzfWQeD",
  ttc: "fld9omPANSYGc7HMf", ht: "fld4LdLrwUWdooMFA", rdv: "fldokE7TF3sSpqC5g", rdvDetail: "fld33iT9cZaRVM7jP",
  statut: "fldKYtnfgT4fqfTyR", factureLe: "fld2sxDKQnWuLuXf0", alerte: "fldgpvds1A2jZRHyZ", echeance: "fldi3ddI5BG2svw2F",
};
const A_SEPA = "Prélèvement SEPA pas encore encaissé — en attente du statut Payé";
const A_SEPA_KO = "Prélèvement SEPA refusé";
const S = { retract: "En rétractation", afacturer: "À facturer", facture: "Facturé", annule: "Annulé (rétractation)", attente: "En attente de paiement" };
const A_REMB_FACT = "Remboursé après facturation";
// Nombre d'échéances d'après « Mode de paiement » (1x, 2x, 3x, 4x…). 1 = paiement comptant.
const nbEch = (mode) => { const m = String(mode || "").trim().match(/^(\d+)\s*x$/i); const n = m ? +m[1] : 1; return n >= 2 && n <= 12 ? n : 1; };
const keyOf = (id, k) => (k === 1 ? id : id + "#" + k);
const EMAIL_OK = (x) => x && /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(x);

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

// Argent réellement encaissé sur le Bootcamp (€, net des remboursements) pour les e-mails de l'apprenant :
// tous les clients Stripe portant ces e-mails, paiements réussis, hors Amplify Connect (1000 €), billet Party, coaching.
async function encaisse(emails, sinceMs, ech, N) {
  const key = STRIPE_KEY();
  if (!key) return { ok: false, error: "STRIPE_KEY absent" };
  const get = async (path) => {
    for (let i = 0; i < 5; i++) {
      const r = await fetch("https://api.stripe.com/v1/" + path, { headers: { Authorization: "Bearer " + key } }).catch(() => null);
      if (r && r.ok) return r.json();
      if (r && r.status !== 429 && r.status < 500) throw new Error("Stripe " + r.status + " sur /" + path.split("?")[0]);
      await sleep(700 * 2 ** i);
    }
    throw new Error("Stripe indisponible");
  };
  try {
    let cents = 0; const vus = new Set();
    for (const em of emails) {
      // Recherche insensible à la casse (le filtre customers?email= est sensible à la casse).
      const cus = (await get("customers/search?limit=20&query=" + encodeURIComponent("email:'" + em.replace(/'/g, "\\'") + "'"))).data || [];
      for (const cu of cus) {
        let after = "";
        for (let p = 0; p < 10; p++) {
          const j = await get("charges?limit=100&customer=" + cu.id + (after ? "&starting_after=" + after : ""));
          for (const ch of j.data || []) {
            if (vus.has(ch.id) || ch.status !== "succeeded" || !ch.paid) continue;
            vus.add(ch.id);
            // Uniquement l'argent de CETTE vente : paiement fait à partir de la vente (marge 2 j), libellé Bootcamp / abonnement / solde
            // (ou sans libellé), montant = un nombre entier d'échéances (mensualité, ou solde de plusieurs mensualités).
            if ((ch.created || 0) * 1000 < sinceMs - 2 * 86400000) continue;
            const desc = String(ch.description || "");
            if (desc && !/bootcamp|solde|subscription|abonnement|mensualit/i.test(desc)) continue;
            if (/party|coaching|amplify connect/i.test(desc) || ch.amount === 100000) continue;
            const net = (ch.amount || 0) - (ch.amount_refunded || 0);
            if (net <= 0) continue;
            const nEch = Math.round(net / 100 / ech);
            if (nEch < 1 || nEch > N || Math.abs(net / 100 - nEch * ech) > 1 * nEch) continue;
            cents += net;
          }
          if (!j.has_more || !(j.data || []).length) break;
          after = j.data[j.data.length - 1].id;
        }
      }
    }
    return { ok: true, eur: cents / 100 };
  } catch (e) { return { ok: false, error: e.message }; }
}

async function run({ dry = false, recalc = false, now = new Date() } = {}) {
  if (!dry && now.getTime() > Date.now() + 3600000) throw new Error("Date simulée interdite hors simulation (dry=1)");
  if (!TOKEN()) throw new Error("AIRTABLE_TOKEN absent");
  const today = parisDay(now);
  const [clients, rows] = await Promise.all([
    listAll(T_CLIENTS, Object.values(C)),
    listAll(T_COM, [K.cle, K.statut, K.alerte, K.apprenant, K.ttc, K.rdv, K.rdvDetail, K.echeance]),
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
  // E-mails portés par plusieurs ventes Closers payées en plusieurs fois (ex. une société qui paie pour deux associés) :
  // impossible d'attribuer l'argent Stripe à la bonne vente -> pas de déblocage automatique, alerte à vérifier à la main.
  const emailsOf = (f) => [...new Set([str(f[C.email]), str(f[C.email2]), str(f[C.emailPaiement])].map((x) => x.toLowerCase()).filter(EMAIL_OK))];
  const partage = new Map();
  for (const c of clients) if (str(c.fields[C.canal]) === "Closers" && nbEch(str(c.fields[C.mode])) > 1) for (const e of emailsOf(c.fields)) partage.set(e, (partage.get(e) || 0) + 1);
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
    const emails = emailsOf(f);
    const montant = Number(f[C.montant]) || 0;
    const N = nbEch(str(f[C.mode]));
    const ech = r2(montant / N); // montant TTC d'une échéance (= Montant si paiement comptant)
    const label = (k) => (N > 1 ? k + "/" + N : "");
    const first = byKey.get(c.id);

    // ---------- Échéance 1 (ou paiement comptant) : règle habituelle ----------
    let rdvInfo = first ? { rdv: !!first.fields[K.rdv], detail: str(first.fields[K.rdvDetail]) } : null;
    let st1 = first ? str(first.fields[K.statut]) : null;
    if (!first) {
      let st = null;
      let alerteInit = "";
      if (statut === "Payé") st = delaiPasse ? S.afacturer : S.retract;
      else if (statut === "Prélèvement en cours") { st = S.retract; if (delaiPasse) alerteInit = A_SEPA; } // SEPA pas encore encaissé : jamais « À facturer » avant « Payé »
      else if (statut === "Remboursé") st = S.annule; // QVEMA ne rembourse jamais après 14 j : tout remboursement = rétractation
      if (!st) { log.push({ email, action: "ignorée (statut " + (statut || "vide") + ")" }); continue; }
      const cal = st === S.annule ? { ok: true, rdv: false } : await rdvAvant(emails, paidMs);
      // Calendly indisponible pour CETTE vente : on ne crée pas sa ligne (taux inconnu), on réessaie la nuit suivante, le reste continue.
      if (!cal.ok) { erreurs.push({ email, erreur: "Calendly : " + cal.error }); continue; }
      rdvInfo = { rdv: !!cal.rdv, detail: cal.detail || "" };
      const fields = {
        [K.apprenant]: nom ? nom + " — " + email : email, [K.vente]: [c.id], [K.cle]: c.id, [K.email]: email || null,
        [K.produit]: str(f[C.produit]), [K.mode]: str(f[C.mode]), [K.datePaiement]: new Date(paidMs).toISOString(), [K.fin]: fin,
        [K.ttc]: ech, [K.ht]: r2(ech / TVA), [K.rdv]: rdvInfo.rdv, [K.rdvDetail]: rdvInfo.detail, [K.statut]: st,
      };
      if (N > 1) fields[K.echeance] = label(1);
      fields[K.verif] = nowIso;
      if (alerteInit) fields[K.alerte] = alerteInit;
      else if (!montant) fields[K.alerte] = "Montant vide dans Clients : à vérifier";
      creates.push({ fields });
      st1 = st;
      log.push({ email, action: "créée", echeance: label(1) || "1x", statut: st, rdv: rdvInfo.rdv, ht: r2(ech / TVA), commission: r2((ech / TVA) * (rdvInfo.rdv ? 0.15 : 0.23)) });
    } else {
      const cur = str(first.fields[K.statut]);
      const alerte = str(first.fields[K.alerte]);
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
        if (!alerte) upd[K.alerte] = A_REMB_FACT;
      }
      // ?recalc=1 : recalcule le taux (lien Calendly) des lignes pas encore facturées (changement de règle).
      if (recalc && (cur === S.retract || cur === S.afacturer)) {
        const cal = await rdvAvant(emails, paidMs);
        if (!cal.ok) erreurs.push({ email, erreur: "Calendly (recalc) : " + cal.error });
        else { upd[K.rdv] = !!cal.rdv; upd[K.rdvDetail] = cal.detail || ""; rdvInfo = { rdv: !!cal.rdv, detail: cal.detail || "" }; }
      }
      // Montant (d'échéance) suivi tant que la commission n'est pas facturée.
      if (cur === S.retract || cur === S.afacturer) {
        if (ech && ech !== Number(first.fields[K.ttc] || 0)) {
          upd[K.ttc] = ech; upd[K.ht] = r2(ech / TVA);
          if (/^Montant vide/.test(alerte)) upd[K.alerte] = null;
        }
        if (str(first.fields[K.echeance]) !== label(1)) upd[K.echeance] = label(1) || null;
        upd[K.verif] = nowIso; // preuve que le job tourne (contrôlée dans l'e-mail du 1er/15)
      }
      if (upd[K.statut]) st1 = upd[K.statut];
      const changed = Object.keys(upd).filter((k) => k !== K.verif);
      if (upd[K.verif] || changed.length) updates.push({ id: first.id, fields: upd });
      if (changed.length) log.push({ email, action: "mise à jour", echeance: label(1) || "1x", champs: Object.fromEntries(changed.map((k) => [k, upd[k]])) });
    }
    // Lignes d'échéance au-delà de N (mode de paiement modifié, ex. 4x -> 1x ou 2x) : annulées si pas facturées, alerte sinon.
    for (let k = N + 1; k <= 12; k++) {
      const r = byKey.get(keyOf(c.id, k));
      if (!r) continue;
      const cur = str(r.fields[K.statut]);
      if (cur === S.facture) { if (!str(r.fields[K.alerte])) { updates.push({ id: r.id, fields: { [K.alerte]: "Mode de paiement changé (" + (str(f[C.mode]) || "?") + ") après facturation de cette échéance" } }); } }
      else if (cur !== S.annule) { updates.push({ id: r.id, fields: { [K.statut]: S.annule, [K.alerte]: "Mode de paiement changé (" + (str(f[C.mode]) || "?") + ")", [K.verif]: nowIso } }); log.push({ email, action: "annulée (mode de paiement changé)", echeance: k + "/?" }); }
    }
    if (N === 1) continue;
    // Ancienne ligne unique déjà facturée en totalité (avant la règle des échéances) : on ne crée pas d'échéances en plus.
    if (first && str(first.fields[K.statut]) === S.facture && !str(first.fields[K.echeance])) {
      log.push({ email, action: "échéances non créées : commission déjà facturée en une fois" });
      continue;
    }

    // ---------- Échéances 2..N : facturables quand la mensualité correspondante est encaissée ----------
    // Remboursé (ou 1re échéance annulée) => tout s'arrête. Une mensualité en échec n'annule rien : l'échéance reste en attente (régularisation possible).
    const annuleTout = statut === "Remboursé" || st1 === S.annule;
    const besoinStripe = !annuleTout && [...Array(N - 1)].some((_, i) => { const r = byKey.get(keyOf(c.id, i + 2)); const s0 = r ? str(r.fields[K.statut]) : ""; return !r || s0 === S.attente || s0 === S.retract; });
    let payees = null; // nombre d'échéances couvertes par l'argent encaissé
    const emailPartage = emails.some((e) => (partage.get(e) || 0) > 1);
    if (besoinStripe && emailPartage) erreurs.push({ email, erreur: "E-mail commun à plusieurs ventes en plusieurs fois : échéances à débloquer à la main" });
    else if (besoinStripe) {
      const enc = await encaisse(emails, paidMs, ech, N);
      if (!enc.ok) erreurs.push({ email, erreur: "Stripe : " + enc.error });
      else {
        const hors = (Number(f[C.horsStripe]) || 0) * ech; // mensualités réglées hors Stripe (virement)
        payees = ech ? Math.min(N, Math.floor((enc.eur + hors + 1) / ech)) : 0; // tolérance 1 € (arrondis)
      }
    }
    for (let k = 2; k <= N; k++) {
      const key = keyOf(c.id, k);
      const r = byKey.get(key);
      const due = payees != null && payees >= k && statut === "Payé" && delaiPasse && st1 !== S.retract;
      if (!r) {
        const st = annuleTout ? S.annule : due ? S.afacturer : S.attente;
        creates.push({ fields: {
          [K.apprenant]: nom ? nom + " — " + email : email, [K.vente]: [c.id], [K.cle]: key, [K.email]: email || null,
          [K.produit]: str(f[C.produit]), [K.mode]: str(f[C.mode]), [K.datePaiement]: new Date(paidMs).toISOString(), [K.fin]: fin,
          [K.ttc]: ech, [K.ht]: r2(ech / TVA), [K.rdv]: !!(rdvInfo && rdvInfo.rdv), [K.rdvDetail]: (rdvInfo && rdvInfo.detail) || "",
          [K.statut]: st, [K.echeance]: label(k), [K.verif]: nowIso,
        } });
        log.push({ email, action: "créée", echeance: label(k), statut: st });
        continue;
      }
      const cur = str(r.fields[K.statut]);
      const alerte = str(r.fields[K.alerte]);
      const upd = {};
      if (cur === S.attente || cur === S.retract || cur === S.afacturer) {
        if (annuleTout) upd[K.statut] = S.annule;
        else if (due && cur !== S.afacturer) upd[K.statut] = S.afacturer;
        if (!annuleTout) {
          if (ech && ech !== Number(r.fields[K.ttc] || 0)) { upd[K.ttc] = ech; upd[K.ht] = r2(ech / TVA); }
          if (rdvInfo && !!r.fields[K.rdv] !== rdvInfo.rdv) { upd[K.rdv] = rdvInfo.rdv; upd[K.rdvDetail] = rdvInfo.detail; } // même taux que l'échéance 1
        }
        upd[K.verif] = nowIso;
      } else if (cur === S.facture && statut === "Remboursé" && !alerte) upd[K.alerte] = A_REMB_FACT;
      const changed = Object.keys(upd).filter((x) => x !== K.verif);
      if (upd[K.verif] || changed.length) updates.push({ id: r.id, fields: upd });
      if (changed.length) log.push({ email, action: "mise à jour", echeance: label(k), champs: Object.fromEntries(changed.map((x) => [x, upd[x]])) });
    }
  }

  if (!dry) {
    if (creates.length) await inBatches("POST", T_COM, creates);
    if (updates.length) await inBatches("PATCH", T_COM, updates);
  }
  return { ok: erreurs.length === 0, dry, today, crees: creates.length, majs: updates.length, doublons, erreurs, log };
}

module.exports = { run };
