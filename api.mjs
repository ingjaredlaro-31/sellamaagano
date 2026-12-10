// SE LLAMA A GANO · nube (datos del cotejador) + transmisión EN VIVO con boletos
// Propiedad de Ing. Francisco Jared Lara Rodríguez · Tel. 918-125-5735
import { getStore } from "@netlify/blobs";

export const config = { path: "/api/*" };

/* ============================== utilidades ============================== */
const NOCACHE = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };
const J = (o, s = 200, h = {}) => new Response(JSON.stringify(o), { status: s, headers: { ...NOCACHE, ...h } });
const RUTA = /^(ajustes\/(general|fondos)|derbis\/[A-Za-z0-9_-]{1,80}|privado\/agenda)$/;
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

async function apiTodo(req, url) {
  const { e } = await leer();
  const adm = (await esAdmin(req, e)) === true;
  const desde = parseInt(url.searchParams.get("rev") || "0", 10) || 0;
  const ver = p => adm || !p.startsWith("privado/");
  if (!desde || desde > e.rev) {
    const docs = {}; for (const [p, v] of Object.entries(e.docs)) if (ver(p)) docs[p] = v;
    return J({ rev: e.rev, completo: true, docs });
  }
  const docs = {}, borrados = [];
  for (const [p, r] of Object.entries(e.revs)) if (r > desde && p in e.docs && ver(p)) docs[p] = e.docs[p];
  for (const [p, r] of Object.entries(e.borr)) if (r > desde && ver(p)) borrados.push(p);
  return J({ rev: e.rev, docs, borrados });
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
  if (c && c.jwkPriv) return c;
  const par = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
  const base = {
    secreto: b64u(crypto.getRandomValues(new Uint8Array(32))),
    jwkPriv: await crypto.subtle.exportKey("jwk", par.privateKey),
    jwkPub: await crypto.subtle.exportKey("jwk", par.publicKey),
    kid: "sla-" + Date.now().toString(36),
    evento: null, servidor: null, region: "lax"
  };
  await st.setJSON("config", base, { onlyIfNew: true });
  return await st.get("config", { type: "json" });
}
async function guardarCfg(fn) {
  const st = vivo();
  for (let i = 0; i < 8; i++) {
    await cfgVivo();
    const r = await st.getWithMetadata("config", { type: "json" });
    const c = r.data;
    if ((await fn(c)) === false) return c;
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
    ciudad: g.city || "", region: g.subdivision?.name || "", pais: g.country?.code || ""
  };
}
const publico = b => ({ u: b.u, p: b.p, evento: b.evento, nombre: b.nombre || "", creado: b.creado, disp: b.disp ? b.disp.slice(0, 6) : "", dispInfo: b.dispInfo || "", ip: b.ip || "", ciudad: b.ciudad || "", region: b.region || "", pais: b.pais || "", primera: b.primera || 0, ultima: b.ultima || 0, bloqueado: !!b.bloqueado, intentos: b.intentos || [] });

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
function guion({ host, jwks, origen }) {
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
sed -i -E 's|^authJWTJWKS:.*|authJWTJWKS: ${jwks}|' mediamtx.yml
sed -i -E 's/^(rtsp|webrtc|srt):.*/\\1: no/' mediamtx.yml
sed -i -E 's/^hlsAddress:.*/hlsAddress: 127.0.0.1:8888/' mediamtx.yml
sed -i -E 's/^apiAddress:.*/apiAddress: 127.0.0.1:9997/' mediamtx.yml
cat > Caddyfile <<'EOF'
${host} {
	@pre method OPTIONS
	header Access-Control-Allow-Origin "${origen}"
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
  if (ipId) { try { await vultr("GET", "/reserved-ips/" + ipId); } catch (e) { if (e.codigo === "no-existe") { ipFija = ""; ipId = ""; } else throw e; } }
  if (!ipId) {
    const r = await vultr("POST", "/reserved-ips", { region, ip_type: "v4", label: "sellamaagano-envivo" });
    ipId = r.reserved_ip.id; ipFija = r.reserved_ip.subnet;
    await guardarCfg(x => { x.ipId = ipId; x.ipFija = ipFija; });
  }
  let osId = 2284;
  try { const os = await vultr("GET", "/os?per_page=500"); const u = (os.os || []).find(o => /ubuntu 24\.04/i.test(o.name) && /x64/i.test(o.name)); if (u) osId = u.id; } catch {}
  const origen = new URL(req.url).origin;
  const host = hostDe(ipFija);
  const user_data = Buffer.from(guion({ host, jwks: origen + "/api/vivo/jwks", origen })).toString("base64");
  let inst, ultimoError;
  for (const plan of ["vc2-1c-1gb", "vc2-1c-2gb", "vc2-2c-4gb"]) {
    try {
      inst = (await vultr("POST", "/instances", { region, plan, os_id: osId, label: "sellamaagano-envivo", hostname: "envivo", reserved_ipv4: ipId, user_data, backups: "disabled", enable_ipv6: false })).instance;
      break;
    } catch (e) { ultimoError = e; if (e.codigo === "clave-mala" || e.codigo === "falta-clave") throw e; }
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
  if (t.bloqueado) return falla("bloqueado");
  if (!c.evento || t.evento !== c.evento.id || !c.evento.activo) return falla(c.evento && c.evento.activo ? "vencido" : "sin-evento");
  const g = geoDe(req, context);
  if (t.disp && t.disp !== disp) {
    t.intentos = [...(t.intentos || []), { f: Date.now(), info: String(b.info || "").slice(0, 120), ...g }].slice(-5);
    await guardarBoleto(t);
    return falla("otro-dispositivo");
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
  if (t.bloqueado) return falla("bloqueado");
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
        return J({ ok: true, ahora, evento: c.evento, venta: c.venta || null, servidor: srv, obs, ipFija: c.ipFija || "", tieneClave: !!env("VULTR_API_KEY"), boletos: lista, activoMs: VIVO_ACTIVO_MS });
      }
      case "evento": {
        const nombre = String(b.nombre || "").trim().slice(0, 120) || "Evento en vivo";
        await guardarCfg(x => { x.evento = { id: "ev" + Date.now().toString(36), nombre, precio: Number(b.precio) || 0, cuando: String(b.cuando || "").slice(0, 80), activo: true, creado: Date.now() }; });
        return J({ ok: true });
      }
      case "evento-editar": {
        await guardarCfg(x => { if (!x.evento) return false; if (b.nombre != null) x.evento.nombre = String(b.nombre).slice(0, 120); if (b.precio != null) x.evento.precio = Number(b.precio) || 0; if (b.cuando != null) x.evento.cuando = String(b.cuando).slice(0, 80); if (b.activo != null) x.evento.activo = !!b.activo; });
        return J({ ok: true });
      }
      case "boletos": {
        if (!c.evento) return J({ error: "Primero crea el evento." }, 400);
        const n = Math.max(1, Math.min(200, parseInt(b.n, 10) || 1));
        const nombre = String(b.nombre || "").slice(0, 80);
        const hechos = [];
        for (let i = 0; i < n; i++) {
          let u; do { u = "JR" + azar(4); } while (await boleto(u));
          const t = { u, p: azar(6, "0123456789"), evento: c.evento.id, nombre: n === 1 ? nombre : (nombre ? nombre + " " + (i + 1) : ""), creado: Date.now() + i, disp: "", bloqueado: false };
          await guardarBoleto(t); hechos.push(publico(t));
        }
        return J({ ok: true, boletos: hechos });
      }
      case "boleto": {
        const t = await boleto(String(b.u || ""));
        if (!t) return J({ error: "No existe" }, 404);
        if (b.accion === "borrar") { await vivo().delete(kB(t.u)); return J({ ok: true }); }
        if (b.accion === "liberar") { t.disp = ""; t.dispInfo = ""; t.intentos = []; t.ultima = 0; }
        if (b.accion === "bloquear") t.bloqueado = true;
        if (b.accion === "desbloquear") t.bloqueado = false;
        if (b.accion === "nombre") t.nombre = String(b.nombre || "").slice(0, 80);
        await guardarBoleto(t);
        return J({ ok: true });
      }
      case "limpiar": {
        const st = vivo(); const todos = await boletos();
        const viejos = todos.filter(t => !c.evento || t.evento !== c.evento.id);
        await Promise.all(viejos.map(t => st.delete(kB(t.u))));
        return J({ ok: true, borrados: viejos.length });
      }
      case "venta": {
        const t = (k, n = 120) => String(b[k] ?? "").trim().slice(0, n);
        await guardarCfg(x => { x.venta = { activa: !!b.activa, whatsapp: t("whatsapp", 20), banco: t("banco", 60), titular: t("titular", 80), cuenta: t("cuenta", 30), clabe: t("clabe", 30), tarjeta: t("tarjeta", 30), oxxo: t("oxxo", 120), nota: t("nota", 400) }; });
        return J({ ok: true });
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

/* ============================== router ============================== */
export default async (req, context) => {
  const url = new URL(req.url);
  const ruta = url.pathname.replace(/^\/api\//, "").replace(/\/+$/, "");
  try {
    if (ruta === "todo" && req.method === "GET") return await apiTodo(req, url);
    if (ruta === "doc") return await apiDoc(req, url);
    if (ruta === "info") return J({ modo: "nube", app: "SE LLAMA A GANO", vivo: true });
    if (ruta === "respaldos") return await apiRespaldos(req);
    if (ruta.startsWith("respaldo/")) return await apiRespaldo(req, decodeURIComponent(ruta.slice(9)));
    if (ruta === "vivo/jwks") {
      const c = await cfgVivo();
      const { kty, n, e } = c.jwkPub;
      return J({ keys: [{ kty, n, e, alg: "RS256", use: "sig", kid: c.kid }] }, 200, { "cache-control": "public, max-age=300" });
    }
    if (ruta === "vivo/anuncio") {
      const c = await cfgVivo();
      const ev = c.evento && c.evento.activo ? { nombre: c.evento.nombre, precio: c.evento.precio || 0, cuando: c.evento.cuando || "" } : null;
      const v = c.venta && c.venta.activa ? c.venta : null;
      return J({ ok: true, activo: !!(ev && v), evento: ev, venta: v, enLinea: !!(c.servidor && c.servidor.listo) }, 200, { "cache-control": "public, max-age=30" });
    }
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
