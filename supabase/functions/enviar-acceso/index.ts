// Envia por Brevo el usuario y la contrasena temporal. Pasos para instalarla en README.md.
// Con tipo 'codigo' envia el codigo de "Olvide mi contrasena": lo pide cualquiera con su nickname, y solo llega
// al correo guardado en esa cuenta. El codigo lo crea pan_codigo_crear con la llave de servicio (Supabase la pone sola).
// Solo atiende a quien administra la tienda: pan_permiso_correo lo comprueba con la sesion de esa persona.
// El texto y el enlace se arman aqui, para que nadie pueda usarla para mandar otros mensajes.
// Secretos que necesita: BREVO_API_KEY, CORREO_DESDE (remitente verificado en Brevo) y APP_URL (con / al final).
// BREVO_API_KEY puede ser la clave API (xkeysib-) o la SMTP (xsmtpsib-); con la SMTP tambien BREVO_SMTP_USER,
// el login que muestra Brevo en SMTP & API. Va por el puerto 465: Supabase bloquea el 25 y el 587.

import nodemailer from 'npm:nodemailer@6.9.16';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  let error = '';
  try {
    error = await enviar(req);
  } catch (e) {
    console.error(e);
    error = 'El servicio de correo no responde. Envía los datos a mano.';
  }
  return Response.json({ ok: !error, error }, { headers: CORS });
});

// Devuelve el motivo si no se pudo enviar, o '' si salio bien
async function enviar(req) {
  const d = await req.json();
  if (d.tipo === 'codigo') return await enviarCodigo(String(d.nick ?? '').trim().slice(0, 30));
  const correo = String(d.correo ?? '').trim();
  const nick = String(d.nick ?? '').trim();
  const clave = String(d.clave ?? '');
  if (correo.length > 254 || !/^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/.test(correo)) return 'El correo no es válido';
  if (!nick || nick.length > 30 || /[\r\n]/.test(nick)) return 'El nickname no es válido';
  // Sin contrasena: ya tiene cuenta y entra con la suya
  if (clave && !/^[a-z2-9]{8}$/.test(clave)) return 'La contraseña no es válida';

  // Sin espacios ni comillas, por si se pegaron con la clave
  const llave = (Deno.env.get('BREVO_API_KEY') ?? '').replace(/[\s"']/g, '');

  const permiso = await fetch(`${Deno.env.get('SUPABASE_URL')}/rest/v1/rpc/pan_permiso_correo`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      apikey: req.headers.get('apikey') ?? '',
      Authorization: req.headers.get('authorization') ?? '',
    },
    body: JSON.stringify({ p_slug: d.tienda ? String(d.tienda) : null }),
  });
  const datos = await permiso.json();
  if (!permiso.ok) return datos.message ?? 'Tu sesión venció. Entra de nuevo.';
  const tienda = datos[0];

  const admin = d.admin === true;
  const desde = (Deno.env.get('CORREO_DESDE') ?? '').trim();
  const asunto = admin ? `Tu tienda ${tienda.nombre}` : `Tu cuenta en ${tienda.nombre}`;
  const enlace = Deno.env.get('APP_URL') + (tienda.slug ? `?t=${encodeURIComponent(tienda.slug)}` : '');
  const html = plantilla({ tienda: tienda.nombre, nick, clave, enlace, admin });
  const texto = [
    `Hola, ${nick}.`,
    admin ? `Ya puedes administrar tu tienda ${tienda.nombre}:` : `Entra a ${tienda.nombre}:`,
    enlace,
    '',
    `Nickname: ${nick}`,
    ...(clave ? [`Contraseña temporal: ${clave}`, '', 'Al entrar vas a crear tu propia contraseña.']
      : ['Entra con la contraseña que ya tienes.']),
  ].join('\n');

  if (llave.startsWith('xsmtpsib-')) return await porSmtp(llave, desde, tienda.nombre, correo, asunto, texto, html);
  if (!llave.startsWith('xkeysib-')) {
    return `La clave guardada en Supabase no es de Brevo: debe empezar por xkeysib- o xsmtpsib- (tiene ${llave.length} caracteres).`;
  }

  const r = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json', 'api-key': llave },
    body: JSON.stringify({
      sender: { name: tienda.nombre, email: desde },
      to: [{ email: correo }],
      subject: asunto,
      textContent: texto,
      htmlContent: html,
    }),
  });
  if (r.ok) return '';
  const motivo = await r.text();
  console.error('Brevo', r.status, motivo); // se ve en los registros de la funcion
  let detalle = '';
  try { detalle = JSON.parse(motivo).message ?? ''; } catch { /* no mando JSON */ }
  if (r.status === 401) detalle += `, clave de ${llave.length} caracteres`;
  return `Brevo rechazó el envío (${r.status}${detalle ? `: ${detalle}` : ''}). Envía los datos a mano.`;
}

// Olvide mi contrasena. Responde igual exista o no la cuenta, para no revelar quien esta registrado
async function enviarCodigo(nick) {
  if (!nick) return 'Escribe tu nickname';
  const servicio = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
  const r = await fetch(`${Deno.env.get('SUPABASE_URL')}/rest/v1/rpc/pan_codigo_crear`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: servicio, Authorization: `Bearer ${servicio}` },
    body: JSON.stringify({ p_nick: nick }),
  });
  const datos = await r.json();
  if (!r.ok) return datos.message ?? 'No se pudo crear el código. Inténtalo más tarde.';
  if (!datos.length) return '';
  const { nombre, correo, codigo } = datos[0];
  const llave = (Deno.env.get('BREVO_API_KEY') ?? '').replace(/[\s"']/g, '');
  const desde = (Deno.env.get('CORREO_DESDE') ?? '').trim();
  const asunto = `Tu código es ${codigo}`;
  const texto = [`Hola, ${nombre}.`, '', `Tu código para crear una contraseña nueva es: ${codigo}`, '',
    'Vence en 15 minutos. Si no lo pediste, ignora este correo: tu contraseña sigue igual.'].join('\n');
  const html = plantillaCodigo({ nick: nombre, codigo });
  if (llave.startsWith('xsmtpsib-')) return await porSmtp(llave, desde, 'App Store', correo, asunto, texto, html);
  const e = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json', 'api-key': llave },
    body: JSON.stringify({ sender: { name: 'App Store', email: desde }, to: [{ email: correo }], subject: asunto, textContent: texto, htmlContent: html }),
  });
  if (e.ok) return '';
  console.error('Brevo', e.status, await e.text());
  return 'No se pudo enviar el correo. Inténtalo más tarde.';
}

// Igual que VideoTk: servidor SMTP de Brevo con el login y la clave SMTP
async function porSmtp(llave, desde, nombre, correo, asunto, texto, html) {
  const usuario = (Deno.env.get('BREVO_SMTP_USER') ?? '').trim();
  if (!usuario) return 'Falta BREVO_SMTP_USER en Supabase: el login que muestra Brevo en SMTP & API.';
  const transporte = nodemailer.createTransport({
    host: 'smtp-relay.brevo.com', port: 465, secure: true, auth: { user: usuario, pass: llave },
  });
  try {
    await transporte.sendMail({ from: { name: nombre, address: desde }, to: correo, subject: asunto, text: texto, html });
    return '';
  } catch (e) {
    console.error('Brevo SMTP', e); // se ve en los registros de la funcion
    const detalle = e.responseCode === 535 ? 'el login o la clave SMTP no coinciden' : (e.response || e.code || e.message || '');
    return `Brevo rechazó el envío por SMTP (${String(detalle).slice(0, 160)}). Envía los datos a mano.`;
  }
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// Mismo estilo de la app (paleta Azul clasico), esquinas redondeadas. Tablas y estilos en linea porque Gmail y Outlook no leen <style>
export function plantilla({ tienda, nick, clave, enlace, admin }) {
  const t = esc(tienda), n = esc(nick), e = esc(enlace);
  const letra = esc((String(tienda).trim()[0] || 'T').toUpperCase());
  const fuente = "font-family:Inter,-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;";
  const titulo = admin ? `Ya puedes administrar ${t}` : clave ? `Te damos la bienvenida a ${t}` : `Tus datos para entrar a ${t}`;
  const dato = (etiqueta, valor, mono) => `<tr><td style="padding:14px 20px;">
      <div style="${fuente}font-size:12px;line-height:16px;color:#64748b;letter-spacing:.04em;text-transform:uppercase;">${etiqueta}</div>
      <div style="${mono ? "font-family:'SF Mono',Menlo,Consolas,monospace;font-size:22px;letter-spacing:.12em;color:#1d4ed8;" : `${fuente}font-size:18px;color:#0f172a;`}line-height:28px;font-weight:600;padding-top:2px;">${valor}</div>
    </td></tr>`;
  return `<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light"><title>${t}</title></head>
<body style="margin:0;padding:0;background:#f5f7fa;">
<div style="display:none;max-height:0;overflow:hidden;">${clave ? 'Tu nickname y tu contraseña temporal' : 'Tu nickname y el enlace de la tienda'}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f5f7fa;"><tr><td align="center" style="padding:32px 16px;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#ffffff;border-radius:24px;">
    <tr><td style="padding:36px 32px 0;">
      <table role="presentation" cellpadding="0" cellspacing="0"><tr>
        <td width="40" height="40" align="center" style="width:40px;height:40px;background:#2563eb;border-radius:12px;${fuente}font-size:18px;font-weight:700;color:#ffffff;">${letra}</td>
        <td style="padding-left:12px;${fuente}font-size:16px;font-weight:600;color:#0f172a;">${t}</td>
      </tr></table>
    </td></tr>
    <tr><td style="padding:28px 32px 0;${fuente}">
      <h1 style="margin:0;font-size:26px;line-height:32px;font-weight:700;letter-spacing:-.02em;color:#0f172a;">${titulo}</h1>
      <p style="margin:12px 0 0;font-size:16px;line-height:24px;color:#475569;">Hola, ${n}. ${clave ? 'Estos son tus datos para entrar.' : 'Entra con tu nickname y la contraseña que ya tienes.'}</p>
    </td></tr>
    <tr><td style="padding:24px 32px 0;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#eff6ff;border-radius:16px;">
        ${dato('Nickname', n)}
        ${clave ? `<tr><td style="padding:0 20px;"><div style="height:1px;background:#dbeafe;line-height:1px;font-size:1px;">&nbsp;</div></td></tr>${dato('Contraseña temporal', esc(clave), true)}` : ''}
      </table>
    </td></tr>
    <tr><td style="padding:28px 32px 0;">
      <a href="${e}" style="display:block;background:#2563eb;border-radius:999px;padding:16px 24px;text-align:center;${fuente}font-size:16px;font-weight:600;color:#ffffff;text-decoration:none;">${admin ? 'Administrar mi tienda' : 'Entrar a la tienda'}</a>
    </td></tr>
    ${clave ? `<tr><td style="padding:16px 32px 0;${fuente}font-size:14px;line-height:20px;color:#64748b;text-align:center;">Al entrar vas a crear tu propia contraseña.</td></tr>` : ''}
    <tr><td style="padding:28px 32px 32px;">
      <div style="height:1px;background:#e2e8f0;line-height:1px;font-size:1px;">&nbsp;</div>
      <p style="margin:20px 0 0;${fuente}font-size:13px;line-height:20px;color:#64748b;">Si el botón no abre, copia este enlace:<br><a href="${e}" style="color:#64748b;word-break:break-all;">${e}</a></p>
    </td></tr>
  </table>
  <p style="margin:20px 0 0;${fuente}font-size:12px;line-height:18px;color:#94a3b8;text-align:center;">Recibiste este correo porque te crearon una cuenta en ${t}.<br>Si no lo esperabas, puedes ignorarlo.</p>
</td></tr></table>
</body></html>`;
}

export function plantillaCodigo({ nick, codigo }) {
  const fuente = "font-family:Inter,-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;";
  return `<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light"><title>Tu código</title></head>
<body style="margin:0;padding:0;background:#f5f7fa;">
<div style="display:none;max-height:0;overflow:hidden;">Tu código para crear una contraseña nueva</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f5f7fa;"><tr><td align="center" style="padding:32px 16px;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#ffffff;border-radius:24px;">
    <tr><td style="padding:36px 32px 0;${fuente}">
      <h1 style="margin:0;font-size:26px;line-height:32px;font-weight:700;letter-spacing:-.02em;color:#0f172a;">Crea una contraseña nueva</h1>
      <p style="margin:12px 0 0;font-size:16px;line-height:24px;color:#475569;">Hola, ${esc(nick)}. Escribe este código en la app:</p>
    </td></tr>
    <tr><td style="padding:24px 32px 0;">
      <div style="background:#eff6ff;border-radius:16px;padding:20px;text-align:center;font-family:'SF Mono',Menlo,Consolas,monospace;font-size:34px;line-height:40px;letter-spacing:.3em;font-weight:700;color:#1d4ed8;">${esc(codigo)}</div>
    </td></tr>
    <tr><td style="padding:20px 32px 32px;${fuente}font-size:14px;line-height:20px;color:#64748b;">
      Vence en 15 minutos. Si no lo pediste, ignora este correo: tu contraseña sigue igual.
    </td></tr>
  </table>
</td></tr></table>
</body></html>`;
}
