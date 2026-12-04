// QVEMA Amplify — Cron mensuel Site & SEO.
// Vercel Cron appelle cette route (voir "crons" dans vercel.json) le 4 de chaque mois :
// on importe le MOIS PRÉCÉDENT (GA4 + Search Console) et on upsert dans "SEO Mensuel".
// Protégé par CRON_SECRET : Vercel envoie automatiquement l'en-tête
//   Authorization: Bearer <CRON_SECRET>  quand cette variable d'environnement est définie.
const seo = require("./seo.js");
const commissions = require("./_commissions.js");
const auth = require("./_auth.js");

function prevMonthKey() {
  const d = new Date();
  const pm = new Date(d.getFullYear(), d.getMonth() - 1, 1); // 1er du mois précédent
  return pm.getFullYear() + "-" + String(pm.getMonth() + 1).padStart(2, "0");
}

module.exports = async (req, res) => {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");

  const secret = process.env.CRON_SECRET || "";
  const authz = req.headers["authorization"] || "";
  const isCron = !!secret && authz === "Bearer " + secret;

  // Job quotidien « Commissions Closers » (vercel.json : /api/seo-cron?job=commissions).
  // Lancement manuel possible par un admin du cockpit (x-cockpit-token) ; ?dry=1 = simulation sans écriture.
  if (req.query && req.query.job === "commissions") {
    const u = isCron ? null : auth.authFromRequest(req);
    if (!isCron && !(u && (u.perms || []).includes("admin"))) {
      res.statusCode = 401;
      return res.end(JSON.stringify({ ok: false, error: "unauthorized" }));
    }
    try {
      const out = await commissions.run({ dry: String(req.query.dry || "") === "1", recalc: String(req.query.recalc || "") === "1", ...(String(req.query.dry || "") === "1" && /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.date || "")) ? { now: new Date(req.query.date + "T09:00:00Z") } : {}) });
      res.statusCode = 200;
      return res.end(JSON.stringify(out));
    } catch (e) {
      res.statusCode = 500;
      return res.end(JSON.stringify({ ok: false, error: String((e && e.message) || e) }));
    }
  }

  if (!isCron) {
    res.statusCode = 401;
    return res.end(JSON.stringify({ ok: false, error: "unauthorized" }));
  }

  try {
    // ?mois=YYYY-MM permet un rattrapage manuel ; sinon = mois précédent.
    const mk = (req.query && req.query.mois) || prevMonthKey();
    const out = await seo.syncMonth(mk);
    res.statusCode = 200;
    return res.end(JSON.stringify({ ok: true, mois: mk, created: out.created, data: out.data }));
  } catch (e) {
    res.statusCode = 500;
    return res.end(JSON.stringify({ ok: false, error: String((e && e.message) || e) }));
  }
};
