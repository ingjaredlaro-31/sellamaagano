// SE LLAMA A GANO · nube (datos del cotejador) + transmisión EN VIVO con boletos
// Propiedad de Ing. Francisco Jared Lara Rodríguez · Tel. 918-125-5735
import { getStore } from "@netlify/blobs";

export const config = { path: "/api/*" };

/* ============================== utilidades ============================== */
const NOCACHE = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };
const J = (o, s = 200, h = {}) => new Response(JSON.stringify(o), { status: s, headers: { ...NOCACHE, ...h } });
const RUTA = /^(ajustes\/(general|fondos|patrocinios)|derbis\/[A-Za-z0-9_-]{1,80}|privado\/agenda)$/;
const MAX_DOC = 5 * 1024 * 1024;
const enc = new TextEncoder();
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, "0")).join("");
const sha256 = async t => hex(await crypto.subtle.digest("SHA-256", enc.encode(t)));
const b64u = buf => Buffer.from(buf).toString("base64url");
const b64uJ = o => b64u(enc.encode(JSON.stringify(o)));
const env = k => { try { if (globalThis.Netlify?.env?.get) { const v = Netlify.env.get(k); if (v) return v; } } catch {} return process.env[k] || ""; };
const datos = () => getStore({ name: "sellamaagano-datos", consistency: "strong" });
const vivo = () => getStore({ name: "sellamaagano-vivo", consistency: "strong" });

/* ============================== estado del cotejador ============================== */
const VACIO = () => ({ rev: 0, docs: {}, revs: {}, borr: {}, respaldo: "" });
async function leer() {
  const r = await datos().getWithMetadata("estado", { type: "json" });
  return r ? { e: { ...VACIO(), ...r.data }, etag: r.etag } : { e: VACIO(), etag: null };
}
async function cambiar(fn) {
  for (let i = 0; i < 8; i++) {
    const { e, etag } = await leer();
    const res = await fn(e);
    if (res === false) return { e, sinCambio: true };
    const op = etag ? { onlyIfMatch: etag } : { onlyIfNew: true };
    const w = await datos().setJSON("estado", e, op);
    if (w && w.modified === false) { await new Promise(r => setTimeout(r, 60 + Math.random() * 200)); continue; }
    return { e };
  }
  throw new Error("ocupado");
}
function claveDe(req) {
  const h = req.headers.get("x-clave");
  if (!h) return "";
  try { return Buffer.from(h, "base64").toString("utf8"); } catch { return ""; }
}
// 'libre' = todavía no hay administrador; true = administrador; false = sin permiso
async function esAdmin(req, e) {
  const hash = e?.docs?.["ajustes/general"]?.adminHash;
  if (!hash) return "libre";
  const c = claveDe(req);
  if (!c) return false;
  return (await sha256("sellamaagano:" + c)) === hash;
}
async function adminDe(req) { const { e } = await leer(); return (await esAdmin(req, e)) === true; }

async function respaldo(e) {
  const d = new Date();
  const k = d.toISOString().slice(0, 10) + "_" + String(d.getUTCHours()).padStart(2, "0") + "h";
  if (e.respaldo === k) return;
  const st = datos();
  await st.setJSON("respaldos/" + k, { docs: e.docs, fecha: d.toISOString() });
  try {
    const { blobs } = await st.list({ prefix: "respaldos/" });
    const viejos = blobs.map(b => b.key).sort().slice(0, -96);
    await Promise.all(viejos.map(k2 => st.delete(k2)));
  } catch {}
  await cambiar(x => { if (x.respaldo === k) return false; x.respaldo = k; });
}

/* ---------- quién puede ver qué ----------
   administrador: todo · partido o pantalla con acceso: su derby completo · los demás: solo nombres de derbis */
const claveNombre = n => String(n || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
// derbis anteriores del mismo partido (para su historial): sin caja ni notas
function histDoc(v) {
  const o = { ...v, hist: true };
  delete o.caja; delete o.notas; delete o.cotejoPub; delete o.bitacora;
  o.partidos = (v.partidos || []).map(p => ({ id: p.id, nombre: p.nombre, gallos: (p.gallos || []).map(g => ({ id: g.id, anillo: g.anillo, peso: g.peso, color: g.color })) }));
  return o;
}
function stub(v) {
  const o = { stub: true, partidos: [] };
  for (const [k, x] of Object.entries(v || {})) {
    if (x === null || ["string", "number", "boolean"].includes(typeof x)) o[k] = x;
    else if (Array.isArray(x)) o[k] = [];
  }
  delete o.notas; delete o.inscripcion; delete o.casa;
  return o;
}
async function apiTodo(req, url) {
  const { e } = await leer();
  const adm = (await esAdmin(req, e)) === true;
  const acc = adm ? null : await accesoDe(req, e);
  const desde = parseInt(url.searchParams.get("rev") || "0", 10) || 0;
  const ver = p => adm || !p.startsWith("privado/");
  const vista = (p, v) => {
    if (adm || !p.startsWith("derbis/")) return v;
    if (acc && acc.ok && p === "derbis/" + acc.d) return v;
    if (acc && acc.ok && acc.nk && (v.partidos || []).some(x => claveNombre(x.nombre) === acc.nk)) return histDoc(v);
    return stub(v);
  };
  const extra = acc && !acc.ok && acc.revocado ? { acceso: "revocado", motivo: acc.motivo } : acc && acc.ok ? { acceso: "ok" } : {};
  // si cambió el nivel de acceso, mandar todo completo
  const nivel = adm ? "admin" : acc && acc.ok ? "acc:" + acc.d : "pub";
  const completo = !desde || desde > e.rev || url.searchParams.get("nivel") !== nivel;
  if (completo) {
    const docs = {}; for (const [p, v] of Object.entries(e.docs)) if (ver(p)) docs[p] = vista(p, v);
    return J({ rev: e.rev, completo: true, docs, nivel, ...extra });
  }
  const docs = {}, borrados = [];
  for (const [p, r] of Object.entries(e.revs)) if (r > desde && p in e.docs && ver(p)) docs[p] = vista(p, e.docs[p]);
  for (const [p, r] of Object.entries(e.borr)) if (r > desde && ver(p)) borrados.push(p);
  return J({ rev: e.rev, docs, borrados, nivel, ...extra });
}

/* ---------- accesos de partidos y pantalla (con cupo de dispositivos) ---------- */
const accStore = () => getStore({ name: "sellamaagano-accesos", consistency: "strong" });
const kA = (d, p) => "a/" + d + "/" + p;
const CUPO_PARTIDO = 2, CUPO_PANTALLA = 3;
function codigoPartido(p) {
  if (p.codigo) return String(p.codigo);
  let h = 7; for (const c of String(p.id)) h = (h * 33 + c.charCodeAt(0)) >>> 0;
  return String(1000 + h % 9000);
}
async function accesoDe(req, e) {
  const t = req.headers.get("x-acceso");
  if (!t) return null;
  const c = await cfgVivo();
  const s = await leerSesion(c, t);
  if (!s || !s.d) return { ok: false, revocado: true, motivo: "sesion" };
  const der = e.docs["derbis/" + s.d];
  if (!der) return { ok: false, revocado: true, motivo: "sin-derby" };
  if (s.t === "partido" && !(der.partidos || []).some(p => p.id === s.p)) return { ok: false, revocado: true, motivo: "sin-partido" };
  const st = accStore();
  const a = await st.get(kA(s.d, s.t === "pantalla" ? "_pantalla" : s.p), { type: "json" });
  if (!a || a.bloqueado) return { ok: false, revocado: true, motivo: "bloqueado" };
  const di = (a.disps || []).find(x => x.id === s.disp);
  if (!di) return { ok: false, revocado: true, motivo: "liberado" };
  if (Date.now() - (di.ultima || 0) > 4 * 60000) { di.ultima = Date.now(); try { await st.setJSON(kA(s.d, s.t === "pantalla" ? "_pantalla" : s.p), a); } catch {} }
  const yo = s.t === "partido" ? (der.partidos || []).find(p => p.id === s.p) : null;
  return { ok: true, d: s.d, t: s.t, p: s.p, nk: yo ? claveNombre(yo.nombre) : "" };
}
const MOT_ACC = {
  "codigo": "Código no encontrado en ese derby. Revísalo con el administrador.",
  "lleno": "Ya se usaron todos los accesos de este partido. Pide al administrador que te dé uno.",
  "bloqueado": "El administrador bloqueó este acceso.",
  "sin-pantalla": "El administrador todavía no activa la pantalla de este derby."
};
async function accesoEntrar(req, context) {
  let b; try { b = await req.json(); } catch { b = {}; }
  const tipo = b.tipo === "pantalla" ? "pantalla" : "partido";
  const d = String(b.derby || ""), cod = String(b.codigo || "").replace(/\D/g, ""), disp = String(b.disp || "").slice(0, 80);
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(d) || disp.length < 16 || !cod) return J({ ok: false, mensaje: MOT_ACC.codigo }, 400);
  const { e } = await leer();
  const der = e.docs["derbis/" + d];
  if (!der) return J({ ok: false, mensaje: MOT_ACC.codigo }, 404);
  const st = accStore();
  let pid = "_pantalla", cupo = CUPO_PANTALLA, nombre = "Pantalla";
  if (tipo === "partido") {
    const p = (der.partidos || []).find(x => codigoPartido(x) === cod);
    if (!p) return J({ ok: false, mensaje: MOT_ACC.codigo }, 403);
    pid = p.id; nombre = p.nombre;
  }
  const g = geoDe(req, context);
  for (let i = 0; i < 6; i++) {
    const r = await st.getWithMetadata(kA(d, pid), { type: "json" });
    const a = r ? r.data : { disps: [], cupo: tipo === "partido" ? CUPO_PARTIDO : CUPO_PANTALLA };
    if (tipo === "pantalla" && (!r || !a.codigo)) return J({ ok: false, mensaje: MOT_ACC["sin-pantalla"] }, 403);
    if (tipo === "pantalla" && a.codigo !== cod) return J({ ok: false, mensaje: MOT_ACC.codigo }, 403);
    cupo = a.cupo ?? cupo;
    let motivo = "";
    if (a.bloqueado) motivo = "bloqueado";
    let di = (a.disps || []).find(x => x.id === disp);
    if (!motivo && !di && (a.disps || []).length >= cupo) motivo = "lleno";
    if (motivo) {
      a.intentos = [...(a.intentos || []), { f: Date.now(), info: String(b.info || "").slice(0, 120), ...g }].slice(-8);
    } else {
      if (!di) { di = { id: disp, primera: Date.now() }; a.disps = [...(a.disps || []), di]; }
      Object.assign(di, { info: String(b.info || "").slice(0, 120), ultima: Date.now(), ...g });
    }
    const w = await st.setJSON(kA(d, pid), a, r ? { onlyIfMatch: r.etag } : { onlyIfNew: true });
    if (w && w.modified === false) continue;
    if (motivo) return J({ ok: false, mensaje: MOT_ACC[motivo] }, 403);
    const c = await cfgVivo();
    const token = await tokenSesion(c, { t: tipo, d, p: pid, disp, exp: Date.now() + 120 * 86400000 });
    return J({ ok: true, token, pid, nombre });
  }
  return J({ ok: false, mensaje: "Intenta de nuevo." }, 503);
}
async function accesoAdmin(req, accion) {
  if (!(await adminDe(req))) return J({ error: "permiso" }, 403);
  const url = new URL(req.url);
  let b = {}; if (req.method === "POST") { try { b = await req.json(); } catch {} }
  const d = String(b.derby || url.searchParams.get("derby") || "");
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(d)) return J({ error: "derby" }, 400);
  const st = accStore();
  if (accion === "lista") {
    const { blobs } = await st.list({ prefix: "a/" + d + "/" });
    const out = {};
    await Promise.all(blobs.map(async x => { out[x.key.split("/")[2]] = await st.get(x.key, { type: "json" }); }));
    return J({ ok: true, accesos: out, cupoPartido: CUPO_PARTIDO, cupoPantalla: CUPO_PANTALLA });
  }
  if (accion === "accion") {
    const pid = String(b.pid || "");
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(pid)) return J({ error: "pid" }, 400);
    for (let i = 0; i < 6; i++) {
      const r = await st.getWithMetadata(kA(d, pid), { type: "json" });
      const a = r ? r.data : { disps: [], cupo: pid === "_pantalla" ? CUPO_PANTALLA : CUPO_PARTIDO };
      if (b.accion === "cupo") a.cupo = Math.max(0, Math.min(50, parseInt(b.n, 10) || 0));
      if (b.accion === "liberar") a.disps = (a.disps || []).filter(x => x.id !== b.disp);
      if (b.accion === "liberar-todos") { a.disps = []; a.intentos = []; }
      if (b.accion === "bloquear") a.bloqueado = true;
      if (b.accion === "desbloquear") a.bloqueado = false;
      if (b.accion === "codigo") a.codigo = /^\d{4,6}$/.test(String(b.codigo || "")) ? String(b.codigo) : String(1000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 9000));
      if (b.accion === "nombre-disp") { const di = (a.disps || []).find(x => x.id === b.disp); if (di) di.nombre = String(b.nombre || "").slice(0, 40); }
      if (b.accion === "limpiar-intentos") a.intentos = [];
      const w = await st.setJSON(kA(d, pid), a, r ? { onlyIfMatch: r.etag } : { onlyIfNew: true });
      if (w && w.modified === false) continue;
      return J({ ok: true, acceso: a });
    }
    return J({ error: "ocupado" }, 503);
  }
  return J({ error: "accion" }, 404);
}

async function apiDoc(req, url) {
  const path = url.searchParams.get("path") || "";
  if (!RUTA.test(path)) return J({ error: "ruta" }, 400);
  let cuerpo = null;
  if (req.method === "PUT") {
    const txt = await req.text();
    if (txt.length > MAX_DOC) return J({ error: "grande" }, 413);
    try { cuerpo = JSON.parse(txt); } catch { return J({ error: "json" }, 400); }
    if (!cuerpo || typeof cuerpo !== "object") return J({ error: "json" }, 400);
    if (cuerpo.stub) return J({ error: "incompleto" }, 413);
  } else if (req.method !== "DELETE") return J({ error: "metodo" }, 405);
  let negado = false;
  const { e } = await cambiar(async x => {
    const ok = await esAdmin(req, x);
    if (ok === false) { negado = true; return false; }
    x.rev += 1;
    if (cuerpo) { x.docs[path] = cuerpo; x.revs[path] = x.rev; delete x.borr[path]; }
    else { if (!(path in x.docs)) { x.rev -= 1; return false; } delete x.docs[path]; delete x.revs[path]; x.borr[path] = x.rev; }
  });
  if (negado) return J({ error: "permiso" }, 403);
  try { await respaldo(e); } catch {}
  return J({ ok: true, rev: e.rev });
}


/* Restablecer el acceso de administrador con la clave secreta ADMIN_RESET puesta en Netlify */
async function adminRestablecer(req, context) {
  const g = geoDe(req, context);
  if (!(await limite("rst-" + (g.ip || "x").replace(/[^0-9a-f.:]/gi, ""), 6))) return J({ ok: false, mensaje: "Demasiados intentos. Espera una hora." }, 429);
  const secreto = String(env("ADMIN_RESET")).trim();
  let b = {}; try { b = await req.json(); } catch {}
  const cod = String(b.codigo || "").trim(); let valido = false;
  if (secreto.length >= 6 && (await sha256("rst:" + cod)) === (await sha256("rst:" + secreto))) valido = true;
  if (!valido && /^\d{6}$/.test(cod)) {
    const m = await vivo().get("adm-codigo", { type: "json" });
    if (m && m.exp > Date.now() && m.n < 5) { if ((await sha256("amc:" + cod)) === m.h) { valido = true; await vivo().delete("adm-codigo"); } else { m.n++; await vivo().setJSON("adm-codigo", m); } }
  }
  if (!valido) {
    if (secreto.length < 6 && !correoListo()) return J({ ok: false, motivo: "sin-clave", mensaje: "Falta poner la clave ADMIN_RESET en Netlify (mínimo 6 caracteres)." }, 400);
    return J({ ok: false, mensaje: "El código o la clave no es correcta (o ya venció)." }, 403);
  }
  const usuario = String(b.usuario || "").trim().toLowerCase(), clave = String(b.clave || "");
  if (usuario.length < 3) return J({ ok: false, mensaje: "El usuario debe tener mínimo 3 letras." }, 400);
  if (clave.length < 6) return J({ ok: false, mensaje: "La contraseña debe tener mínimo 6 caracteres." }, 400);
  const hash = await sha256("sellamaagano:" + usuario + "|" + clave);
  const { e } = await cambiar(async x => {
    const aj = { ...(x.docs["ajustes/general"] || {}) };
    aj.adminUsuario = usuario; aj.adminHash = hash; aj.restablecido = new Date().toISOString();
    x.rev += 1; x.docs["ajustes/general"] = aj; x.revs["ajustes/general"] = x.rev; delete x.borr["ajustes/general"];
  });
  try { await respaldo(e); } catch {}
  return J({ ok: true, rev: e.rev });
}


/* ============================== CORREO (Gmail con contraseña de aplicación) ============================== */
const correoListo = () => !!(globalThis.__correoPrueba || (env("CORREO_USUARIO") && env("CORREO_CLAVE")));
const correoAdmin = () => String(env("ADMIN_CORREO") || env("CORREO_USUARIO") || "").trim();
const tapar = m => { const [a, d] = String(m || "").split("@"); return a ? a.slice(0, 2) + "•••@" + (d || "") : ""; };
const escH = t => String(t == null ? "" : t).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
function plantilla(titulo, bloques, url) {
  return `<!doctype html><html><body style="margin:0;background:#f3eee6;font-family:Arial,Helvetica,sans-serif;color:#1b140f">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3eee6;padding:24px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:14px;overflow:hidden">
<tr><td style="height:6px;background:linear-gradient(90deg,#c62828 50%,#1f7a45 50%);background-color:#c62828"></td></tr>
<tr><td style="padding:22px 24px 6px"><div style="font-size:13px;font-weight:bold;letter-spacing:.08em;color:#b8860b">SE LLAMA A GANO · EN VIVO</div>
<h1 style="margin:8px 0 0;font-size:24px;line-height:1.2">${escH(titulo)}</h1></td></tr>
<tr><td style="padding:10px 24px 20px;font-size:15px;line-height:1.55">${bloques}</td></tr>
${url ? `<tr><td style="padding:0 24px 24px"><a href="${escH(url)}" style="display:inline-block;background:#1f7a45;color:#fff;text-decoration:none;font-weight:bold;padding:13px 22px;border-radius:10px">Abrir la transmisión</a></td></tr>` : ""}
<tr><td style="padding:14px 24px;background:#faf7f2;font-size:12px;color:#7a6c5c">Acceso para un solo dispositivo. Si se abre en otro, se elimina y no hay reembolso. Prohibido grabar o retransmitir.<br>Ing. Francisco Jared Lara Rodríguez · WhatsApp 918-125-5735</td></tr>
</table></td></tr></table></body></html>`;
}
const cajaDato = (et, v) => `<div style="background:#faf7f2;border:1px dashed #c9b48f;border-radius:10px;padding:10px 14px;margin:8px 0"><div style="font-size:12px;color:#7a6c5c">${escH(et)}</div><div style="font-size:22px;font-weight:bold;letter-spacing:.08em">${escH(v)}</div></div>`;
async function enviarCorreo(para, asunto, html, texto) {
  if (!para || !/@/.test(para)) return false;
  if (globalThis.__correoPrueba) { await globalThis.__correoPrueba(para, asunto, html, texto); return true; }
  const user = env("CORREO_USUARIO"), pass = String(env("CORREO_CLAVE") || "").replace(/\s/g, "");
  if (!user || !pass) return false;
  const nm = (await import("nodemailer")).default;
  const tr = nm.createTransport({ host: env("CORREO_SMTP") || "smtp.gmail.com", port: 465, secure: true, auth: { user, pass } });
  await tr.sendMail({ from: `"SE LLAMA A GANO" <${user}>`, to: para, subject: asunto, html, text: texto });
  return true;
}
async function correoSeguro(...a) { try { return await enviarCorreo(...a); } catch (e) { console.log("correo", e && e.message); return false; } }
function urlSitio(req) { try { return new URL(req.url).origin; } catch { return ""; } }
async function correoAcceso(req, t, cuentaU) {
  const para = (cuentaU && cuentaU.correo) || t.correo; if (!para) return false;
  const c = await cfgVivo(); const e = (c.eventos || []).find(x => x.id === t.evento) || c.evento || {};
  const url = urlSitio(req) + "/envivo.html#accesos";
  return correoSeguro(para, "Tu acceso para " + (e.nombre || "la transmisión en vivo"),
    plantilla("Tu acceso está listo", `<p>Hola ${escH(String((cuentaU && cuentaU.nombre) || t.nombre || "").split(" ")[0])}, ya tienes tu acceso para <b>${escH(e.nombre || "el evento")}</b>${e.fecha ? " (" + escH(cuandoDe(e)) + ")" : ""}.</p>${cajaDato("Usuario", t.u)}${cajaDato("Contraseña", t.p)}<p>Entra con tu cuenta en la página y toca <b>Ver en vivo</b>, o usa este usuario y contraseña.</p>`, url),
    `Tu acceso para ${e.nombre || "el evento"}: usuario ${t.u}, contraseña ${t.p}. Entra en ${url}`);
}
async function cuentaCodigoCorreo(req, context) {
  const b = await cuentaBody(req); const g = geoDe(req, context);
  if (!correoListo()) return J({ ok: false, mensaje: "El envío por correo no está activado. Usa tu código de recuperación o pide ayuda." }, 400);
  if (!(await limite("mc-" + (g.ip || "x").replace(/[^0-9a-f.:]/gi, ""), 8))) return J({ ok: false, mensaje: "Demasiados intentos. Espera una hora." }, 429);
  const k = claveMail(b.usuario) || claveTel(b.usuario); const st = ctaStore();
  const ix = k ? await st.get("i/" + k, { type: "json" }) : null; const u = ix ? await st.get("u/" + ix.id, { type: "json" }) : null;
  if (u && u.correo) {
    const code = azar(6, "0123456789"); u.mc = { h: await sha256("mc:" + u.id + ":" + code), exp: Date.now() + 15 * 60000, n: 0 };
    await st.setJSON("u/" + u.id, u);
    await correoSeguro(u.correo, "Tu código: " + code, plantilla("Recupera tu cuenta", `<p>Hola ${escH(String(u.nombre).split(" ")[0])}, usa este código para poner una contraseña nueva. Vence en 15 minutos.</p>${cajaDato("Código", code)}<p style="font-size:13px;color:#7a6c5c">Si tú no lo pediste, ignora este correo.</p>`), `Tu código para recuperar tu cuenta: ${code} (vence en 15 minutos)`);
    return J({ ok: true, a: tapar(u.correo) });
  }
  return J({ ok: true, a: "" });
}
async function cuentaRecuperarCorreo(req, context) {
  const b = await cuentaBody(req);
  const k = claveMail(b.usuario) || claveTel(b.usuario); const st = ctaStore();
  const ix = k ? await st.get("i/" + k, { type: "json" }) : null; const u = ix ? await st.get("u/" + ix.id, { type: "json" }) : null;
  const malo = J({ ok: false, mensaje: "El código no es correcto o ya venció. Pide uno nuevo." }, 403);
  if (!u || !u.mc || u.mc.exp < Date.now() || u.mc.n >= 5) return malo;
  if ((await sha256("mc:" + u.id + ":" + String(b.codigo || "").replace(/\D/g, ""))) !== u.mc.h) { u.mc.n++; await st.setJSON("u/" + u.id, u); return malo; }
  const n = String(b.nueva || ""); if (n.length < 6) return J({ ok: false, mensaje: "La nueva contraseña debe tener mínimo 6 caracteres." }, 400);
  u.hash = await hashClave(n, u.sal); delete u.temporal; delete u.mc; u.cambioClave = Date.now(); u.ultimo = Date.now(); u.ingresos = (u.ingresos || 0) + 1;
  await st.setJSON("u/" + u.id, u);
  const c = await cfgVivo();
  return J({ ok: true, token: await tokenSesion(c, { k: "cta", id: u.id, exp: Date.now() + 90 * 86400000 }), perfil: perfil(u) });
}
async function adminCodigoCorreo(req, context) {
  const g = geoDe(req, context);
  if (!correoListo() || !correoAdmin()) return J({ ok: false, mensaje: "El correo no está activado en Netlify (CORREO_USUARIO y CORREO_CLAVE)." }, 400);
  if (!(await limite("amc-" + (g.ip || "x").replace(/[^0-9a-f.:]/gi, ""), 5))) return J({ ok: false, mensaje: "Demasiados intentos. Espera una hora." }, 429);
  const code = azar(6, "0123456789");
  await vivo().setJSON("adm-codigo", { h: await sha256("amc:" + code), exp: Date.now() + 15 * 60000, n: 0 });
  const ok = await correoSeguro(correoAdmin(), "Código de administrador: " + code, plantilla("Restablecer acceso de administrador", `<p>Alguien pidió cambiar el usuario y la contraseña de administrador${g.ciudad ? " desde " + escH(g.ciudad) : ""}. Si fuiste tú, usa este código. Vence en 15 minutos.</p>${cajaDato("Código", code)}<p style="font-size:13px;color:#7a6c5c">Si no fuiste tú, ignora este correo: sin el código nadie puede cambiar tu acceso.</p>`), `Código de administrador: ${code}`);
  if (!ok) return J({ ok: false, mensaje: "No se pudo mandar el correo. Revisa CORREO_USUARIO y CORREO_CLAVE en Netlify." }, 502);
  return J({ ok: true, a: tapar(correoAdmin()) });
}


/* ============================== EN VIVO: marcador del derby para quien tiene acceso ============================== */
async function vivoMarcador(req) {
  let b = {}; try { b = await req.json(); } catch {}
  const c = await cfgVivo(); normEventos(c);
  let evId = null, ok = false;
  const s = await leerSesion(c, String(b.token || ""));
  if (s && s.u) { const t = await vivo().get(kB(s.u), { type: "json" }); if (t && !t.bloqueado) { ok = true; evId = s.ev || t.evento; } }
  if (!ok && b.cta) {
    const u = await cuentaDe(c, String(b.cta)); if (u) {
      const mt = claveTel(u.tel); const bs = (await boletos()).filter(x => !x.bloqueado && (x.cuenta === u.id || (mt && claveTel(x.tel) === mt)));
      const pref = bs.find(x => x.evento === b.evento) || bs[0]; if (pref) { ok = true; evId = pref.evento; }
    }
  }
  if (!ok) return J({ ok: false, motivo: "sin-acceso" }, 403);
  const ev = (c.eventos || []).find(x => x.id === evId) || c.evento || {};
  const { e } = await leer();
  const ders = Object.entries(e.docs || {}).filter(([k, v]) => k.startsWith("derbis/") && v && !e.borr[k] && !v.hist).map(([, v]) => v);
  let d = (ev.derby && ders.find(x => x.id === ev.derby)) || ders.filter(x => ev.fecha && x.fecha === ev.fecha && (x.peleas || []).length).sort((a, z) => (z.actualizado || 0) - (a.actualizado || 0))[0]
    || ders.filter(x => (x.peleas || []).length).sort((a, z) => (z.actualizado || 0) - (a.actualizado || 0))[0];
  if (!d) return J({ ok: true, derby: null });
  const aj = e.docs["ajustes/general"] || {};
  const gallos = {};
  (d.partidos || []).forEach(p => (p.gallos || []).forEach(g => { gallos[g.id] = { p: p.id, an: g.anillo || "", pe: g.peso, co: g.color || "", f: g.foto || "", ob: g.ob ? 1 : 0 }; }));
  return J({ ok: true, unidad: aj.unidad || "g", derby: {
    id: d.id, nombre: d.nombre, fecha: d.fecha, lugar: d.lugar || "", puntos: d.puntos || { g: 1, t: 0.5, p: 0 }, desempate: d.desempate || "tiempo", enTurno: d.enTurno || null,
    partidos: (d.partidos || []).map(p => ({ id: p.id, n: p.nombre || "" })), gallos,
    peleas: (d.peleas || []).map(x => ({ id: x.id, n: x.num, r: x.ronda, a: x.a, b: x.b, res: x.res || null, t: x.tiempo ?? null, s: x.saltada || 0 })),
  } }, 200, { "Cache-Control": "no-store" });
}

async function apiRespaldos(req) {
  if (!(await adminDe(req))) return J({ error: "permiso" }, 403);
  const { blobs } = await datos().list({ prefix: "respaldos/" });
  return J({ respaldos: blobs.map(b => b.key.slice(10)).sort().reverse() });
}
async function apiRespaldo(req, k) {
  if (!(await adminDe(req))) return J({ error: "permiso" }, 403);
  if (!/^[0-9-]{10}_[0-9]{2}h$/.test(k)) return J({ error: "ruta" }, 400);
  const r = await datos().get("respaldos/" + k, { type: "json" });
  return r ? J(r) : J({ error: "no existe" }, 404);
}

/* ============================== EN VIVO: llaves y firmas ============================== */
async function cfgVivo() {
  const st = vivo();
  let c = await st.get("config", { type: "json" });
  if (c && c.jwkPriv) { normEventos(c); return c; }
  const par = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
  const base = {
    secreto: b64u(crypto.getRandomValues(new Uint8Array(32))),
    jwkPriv: await crypto.subtle.exportKey("jwk", par.privateKey),
    jwkPub: await crypto.subtle.exportKey("jwk", par.publicKey),
    kid: "sla-" + Date.now().toString(36),
    evento: null, servidor: null, region: "lax"
  };
  await st.setJSON("config", base, { onlyIfNew: true });
  const c2 = await st.get("config", { type: "json" }); normEventos(c2); return c2;
}
/* ---------- varios eventos: "evento" es el que se transmite ahora ---------- */
function normEventos(x) {
  if (!x) return x;
  if (!Array.isArray(x.eventos)) { x.eventos = x.evento ? [{ ...x.evento }] : []; if (x.evento && x.actualId === undefined) x.actualId = x.evento.id; }
  const a = x.eventos.find(e => e.id === x.actualId);
  x.evento = a ? { ...a } : null;
  return x;
}
const hoyMx = () => new Date(Date.now() - 6 * 3600000).toISOString().slice(0, 10);
function camposEvento(e, b) {
  const t = (k, n) => String(b[k] ?? "").trim().slice(0, n);
  if (b.precio != null) e.precio = Number(b.precio) || 0;
  if (b.precioPreventa != null) e.precioPreventa = Number(b.precioPreventa) || 0;
  if (b.preventaHasta != null) e.preventaHasta = /^\d{4}-\d{2}-\d{2}$/.test(b.preventaHasta) ? b.preventaHasta : "";
  if (b.fecha != null) e.fecha = /^\d{4}-\d{2}-\d{2}$/.test(b.fecha) ? b.fecha : "";
  if (b.hora != null) e.hora = t("hora", 30);
  if (b.lugar != null) e.lugar = t("lugar", 80);
  if (b.cuando != null) e.cuando = t("cuando", 80);
  if (b.derby != null) e.derby = t("derby", 60);
}
function precioDe(e) {
  const pre = Number(e.precioPreventa) || 0;
  const vig = pre > 0 && (!e.preventaHasta || hoyMx() <= e.preventaHasta);
  return { monto: vig ? pre : (Number(e.precio) || 0), tipo: vig ? "Preventa" : "Normal", preventaVigente: vig };
}
function cuandoDe(e) {
  if (e.cuando) return e.cuando;
  if (!e.fecha) return e.hora || "";
  const d = new Date(e.fecha + "T12:00:00Z");
  const t = d.toLocaleDateString("es-MX", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
  return t.charAt(0).toUpperCase() + t.slice(1) + (e.hora ? " · " + e.hora : "");
}
function evPublico(e, c) {
  const p = precioDe(e);
  return { id: e.id, nombre: e.nombre, fecha: e.fecha || "", hora: e.hora || "", lugar: e.lugar || "", cuando: cuandoDe(e), precio: Number(e.precio) || 0, precioPreventa: Number(e.precioPreventa) || 0, preventaHasta: e.preventaHasta || "", preventaVigente: p.preventaVigente, montoActual: p.monto, tipo: p.tipo,
    enVenta: e.enVenta !== false && !e.terminado, actual: e.id === c.actualId, enLinea: e.id === c.actualId && !!(c.servidor && c.servidor.listo), terminado: !!e.terminado };
}
async function guardarCfg(fn) {
  const st = vivo();
  for (let i = 0; i < 8; i++) {
    await cfgVivo();
    const r = await st.getWithMetadata("config", { type: "json" });
    const c = normEventos(r.data);
    if ((await fn(c)) === false) return c;
    if (c.evento && !c.eventos.some(e => e.id === c.evento.id)) { c.eventos.push({ ...c.evento }); c.actualId = c.evento.id; }
    else if (c.evento) { const i = c.eventos.findIndex(e => e.id === c.evento.id); c.eventos[i] = { ...c.eventos[i], ...c.evento }; }
    normEventos(c);
    const w = await st.setJSON("config", c, { onlyIfMatch: r.etag });
    if (w && w.modified === false) { await new Promise(r2 => setTimeout(r2, 60 + Math.random() * 200)); continue; }
    return c;
  }
  throw new Error("ocupado");
}
async function jwt(c, payload) {
  const key = await crypto.subtle.importKey("jwk", c.jwkPriv, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const cab = b64uJ({ alg: "RS256", typ: "JWT", kid: c.kid });
  const cue = b64uJ(payload);
  const firma = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, enc.encode(cab + "." + cue));
  return cab + "." + cue + "." + b64u(firma);
}
async function hmac(secreto, txt) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secreto), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64u(await crypto.subtle.sign("HMAC", key, enc.encode(txt)));
}
async function tokenSesion(c, o) { const p = b64uJ(o); return p + "." + await hmac(c.secreto, p); }
async function leerSesion(c, t) {
  if (!t || typeof t !== "string" || !t.includes(".")) return null;
  const [p, f] = t.split(".");
  if ((await hmac(c.secreto, p)) !== f) return null;
  try { const o = JSON.parse(Buffer.from(p, "base64url").toString("utf8")); return o.exp > Date.now() ? o : null; } catch { return null; }
}
const ahoraS = () => Math.floor(Date.now() / 1000);
const hostDe = ip => ip ? ip.replace(/\./g, "-") + ".sslip.io" : "";

/* ============================== EN VIVO: boletos ============================== */
const kB = u => "b/" + u.toUpperCase();
async function boleto(u) { return u ? await vivo().get(kB(u), { type: "json" }) : null; }
async function guardarBoleto(b) { await vivo().setJSON(kB(b.u), b); }
async function boletos() {
  const st = vivo();
  const { blobs } = await st.list({ prefix: "b/" });
  const res = await Promise.all(blobs.map(x => st.get(x.key, { type: "json" })));
  return res.filter(Boolean);
}
const LETRAS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const azar = (n, abc = LETRAS) => [...crypto.getRandomValues(new Uint8Array(n))].map(x => abc[x % abc.length]).join("");
function geoDe(req, context) {
  const g = context?.geo || {};
  return {
    ip: context?.ip || req.headers.get("x-nf-client-connection-ip") || req.headers.get("x-forwarded-for")?.split(",")[0] || "",
    ciudad: g.city || "", region: g.subdivision?.name || "", pais: g.country?.code || "",
    lat: typeof g.latitude === "number" ? Math.round(g.latitude * 100) / 100 : null,
    lon: typeof g.longitude === "number" ? Math.round(g.longitude * 100) / 100 : null
  };
}
const publico = b => ({ u: b.u, p: b.p, evento: b.evento, nombre: b.nombre || "", creado: b.creado, disp: b.disp ? b.disp.slice(0, 6) : "", dispInfo: b.dispInfo || "", ip: b.ip || "", ciudad: b.ciudad || "", region: b.region || "", pais: b.pais || "", lat: b.lat ?? null, lon: b.lon ?? null, primera: b.primera || 0, ultima: b.ultima || 0, bloqueado: !!b.bloqueado, intentos: b.intentos || [], cliente: b.cliente || "", tel: b.tel || "", monto: b.monto ?? null, pagado: b.pagado !== false, metodo: b.metodo || "", ref: b.ref || "", pagadoEn: b.pagadoEn || 0, entregado: b.entregado || 0, canal: b.canal || "", cuenta: b.cuenta || "", confirmado: b.confirmado || 0, bloqueoMotivo: b.bloqueoMotivo || "" });

/* ============================== EN VIVO: Vultr ============================== */
const VULTR = () => env("VULTR_API_BASE") || "https://api.vultr.com/v2";
async function vultr(metodo, ruta, cuerpo) {
  const key = env("VULTR_API_KEY");
  if (!key) throw { codigo: "falta-clave" };
  let ultimo;
  for (let i = 0; i < 4; i++) {
    let r;
    try {
      r = await fetch(VULTR() + ruta, { method: metodo, headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" }, body: cuerpo ? JSON.stringify(cuerpo) : undefined, signal: AbortSignal.timeout(8000) });
    } catch (e) { ultimo = { codigo: "vultr-red" }; await new Promise(x => setTimeout(x, 400 * 2 ** i)); continue; }
    if (r.status === 429 || r.status >= 500) { ultimo = { codigo: "vultr-" + r.status }; await new Promise(x => setTimeout(x, 400 * 2 ** i)); continue; }
    const txt = await r.text();
    let j = {}; try { j = txt ? JSON.parse(txt) : {}; } catch {}
    if (r.status === 401 || r.status === 403) throw { codigo: "clave-mala", detalle: j.error || "" };
    if (r.status === 404) throw { codigo: "no-existe" };
    if (!r.ok) throw { codigo: "vultr-" + r.status, detalle: j.error || txt.slice(0, 200) };
    return j;
  }
  throw ultimo || { codigo: "vultr-red" };
}

const MTX = "v1.12.3";
const CADDY = "2.8.4";
function guion({ host, jwks, origen, jwksJson }) {
  return `#!/bin/bash
# SE LLAMA A GANO · servidor de transmisión (se borra al apagar)
exec > /var/log/sellamaagano.log 2>&1
set -x
ufw disable || true
systemctl stop unattended-upgrades || true
mkdir -p /opt/vivo && cd /opt/vivo
for i in 1 2 3 4 5; do curl -fsSL -o mtx.tgz https://github.com/bluenviron/mediamtx/releases/download/${MTX}/mediamtx_${MTX}_linux_amd64.tar.gz && break; sleep 5; done
for i in 1 2 3 4 5; do curl -fsSL -o caddy.tgz https://github.com/caddyserver/caddy/releases/download/v${CADDY}/caddy_${CADDY}_linux_amd64.tar.gz && break; sleep 5; done
tar xzf mtx.tgz && tar xzf caddy.tgz caddy
sed -i -E 's/^authMethod:.*/authMethod: jwt/' mediamtx.yml
sed -i -E 's|^authJWTJWKS:.*|authJWTJWKS: ${jwksJson ? "http://127.0.0.1:7071/jwks" : jwks}|' mediamtx.yml
sed -i -E 's/^(rtsp|webrtc|srt):.*/\\1: no/' mediamtx.yml
sed -i -E 's/^hlsAddress:.*/hlsAddress: 127.0.0.1:8888/' mediamtx.yml
sed -i -E 's/^apiAddress:.*/apiAddress: 127.0.0.1:9997/' mediamtx.yml
cat > Caddyfile <<'EOF'
${jwksJson ? "http://127.0.0.1:7071 {\n\tbind 127.0.0.1\n\theader Content-Type application/json\n\trespond `" + jwksJson + "` 200\n}\n" : ""}${host} {
	@pre method OPTIONS
	header Access-Control-Allow-Origin "*"
	header Access-Control-Allow-Headers "Authorization, Range, Content-Type"
	header Access-Control-Allow-Methods "GET, OPTIONS"
	header Access-Control-Max-Age "600"
	respond @pre 204
	reverse_proxy 127.0.0.1:8888 {
		header_down -Access-Control-Allow-Origin
		header_down -Access-Control-Allow-Credentials
		header_down -Access-Control-Allow-Headers
		header_down -Access-Control-Allow-Methods
	}
}
EOF
cat > /etc/systemd/system/mediamtx.service <<'EOF'
[Unit]
After=network-online.target
[Service]
WorkingDirectory=/opt/vivo
ExecStart=/opt/vivo/mediamtx /opt/vivo/mediamtx.yml
Restart=always
RestartSec=2
[Install]
WantedBy=multi-user.target
EOF
cat > /etc/systemd/system/caddy.service <<'EOF'
[Unit]
After=network-online.target
[Service]
WorkingDirectory=/opt/vivo
Environment=HOME=/root
ExecStart=/opt/vivo/caddy run --config /opt/vivo/Caddyfile --adapter caddyfile
Restart=always
RestartSec=3
[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable --now mediamtx caddy
`;
}

async function estadoServidor(c, probar) {
  const s = c.servidor;
  if (!s || !s.id) return { estado: c.creando && Date.now() - c.creando < 90000 ? "creando" : "apagado", ip: c.ipFija || "", host: hostDe(c.ipFija) };
  let inst;
  try { inst = (await vultr("GET", "/instances/" + s.id)).instance; }
  catch (e) {
    if (e.codigo === "no-existe") { await guardarCfg(x => { x.servidor = null; }); return { estado: "apagado", ip: c.ipFija || "", host: hostDe(c.ipFija) }; }
    return { estado: "desconocido", error: e.codigo, ip: s.ip, host: s.host, creado: s.creado };
  }
  const base = { ip: s.ip, host: s.host, creado: s.creado, horas: (Date.now() - s.creado) / 3600000 };
  if (inst.status !== "active" || inst.server_status !== "ok") return { ...base, estado: "creando" };
  if (!probar) return { ...base, estado: s.listo ? "listo" : "instalando" };
  try {
    await fetch("https://" + s.host + "/", { signal: AbortSignal.timeout(4000) });
    if (!s.listo) await guardarCfg(x => { if (x.servidor) x.servidor.listo = true; });
    return { ...base, estado: "listo" };
  } catch { return { ...base, estado: "instalando" }; }
}

async function encender(req, c) {
  if (c.servidor && c.servidor.id) return;
  if (c.creando && Date.now() - c.creando < 90000) return;
  await guardarCfg(x => { x.creando = Date.now(); });
  try { await crearServidor(req, c); }
  catch (e) { await guardarCfg(x => { x.creando = 0; }); throw e; }
}
async function crearServidor(req, c) {
  const region = c.region || "lax";
  let ipFija = c.ipFija, ipId = c.ipId;
  const adoptar = async inst => { const host = hostDe(ipFija || inst.main_ip); await guardarCfg(x => { x.creando = 0; x.servidor = { id: inst.id, ip: ipFija || inst.main_ip, host, creado: Date.now(), listo: false }; }); return true; };
  // ¿ya hay un servidor nuestro encendido (por ejemplo de un intento anterior)? se reutiliza en lugar de crear otro
  try { const l = await vultr("GET", "/instances?label=sellamaagano-envivo&per_page=50"); const mio = (l.instances || []).find(i => i.label === "sellamaagano-envivo" && (!ipFija || i.main_ip === ipFija)); if (mio && await adoptar(mio)) return; } catch {}
  if (ipId) {
    try {
      const rip = (await vultr("GET", "/reserved-ips/" + ipId)).reserved_ip || {};
      if (rip.instance_id) { // la IP fija quedó pegada a otro servidor: se suelta
        let otro = null; try { otro = (await vultr("GET", "/instances/" + rip.instance_id)).instance; } catch {}
        if (otro && /sellamaagano/.test(otro.label || "") && await adoptar(otro)) return;
        try { await vultr("POST", "/reserved-ips/" + ipId + "/detach"); await new Promise(r => setTimeout(r, 2500)); } catch {}
      }
    } catch (e) { if (e.codigo === "no-existe") { ipFija = ""; ipId = ""; } else throw e; }
  }
  if (!ipId) {
    const r = await vultr("POST", "/reserved-ips", { region, ip_type: "v4", label: "sellamaagano-envivo" });
    ipId = r.reserved_ip.id; ipFija = r.reserved_ip.subnet;
    await guardarCfg(x => { x.ipId = ipId; x.ipFija = ipFija; });
  }
  let osId = 2284;
  try { const os = await vultr("GET", "/os?per_page=500"); const u = (os.os || []).find(o => /ubuntu 24\.04/i.test(o.name) && /x64/i.test(o.name)); if (u) osId = u.id; } catch {}
  const origen = new URL(req.url).origin;
  const host = hostDe(ipFija);
  const user_data = Buffer.from(guion({ host, jwks: origen + "/api/vivo/jwks", origen, jwksJson: JSON.stringify({ keys: [{ kty: c.jwkPub.kty, n: c.jwkPub.n, e: c.jwkPub.e, alg: "RS256", use: "sig", kid: c.kid }] }) })).toString("base64");
  let inst, ultimoError;
  for (const plan of ["vc2-1c-1gb", "vc2-1c-2gb", "vc2-2c-4gb"]) {
    try {
      inst = (await vultr("POST", "/instances", { region, plan, os_id: osId, label: "sellamaagano-envivo", hostname: "envivo", reserved_ipv4: ipId, user_data, backups: "disabled", enable_ipv6: false })).instance;
      break;
    } catch (e) {
      ultimoError = e; if (e.codigo === "clave-mala" || e.codigo === "falta-clave") throw e;
      if (/already attached/i.test(String(e.detalle || e.mensaje || ""))) { // otro intento sí lo creó: se usa ese
        try { const l = await vultr("GET", "/instances?label=sellamaagano-envivo&per_page=50"); const mio = (l.instances || [])[0]; if (mio && await adoptar(mio)) return; } catch {}
        try { await vultr("POST", "/reserved-ips/" + ipId + "/detach"); await new Promise(r => setTimeout(r, 2500)); } catch {}
      }
    }
  }
  if (!inst) { await guardarCfg(x => { x.creando = 0; }); throw ultimoError || { codigo: "no-se-pudo" }; }
  await guardarCfg(x => { x.creando = 0; x.servidor = { id: inst.id, ip: ipFija, host, creado: Date.now(), listo: false }; });
}

async function apagar(c) {
  if (!c.servidor || !c.servidor.id) return;
  try { await vultr("DELETE", "/instances/" + c.servidor.id); } catch (e) { if (e.codigo !== "no-existe") throw e; }
  await guardarCfg(x => { x.servidor = null; });
}

/* ============================== EN VIVO: rutas ============================== */
const VIVO_ACTIVO_MS = 75 * 1000;
const MOTIVOS = {
  "no-existe": "Usuario o contraseña incorrectos.",
  "bloqueado": "Este boleto fue bloqueado. Comunícate con el organizador.",
  "otro-dispositivo": "Este boleto ya se está usando en otro dispositivo. Cada boleto sirve para un solo dispositivo.",
  "bloqueado-otro": "Este boleto se abrió en otro dispositivo y quedó ELIMINADO. Cada boleto es para un solo dispositivo y no hay reembolso. Comunícate con administración.",
  "vencido": "Este boleto es de otro evento o el evento ya terminó.",
  "sin-evento": "Todavía no hay evento en vivo.",
  "sesion": "Tu sesión terminó. Vuelve a entrar."
};
const falla = (m, s = 403) => J({ ok: false, motivo: m, mensaje: MOTIVOS[m] || "No se pudo entrar." }, s);

async function vivoEntrar(req, context) {
  let b; try { b = await req.json(); } catch { return falla("no-existe", 400); }
  const u = String(b.usuario || "").trim().toUpperCase(), p = String(b.clave || "").trim(), disp = String(b.disp || "").slice(0, 80);
  if (!u || !p || disp.length < 16) return falla("no-existe", 400);
  const c = await cfgVivo();
  const t = await boleto(u);
  if (!t || t.p !== p) return falla("no-existe");
  if (t.bloqueado) return falla(t.bloqueoMotivo === "otro-dispositivo" ? "bloqueado-otro" : "bloqueado");
  if (!c.evento || t.evento !== c.evento.id || !c.evento.activo) {
    const suyo = c.eventos.find(e => e.id === t.evento);
    if (suyo && !suyo.terminado) return J({ ok: false, motivo: "aun-no", mensaje: `Tu acceso es para «${suyo.nombre}»${cuandoDe(suyo) ? " (" + cuandoDe(suyo) + ")" : ""}. Podrás entrar cuando empiece la transmisión de ese evento.` }, 403);
    return falla(c.evento && c.evento.activo ? "vencido" : "sin-evento");
  }
  const g = geoDe(req, context);
  if (t.disp && t.disp !== disp) {
    t.intentos = [...(t.intentos || []), { f: Date.now(), info: String(b.info || "").slice(0, 120), ...g }].slice(-5);
    if (c.bloqueoEstricto !== false) { t.bloqueado = true; t.bloqueoMotivo = "otro-dispositivo"; t.bloqueoEn = Date.now(); }
    await guardarBoleto(t);
    return falla(c.bloqueoEstricto !== false ? "bloqueado-otro" : "otro-dispositivo");
  }
  if (!t.disp) { t.disp = disp; t.dispInfo = String(b.info || "").slice(0, 120); t.primera = Date.now(); }
  Object.assign(t, g, { ultima: Date.now() });
  await guardarBoleto(t);
  const token = await tokenSesion(c, { u, d: disp, ev: c.evento.id, exp: Date.now() + 16 * 3600000 });
  return J({ ok: true, token, usuario: u, evento: c.evento.nombre || "" });
}

async function vivoLatido(req, context) {
  let b; try { b = await req.json(); } catch { b = {}; }
  const c = await cfgVivo();
  const s = await leerSesion(c, b.token);
  if (!s) return falla("sesion", 401);
  const t = await boleto(s.u);
  if (!t) return falla("no-existe");
  if (t.bloqueado) return falla(t.bloqueoMotivo === "otro-dispositivo" ? "bloqueado-otro" : "bloqueado");
  if (t.disp !== s.d) return falla("otro-dispositivo");
  if (!c.evento || !c.evento.activo || c.evento.id !== s.ev || t.evento !== s.ev) return falla("vencido");
  const g = geoDe(req, context);
  Object.assign(t, g, { ultima: Date.now(), viendo: !!b.viendo });
  await guardarBoleto(t);
  const srv = c.servidor && c.servidor.id && c.servidor.listo ? c.servidor : null;
  const out = { ok: true, usuario: t.u, evento: c.evento.nombre || "", servidor: !!srv };
  if (srv) {
    out.url = (env("VIVO_ESQUEMA") || "https") + "://" + srv.host + "/envivo/index.m3u8";
    out.jwt = await jwt(c, { sub: t.u, iat: ahoraS(), exp: ahoraS() + 180, mediamtx_permissions: [{ action: "read", path: "envivo" }] });
  }
  return J(out);
}

async function vivoSalir(req) {
  let b; try { b = await req.json(); } catch { b = {}; }
  const c = await cfgVivo();
  const s = await leerSesion(c, b.token);
  if (s) { const t = await boleto(s.u); if (t && t.disp === s.d) { t.ultima = Date.now() - VIVO_ACTIVO_MS - 1000; t.viendo = false; await guardarBoleto(t); } }
  return J({ ok: true });
}

async function vivoAdmin(req, accion) {
  if (!(await adminDe(req))) return J({ error: "permiso" }, 403);
  let b = {}; if (req.method === "POST") { try { b = await req.json(); } catch {} }
  let c = await cfgVivo();
  try {
    switch (accion) {
      case "estado": {
        const srv = await estadoServidor(c, req.method === "GET" && new URL(req.url).searchParams.get("probar") === "1");
        c = await cfgVivo();
        const lista = (await boletos()).map(publico).sort((a, z) => (z.creado || 0) - (a.creado || 0));
        const ahora = Date.now();
        const obs = c.ipFija ? { servidor: "rtmp://" + c.ipFija, clave: "envivo?user=obs&pass=" + await jwt(c, { sub: "obs", iat: ahoraS(), exp: ahoraS() + 3 * 365 * 86400, mediamtx_permissions: [{ action: "publish", path: "envivo" }] }) } : null;
        const sols = (await solicitudes()).map(solPublica).sort((a, z) => (z.creado || 0) - (a.creado || 0)).slice(0, 300);
        const nAyudas = (await ctaStore().list({ prefix: "r/" })).blobs.length;
        return J({ ok: true, nAyudas, solicitudes: sols, eventos: c.eventos.map(e => ({ ...e, ...evPublico(e, c) })), actualId: c.actualId || null, ahora, evento: c.evento, venta: c.venta || null, partidosVen: c.partidosVen === true, bloqueoEstricto: c.bloqueoEstricto !== false, servidor: srv, obs, ipFija: c.ipFija || "", tieneClave: !!env("VULTR_API_KEY"), boletos: lista, activoMs: VIVO_ACTIVO_MS });
      }
      case "evento": {
        const nombre = String(b.nombre || "").trim().slice(0, 120) || "Evento en vivo";
        const id = "ev" + Date.now().toString(36);
        await guardarCfg(x => {
          const e = { id, nombre, creado: Date.now(), activo: true, enVenta: b.enVenta !== false };
          camposEvento(e, b); x.eventos.push(e);
          if (!x.actualId || !x.eventos.some(y => y.id === x.actualId) || b.actual) x.actualId = id;
          x.evento = null; normEventos(x);
        });
        return J({ ok: true, id });
      }
      case "evento-editar": {
        await guardarCfg(x => { const e = x.eventos.find(y => y.id === (b.id || x.actualId)); if (!e) return false; if (b.nombre != null) e.nombre = String(b.nombre).slice(0, 120); camposEvento(e, b);
          if (b.activo != null) e.activo = !!b.activo; if (b.enVenta != null) e.enVenta = !!b.enVenta; if (b.terminado != null) { e.terminado = !!b.terminado; if (e.terminado) e.activo = false; } x.evento = null; normEventos(x); });
        return J({ ok: true });
      }
      case "evento-actual": {
        await guardarCfg(x => { const e = x.eventos.find(y => y.id === b.id); if (!e) return false; x.actualId = e.id; e.activo = true; e.terminado = false; x.evento = null; normEventos(x); });
        return J({ ok: true });
      }
      case "evento-borrar": {
        const quedan = (await boletos()).filter(t => t.evento === b.id).length;
        if (quedan && !b.forzar) return J({ error: `Este evento tiene ${quedan} boletos. Termínalo en lugar de borrarlo.` }, 400);
        await guardarCfg(x => { x.eventos = x.eventos.filter(y => y.id !== b.id); if (x.actualId === b.id) x.actualId = null; x.evento = null; normEventos(x); });
        return J({ ok: true });
      }
      case "boletos": {
        const evB = c.eventos.find(e => e.id === (b.evento || c.actualId));
        if (!evB) return J({ error: "Primero crea el evento." }, 400);
        c.evento = evB;
        const n = Math.max(1, Math.min(200, parseInt(b.n, 10) || 1));
        const nombre = String(b.nombre || "").slice(0, 80);
        const pago = { tel: String(b.tel || "").slice(0, 20), monto: b.monto === "" || b.monto == null ? precioDe(c.evento).monto : Number(b.monto) || 0, pagado: b.pagado !== false, metodo: String(b.metodo || "").slice(0, 30), ref: String(b.ref || "").slice(0, 60), canal: String(b.canal || "").slice(0, 20) };
        const hechos = [];
        for (let i = 0; i < n; i++) {
          let u; do { u = "JR" + azar(4); } while (await boleto(u));
          const t = { u, p: azar(6, "0123456789"), evento: c.evento.id, nombre: n === 1 ? nombre : (nombre ? nombre + " " + (i + 1) : ""), creado: Date.now() + i, disp: "", bloqueado: false, cliente: nombre, ...pago, pagadoEn: pago.pagado ? Date.now() : 0 };
          await guardarBoleto(t); hechos.push(publico(t));
        }
        return J({ ok: true, boletos: hechos });
      }
      case "boleto": {
        const t = await boleto(String(b.u || ""));
        if (!t) return J({ error: "No existe" }, 404);
        if (b.accion === "borrar") { await vivo().delete(kB(t.u)); return J({ ok: true }); }
        if (b.accion === "liberar") { t.disp = ""; t.dispInfo = ""; t.intentos = []; t.ultima = 0; if (t.bloqueoMotivo === "otro-dispositivo") { t.bloqueado = false; t.bloqueoMotivo = ""; } }
        if (b.accion === "bloquear") t.bloqueado = true;
        if (b.accion === "desbloquear") { t.bloqueado = false; t.bloqueoMotivo = ""; }
        if (b.accion === "entregado") t.entregado = b.valor !== false ? Date.now() : 0;
        if (b.accion === "confirmado") t.confirmado = b.valor !== false ? Date.now() : 0;
        if (b.accion === "nombre") t.nombre = String(b.nombre || "").slice(0, 80);
        if (b.accion === "pago") {
          if (b.nombre != null) { t.nombre = String(b.nombre).slice(0, 80); t.cliente = t.nombre; }
          if (b.tel != null) t.tel = String(b.tel).slice(0, 20);
          if (b.monto != null) t.monto = Number(b.monto) || 0;
          if (b.metodo != null) t.metodo = String(b.metodo).slice(0, 30);
          if (b.ref != null) t.ref = String(b.ref).slice(0, 60);
          if (b.canal != null) t.canal = String(b.canal).slice(0, 20);
          if (b.pagado != null) { const ya = t.pagado !== false; t.pagado = !!b.pagado; if (t.pagado && !ya) t.pagadoEn = Date.now(); if (!t.pagado) t.pagadoEn = 0; }
        }
        await guardarBoleto(t);
        let mandado = false;
        if (b.accion === "entregado" && b.valor !== false && b.correo !== false) {
          let cu = t.cuenta ? await ctaStore().get("u/" + t.cuenta, { type: "json" }) : null;
          if (!cu && claveTel(t.tel)) { const ix = await ctaStore().get("i/" + claveTel(t.tel), { type: "json" }); if (ix) cu = await ctaStore().get("u/" + ix.id, { type: "json" }); }
          mandado = await correoAcceso(req, t, cu);
        }
        return J({ ok: true, correo: mandado });
      }
      case "correo-prueba": {
        if (!correoListo()) return J({ ok: false, mensaje: "Falta poner CORREO_USUARIO y CORREO_CLAVE en Netlify." });
        try { await enviarCorreo(correoAdmin(), "Prueba de correo de SE LLAMA A GANO", plantilla("El correo funciona", "<p>Si te llegó este correo, tus clientes ya reciben sus accesos y códigos por correo.</p>"), "El correo funciona."); return J({ ok: true, a: tapar(correoAdmin()) }); }
        catch (e) { return J({ ok: false, mensaje: "No se pudo mandar el correo: " + String(e && e.message || e).slice(0, 160) }); }
      }
      case "limpiar": {
        const st = vivo(); const todos = await boletos();
        const vivos = new Set(c.eventos.filter(e => !e.terminado).map(e => e.id));
        const viejos = todos.filter(t => !vivos.has(t.evento));
        await Promise.all(viejos.map(t => st.delete(kB(t.u))));
        return J({ ok: true, borrados: viejos.length });
      }
      case "venta": {
        const t = (k, n = 120) => String(b[k] ?? "").trim().slice(0, n);
        await guardarCfg(x => { x.venta = { activa: !!b.activa, zelle: t("zelle", 80), whatsapp: t("whatsapp", 20), banco: t("banco", 60), titular: t("titular", 80), cuenta: t("cuenta", 30), clabe: t("clabe", 30), tarjeta: t("tarjeta", 30), oxxo: t("oxxo", 120), nota: t("nota", 400) }; });
        return J({ ok: true });
      }
      case "opciones": {
        await guardarCfg(x => { if (b.partidosVen != null) x.partidosVen = !!b.partidosVen; if (b.bloqueoEstricto != null) x.bloqueoEstricto = !!b.bloqueoEstricto; });
        return J({ ok: true });
      }
      case "sol-aprobar": case "sol-rechazar": case "sol-borrar": return await solAdmin(b, accion, c, req);
      case "cuentas": case "cuenta-clave": case "cuenta-borrar": case "ayuda-borrar": return await cuentasAdmin(b, accion, c);
      case "evidencia": {
        const id = String(new URL(req.url).searchParams.get("id") || "").replace(/[^a-z0-9]/gi, "");
        const sol = await vivo().get(kS(id), { type: "json" });
        const m = sol && /^data:(image\/[a-z]+);base64,(.+)$/.exec(sol.img || "");
        if (!m) return J({ error: "Sin foto" }, 404);
        return new Response(Buffer.from(m[2], "base64"), { headers: { "content-type": m[1], "cache-control": "private, no-store" } });
      }
      case "encender": await encender(req, c); return J({ ok: true });
      case "apagar": await apagar(c); return J({ ok: true });
      case "borrar-ip": {
        if (c.servidor && c.servidor.id) return J({ error: "Primero apaga la transmisión." }, 400);
        if (c.ipId) { try { await vultr("DELETE", "/reserved-ips/" + c.ipId); } catch (e) { if (e.codigo !== "no-existe") throw e; } }
        await guardarCfg(x => { x.ipId = ""; x.ipFija = ""; });
        return J({ ok: true });
      }
      default: return J({ error: "accion" }, 404);
    }
  } catch (e) {
    const msj = { "falta-clave": "Falta la clave de Vultr en Netlify (VULTR_API_KEY).", "clave-mala": "Vultr rechazó la clave. Revisa que esté bien copiada y que en Vultr esté permitido 'Allow All IPv4'.", "vultr-red": "No se pudo conectar con Vultr. Intenta de nuevo en un minuto." }[e?.codigo] || ("Vultr respondió con un error" + (e?.detalle ? ": " + e.detalle : "") + ". Intenta de nuevo.");
    return J({ error: msj, codigo: e?.codigo || "error" }, 502);
  }
}


/* ============================== cuentas de clientes (PPV) ============================== */
const ctaStore = () => getStore({ name: "sellamaagano-cuentas", consistency: "strong" });
const claveTel = t => { const d = String(t || "").replace(/\D/g, ""); return d.length >= 10 ? "t" + d.slice(-10) : ""; };
const claveMail = m => { const x = String(m || "").trim().toLowerCase(); return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x) ? "m" + x : ""; };
async function hashClave(clave, sal) {
  const k = await crypto.subtle.importKey("raw", enc.encode(clave), "PBKDF2", false, ["deriveBits"]);
  return b64u(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: enc.encode(sal), iterations: 60000 }, k, 256));
}
const perfil = u => ({ id: u.id, nombre: u.nombre, edad: u.edad, tel: u.tel, correo: u.correo || "", ciudad: u.ciudad || "", estado: u.estado || "", pais: u.pais || "", foto: u.foto || "", creado: u.creado || 0, tieneCodigo: !!u.rcHash, temporal: !!u.temporal });
const ABC_RC = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const normRC = x => String(x || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
async function nuevoCodigo(u) { const k = azar(8, ABC_RC); u.rcHash = await hashClave("rc:" + k, u.sal); return k.slice(0, 4) + "-" + k.slice(4); }
async function cuentaDe(c, token) { const s = await leerSesion(c, token); if (!s || s.k !== "cta") return null; return await ctaStore().get("u/" + s.id, { type: "json" }); }
async function limite(clave, max) { const st = vivo(); const k = "rl/" + clave + "/" + new Date().toISOString().slice(0, 13); const n = (await st.get(k, { type: "json" })) || 0; if (n >= max) return false; await st.setJSON(k, n + 1); return true; }
async function cuentaRegistro(req, context) {
  let b; try { b = await req.json(); } catch { return J({ ok: false, mensaje: "Datos inválidos." }, 400); }
  const t = k => String(b[k] ?? "").trim();
  const edad = parseInt(b.edad, 10);
  if (t("nombre").length < 3) return J({ ok: false, mensaje: "Escribe tu nombre completo." }, 400);
  if (!(edad >= 18 && edad <= 110)) return J({ ok: false, mensaje: "Debes ser mayor de edad." }, 400);
  const kt = claveTel(b.tel); if (!kt) return J({ ok: false, mensaje: "Escribe tu WhatsApp a 10 dígitos." }, 400);
  const km = t("correo") ? claveMail(b.correo) : ""; if (t("correo") && !km) return J({ ok: false, mensaje: "El correo no es válido." }, 400);
  if (t("clave").length < 6) return J({ ok: false, mensaje: "La contraseña debe tener mínimo 6 caracteres." }, 400);
  const g = geoDe(req, context);
  if (!(await limite("reg-" + (g.ip || "x").replace(/[^0-9a-f.:]/gi, ""), 10))) return J({ ok: false, mensaje: "Demasiados intentos. Intenta más tarde." }, 429);
  const st = ctaStore();
  if (await st.get("i/" + kt, { type: "json" })) return J({ ok: false, mensaje: "Ya hay una cuenta con ese WhatsApp. Inicia sesión." }, 409);
  if (km && await st.get("i/" + km, { type: "json" })) return J({ ok: false, mensaje: "Ya hay una cuenta con ese correo. Inicia sesión." }, 409);
  const id = "c" + Date.now().toString(36) + azar(3).toLowerCase(), sal = b64u(crypto.getRandomValues(new Uint8Array(12)));
  const u = { id, nombre: t("nombre").slice(0, 80), edad, tel: t("tel").slice(0, 20), correo: t("correo").slice(0, 80), ciudad: t("ciudad").slice(0, 60), estado: t("estado").slice(0, 60), pais: t("pais").slice(0, 40), enterado: t("enterado").slice(0, 60), sal, hash: await hashClave(t("clave"), sal), creado: Date.now(), ip: g.ip, geo: [g.ciudad, g.region, g.pais].filter(Boolean).join(", ") };
  const w = await st.setJSON("i/" + kt, { id }, { onlyIfNew: true }); if (w && w.modified === false) return J({ ok: false, mensaje: "Ya hay una cuenta con ese WhatsApp. Inicia sesión." }, 409);
  if (km) await st.setJSON("i/" + km, { id });
  const codigo = await nuevoCodigo(u); u.ultimo = u.creado; u.ingresos = 1;
  await st.setJSON("u/" + id, u);
  const c = await cfgVivo();
  if (u.correo) await correoSeguro(u.correo, "Bienvenido a SE LLAMA A GANO en vivo", plantilla("Tu cuenta está lista", `<p>Hola ${escH(String(u.nombre).split(" ")[0])}, ya puedes comprar tus accesos y ver los derbis en vivo.</p><p>Entras con tu WhatsApp <b>${escH(u.tel)}</b> o con este correo y tu contraseña.</p>${cajaDato("Código de recuperación", codigo)}<p style="font-size:13px;color:#7a6c5c">Guárdalo: si olvidas tu contraseña, con él la recuperas. También puedes pedir un código a este correo.</p>`, urlSitio(req) + "/envivo.html"), `Tu cuenta está lista. Código de recuperación: ${codigo}`);
  return J({ ok: true, token: await tokenSesion(c, { k: "cta", id, exp: Date.now() + 90 * 86400000 }), perfil: perfil(u), codigo });
}
async function cuentaEntrar(req, context) {
  let b; try { b = await req.json(); } catch { return J({ ok: false }, 400); }
  const g = geoDe(req, context);
  if (!(await limite("log-" + (g.ip || "x").replace(/[^0-9a-f.:]/gi, ""), 30))) return J({ ok: false, mensaje: "Demasiados intentos. Espera un rato." }, 429);
  const k = claveTel(b.usuario) || claveMail(b.usuario);
  const st = ctaStore(); const ix = k ? await st.get("i/" + k, { type: "json" }) : null; const u = ix ? await st.get("u/" + ix.id, { type: "json" }) : null;
  if (!u || (await hashClave(String(b.clave || ""), u.sal)) !== u.hash) return J({ ok: false, mensaje: "WhatsApp/correo o contraseña incorrectos." }, 403);
  u.ultimo = Date.now(); u.ingresos = (u.ingresos || 0) + 1; u.ultimoGeo = [g.ciudad, g.region, g.pais].filter(Boolean).join(", "); u.ultimaIp = g.ip || "";
  await st.setJSON("u/" + u.id, u);
  const c = await cfgVivo();
  return J({ ok: true, token: await tokenSesion(c, { k: "cta", id: u.id, exp: Date.now() + 90 * 86400000 }), perfil: perfil(u) });
}
async function cuentaMis(req) {
  let b; try { b = await req.json(); } catch { b = {}; }
  const c = await cfgVivo(); const u = await cuentaDe(c, b.token);
  if (!u) return J({ ok: false, motivo: "sesion" }, 401);
  const sols = (await solicitudes()).filter(x => x.cuenta === u.id);
  const todos = await boletos(), mt = claveTel(u.tel);
  for (const t of todos) if (!t.cuenta && mt && claveTel(t.tel) === mt) { t.cuenta = u.id; await vivo().setJSON(kB(t.u), t); }
  const bols = todos.filter(x => x.cuenta === u.id);
  const porEvento = {};
  for (const x of sols.sort((a, z) => a.creado - z.creado)) porEvento[x.evento] = { estado: x.estado, folio: x.folio, motivo: x.motivo || "", conImg: !!x.img, solicitud: x.id, monto: x.monto, tipo: x.tipo || "" };
  for (const t of bols) porEvento[t.evento] = { ...(porEvento[t.evento] || {}), estado: t.bloqueado ? "bloqueado" : "acceso", usuario: t.u, clave: t.entregado ? t.p : "", espera: !t.entregado, bloqueoMotivo: t.bloqueoMotivo || "", monto: (porEvento[t.evento] || {}).monto || t.monto || 0, metodo: t.metodo || "", fechaB: t.creado || 0 };
  const evs = Object.fromEntries((c.eventos || []).map(e => [e.id, e]));
  const compras = Object.entries(porEvento).map(([id, a]) => { const e = evs[id] || {}; const sol = sols.filter(x => x.evento === id).pop() || {}; return { evento: id, nombre: e.nombre || "Evento", cuando: cuandoDe(e), lugar: e.lugar || "", terminado: !!e.terminado || !evs[id], estado: a.estado, monto: a.monto || sol.monto || 0, tipo: a.tipo || "", metodo: sol.metodo || a.metodo || "", folio: a.folio || "", fecha: sol.creado || a.fechaB || 0, usuario: a.usuario || "", espera: !!a.espera }; }).sort((a, z) => (z.fecha || 0) - (a.fecha || 0));
  return J({ ok: true, perfil: perfil(u), accesos: porEvento, compras });
}

async function cuentaBody(req) { try { return await req.json(); } catch { return {}; } }
async function cuentaPerfil(req) {
  const b = await cuentaBody(req); const c = await cfgVivo(); const u = await cuentaDe(c, b.token);
  if (!u) return J({ ok: false, motivo: "sesion" }, 401);
  const st = ctaStore(); const t = (k, n) => String(b[k] ?? "").trim().slice(0, n);
  if (b.nombre != null) { if (t("nombre", 80).length < 3) return J({ ok: false, mensaje: "Escribe tu nombre completo." }, 400); u.nombre = t("nombre", 80); }
  if (b.edad != null) { const e = parseInt(b.edad, 10); if (!(e >= 18 && e <= 110)) return J({ ok: false, mensaje: "Debes ser mayor de edad." }, 400); u.edad = e; }
  for (const [k, n] of [["ciudad", 60], ["estado", 60], ["pais", 40]]) if (b[k] != null) u[k] = t(k, n);
  if (b.correo != null && t("correo", 80).toLowerCase() !== String(u.correo || "").toLowerCase()) {
    const km = t("correo", 80) ? claveMail(b.correo) : ""; if (t("correo", 80) && !km) return J({ ok: false, mensaje: "El correo no es válido." }, 400);
    if (km) { const ya = await st.get("i/" + km, { type: "json" }); if (ya && ya.id !== u.id) return J({ ok: false, mensaje: "Ese correo ya está en otra cuenta." }, 409); await st.setJSON("i/" + km, { id: u.id }); }
    const viejo = claveMail(u.correo); if (viejo) await st.delete("i/" + viejo);
    u.correo = t("correo", 80);
  }
  if (b.tel != null && claveTel(b.tel) !== claveTel(u.tel)) {
    const kt = claveTel(b.tel); if (!kt) return J({ ok: false, mensaje: "Escribe tu WhatsApp a 10 dígitos." }, 400);
    const ya = await st.get("i/" + kt, { type: "json" }); if (ya && ya.id !== u.id) return J({ ok: false, mensaje: "Ese WhatsApp ya está en otra cuenta." }, 409);
    await st.setJSON("i/" + kt, { id: u.id }); const viejo = claveTel(u.tel); if (viejo) await st.delete("i/" + viejo); u.tel = t("tel", 20);
  }
  if (b.foto != null) { const f = String(b.foto); if (f && (!IMG_OK.test(f) || f.length > 120000)) return J({ ok: false, mensaje: "La foto no sirve. Prueba con otra." }, 400); u.foto = f; }
  await st.setJSON("u/" + u.id, u);
  return J({ ok: true, perfil: perfil(u) });
}
async function cuentaClave(req) {
  const b = await cuentaBody(req); const c = await cfgVivo(); const u = await cuentaDe(c, b.token);
  if (!u) return J({ ok: false, motivo: "sesion" }, 401);
  if ((await hashClave(String(b.actual || ""), u.sal)) !== u.hash) return J({ ok: false, mensaje: "Tu contraseña actual no es correcta." }, 403);
  const n = String(b.nueva || ""); if (n.length < 6) return J({ ok: false, mensaje: "La nueva contraseña debe tener mínimo 6 caracteres." }, 400);
  u.hash = await hashClave(n, u.sal); delete u.temporal; u.cambioClave = Date.now();
  await ctaStore().setJSON("u/" + u.id, u);
  return J({ ok: true, perfil: perfil(u) });
}
async function cuentaCodigo(req) {
  const b = await cuentaBody(req); const c = await cfgVivo(); const u = await cuentaDe(c, b.token);
  if (!u) return J({ ok: false, motivo: "sesion" }, 401);
  if ((await hashClave(String(b.clave || ""), u.sal)) !== u.hash) return J({ ok: false, mensaje: "Contraseña incorrecta." }, 403);
  const codigo = await nuevoCodigo(u); await ctaStore().setJSON("u/" + u.id, u);
  return J({ ok: true, codigo, perfil: perfil(u) });
}
async function cuentaRecuperar(req, context) {
  const b = await cuentaBody(req); const g = geoDe(req, context);
  if (!(await limite("rec-" + (g.ip || "x").replace(/[^0-9a-f.:]/gi, ""), 12))) return J({ ok: false, mensaje: "Demasiados intentos. Espera una hora." }, 429);
  const k = claveTel(b.usuario) || claveMail(b.usuario); const st = ctaStore();
  const ix = k ? await st.get("i/" + k, { type: "json" }) : null; const u = ix ? await st.get("u/" + ix.id, { type: "json" }) : null;
  if (!u || !u.rcHash || (await hashClave("rc:" + normRC(b.codigo), u.sal)) !== u.rcHash) return J({ ok: false, mensaje: "El WhatsApp/correo o el código de recuperación no coinciden." }, 403);
  const n = String(b.nueva || ""); if (n.length < 6) return J({ ok: false, mensaje: "La nueva contraseña debe tener mínimo 6 caracteres." }, 400);
  u.hash = await hashClave(n, u.sal); delete u.temporal; u.cambioClave = Date.now(); u.ultimo = Date.now(); u.ingresos = (u.ingresos || 0) + 1;
  const codigo = await nuevoCodigo(u); await st.setJSON("u/" + u.id, u);
  const c = await cfgVivo();
  return J({ ok: true, codigo, token: await tokenSesion(c, { k: "cta", id: u.id, exp: Date.now() + 90 * 86400000 }), perfil: perfil(u) });
}
async function cuentaAyuda(req, context) {
  const b = await cuentaBody(req); const g = geoDe(req, context);
  if (!(await limite("ayu-" + (g.ip || "x").replace(/[^0-9a-f.:]/gi, ""), 5))) return J({ ok: false, mensaje: "Ya recibimos tu solicitud. Espera a que te contactemos." }, 429);
  const usuario = String(b.usuario || "").trim().slice(0, 80); if (usuario.length < 5) return J({ ok: false, mensaje: "Escribe tu WhatsApp o correo." }, 400);
  const k = claveTel(usuario) || claveMail(usuario); const st = ctaStore();
  const ix = k ? await st.get("i/" + k, { type: "json" }) : null;
  const id = "r" + Date.now().toString(36) + azar(3).toLowerCase();
  await st.setJSON("r/" + id, { id, usuario, cuenta: ix ? ix.id : "", nombre: String(b.nombre || "").trim().slice(0, 80), contacto: String(b.contacto || "").trim().slice(0, 40), creado: Date.now(), geo: [g.ciudad, g.region, g.pais].filter(Boolean).join(", ") });
  return J({ ok: true });
}
async function todasCuentas() {
  const st = ctaStore(); const { blobs } = await st.list({ prefix: "u/" });
  return (await Promise.all(blobs.map(x => st.get(x.key, { type: "json" })))).filter(Boolean);
}
async function ayudas() {
  const st = ctaStore(); const { blobs } = await st.list({ prefix: "r/" });
  return (await Promise.all(blobs.map(x => st.get(x.key, { type: "json" })))).filter(Boolean).sort((a, z) => z.creado - a.creado);
}
async function cuentasAdmin(b, accion, c) {
  const st = ctaStore();
  if (accion === "cuentas") {
    const [us, sols, bols, ay] = await Promise.all([todasCuentas(), solicitudes(), boletos(), ayudas()]);
    const nomEv = Object.fromEntries((c.eventos || []).map(e => [e.id, e.nombre]));
    const lista = us.map(u => {
      const compras = sols.filter(x => x.cuenta === u.id).map(x => { const t = bols.find(y => y.cuenta === u.id && y.evento === x.evento); return { evento: x.evento, nombreEv: nomEv[x.evento] || "Evento", estado: t ? (t.bloqueado ? "bloqueado" : "acceso") : x.estado, monto: x.monto || 0, metodo: x.metodo || "", folio: x.folio || "", fecha: x.creado, usuario: t ? t.u : "" }; }).sort((a, z) => z.fecha - a.fecha);
      return { id: u.id, nombre: u.nombre, edad: u.edad, tel: u.tel, correo: u.correo || "", ciudad: u.ciudad || "", estado: u.estado || "", pais: u.pais || "", enterado: u.enterado || "", foto: u.foto || "", creado: u.creado, ultimo: u.ultimo || u.creado, ingresos: u.ingresos || 0, geo: u.ultimoGeo || u.geo || "", temporal: !!u.temporal, tieneCodigo: !!u.rcHash, compras, pagado: compras.filter(x => x.estado === "acceso" || x.estado === "aprobado").reduce((s, x) => s + (Number(x.monto) || 0), 0) };
    }).sort((a, z) => (z.ultimo || 0) - (a.ultimo || 0));
    return J({ ok: true, cuentas: lista, ayudas: ay });
  }
  if (accion === "cuenta-clave") {
    const u = await st.get("u/" + String(b.id || ""), { type: "json" }); if (!u) return J({ ok: false, mensaje: "No existe esa cuenta." }, 404);
    const clave = azar(6, "23456789"); u.hash = await hashClave(clave, u.sal); u.temporal = true; u.cambioClave = Date.now();
    await st.setJSON("u/" + u.id, u);
    for (const r of await ayudas()) if (r.cuenta === u.id) await st.delete("r/" + r.id);
    return J({ ok: true, clave, nombre: u.nombre, tel: u.tel, correo: u.correo || "" });
  }
  if (accion === "cuenta-borrar") {
    const u = await st.get("u/" + String(b.id || ""), { type: "json" }); if (!u) return J({ ok: true });
    for (const k of [claveTel(u.tel), claveMail(u.correo)]) if (k) await st.delete("i/" + k);
    await st.delete("u/" + u.id); return J({ ok: true });
  }
  if (accion === "ayuda-borrar") { await st.delete("r/" + String(b.id || "").replace(/[^a-z0-9]/gi, "")); return J({ ok: true }); }
  return J({ error: "accion" }, 404);
}

/* ============================== EN VIVO: solicitudes de compra desde la página ============================== */
const kS = id => "s/" + id;
const IMG_OK = /^data:image\/(jpeg|png|webp);base64,/;
async function solicitudes() {
  const st = vivo(); const { blobs } = await st.list({ prefix: "s/" });
  return (await Promise.all(blobs.map(x => st.get(x.key, { type: "json" })))).filter(Boolean);
}
const solPublica = s => { const { token, img, ...r } = s; return { ...r, conImg: !!s.img }; };
async function vivoSolicitar(req, context) {
  let b; try { const t = await req.text(); if (t.length > 900000) return J({ ok: false, mensaje: "La foto es muy pesada." }, 413); b = JSON.parse(t); } catch { return J({ ok: false, mensaje: "Datos inválidos." }, 400); }
  const c = await cfgVivo();
  const cta = b.token ? await cuentaDe(c, b.token) : null;
  if (cta) Object.assign(b, { nombre: cta.nombre, edad: cta.edad, tel: cta.tel, correo: cta.correo, ciudad: cta.ciudad, estado: cta.estado, pais: cta.pais });
  const evS = c.eventos.find(e => e.id === (b.evento || c.actualId));
  if (!evS || evS.terminado || evS.enVenta === false) return J({ ok: false, mensaje: "La venta de entradas para este evento no está abierta." }, 403);
  if (cta) { const yb = (await boletos()).find(x => x.evento === evS.id && !x.bloqueado && (x.cuenta === cta.id || (claveTel(x.tel) && claveTel(x.tel) === claveTel(cta.tel)))); if (yb) return J({ ok: false, mensaje: "Ya tienes acceso a este evento. Míralo en Mis accesos." }, 409); }
  if (cta) { const ya = (await solicitudes()).find(x => x.cuenta === cta.id && x.evento === evS.id && x.estado !== "rechazado"); if (ya) return J({ ok: false, mensaje: ya.estado === "aprobado" ? "Ya tienes acceso a este evento." : "Ya tienes una solicitud en revisión para este evento." }, 409); }
  const pr = precioDe(evS);
  const s = k => String(b[k] ?? "").trim();
  const edad = parseInt(b.edad, 10);
  if (s("nombre").length < 3) return J({ ok: false, mensaje: "Escribe tu nombre completo." }, 400);
  if (!(edad >= 18 && edad <= 110)) return J({ ok: false, mensaje: "Debes ser mayor de edad para comprar." }, 400);
  if (s("tel").replace(/\D/g, "").length < 10) return J({ ok: false, mensaje: "Escribe tu WhatsApp a 10 dígitos." }, 400);
  if (b.img && !IMG_OK.test(b.img)) return J({ ok: false, mensaje: "La foto no es válida." }, 400);
  const g = geoDe(req, context);
  // límite: 6 solicitudes por hora por conexión
  const st = vivo(); const rk = "rl/" + (g.ip || "x").replace(/[^0-9a-f.:]/gi, "") + "/" + new Date().toISOString().slice(0, 13);
  const n = (await st.get(rk, { type: "json" })) || 0;
  if (n >= 6) return J({ ok: false, mensaje: "Demasiadas solicitudes. Intenta más tarde o escríbenos por WhatsApp." }, 429);
  await st.setJSON(rk, n + 1);
  const id = Date.now().toString(36) + azar(4).toLowerCase();
  const sol = { id, folio: "C-" + azar(5), token: b64u(crypto.getRandomValues(new Uint8Array(18))), evento: evS.id, cuenta: cta ? cta.id : "", tipo: pr.tipo, estado: "pendiente", creado: Date.now(),
    nombre: s("nombre").slice(0, 80), edad, ciudad: s("ciudad").slice(0, 60), estadoMx: s("estado").slice(0, 60), pais: s("pais").slice(0, 40), tel: s("tel").slice(0, 20), correo: s("correo").slice(0, 80), enterado: s("enterado").slice(0, 60), metodo: s("metodo").slice(0, 30), ref: s("ref").slice(0, 60), nota: s("nota").slice(0, 300),
    img: b.img || "", imgEn: b.img ? Date.now() : 0, monto: pr.monto, ip: g.ip, geo: [g.ciudad, g.region, g.pais].filter(Boolean).join(", ") };
  await st.setJSON(kS(id), sol);
  return J({ ok: true, id, token: sol.token, folio: sol.folio });
}
async function vivoSolicitud(req) {
  let b; try { const t = await req.text(); if (t.length > 900000) return J({ ok: false, mensaje: "La foto es muy pesada." }, 413); b = JSON.parse(t); } catch { return J({ ok: false }, 400); }
  const st = vivo(); const sol = await st.get(kS(String(b.id || "").replace(/[^a-z0-9]/gi, "")), { type: "json" });
  let okCta = false; if (sol && b.cta && sol.cuenta) { const cfg = await cfgVivo(); const u = await cuentaDe(cfg, b.cta); okCta = !!(u && u.id === sol.cuenta); }
  if (!sol || (sol.token !== b.token && !okCta)) return J({ ok: false, mensaje: "No encontramos tu solicitud." }, 404);
  if (b.img) { if (!IMG_OK.test(b.img)) return J({ ok: false, mensaje: "La foto no es válida." }, 400); sol.img = b.img; sol.imgEn = Date.now(); if (sol.estado === "rechazado") sol.estado = "pendiente"; await st.setJSON(kS(sol.id), sol); }
  const c = await cfgVivo();
  const out = { ok: true, folio: sol.folio, estado: sol.estado, motivo: sol.motivo || "", conImg: !!sol.img, evento: c.evento && c.evento.id === sol.evento ? { nombre: c.evento.nombre, cuando: c.evento.cuando || "", precio: c.evento.precio || 0 } : null };
  if (sol.estado === "aprobado" && sol.u) { const t = await boleto(sol.u); if (t) { out.usuario = t.u; out.clave = t.p; } }
  return J(out);
}
async function solAdmin(b, accion, c, req) {
  const st = vivo(); const id = String(b.id || "").replace(/[^a-z0-9]/gi, "");
  const sol = await st.get(kS(id), { type: "json" }); if (!sol) return J({ error: "No existe" }, 404);
  if (accion === "sol-aprobar") {
    if (sol.estado === "aprobado" && sol.u) return J({ ok: true, u: sol.u });
    if (!c.eventos.some(e => e.id === sol.evento && !e.terminado)) return J({ error: "El evento de esta solicitud ya terminó o no existe." }, 400);
    let u; do { u = "JR" + azar(4); } while (await boleto(u));
    const t = { u, p: azar(6, "0123456789"), evento: sol.evento, nombre: sol.nombre, cliente: sol.nombre, tel: sol.tel, monto: b.monto != null && b.monto !== "" ? Number(b.monto) || 0 : sol.monto, metodo: b.metodo || sol.metodo, ref: sol.ref || sol.folio, canal: "En línea" + (sol.tipo ? " · " + sol.tipo : ""), cuenta: sol.cuenta || "", pagado: true, pagadoEn: Date.now(), creado: Date.now(), disp: "", bloqueado: false, entregado: Date.now(), solicitud: sol.id };
    await guardarBoleto(t);
    sol.estado = "aprobado"; sol.u = u; sol.resuelto = Date.now(); await st.setJSON(kS(id), sol);
    let mandado = false; if (t.cuenta) { const cu = await ctaStore().get("u/" + t.cuenta, { type: "json" }); mandado = await correoAcceso(req, t, cu); }
    return J({ ok: true, u, correo: mandado });
  }
  if (accion === "sol-rechazar") { sol.estado = "rechazado"; sol.motivo = String(b.motivo || "").slice(0, 200); sol.resuelto = Date.now(); await st.setJSON(kS(id), sol); return J({ ok: true }); }
  if (accion === "sol-borrar") { await st.delete(kS(id)); return J({ ok: true }); }
  return J({ error: "accion" }, 404);
}

/* ============================== router ============================== */
export default async (req, context) => {
  const url = new URL(req.url);
  const ruta = url.pathname.replace(/^\/api\//, "").replace(/\/+$/, "");
  try {
    if (ruta === "todo" && req.method === "GET") return await apiTodo(req, url);
    if (ruta === "doc") return await apiDoc(req, url);
    if (ruta === "admin/restablecer" && req.method === "POST") return await adminRestablecer(req, context);
    if (ruta === "info") return J({ modo: "nube", app: "SE LLAMA A GANO", vivo: true, version: 11, correo: correoListo() });
    if (ruta === "respaldos") return await apiRespaldos(req);
    if (ruta.startsWith("respaldo/")) return await apiRespaldo(req, decodeURIComponent(ruta.slice(9)));
    if (ruta === "vivo/jwks") {
      const c = await cfgVivo();
      const { kty, n, e } = c.jwkPub;
      return J({ keys: [{ kty, n, e, alg: "RS256", use: "sig", kid: c.kid }] }, 200, { "cache-control": "public, max-age=300" });
    }
    if (ruta === "vivo/anuncio") {
      const c = await cfgVivo();
      const lista = c.eventos.filter(e => !e.terminado && e.visible !== false).map(e => evPublico(e, c)).sort((a, z) => (z.actual - a.actual) || (a.fecha || "9").localeCompare(z.fecha || "9"));
      const v = c.venta ? { ...c.venta, activa: c.venta.activa !== false } : null;
      const prin = lista.find(e => e.actual && e.enVenta) || lista.find(e => e.enVenta) || lista.find(e => e.actual) || null;
      const ev = prin ? { id: prin.id, nombre: prin.nombre, precio: prin.montoActual, precioNormal: prin.precio, tipo: prin.tipo, cuando: prin.cuando } : null;
      return J({ ok: true, activo: !!(prin && prin.enVenta && v && v.activa), evento: ev, eventos: lista, venta: v, enLinea: !!(c.servidor && c.servidor.listo), correo: correoListo() }, 200, { "cache-control": "no-store" });
    }
    if (ruta === "acceso/entrar" && req.method === "POST") return await accesoEntrar(req, context);
    if (ruta.startsWith("acceso/admin/")) return await accesoAdmin(req, ruta.slice(13));
    if (ruta.startsWith("foto/")) {
      const gid = ruta.slice(5);
      if (!/^[A-Za-z0-9_-]{1,80}$/.test(gid)) return J({ error: "ruta" }, 400);
      const st = getStore({ name: "sellamaagano-fotos", consistency: "strong" });
      if (req.method === "GET") {
        const f = await st.get(gid, { type: "json" });
        if (!f || !f.img) return new Response("no", { status: 404, headers: { "cache-control": "no-store" } });
        const m = /^data:(image\/(?:jpeg|png|webp));base64,(.+)$/.exec(f.img);
        if (!m) return new Response("no", { status: 404 });
        const larga = "public, max-age=31536000, immutable";
        return new Response(Buffer.from(m[2], "base64"), { headers: { "content-type": m[1], "cache-control": larga, "netlify-cdn-cache-control": larga } });
      }
      if (!(await adminDe(req))) return J({ error: "permiso" }, 403);
      if (req.method === "DELETE") { await st.delete(gid); return J({ ok: true }); }
      if (req.method === "PUT") {
        const txt = await req.text();
        if (txt.length > 600000) return J({ error: "grande" }, 413);
        let b; try { b = JSON.parse(txt); } catch { return J({ error: "json" }, 400); }
        if (!/^data:image\/(jpeg|png|webp);base64,/.test(b.img || "")) return J({ error: "imagen" }, 400);
        await st.setJSON(gid, { img: b.img, v: String(b.v || ""), f: Date.now() });
        return J({ ok: true });
      }
      return J({ error: "metodo" }, 405);
    }
    if (ruta === "vivo/pantalla" && req.method === "POST") {
      const { e } = await leer();
      const adm = (await esAdmin(req, e)) === true;
      const acc = adm ? null : await accesoDe(req, e);
      const c = await cfgVivo();
      if (!adm && !(acc && acc.ok && (acc.t === "pantalla" || (acc.t === "partido" && c.partidosVen === true)))) return J({ ok: false }, 403);
      const srv = c.servidor && c.servidor.id && c.servidor.listo ? c.servidor : null;
      if (!srv) return J({ ok: true, servidor: false });
      return J({ ok: true, servidor: true, url: (env("VIVO_ESQUEMA") || "https") + "://" + srv.host + "/envivo/index.m3u8", jwt: await jwt(c, { sub: "pantalla", iat: ahoraS(), exp: ahoraS() + 300, mediamtx_permissions: [{ action: "read", path: "envivo" }] }) });
    }
    if (ruta === "cuenta/registro" && req.method === "POST") return await cuentaRegistro(req, context);
    if (ruta === "cuenta/entrar" && req.method === "POST") return await cuentaEntrar(req, context);
    if (ruta === "cuenta/mis" && req.method === "POST") return await cuentaMis(req);
    if (ruta === "vivo/marcador" && req.method === "POST") return await vivoMarcador(req);
    if (ruta === "cuenta/perfil" && req.method === "POST") return await cuentaPerfil(req);
    if (ruta === "cuenta/clave" && req.method === "POST") return await cuentaClave(req);
    if (ruta === "cuenta/codigo" && req.method === "POST") return await cuentaCodigo(req);
    if (ruta === "cuenta/recuperar" && req.method === "POST") return await cuentaRecuperar(req, context);
    if (ruta === "cuenta/ayuda" && req.method === "POST") return await cuentaAyuda(req, context);
    if (ruta === "cuenta/codigo-correo" && req.method === "POST") return await cuentaCodigoCorreo(req, context);
    if (ruta === "cuenta/recuperar-correo" && req.method === "POST") return await cuentaRecuperarCorreo(req, context);
    if (ruta === "admin/codigo-correo" && req.method === "POST") return await adminCodigoCorreo(req, context);
    if (ruta === "vivo/solicitar" && req.method === "POST") return await vivoSolicitar(req, context);
    if (ruta === "vivo/solicitud" && req.method === "POST") return await vivoSolicitud(req);
    if (ruta === "vivo/entrar" && req.method === "POST") return await vivoEntrar(req, context);
    if (ruta === "vivo/latido" && req.method === "POST") return await vivoLatido(req, context);
    if (ruta === "vivo/salir" && req.method === "POST") return await vivoSalir(req);
    if (ruta.startsWith("vivo/admin/")) return await vivoAdmin(req, ruta.slice(11));
    return J({ error: "no existe" }, 404);
  } catch (e) {
    return J({ error: "Error del servidor", detalle: String(e?.message || e).slice(0, 200) }, 503);
  }
};

/* uso interno: apagado automático */
export const _interno = { cfgVivo, boletos, apagar, estadoServidor, VIVO_ACTIVO_MS };
