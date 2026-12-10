// SE LLAMA A GANO · apagado automático de seguridad para que Vultr no siga cobrando
// Revisa cada hora: si el servidor lleva más de 2 horas encendido y nadie ha visto
// la transmisión en los últimos 90 minutos, lo borra. Tope absoluto: 14 horas.
import { _interno } from "./api.mjs";

export const config = { schedule: "@hourly" };

export default async () => {
  const { cfgVivo, boletos, apagar } = _interno;
  const c = await cfgVivo();
  if (!c.servidor || !c.servidor.id) return new Response("apagado");
  const horas = (Date.now() - c.servidor.creado) / 3600000;
  const lista = await boletos();
  const ultimo = Math.max(0, ...lista.map(b => b.ultima || 0));
  const inactivo = Date.now() - Math.max(ultimo, c.servidor.creado) > 90 * 60000;
  if ((horas > 2 && inactivo) || horas > 14) {
    await apagar(c);
    return new Response("borrado");
  }
  return new Response("sigue");
};
