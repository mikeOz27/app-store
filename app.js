import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';
import { SUPABASE_URL, SUPABASE_ANON_KEY, CORREO_ACTIVO } from './config.js?v=39';

const $ = (id) => document.getElementById(id);
const sb = SUPABASE_URL && SUPABASE_ANON_KEY ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  // Sesion propia: en GitHub Pages todas las apps comparten el almacenamiento del navegador
  auth: { storageKey: 'tiendas-sesion' },
}) : null;

// Cada tienda tiene su enlace: ?t=nombre-de-la-tienda. Sin el, cada quien va a su tienda, a la lista de las suyas o al panel.
const PARAMETROS = new URLSearchParams(location.search);
const SLUG = PARAMETROS.get('t')?.toLowerCase() || '';
// Los clientes se registran desde el enlace de su tienda. "?alta" es solo para crear la cuenta del primer superadmin
const VER_MIAS = PARAMETROS.has('mias');
const PUEDE_CREAR = !!SLUG || PARAMETROS.has('alta');
const CARRITO = 'tiendas-carrito-' + SLUG;
const enlace = (s) => new URL('./?t=' + encodeURIComponent(s), location.href).href;

const estado = {
  usuario: undefined, // undefined = aun no se sabe; null = sin sesion
  perfil: null, tienda: null, panes: [], pedidos: [], tiendas: [], usuarios: [], tab: '',
  comprar: false, // el superadmin mira la tienda como cliente
  carrito: leerCarrito(),
  busca: '', // texto del buscador de productos
  abiertas: new Set(), // personas desplegadas en Deudas
  historial: null, // se trae al abrir la pestana Historial
  filtro: { estado: '', tienda: undefined, desde: '', hasta: '' }, // tienda sin definir: la del enlace
};

// ---------- Utilidades ----------
const esc = (t) => String(t ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const pesos = (n) => '$' + miles(n);
const miles = (n) => (n === '' || n == null ? '' : Number(n).toLocaleString('es-CO', { maximumFractionDigits: 0 }));
const fecha = (f) => new Date(f).toLocaleDateString('es-CO', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const disponible = (b) => b.stock - b.apartado;
const debe = (p) => p.total - p.abonado;
const suma = (lista, f) => lista.reduce((t, x) => t + f(x), 0);
const esSuper = () => estado.perfil?.rol === 'superadmin';
// La base de datos vuelve a comprobar cada permiso; esto solo decide que pantalla mostrar
const maneja = () => !!estado.usuario && !!estado.tienda && (estado.tienda.mia || esSuper());
const administrando = () => maneja() && !estado.comprar;
const visibles = (e) => estado.pedidos.filter((p) => p.estado === e && (administrando() || p.user_id === estado.usuario?.id));
const pendientes = () => visibles('pendiente');
const entregados = () => visibles('entregado');

// Dias de pago: uno cada 14 dias a partir de la fecha que puso el dueno
function proximoPago(dia) {
  if (!dia) return '';
  const [a, m, d] = dia.split('-').map(Number);
  const hoy = new Date();
  const base = Date.UTC(a, m - 1, d);
  const faltan = Date.UTC(hoy.getFullYear(), hoy.getMonth(), hoy.getDate()) - base;
  const DIA = 864e5;
  const proximo = base + Math.ceil(faltan / DIA / 14) * 14 * DIA;
  if (proximo === base + faltan) return 'hoy';
  return new Date(proximo).toLocaleDateString('es-CO', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
}
const avisoPago = (dia) => (dia ? `<small>Próximo día de pago: <b>${proximoPago(dia)}</b></small>` : '');

function leerCarrito() {
  try {
    const c = JSON.parse(localStorage.getItem(CARRITO));
    return c && typeof c === 'object' ? c : {};
  } catch { return {}; }
}
function guardarCarrito() {
  try { localStorage.setItem(CARRITO, JSON.stringify(estado.carrito)); } catch { /* navegacion privada */ }
}

// Acepta "2500", "2.500" o "$ 2.500"
function entero(texto, campo) {
  const limpio = String(texto).replace(/[\s.$]/g, '');
  if (!/^\d+$/.test(limpio)) throw new Error(`${campo}: escribe solo números enteros`);
  return Number(limpio);
}

// Supabase exige un correo: se arma uno interno con el nickname. El dominio ".invalid" no existe,
// asi que nunca sale un mensaje a nadie. slug() debe dar lo mismo que pan_nick() en schema.sql.
const DOMINIO = '@tiendas.invalid';
const slug = (nick) => nick.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/[^a-z0-9]+/g, '.').replace(/^\.+|\.+$/g, '');
const correoDe = (nick) => slug(nick) + DOMINIO;

let relojAviso;
function avisar(texto) {
  const a = $('aviso');
  a.textContent = texto;
  a.classList.add('ver');
  clearTimeout(relojAviso);
  relojAviso = setTimeout(() => a.classList.remove('ver'), 4000);
}

function mensajeError(e) {
  const m = e?.message || '';
  const conocidos = {
    'Invalid login credentials': 'Nickname o contraseña incorrectos',
    'User already registered': 'Ese nickname ya está en uso. Prueba con otro, o entra si es tuyo.',
  };
  if (conocidos[m]) return conocidos[m];
  if (/different from the old/i.test(m)) return 'La contraseña nueva debe ser distinta de la anterior';
  if (/password should be/i.test(m)) return 'La contraseña debe tener al menos 6 caracteres';
  if (/rate limit/i.test(m)) return 'Demasiados intentos. Espera unos minutos.';
  if (/fetch|network/i.test(m)) return 'Sin conexión. Revisa tu internet e intenta de nuevo.';
  return m || 'Algo salió mal. Intenta de nuevo.';
}

async function rpc(nombre, datos) {
  const { data, error } = await sb.rpc(nombre, datos);
  if (error) throw error;
  return data;
}

// ---------- Dialogos ----------
// alAceptar recibe el formulario; si lanza un error se muestra y el dialogo sigue abierto.
// Devuelve true si se acepto.
function dialogo({ titulo, cuerpo = '', aceptar, peligro, alAceptar, alAbrir }) {
  const d = $('dialogo');
  d.onclose?.(); // si el anterior se acaba de cerrar y su aviso no ha llegado, se termina ya
  d.innerHTML = `<form novalidate>
    <h2 id="dialogo-titulo">${esc(titulo)}</h2>${cuerpo}
    <p class="error" role="alert" hidden></p>
    <div class="botones">
      <button class="${peligro ? 'peligro' : 'principal'}">${esc(aceptar)}</button>
      <button type="button" data-cerrar>Volver</button>
    </div></form>`;
  const form = d.querySelector('form');
  const error = d.querySelector('[role=alert]');
  return new Promise((listo) => {
    let aceptado = false;
    // Si ya hay otro dialogo abierto, el aviso es del anterior (llega con retraso)
    const terminar = () => { if (d.open) return; d.onclose = null; listo(aceptado); };
    d.onclose = terminar; // para la tecla Esc
    // Los botones terminan de una vez: el aviso "close" se demora si la ventana esta en segundo plano
    const cerrar = () => { d.close(); terminar(); };
    form.querySelector('[data-cerrar]').onclick = cerrar;
    form.onsubmit = async (ev) => {
      ev.preventDefault();
      const boton = form.querySelector('button:not([type])');
      boton.disabled = true;
      error.hidden = true;
      try {
        await alAceptar?.(form.elements);
        aceptado = true;
        cerrar();
      } catch (e) {
        error.textContent = mensajeError(e);
        error.hidden = false;
        boton.disabled = false;
      }
    };
    d.showModal();
    alAbrir?.(form);
  });
}

const confirmar = (titulo, texto, aceptar, alAceptar) =>
  dialogo({ titulo, cuerpo: `<p>${esc(texto)}</p>`, aceptar, peligro: true, alAceptar });

// ---------- Datos ----------
let turno = 0;
let ultimaCarga;
// Si mientras tanto empezo otra carga (por el tiempo real), espera tambien esa: al volver, los datos estan al dia
async function cargar() {
  let esta = ultimaCarga = cargarDatos();
  await esta;
  while (esta !== ultimaCarga) { esta = ultimaCarga; await esta; }
}

async function cargarDatos() {
  const mio = ++turno;
  const { usuario } = estado;
  try {
    const dato = async (consulta) => { const { data, error } = await consulta; if (error) throw error; return data; };
    const [perfil, tienda] = await Promise.all([
      usuario && dato(sb.from('pan_perfiles').select('*').eq('user_id', usuario.id).maybeSingle()),
      SLUG && dato(sb.rpc('pan_tienda', { p_slug: SLUG })),
    ]);
    const t = tienda?.[0] || null;
    const superadmin = perfil?.rol === 'superadmin';
    const panel = t && usuario && (t.mia || superadmin) && ['resumen', 'clientes'].includes(estado.tab);
    const [panes, pedidos, tiendas, usuarios, historial, ventas, pagos, clientes] = await Promise.all([
      t && dato(sb.from('pan_panes').select('*').eq('tienda_id', t.id).order('nombre')),
      t && usuario && dato(sb.from('pan_pedidos')
        .select('*, pan_items(id, nombre, precio, cantidad), pan_perfiles(nombre, telefono)').eq('tienda_id', t.id).neq('estado', 'pagado').order('creado')),
      usuario && !(SLUG && superadmin) && dato(sb.rpc(superadmin ? 'pan_resumen' : 'pan_mis_tiendas')),
      !SLUG && superadmin && dato(sb.from('pan_perfiles').select('*').order('nombre')),
      usuario && estado.tab === 'historial' && dato(sb.rpc('pan_historial')),
      panel && dato(sb.rpc('pan_ventas', { p_tienda: t.id })),
      panel && dato(sb.rpc('pan_pagos_tienda', { p_tienda: t.id })),
      panel && dato(sb.rpc('pan_clientes_tienda', { p_tienda: t.id })),
    ]);
    if (mio !== turno || usuario !== estado.usuario) return; // ya hay una carga mas reciente
    Object.assign(estado, {
      perfil, tienda: t, panes: panes || [], pedidos: pedidos || [], tiendas: tiendas || [],
      usuarios: (usuarios || []).filter((u) => !u.anotado), listo: true, // los anotados no tienen cuenta
      ventas: ventas || (panel ? estado.ventas : null), pagos: pagos || (panel ? estado.pagos : null),
      clientes: clientes || (panel ? estado.clientes : null),
      historial: historial || (estado.tab === 'historial' ? estado.historial : null),
    });
    if (perfil?.tema) aplicarTema(perfil.tema);
  } catch (e) {
    if (mio !== turno) return;
    if (!estado.listo) $('app').innerHTML = '<p class="vacio">No se pudo cargar. Revisa tu internet y vuelve a abrir la página.</p>';
    return avisar(mensajeError(e));
  }
  // Sin enlace: el dueno va a su tienda y quien solo compra en una, a esa. Con varias, ve la lista
  if (!SLUG && !VER_MIAS && !esSuper()) {
    const directa = estado.tiendas.find((x) => x.mia) || (estado.tiendas.length === 1 && estado.tiendas[0]);
    if (directa) return location.replace(enlace(directa.slug));
  }
  const t = estado.tienda;
  if (t && t.slug !== SLUG) history.replaceState(null, '', enlace(t.slug) + location.hash); // llego con un enlace anterior
  if (estado.tienda) ajustarCarrito();
  pintar();
}

// Quita del carrito lo que ya no alcanza
function ajustarCarrito() {
  let cambio = false;
  for (const [id, n] of Object.entries(estado.carrito)) {
    const b = estado.panes.find((x) => x.id === id && x.activo);
    const tope = Math.min(Number(n) || 0, b ? disponible(b) : 0, 100);
    if (tope === n) continue;
    cambio = true;
    if (tope > 0) estado.carrito[id] = tope; else delete estado.carrito[id];
  }
  if (cambio) {
    guardarCarrito();
    if (!administrando()) avisar('Ajustamos tu pedido: ya no quedan tantas unidades');
  }
}

async function cambiarUsuario(usuario) {
  estado.usuario = usuario;
  estado.perfil = null;
  estado.pedidos = [];
  estado.tiendas = [];
  estado.usuarios = [];
  estado.comprar = false;
  estado.tab = location.hash.slice(1);
  estado.abiertas.clear();
  let faltaPerfil = false;
  let motivo = '';
  if (usuario) {
    const perfil = await sb.from('pan_perfiles').select('*').eq('user_id', usuario.id).maybeSingle();
    if (estado.usuario !== usuario) return;
    if (perfil.error) avisar(mensajeError(perfil.error));
    faltaPerfil = !perfil.error && !perfil.data;
    estado.perfil = perfil.data;
    const datos = usuario.user_metadata?.tiendas;
    if (!perfil.error && !estado.perfil && datos?.nombre) {
      await guardarPerfil(datos.nombre, datos.telefono || '').catch((e) => { motivo = mensajeError(e); });
    }
  }
  if (usuario?.user_metadata?.tiendas?.temporal && !(await estrenarClave(usuario))) return;
  await cargar();
  if (estado.usuario !== usuario) return;
  escucharCambios();
  if (faltaPerfil && !estado.perfil && estado.usuario === usuario && !$('dialogo').open) {
    if (await editarPerfil('¿Cuál será tu nickname?', motivo)) pintar();
  }
  // Registra a la persona como cliente de esta tienda
  if (estado.usuario === usuario && estado.perfil && estado.tienda && !maneja()) {
    await sb.rpc('pan_entrar', { p_tienda: estado.tienda.id });
  }
}

async function guardarPerfil(nombre, telefono) {
  await rpc('pan_guardar_perfil', { p_nombre: nombre, p_telefono: telefono });
  estado.perfil = { rol: 'cliente', ...estado.perfil, user_id: estado.usuario.id, nombre: nombre.trim(), telefono: telefono.trim() };
}

let canal, relojCarga;
// Escucha solo lo de esta tienda, para no recargar por cambios de otras
function escucharCambios() {
  if (canal) sb.removeChannel(canal);
  canal = null;
  const { usuario, tienda } = estado;
  const escuchas = [];
  if (tienda) escuchas.push({ table: 'pan_panes', filter: `tienda_id=eq.${tienda.id}` });
  if (tienda && usuario) escuchas.push({ table: 'pan_pedidos', filter: `tienda_id=eq.${tienda.id}` });
  if (!tienda && esSuper()) escuchas.push({ table: 'pan_pedidos' }, { table: 'pan_perfiles' });
  if (!escuchas.length) return;
  const alCambiar = () => { clearTimeout(relojCarga); relojCarga = setTimeout(cargar, 300); };
  canal = sb.channel('tienda-' + (tienda?.id || 'panel'));
  for (const e of escuchas) canal.on('postgres_changes', { event: '*', schema: 'public', ...e }, alCambiar);
  canal.subscribe();
}

// ---------- Pantallas ----------
// Iconos del menu (trazos de 24x24)
const ICONOS = {
  pedidos: '<path d="M9 5h6M9 3h6v4H9z"/><path d="M15 5h2a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h2"/><path d="M9 12h6M9 16h4"/>',
  resumen: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  clientes: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 7M18 14.5a6.5 6.5 0 0 1 3.5 5.5"/>',
  stock: '<path d="M3 8l9-5 9 5v8l-9 5-9-5z"/><path d="M3 8l9 5 9-5M12 13v8"/>',
  deudas: '<rect x="2.5" y="5" width="19" height="14" rx="2.5"/><path d="M2.5 10h19M6.5 15h4"/>',
  ajustes: '<circle cx="12" cy="12" r="3"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1"/>',
  panes: '<path d="M4 9l1.5-5h13L20 9"/><path d="M4 9h16v2a3 3 0 0 1-6 0 2 2 0 0 1-4 0 3 3 0 0 1-6 0z"/><path d="M5.5 13.5V20h13v-6.5"/>',
  cuenta: '<path d="M6 3h12v18l-3-2-3 2-3-2-3 2z"/><path d="M9 8h6M9 12h6"/>',
  historial: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5M12 7v5l3 2"/>',
  tiendas: '<path d="M4 9l1.5-5h13L20 9"/><path d="M4 9h16v2a3 3 0 0 1-6 0 2 2 0 0 1-4 0 3 3 0 0 1-6 0z"/><path d="M5.5 13.5V20h13v-6.5"/>',
  mias: '<path d="M4 9l1.5-5h13L20 9"/><path d="M4 9h16v2a3 3 0 0 1-6 0 2 2 0 0 1-4 0 3 3 0 0 1-6 0z"/><path d="M5.5 13.5V20h13v-6.5"/>',
  usuarios: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 7M18 14.5a6.5 6.5 0 0 1 3.5 5.5"/>',
  perfil: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
};
const icono = (id) => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONOS[id] || ''}</svg>`;

function pestanas() {
  if (!estado.usuario) return [];
  if (SLUG && !estado.tienda) return [];
  if (administrando()) {
    return [['pedidos', 'Pedidos'], ['resumen', 'Resumen'], ['clientes', 'Clientes'], ['stock', 'Productos'], ['deudas', 'Deudas'], ['ajustes', 'Ajustes']];
  }
  if (SLUG) return [['panes', 'Productos'], ['cuenta', 'Mi cuenta'], ['historial', 'Historial']];
  if (esSuper()) return [['tiendas', 'Tiendas'], ['usuarios', 'Usuarios'], ['perfil', 'Perfil']];
  return [['mias', 'Mis tiendas'], ['historial', 'Historial'], ['perfil', 'Perfil']];
}

const VISTAS = {
  pedidos: () => vistaPedidos(), resumen: () => vistaResumen(), clientes: () => vistaClientes(), stock: () => vistaStock(), deudas: () => vistaDeudas(), ajustes: () => vistaAjustes(),
  panes: () => vistaCatalogo(), cuenta: () => vistaCuenta(), historial: () => vistaHistorial(),
  tiendas: () => vistaTiendas(), usuarios: () => vistaUsuarios(), mias: () => vistaMias(), perfil: () => vistaPerfil(),
  portada: () => vistaPortada(),
  noExiste: () => '<p class="vacio">No encontramos esa tienda. Revisa que el enlace esté completo.</p>',
};

function pintar() {
  const { usuario, tienda } = estado;
  const tabs = pestanas();
  // Al perfil se llega desde la foto de arriba, aunque no sea una pestana
  const alPerfil = estado.tab === 'perfil' && usuario && estado.perfil;
  if (!tabs.some(([id]) => id === estado.tab) && !alPerfil) estado.tab = tabs[0]?.[0] || '';
  $('titulo').textContent = tienda?.nombre || 'App Store';
  document.title = tienda ? `${tienda.nombre} · App Store` : 'App Store';
  $('cuenta').innerHTML = usuario
    ? `${estado.perfil ? `<button class="yo" data-accion="tab" data-id="perfil" aria-label="Mi perfil">${avatar(estado.perfil)}</button>` : ''}
      <button data-accion="salir">Salir</button>`
    : `<button data-accion="entrar">Entrar</button>`;
  const barra = $('barra');
  barra.hidden = !(tienda && esSuper());
  barra.innerHTML = barra.hidden ? '' : `<a href="./">Todas las tiendas</a>
    <button data-accion="modo">${estado.comprar ? 'Administrar' : 'Ver como cliente'}</button>`;
  // Menu: a la izquierda en pantallas grandes y abajo en el celular
  document.body.classList.toggle('con-menu', tabs.length > 0);
  $('nav').innerHTML = (tabs.length ? `<a class="marca" href="./">App Store</a>` : '') + tabs.map(([id, nombre]) => {
    const n = id === 'pedidos' && pendientes().length;
    return `<button data-accion="tab" data-id="${id}" ${id === estado.tab ? 'aria-current="page"' : ''}>
      ${icono(id)}<span>${nombre}</span>${n ? `<b class="globo" aria-label="${n} por entregar">${n}</b>` : ''}</button>`;
  }).join('');
  const buscando = document.activeElement?.id === 'busca';
  document.body.classList.toggle('ancho', ['panes', 'stock', ''].includes(estado.tab));
  const vista = estado.tab || (!SLUG ? 'portada' : tienda ? 'panes' : 'noExiste');
  // La portada no cambia: si ya esta puesta se deja quieta, para no repetir su animacion
  // Tampoco se repinta el perfil mientras se esta escribiendo en el (el tiempo real lo borraria)
  const escribiendo = vista === 'perfil' && $('perfil')?.dataset.editando;
  if ((vista !== 'portada' || !$('app').querySelector('.portada')) && !escribiendo) $('app').innerHTML = VISTAS[vista]();
  filtrar();
  if (buscando) { const b = $('busca'); b?.focus(); b?.setSelectionRange(b.value.length, b.value.length); }
  pintarPie();
}

// Dibujos de la portada: solo decoran, no son productos reales
const DIBUJOS = [
  [217, '<path d="M14 46c-8-18 8-30 36-30s44 12 36 30c-2 4-6 5-6 9v21a6 6 0 0 1-6 6H26a6 6 0 0 1-6-6V55c0-4-4-5-6-9z"/><path class="luz" d="M36 34l8 12M50 32l8 12M64 34l6 10"/>'],
  [186, '<path d="M20 34h48v32a16 16 0 0 1-16 16H36a16 16 0 0 1-16-16z"/><path class="trazo" d="M68 42h6a10 10 0 0 1 0 20h-6"/><path class="trazo vapor" d="M34 24c-4-5 4-7 0-13"/><path class="trazo vapor" d="M50 24c-4-5 4-7 0-13"/>'],
  [265, '<path d="M24 52h52l-7 28a5 5 0 0 1-5 4H36a5 5 0 0 1-5-4z"/><path class="medio" d="M20 50a11 11 0 0 1 8-18c2-11 12-16 22-16s20 5 22 16a11 11 0 0 1 8 18z"/><circle cx="50" cy="13" r="6"/>'],
  [14, '<circle cx="50" cy="50" r="34"/><g class="luz-llena"><circle cx="40" cy="38" r="5"/><circle cx="61" cy="42" r="4"/><circle cx="45" cy="61" r="4"/><circle cx="64" cy="62" r="5"/><circle cx="29" cy="53" r="3"/></g>'],
];

function vistaPortada() {
  const pasos = [
    ['Pide', 'Elige lo que quieras en la tienda de tu compañero o compañera.'],
    ['Recibe', 'Te lo entrega en persona y queda anotado en tu cuenta.'],
    ['Paga', 'Pagas todo junto el día de pago. Siempre ves cuánto debes.'],
  ];
  return `<section class="portada"><div>
      <h2>Las tiendas de tus compañeros, en un solo lugar</h2>
      <p>Pide hoy y paga el día de pago.</p>
      <div class="botones"><button class="principal" data-accion="entrar">Entrar a mi cuenta</button></div></div>
      <div class="mostrador" aria-hidden="true">${DIBUJOS.map(([tono, d]) => `<div class="foto" style="--tono:${tono}"><svg viewBox="0 0 100 100">${d}</svg></div>`).join('')}</div></section>
    <ol class="pasos">${pasos.map(([t, d], i) => `<li><span>${i + 1}</span><h3>${t}</h3><p class="suave">${d}</p></li>`).join('')}</ol>
    <section class="vitrina"><p>¿Primera vez aquí?</p>
      <small>Abre el enlace que te compartió la tienda y crea tu cuenta ahí. Con esa misma cuenta puedes comprar en todas.</small></section>
    <p class="discreto"><button data-accion="entrar-super">Superadmin</button>${PUEDE_CREAR ? '<button data-accion="registrar">Crear cuenta</button>' : ''}</p>`;
}

// Siempre en tonos calidos (rosa, rojo, naranja, miel) para ir con la paleta
// Tonos variados que combinan con el azul (azules, turquesas, verdes, violetas y un coral)
const TONOS = [217, 199, 186, 160, 245, 265, 290, 330, 14];
const tonoDe = (texto) => TONOS[[...texto].reduce((s, c) => (s * 31 + c.codePointAt(0)) % 9973, 7) % TONOS.length];
const urlFoto = (ruta) => sb.storage.from('pan-fotos').getPublicUrl(ruta).data.publicUrl;

// Foto de perfil, o la inicial del nickname
function avatar(p, clase = '') {
  const nombre = p?.nombre || '?';
  return p?.foto ? `<img class="avatar ${clase}" src="${esc(urlFoto(p.foto))}" alt="">`
    : `<span class="avatar ${clase}" style="--tono:${tonoDe(nombre)}" aria-hidden="true">${esc([...nombre][0]?.toUpperCase())}</span>`;
}

function foto(b) {
  if (!b.foto) {
    // Sin foto: la inicial sobre un tono propio de cada producto
    const tono = tonoDe(b.nombre);
    return `<div class="foto" style="--tono:${tono}" aria-hidden="true">${esc([...b.nombre][0]?.toUpperCase())}</div>`;
  }
  const { data } = sb.storage.from('pan-fotos').getPublicUrl(b.foto);
  return `<img class="foto" src="${esc(data.publicUrl)}" alt="" loading="lazy">`;
}

function botonesCantidad(b) {
  const n = estado.carrito[b.id] || 0;
  const mas = `<button data-accion="mas" data-id="${b.id}" aria-label="Agregar ${esc(b.nombre)}" ${n < Math.min(disponible(b), 100) ? '' : 'disabled'}>+</button>`;
  if (!n) return `<div class="cantidad sola">${mas}</div>`;
  return `<div class="cantidad"><button data-accion="menos" data-id="${b.id}" aria-label="Quitar ${esc(b.nombre)}">−</button><b>${n}</b>${mas}</div>`;
}

function vitrina() {
  const dia = proximoPago(estado.tienda.pago);
  return `<section class="vitrina"><p>Pide hoy,<br>${dia && dia !== 'hoy' ? `paga el ${dia}` : 'paga el día de pago'}</p>
    <small>${dia === 'hoy' ? 'Hoy es día de pago' : 'Lo recibes, queda anotado y pagas después'}</small></section>`;
}

function vistaCatalogo() {
  if (!estado.tienda.activa) return '<p class="vacio">Esta tienda está cerrada por ahora.</p>';
  // Lo agotado va al final
  const panes = estado.panes.filter((b) => b.activo).sort((a, b) => !disponible(a) - !disponible(b));
  if (!panes.length) return `${vitrina()}<p class="vacio">Todavía no hay productos a la venta. Vuelve más tarde.</p>`;
  return `${vitrina()}
    ${panes.length > 5 ? `<input id="busca" type="search" placeholder="Buscar productos" aria-label="Buscar productos" value="${esc(estado.busca)}">` : ''}
    <div class="rejilla">${panes.map((b) => {
      const hay = disponible(b);
      return `<article class="pan ${hay ? '' : 'agotado'}" data-nombre="${esc(slug(b.nombre))}">
        <div class="marco">${foto(b)}${hay > 3 ? '' : `<span class="etiqueta">${hay ? 'Últimas unidades' : 'Agotado'}</span>`}${hay ? botonesCantidad(b) : ''}</div>
        <h3>${esc(b.nombre)}</h3><span class="valor">${pesos(b.precio)}</span>
        ${hay ? `<small>${n(hay, 'disponible', 'disponibles')}</small>` : ''}</article>`;
    }).join('')}</div><p id="sin-resultados" class="vacio" hidden>No encontramos ese producto.</p>`;
}

function filtrar() {
  if (!$('busca')) return;
  const texto = slug(estado.busca);
  let hay = false;
  for (const a of document.querySelectorAll('[data-nombre]')) {
    a.hidden = !a.dataset.nombre.includes(texto);
    if (!a.hidden) hay = true;
  }
  $('sin-resultados').hidden = hay;
}

const enCarrito = () => estado.panes.filter((b) => estado.carrito[b.id]);
const totalCarrito = () => suma(enCarrito(), (b) => b.precio * estado.carrito[b.id]);
const unidades = () => suma(enCarrito(), (b) => estado.carrito[b.id]);

function pintarPie() {
  const pie = $('pie');
  const total = totalCarrito();
  pie.hidden = !estado.tienda?.activa || administrando() || (estado.tab || 'panes') !== 'panes' || !total;
  pie.innerHTML = pie.hidden ? '' : `<button class="principal" data-accion="carrito"><span>Ver carrito</span><span>${unidades()}</span><span>${pesos(total)}</span></button>`;
  pintarCarrito();
}

function pintarCarrito() {
  const d = $('carrito');
  if ($('pie').hidden) { d.innerHTML = ''; return d.open && d.close(); }
  d.innerHTML = `<div class="fila"><h2 id="carrito-titulo">Tu carrito</h2><button data-accion="cerrar-carrito">Cerrar</button></div>
    <div class="lineas">${enCarrito().map((b) => `<article class="linea">${foto(b)}<div><h3>${esc(b.nombre)}</h3>
      <span class="suave">${pesos(b.precio)} c/u</span></div>${botonesCantidad(b)}</article>`).join('')}</div>
    <div class="fila suma"><span>Total del pedido</span><span class="valor">${pesos(totalCarrito())}</span></div>
    ${estado.usuario ? `<div class="fila suave"><span>Debes actualmente</span><span>${pesos(suma(entregados(), debe))}</span></div>` : ''}
    <button class="principal" data-accion="solicitar">${estado.usuario ? 'Solicitar pedido' : 'Entrar para solicitar'}</button>
    <p class="suave">No pagas ahora. Se suma a tu cuenta cuando te lo entreguen.</p>`;
}

const lineas = (items) => `<ul class="lineas">${items.map((i) => `<li><b>${i.cantidad}×</b><span>${esc(i.nombre)}<small>${pesos(i.precio)} c/u</small></span>
  <span class="valor">${pesos(i.precio * i.cantidad)}</span></li>`).join('')}</ul>`;
const listaItems = (p) => lineas(p.pan_items);
const MESES = new Intl.DateTimeFormat('es-CO', { month: 'long', year: 'numeric' });
// Separa una lista de pedidos por mes, con un titulo por cada uno
const porMes = (lista, pintar) => {
  let mes = '';
  return lista.map((p) => {
    const este = MESES.format(new Date(p.creado));
    const titulo = este !== mes ? `<h2 class="mes">${esc(este[0].toUpperCase() + este.slice(1))}</h2>` : '';
    mes = este;
    return titulo + pintar(p);
  }).join('');
};
const pedidoFicha = (p, cabeza = '') => `<article class="ficha pedido ${p.estado}">
  <div class="fila"><div>${cabeza}<small>Pedido el ${fecha(p.creado)}</small></div><span class="estado ${p.estado}">${ESTADOS[p.estado]}</span></div>
  ${lineas(p.items)}
  <div class="fila pie-pedido"><small>${p.estado === 'pagado' ? `Pagado el ${fecha(p.pagado)}`
    : p.estado === 'entregado' ? `Entregado el ${fecha(p.entregado)}${p.abonado ? ` · abonó ${pesos(p.abonado)}` : ''} · falta ${pesos(p.total - p.abonado)}` : 'Aún no se entrega'}</small>
    <span class="valor grande">${pesos(p.total)}</span></div></article>`;
const abono = (p) => (p.abonado ? `<p class="suave">Total ${pesos(p.total)}, abonado ${pesos(p.abonado)}</p>` : '');

function vistaCuenta() {
  const pend = pendientes();
  const ent = entregados();
  return `<section class="total"><span>Debes actualmente</span><strong>${pesos(suma(ent, debe))}</strong>
      <small>Solo cuenta lo que ya te entregaron</small><br>${avisoPago(estado.tienda.pago)}</section>
    <h2>Pedidos por entregar</h2>
    ${pend.map((p) => `<article class="ficha"><div class="fila"><small>Pedido el ${fecha(p.creado)}</small><span class="valor">${pesos(p.total)}</span></div>
      ${listaItems(p)}<div class="botones">${estado.tienda.activa ? '<button data-accion="tab" data-id="panes">Agregar más</button>' : ''}
      <button class="peligro" data-accion="cancelar" data-id="${p.id}">Cancelar pedido</button></div></article>`).join('')
      || bloque('', '<p class="suave">No tienes pedidos pendientes.</p>')}
    <h2>Entregado y sin pagar</h2>
    ${ent.map((p) => `<article class="ficha"><div class="fila"><small>Entregado el ${fecha(p.entregado)}</small><span class="valor">${pesos(debe(p))}</span></div>
      ${listaItems(p)}${abono(p)}</article>`).join('') || bloque('', '<p class="suave">No debes nada.</p>')}
    ${vistaDatos()}`;
}

// Bloque: agrupa una seccion (titulo y contenido) sobre un fondo propio
const bloque = (titulo, contenido, clase = '') => `<section class="bloque ${clase}">${titulo ? `<h2>${titulo}</h2>` : ''}${contenido}</section>`;

const n = (cuantos, uno, varios) => `${cuantos} ${Number(cuantos) === 1 ? uno : varios}`;

// ---------- Historial de quien compra: todas sus tiendas, con filtros ----------
const ESTADOS = { pendiente: 'Por entregar', entregado: 'Entregado sin pagar', pagado: 'Pagado' };
const dia = (f) => { const d = new Date(f); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

function historialFiltrado() {
  const f = estado.filtro;
  return (estado.historial || []).filter((p) => (!f.estado || p.estado === f.estado) && (!f.tienda || p.slug === f.tienda)
    && (!f.desde || dia(p.creado) >= f.desde) && (!f.hasta || dia(p.creado) <= f.hasta));
}

function vistaHistorial() {
  if (!estado.historial) return '<p class="vacio">Cargando tu historial…</p>';
  if (!estado.historial.length) return '<p class="vacio">Aún no tienes pedidos. Cuando pidas algo, aparece aquí.</p>';
  const f = estado.filtro;
  if (f.tienda === undefined) f.tienda = SLUG && estado.historial.some((p) => p.slug === estado.tienda?.slug) ? estado.tienda.slug : '';
  const tiendas = [...new Map(estado.historial.map((p) => [p.slug, p.tienda])).entries()].sort((a, b) => a[1].localeCompare(b[1]));
  const lista = historialFiltrado();
  const opcion = (valor, texto, actual) => `<option value="${esc(valor)}" ${valor === actual ? 'selected' : ''}>${esc(texto)}</option>`;
  const hayFiltro = f.estado || f.tienda || f.desde || f.hasta;
  const pagado = suma(lista, (p) => p.abonado); // al pagarse, abonado = total
  const debe = suma(lista.filter((p) => p.estado === 'entregado'), (p) => p.total - p.abonado);
  const porEntregar = lista.filter((p) => p.estado === 'pendiente').length;
  return `<form class="filtros panel" id="filtros">
      <label>Estado<select name="estado">${opcion('', 'Todos', f.estado)}${Object.entries(ESTADOS).map(([v, x]) => opcion(v, x, f.estado)).join('')}</select></label>
      ${tiendas.length > 1 ? `<label>Tienda<select name="tienda">${opcion('', 'Todas', f.tienda)}${tiendas.map(([v, x]) => opcion(v, x, f.tienda)).join('')}</select></label>` : ''}
      <label>Desde<input name="desde" type="date" value="${esc(f.desde)}" max="${esc(f.hasta || dia(Date.now()))}"></label>
      <label>Hasta<input name="hasta" type="date" value="${esc(f.hasta)}" min="${esc(f.desde)}" max="${dia(Date.now())}"></label>
      ${hayFiltro ? '<button type="button" class="quitar" data-accion="limpiar-filtros">Quitar filtros</button>' : ''}
    </form>
    <div class="datos">
      ${tarjeta('Pedidos', String(lista.length), porEntregar ? `${porEntregar} por entregar` : 'todos entregados')}
      ${tarjeta('Total', pesos(suma(lista, (p) => p.total)))}
      ${tarjeta('Pagado', pesos(pagado), '', 'cobrado')}
      ${tarjeta('Debes', pesos(debe), '', debe ? 'debe' : '')}
    </div>
    ${porMes(lista, (p) => pedidoFicha(p, tiendas.length > 1 && !f.tienda ? `<h3>${esc(p.tienda)}</h3>` : '')) || '<p class="vacio">Ningún pedido coincide con los filtros.</p>'}`;
}

// Inicio de quien compra en varias tiendas
function vistaMias() {
  if (!estado.tiendas.length) return '<p class="vacio">Aún no has entrado a ninguna tienda. Abre el enlace que te compartieron.</p>';
  return `<section class="total"><span>Debes en total</span><strong>${pesos(suma(estado.tiendas, (t) => t.deuda))}</strong></section>
    ${estado.tiendas.map((t) => `<article class="ficha"><div class="fila"><h3><a href="${esc(enlace(t.slug))}">${esc(t.nombre)}</a></h3>
      <span class="valor">${pesos(t.deuda)}</span></div>
      ${t.mia ? '<small>Es tu tienda</small><br>' : ''}${t.pendientes ? `<small>${n(t.pendientes, 'pedido', 'pedidos')} por entregar</small><br>` : ''}${avisoPago(t.pago)}</article>`).join('')}`;
}

// Panel del superadmin
function vistaTiendas() {
  const { tiendas } = estado;
  return `<section class="total"><span>Por cobrar en todas las tiendas</span><strong>${pesos(suma(tiendas, (t) => t.deuda))}</strong>
      <small>${n(tiendas.length, 'tienda', 'tiendas')}</small></section>
    <div class="botones"><button class="principal" data-accion="nueva-tienda">Crear tienda</button></div>
    ${tiendas.map((t) => `<article class="ficha"><div class="fila"><div><h3>${esc(t.nombre)}</h3><small>${t.dueno ? `Admin: ${t.dueno === estado.usuario.id ? 'tú' : esc(t.dueno_nombre)}` : 'Sin admin'}</small></div>
      <span class="valor">${pesos(t.deuda)}</span></div>
      <p class="suave">${n(t.pendientes, 'pedido', 'pedidos')} por entregar, ${n(t.clientes, 'cliente', 'clientes')}${t.activa ? '' : '. <b>Cerrada</b>'}</p>
      <div class="botones"><a class="boton" href="${esc(enlace(t.slug))}">Administrar</a>
        <button data-accion="asignar-admin" data-id="${t.id}">${t.dueno && t.dueno !== estado.usuario.id ? 'Cambiar admin' : 'Asignar admin'}</button>
        ${estado.usuarios.some((u) => u.user_id === t.dueno && u.rol !== 'superadmin') ? `<button data-accion="clave-admin" data-id="${t.id}">Cambiar contraseña del admin</button>` : ''}
        <button data-accion="copiar" data-id="${t.slug}">Copiar enlace</button>
        <button data-accion="abrir-tienda" data-id="${t.id}">${t.activa ? 'Cerrar tienda' : 'Abrir tienda'}</button></div></article>`).join('')
      || '<p class="vacio">Crea la primera tienda y comparte su enlace.</p>'}`;
}

function vistaUsuarios() {
  const tiendaDe = (u) => estado.tiendas.find((t) => t.dueno === u.user_id);
  const peso = (u) => (u.rol === 'superadmin' ? 0 : tiendaDe(u) ? 1 : 2);
  return [...estado.usuarios].sort((a, b) => peso(a) - peso(b)).map((u) => {
    const t = tiendaDe(u);
    const yo = u.user_id === estado.usuario.id;
    const sup = u.rol === 'superadmin';
    return `<article class="ficha"><div class="fila"><div><h3>${esc(u.nombre)}</h3>
      ${u.telefono ? `<small>${esc(u.telefono)}</small><br>` : ''}${t ? `<small>${esc(t.nombre)}</small><br>` : ''}<small>${u.correo ? esc(u.correo) : 'Sin correo'}</small></div>
      <span class="rol ${sup || t ? 'fuerte' : ''}">${sup ? 'Superadmin' : t ? 'Admin de tienda' : 'Cliente'}</span></div>
      <div class="botones"><button data-accion="editar-usuario" data-id="${u.user_id}">Correo y contraseña</button>
      ${t ? '' : `<button data-accion="nueva-tienda" data-id="${u.user_id}">Darle una tienda</button>`}
      ${yo ? '' : `<button data-accion="superadmin" data-id="${u.user_id}">${sup ? 'Quitar superadmin' : 'Hacer superadmin'}</button>`}</div></article>`;
  }).join('');
}

function superadmin(id) {
  const u = estado.usuarios.find((x) => x.user_id === id);
  const quitar = u.rol === 'superadmin';
  return confirmar(quitar ? 'Quitar superadmin' : 'Hacer superadmin',
    quitar ? `${u.nombre} ya no podrá ver ni manejar todas las tiendas.` : `${u.nombre} podrá ver y manejar todas las tiendas, igual que tú.`,
    quitar ? 'Quitar' : 'Sí, darle control total', () => rpc('pan_asignar_rol', { p_user: id, p_rol: quitar ? 'cliente' : 'superadmin' }));
}

// Conexion que no toca la sesion abierta en el navegador
const conexionAparte = () => createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false, storageKey: 'tiendas-alta' },
});

// Crea la cuenta del dueno sin cerrar la sesion del superadmin: usa una conexion aparte
async function crearCuenta(nick, password, telefono, correo) {
  const otra = conexionAparte();
  const { data, error } = await otra.auth.signUp({ email: correoDe(nick), password, options: { data: { tiendas: { nombre: nick, temporal: true } } } });
  if (error) throw error;
  const perfil = await otra.rpc('pan_guardar_perfil', { p_nombre: nick, p_telefono: telefono });
  if (perfil.error) throw perfil.error;
  if (correo) {
    const guardado = await otra.rpc('pan_guardar_correo', { p_user: data.user.id, p_correo: correo });
    if (guardado.error) throw guardado.error;
  }
  return { user_id: data.user.id, nombre: nick, telefono, correo, rol: 'cliente' };
}

// Paso 1: la tienda. Paso 2: quien la administra. Al final, el enlace para los clientes
async function nuevaTienda(id) {
  const u = estado.usuarios.find((x) => x.user_id === id);
  let creada;
  const si = await dialogo({
    titulo: u ? `Tienda para ${u.nombre}` : 'Crear tienda',
    cuerpo: `<label>Nombre de la tienda<input name="tienda" maxlength="40" autocomplete="off"></label>
      <p class="suave" style="margin-top:12px">${u ? 'Si lo dejas vacío, quien la administra le pone el nombre en Ajustes.' : 'Después creas el usuario que la administra, que podrá cambiar el nombre.'}</p>`,
    aceptar: 'Crear tienda',
    alAceptar: async (f) => { creada = await rpc('pan_crear_tienda', { p_nombre: f.tienda.value, p_dueno: u?.user_id ?? null }); },
  });
  if (!si) return;
  estado.tab = 'tiendas';
  await cargar();
  if (u) await compartir(creada);
  else await asignarAdmin(estado.tiendas.find((t) => t.slug === creada).id);
}

// Guarda el correo y, si se marco, le pone otra contrasena temporal. Devuelve lo que hay que enviarle
async function guardarUsuario(u, f) {
  const correo = leerCorreo(f.correo);
  if (correo !== u.correo) await rpc('pan_guardar_correo', { p_user: u.user_id, p_correo: correo });
  u.correo = correo;
  const clave = f.restablecer?.checked ? claveAleatoria() : '';
  if (clave) await rpc('pan_restablecer_clave', { p_user: u.user_id, p_clave: clave });
  return { nick: u.nombre, correo, clave };
}

async function editarUsuario(id) {
  const u = estado.usuarios.find((x) => x.user_id === id);
  const t = estado.tiendas.find((x) => x.dueno === id);
  let acceso;
  const si = await dialogo({
    titulo: u.nombre,
    cuerpo: campoCorreo(u.correo) + (u.rol === 'superadmin' ? '' : `${marcaClave}
      <p class="suave">Úsalo si la olvidó. La que tiene deja de servir.</p>`),
    aceptar: 'Guardar',
    alAceptar: async (f) => { acceso = await guardarUsuario(u, f); },
  });
  await cargar();
  if (si && acceso.clave) await darAcceso(acceso, t || { nombre: 'App Store' }, !!t);
  else if (si) avisar('Correo guardado');
}

// El superadmin le pone otra contrasena a quien administra la tienda. Es temporal: al entrar crea la suya
async function claveAdmin(id) {
  const t = estado.tiendas.find((x) => x.id === id);
  const u = estado.usuarios.find((x) => x.user_id === t.dueno);
  let clave = '';
  const si = await dialogo({
    titulo: `Contraseña de ${u.nombre}`,
    cuerpo: `<p>Administra ${esc(t.nombre)}. La contraseña que tiene ahora deja de servir y se cierran sus sesiones.</p>
      <label>Contraseña nueva (mínimo 8 caracteres)<input name="nueva" maxlength="72" autocomplete="off" autocapitalize="none" spellcheck="false" value="${claveAleatoria()}"></label>
      <p class="suave" style="margin-top:12px">Puedes dejar esta o escribir otra. Al entrar, ${esc(u.nombre)} crea la suya.</p>`,
    aceptar: 'Cambiar contraseña',
    alAceptar: async (f) => {
      clave = f.nueva.value.trim();
      if (clave.length < 8) throw new Error('La contraseña debe tener al menos 8 caracteres');
      await rpc('pan_restablecer_clave', { p_user: u.user_id, p_clave: clave });
    },
  });
  if (!si) return;
  // El correo solo lleva las que genera la app: una escrita a mano se entrega en persona
  await darAcceso({ nick: u.nombre, clave, correo: /^[a-z2-9]{8}$/.test(clave) ? u.correo : '' }, t, true);
}

async function asignarAdmin(id) {
  const t = estado.tiendas.find((x) => x.id === id);
  // Quienes ya tienen cuenta y aun no administran una tienda
  const libres = estado.usuarios.filter((u) => u.rol !== 'superadmin' && !estado.tiendas.some((x) => x.dueno === u.user_id));
  let acceso = null; // cuenta recien creada, para mostrar su contrasena
  let nuevo = null;
  const si = await dialogo({
    titulo: `Admin de ${t.nombre}`,
    cuerpo: `<p>Es quien maneja los productos, los pedidos y las deudas de esta tienda.</p>
      <label ${libres.length ? '' : 'hidden'}>Persona<select name="persona"><option value="nuevo">+ Usuario nuevo</option>
        ${libres.map((u) => `<option value="${u.user_id}">${esc(u.nombre)}</option>`).join('')}</select></label>
      <div data-nuevo><label>Nickname<input name="nombre" maxlength="30" autocomplete="off" spellcheck="false"></label></div>
      ${campoCorreo()}
      <p class="suave" data-nuevo style="margin-top:12px">Le creamos una contraseña temporal.</p>${marcaClave}
      ${t.dueno && t.dueno !== estado.usuario.id ? `<p class="suave" style="margin-top:12px">${esc(t.dueno_nombre)} dejará de administrar esta tienda.</p>` : ''}`,
    aceptar: 'Guardar admin',
    alAbrir: (form) => {
      const { persona } = form.elements;
      const mostrar = () => {
        const u = libres.find((x) => x.user_id === persona.value);
        for (const x of form.querySelectorAll('[data-nuevo]')) x.hidden = !!u;
        form.querySelector('[data-restablecer]').hidden = !u;
        form.elements.correo.value = u?.correo || '';
      };
      persona.onchange = mostrar;
      mostrar();
    },
    alAceptar: async (f) => {
      let admin = f.persona.value;
      if (admin === 'nuevo') {
        if (!nuevo) {
          const nick = f.nombre.value.trim();
          validarNick(nick);
          if (!(await rpc('pan_nick_libre', { p_nombre: nick }))) {
            throw new Error(`Ese nickname ya está en uso.${libres.length ? ' Si es esa persona, elígela en la lista.' : ''}`);
          }
          const correo = leerCorreo(f.correo);
          const clave = claveAleatoria();
          nuevo = (await crearCuenta(nick, clave, '', correo)).user_id;
          acceso = { nick, clave, correo };
          f.nombre.readOnly = true;
        }
        admin = nuevo;
      } else acceso = await guardarUsuario(libres.find((u) => u.user_id === admin), f);
      await rpc('pan_asignar_dueno', { p_tienda: id, p_user: admin });
    },
  });
  await cargar();
  if (acceso && (si || acceso.clave)) await darAcceso(acceso, t, true);
}

const compartir = (s) => dialogo({
  titulo: 'Enlace de la tienda',
  cuerpo: `<p>Con este enlace los clientes se registran y compran. El dueño o dueña entra por el mismo.</p>
    <label>Enlace<input name="enlace" readonly value="${esc(enlace(s))}"></label>`,
  aceptar: 'Copiar enlace', alAceptar: () => copiar(s),
});

async function copiar(s) {
  try { await navigator.clipboard.writeText(enlace(s)); } catch { throw new Error('No se pudo copiar. Mantén pulsado el enlace y cópialo.'); }
  avisar('Enlace copiado');
}

// Ajustes de una tienda: su dueno o el superadmin
function vistaAjustes() {
  const t = estado.tienda;
  return `<div class="bloques">
    ${bloque('Enlace para tus clientes', `<p class="enlace-tienda">${esc(enlace(t.slug))}</p>
      <div class="botones"><button class="principal" data-accion="copiar" data-id="${t.slug}">Copiar enlace</button></div>`)}
    ${bloque('Mi tienda', `<p><b>${esc(t.nombre)}</b>${t.activa ? '' : ' (cerrada por el superadmin)'}</p>
      <p>${avisoPago(t.pago) || '<small>Aún no has puesto el día de pago.</small>'}</p>
      <div class="botones"><button data-accion="editar-tienda">Cambiar nombre y día de pago</button></div>`)}
    </div>
    ${vistaDatos()}`;
}

const editarTienda = () => dialogo({
  titulo: 'Mi tienda',
  cuerpo: `<label>Nombre<input name="nombre" maxlength="40" value="${esc(estado.tienda.nombre)}"></label>
    <label>Un día de pago<input name="pago" type="date" value="${esc(estado.tienda.pago)}"></label>
    <p class="suave" style="margin-top:12px">Pon la fecha de un pago cualquiera. Los demás se calculan cada 14 días.<br>Si cambias el nombre, cambia el enlace. El anterior sigue funcionando.</p>`,
  aceptar: 'Guardar',
  alAceptar: async (f) => {
    const nuevo = await rpc('pan_editar_tienda', { p_tienda: estado.tienda.id, p_nombre: f.nombre.value, p_pago: f.pago.value || null });
    if (nuevo !== SLUG) { const tab = estado.tab; location.replace(enlace(nuevo) + '#' + tab); }
  },
});

// Tarjeta corta del perfil, al final de Mi cuenta y de Ajustes
function vistaDatos() {
  const p = estado.perfil;
  return bloque('Mi perfil', `<div class="mini-perfil">${avatar(p)}<div><h3>${esc(p?.nombre || 'Sin nombre')}</h3>${p?.telefono ? `<small>${esc(p.telefono)}</small>` : ''}</div></div>
    <div class="botones"><button data-accion="tab" data-id="perfil">Editar perfil</button>
      ${SLUG && !esSuper() && estado.tiendas.length > 1 ? '<a class="boton" href="./?mias">Ver mis tiendas</a>' : ''}</div>`);
}

const TEMAS = [['auto', 'Automático'], ['claro', 'Claro'], ['oscuro', 'Oscuro']];

function vistaPerfil() {
  const p = estado.perfil;
  if (!p) return '<p class="vacio">Cargando tu perfil…</p>';
  const tema = p.tema || 'auto';
  return `<div class="perfil"><section class="bloque">
    <div class="perfil-foto">${avatar(p, 'grande')}
      <div class="botones"><label class="boton">${p.foto ? 'Cambiar foto' : 'Poner foto'}<input type="file" accept="image/*" data-foto-perfil hidden></label>
        ${p.foto ? '<button data-accion="quitar-foto">Quitar</button>' : ''}</div></div>
    <form id="perfil" class="campos" novalidate>
      ${campoNick(p.nombre, ' (con él entras)')}
      ${campoTelefono(p.telefono)}
      <label>Correo (ahí te llegan tus datos de acceso)<input name="correo" type="email" maxlength="254" autocomplete="email" autocapitalize="none" spellcheck="false" value="${esc(p.correo)}"></label>
      <button class="principal" type="submit">Guardar cambios</button>
    </form></section>
    <section class="bloque"><h2>Tema</h2>
    <div class="temas" role="radiogroup" aria-label="Tema">${TEMAS.map(([v, x]) =>
      `<button role="radio" aria-checked="${v === tema}" data-accion="tema" data-id="${v}">${x}</button>`).join('')}</div>
    <small>Automático usa el modo claro u oscuro de tu equipo.</small></section>
    <section class="bloque"><h2>Cuenta</h2>
    <div class="botones"><button data-accion="clave">Cambiar contraseña</button>
      ${!esSuper() && estado.tiendas.length > 1 && SLUG ? '<a class="boton" href="./?mias">Ver mis tiendas</a>' : ''}
      <button class="peligro" data-accion="salir">Salir</button></div></section>
  </div>`;
}

// ---------- Tema: automatico, claro u oscuro. Se guarda en el equipo y en la cuenta ----------
function aplicarTema(tema) {
  const t = ['claro', 'oscuro'].includes(tema) ? tema : 'auto';
  if (t === 'auto') delete document.documentElement.dataset.tema; else document.documentElement.dataset.tema = t;
  try { localStorage.setItem('tiendas-tema', t); } catch { /* sin almacenamiento: vale solo esta vez */ }
  // La barra del navegador en el celular sigue el mismo tema
  for (const m of document.querySelectorAll('meta[name=theme-color]')) {
    m.dataset.base ??= m.content;
    m.content = t === 'claro' ? '#f5f7fa' : t === 'oscuro' ? '#0b1220' : m.dataset.base;
  }
}

async function guardarDatosPerfil(form) {
  const f = form.elements;
  const p = estado.perfil;
  const nombre = f.nombre.value.trim().replace(/\s+/g, ' ');
  validarNick(nombre);
  const correo = leerCorreo(f.correo);
  const telefono = f.telefono.value.trim();
  if (nombre !== p.nombre || telefono !== p.telefono) await rpc('pan_editar_perfil', { p_nombre: nombre, p_telefono: telefono });
  if (correo !== (p.correo || '')) await rpc('pan_guardar_correo', { p_user: estado.usuario.id, p_correo: correo });
  delete form.dataset.editando;
  avisar(slug(nombre) !== slug(p.nombre) ? `Guardado. Desde ahora entras con ${nombre}` : 'Cambios guardados');
}

async function cambiarFoto(archivo) {
  const fotos = sb.storage.from('pan-fotos');
  const ruta = `perfiles/${estado.usuario.id}/${crypto.randomUUID()}.jpg`;
  const { error } = await fotos.upload(ruta, await reducirFoto(archivo, 400, true), { contentType: 'image/jpeg', cacheControl: '31536000' });
  if (error) throw error;
  let vieja;
  try { vieja = await rpc('pan_guardar_foto', { p_foto: ruta }); } catch (e) { await fotos.remove([ruta]); throw e; }
  if (vieja) await fotos.remove([vieja]);
}

const persona = (p) => `<h3>${esc(p.pan_perfiles?.nombre)}</h3>${p.pan_perfiles?.telefono ? `<small>${esc(p.pan_perfiles.telefono)}</small>` : ''}`;

// Para quien compra en persona: se anota aqui y, si hace falta, se le crea la cuenta
function claveAleatoria() {
  const letras = 'abcdefghjkmnpqrstuvwxyz23456789'; // sin las que se confunden: i, l, o, 0, 1
  let clave = '';
  while (clave.length < 8) {
    const [b] = crypto.getRandomValues(new Uint8Array(1));
    if (b < 248) clave += letras[b % 31]; // 248 = 31 * 8: asi todas salen igual de seguido
  }
  return clave;
}

const campoCorreo = (valor = '') => `<label>Correo (para enviarle los datos)<input name="correo" type="email" maxlength="254" autocomplete="off" autocapitalize="none" value="${esc(valor)}"></label>`;
const marcaClave = '<label class="marca" data-restablecer><input type="checkbox" name="restablecer">Crearle otra contraseña temporal</label>';
function leerCorreo(campo) {
  const correo = campo.value.trim();
  if (correo && !/^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/.test(correo)) throw new Error('Revisa el correo: no parece válido');
  return correo;
}

// Lo envia la funcion de Supabase enviar-acceso (con Brevo), que comprueba con la sesion quien lo pide
async function enviarCorreo({ nick, clave, correo }, tienda, admin) {
  const { data, error } = await sb.functions.invoke('enviar-acceso', { body: { tienda: tienda.slug || null, correo, nick, clave, admin } });
  if (error) throw new Error('El servicio de correo no responde');
  if (!data.ok) throw new Error(data.error);
}

// Intenta enviar el correo y muestra los datos, por si no llega. Si no esta configurado, lo abre ya escrito
async function darAcceso(acceso, tienda, esAdmin = false) {
  const { nick, clave, correo: para } = acceso;
  let estadoCorreo = '';
  if (CORREO_ACTIVO && para) {
    avisar('Enviando el correo…');
    try {
      await enviarCorreo(acceso, tienda, esAdmin);
      estadoCorreo = `<p>Enviado a <b>${esc(para)}</b>. Si no lo ve, que revise en spam.</p>`;
    } catch (e) {
      estadoCorreo = `<p class="error">No se pudo enviar el correo: ${esc(mensajeError(e))}</p>`;
    }
  }
  const asunto = esAdmin ? `Tu tienda ${tienda.nombre}` : `Tu cuenta en ${tienda.nombre}`;
  const mensaje = [
    `Hola, ${nick}.`,
    esAdmin ? `Ya puedes administrar tu tienda ${tienda.nombre}:` : `Entra a ${tienda.nombre}:`,
    tienda.slug ? enlace(tienda.slug) : new URL('./', location.href).href, '', `Nickname: ${nick}`,
    ...(clave ? [`Contraseña temporal: ${clave}`, '', 'Al entrar vas a crear tu propia contraseña.'] : ['Entra con la contraseña que ya tienes.']),
  ].join('\n');
  const correo = `mailto:${encodeURIComponent(para || '')}?subject=${encodeURIComponent(asunto)}&body=${encodeURIComponent(mensaje.replaceAll('\n', '\r\n'))}`;
  return dialogo({
    titulo: `Cuenta de ${nick}`,
    cuerpo: `${estadoCorreo || '<p>Envíale estos datos.</p>'}<p class="suave">${clave ? 'La contraseña solo se muestra ahora.' : 'Ya tiene cuenta: entra con su contraseña de siempre.'}</p>
      <div class="acceso"><small>Nickname</small><b>${esc(nick)}</b>${clave ? `<small>Contraseña temporal</small><b>${esc(clave)}</b>` : ''}</div>
      <div class="botones"><a class="boton" href="${esc(correo)}">Enviar por correo</a>
        ${navigator.share ? '<button type="button" data-compartir>Compartir</button>' : ''}</div>`,
    aceptar: 'Copiar mensaje',
    alAbrir: (form) => {
      const b = form.querySelector('[data-compartir]');
      if (b) b.onclick = () => navigator.share({ title: asunto, text: mensaje }).catch(() => { /* cerro el menu */ });
    },
    alAceptar: async () => {
      try { await navigator.clipboard.writeText(mensaje); } catch { throw new Error('No se pudo copiar. Anota el nickname y la contraseña.'); }
      avisar('Mensaje copiado');
    },
  });
}

// En persona: la admin anota a quien le compra. Un cliente nuevo es solo un nombre, sin cuenta ni contrasena
async function registrar(soloCliente, elegido = '') {
  const p_tienda = estado.tienda.id;
  const clientes = soloCliente ? [] : await rpc('pan_lista_clientes', { p_tienda });
  const panes = estado.panes.filter((b) => b.activo && disponible(b));
  let nuevo = null; // ya anotado: si el pedido falla, no se anota dos veces
  const elegidos = () => [...$('dialogo').querySelectorAll('[data-cantidad]')]
    .map((i) => ({ id: i.dataset.cantidad, cantidad: entero(i.value || '0', 'Cantidad') })).filter((i) => i.cantidad);
  const total = (items) => suma(items, (i) => panes.find((b) => b.id === i.id).precio * i.cantidad);
  const si = await dialogo({
    titulo: soloCliente ? 'Agregar cliente' : 'Registrar pedido',
    cuerpo: `${soloCliente ? '' : `<label>Cliente<select name="cliente"><option value="">Elige el cliente</option><option value="nuevo">+ Cliente nuevo</option>
        ${clientes.map((c) => `<option value="${c.user_id}" ${c.user_id === elegido ? 'selected' : ''}>${esc(c.nombre)}</option>`).join('')}</select></label>`}
      <div data-nuevo ${soloCliente ? '' : 'hidden'}><label>Nombre<input name="nombre" maxlength="40" autocomplete="off" placeholder="Juan Pérez"></label>
        ${campoTelefono()}
        <p class="suave" style="margin-top:12px">Para quien te compra en persona. No necesita cuenta: queda anotado en tu tienda.</p></div>
      ${soloCliente ? '' : `<div class="lista">${panes.map((b) => `<label><span>${esc(b.nombre)}<small>${pesos(b.precio)}, ${n(disponible(b), 'disponible', 'disponibles')}</small></span>
        <input data-cantidad="${b.id}" inputmode="numeric" maxlength="3" placeholder="0" autocomplete="off"></label>`).join('') || '<p class="suave">No hay productos disponibles.</p>'}</div>
      <div class="fila suma"><span>Total</span><span class="valor" data-total>${pesos(0)}</span></div>
      <label class="marca"><input type="checkbox" name="entregado" checked>Ya se lo entregué: sumar a su deuda</label>`}`,
    aceptar: soloCliente ? 'Agregar cliente' : 'Registrar pedido',
    alAbrir: (form) => {
      const f = form.elements;
      if (f.cliente) f.cliente.onchange = () => { form.querySelector('[data-nuevo]').hidden = f.cliente.value !== 'nuevo'; };
      form.addEventListener('input', () => {
        const t = form.querySelector('[data-total]');
        if (t) try { t.textContent = pesos(total(elegidos())); } catch { t.textContent = '—'; }
      });
    },
    alAceptar: async (f) => {
      const items = soloCliente ? [] : elegidos();
      let cliente = soloCliente ? 'nuevo' : f.cliente.value;
      if (!cliente) throw new Error('Elige el cliente');
      if (!soloCliente && !items.length) throw new Error('Pon la cantidad de al menos un producto');
      if (cliente === 'nuevo') {
        nuevo ??= await rpc('pan_anotar_cliente', { p_tienda, p_nombre: f.nombre.value, p_telefono: f.telefono.value });
        f.nombre.readOnly = true;
        cliente = nuevo;
      }
      if (!soloCliente) {
        await rpc('pan_registrar_pedido', { p_tienda, p_user: cliente, p_items: items, p_total: total(items), p_entregado: f.entregado.checked });
        avisar(f.entregado.checked ? 'Registrado. Quedó en Deudas.' : 'Pedido registrado');
      } else avisar('Cliente agregado');
    },
  });
  await cargar();
  return si;
}

async function editarCliente(id) {
  const c = estado.clientes.find((x) => x.user_id === id);
  const si = await dialogo({
    titulo: 'Editar cliente',
    cuerpo: `<label>Nombre<input name="nombre" maxlength="40" autocomplete="off" value="${esc(c.nombre)}"></label>${campoTelefono(c.telefono)}`,
    aceptar: 'Guardar',
    alAceptar: (f) => rpc('pan_editar_cliente', { p_user: id, p_nombre: f.nombre.value, p_telefono: f.telefono.value }),
  });
  if (si) avisar('Cliente guardado');
  await cargar();
}

// ---------- Panel de la admin: ventas, pagos y clientes ----------
const PERIODOS = [['7', '7 días'], ['30', '30 días'], ['mes', 'Este mes'], ['todo', 'Todo']];
function inicioPeriodo(p) {
  const hoy = new Date();
  hoy.setHours(0, 0, 0, 0);
  if (p === 'todo') return null;
  if (p === 'mes') return new Date(hoy.getFullYear(), hoy.getMonth(), 1);
  return new Date(hoy.getTime() - (Number(p) - 1) * 864e5);
}
const vendido = (p) => p.estado !== 'pendiente'; // entregado o pagado
const tarjeta = (titulo, valor, nota = '', clase = '') => `<div class="dato ${clase}"><small>${titulo}</small><strong>${valor}</strong>${nota ? `<small>${nota}</small>` : ''}</div>`;
const barras = (filas) => `<div class="barras">${filas.map(([nombre, valor, texto]) => `<div class="barra">
  <span>${esc(nombre)}</span><b>${texto}</b><i style="--ancho:${Math.max(2, Math.round(valor * 100))}%"></i></div>`).join('')}</div>`;

function vistaResumen() {
  if (!estado.ventas) return '<p class="vacio">Cargando el resumen…</p>';
  const periodo = estado.periodo || '30';
  const desde = inicioPeriodo(periodo);
  const enPeriodo = (f) => f && (!desde || new Date(f) >= desde);
  const ventas = estado.ventas.filter((p) => vendido(p) && enPeriodo(p.entregado));
  const pagos = estado.pagos.filter((g) => enPeriodo(g.fecha));
  const deuda = suma(estado.ventas.filter((p) => p.estado === 'entregado'), (p) => p.total - p.abonado);
  const pend = estado.ventas.filter((p) => p.estado === 'pendiente');
  // Ventas por dia (o por mes si es todo)
  const clave = (f) => (periodo === 'todo' ? dia(f).slice(0, 7) : dia(f));
  const porDia = new Map();
  if (desde) for (let d = new Date(desde); d <= new Date(); d = new Date(d.getTime() + 864e5)) porDia.set(dia(d), 0);
  for (const p of ventas) porDia.set(clave(p.entregado), (porDia.get(clave(p.entregado)) || 0) + p.total);
  const dias = [...porDia].sort((a, b) => a[0].localeCompare(b[0])).slice(periodo === 'todo' ? -12 : -31);
  const tope = Math.max(1, ...dias.map(([, v]) => v));
  const etiqueta = (k) => (periodo === 'todo' ? new Date(k + '-15').toLocaleDateString('es-CO', { month: 'short' })
    : String(Number(k.slice(8))));
  // Lo mas vendido y los mejores clientes
  const productos = new Map();
  for (const p of ventas) for (const i of p.items) {
    const x = productos.get(i.nombre) || { cantidad: 0, valor: 0 };
    x.cantidad += i.cantidad; x.valor += i.cantidad * i.precio;
    productos.set(i.nombre, x);
  }
  const top = [...productos].sort((a, b) => b[1].valor - a[1].valor).slice(0, 5);
  const compradores = new Map();
  for (const p of ventas) compradores.set(p.cliente, (compradores.get(p.cliente) || 0) + p.total);
  const mejores = [...compradores].sort((a, b) => b[1] - a[1]).slice(0, 5);
  return `<div class="temas periodos" role="radiogroup" aria-label="Periodo">${PERIODOS.map(([v, x]) =>
      `<button role="radio" aria-checked="${v === periodo}" data-accion="periodo" data-id="${v}">${x}</button>`).join('')}</div>
    <div class="datos">
      ${tarjeta('Vendido', pesos(suma(ventas, (p) => p.total)), n(ventas.length, 'entrega', 'entregas'))}
      ${tarjeta('Cobrado', pesos(suma(pagos, (g) => g.monto)), n(pagos.length, 'pago', 'pagos'), 'cobrado')}
      ${tarjeta('Por cobrar', pesos(deuda), 'hoy, de todas las entregas')}
      ${tarjeta('Por entregar', pesos(suma(pend, (p) => p.total)), n(pend.length, 'pedido', 'pedidos'))}
    </div>
    ${bloque(`Ventas ${periodo === 'todo' ? 'por mes' : 'por día'}`, ventas.length ? `<div class="columnas" style="--n:${dias.length}">${dias.map(([k, v], i) =>
      `<div title="${esc(k)}: ${pesos(v)}"><i style="--alto:${Math.round((v / tope) * 100)}%"></i>
        <small>${dias.length <= 14 || (dias.length - 1 - i) % 5 === 0 ? etiqueta(k) : ''}</small></div>`).join('')}</div>`
      : '<p class="suave">No hubo ventas en este periodo.</p>')}
    <div class="bloques">
      ${bloque('Lo más vendido', top.length ? barras(top.map(([nombre, x]) => [nombre, x.valor / top[0][1].valor, `${x.cantidad} · ${pesos(x.valor)}`])) : '<p class="suave">Aún nada.</p>')}
      ${bloque('Mejores clientes', mejores.length ? barras(mejores.map(([nombre, v]) => [nombre, v / mejores[0][1], pesos(v)])) : '<p class="suave">Aún nada.</p>')}
    </div>
    ${bloque('Últimos pagos', pagos.slice(0, 8).map((g) => `<div class="fila linea-simple"><div><b>${esc(g.cliente)}</b><small>${fecha(g.fecha)}</small></div>
      <span class="valor">${pesos(g.monto)}</span></div>`).join('') || '<p class="suave">No hay pagos en este periodo.</p>')}`;
}

function vistaClientes() {
  if (!estado.clientes) return '<p class="vacio">Cargando tus clientes…</p>';
  const c = estado.verCliente && estado.clientes.find((x) => x.user_id === estado.verCliente);
  if (c) return vistaCliente(c);
  const lista = estado.clientes;
  return `<div class="botones"><button class="principal" data-accion="agregar-cliente">Agregar cliente</button></div>
    ${lista.length ? bloque('', `<div class="fila cabeza-bloque"><b>${n(lista.length, 'cliente', 'clientes')}</b><span class="suave">Te deben ${pesos(suma(lista, (x) => x.deuda))}</span></div>
    ${lista.length > 6 ? `<input id="busca" type="search" placeholder="Buscar cliente" autocomplete="off" value="${esc(estado.busca)}">` : ''}
    ${lista.map((x) => `<button class="persona" data-accion="ver-cliente" data-id="${x.user_id}" data-nombre="${esc(slug(x.nombre))}">
      ${avatar(x)}<span><b>${esc(x.nombre)}</b>${x.anotado ? '<em>Sin cuenta</em>' : ''}
      <small>${x.deuda ? `Debe ${pesos(x.deuda)}` : 'Al día'}${x.pendientes ? ` · ${n(x.pendientes, 'pedido', 'pedidos')} por entregar` : ''}</small></span>
      <span class="valor">${pesos(x.comprado)}</span></button>`).join('')}
    <p id="sin-resultados" class="vacio" hidden>Ningún cliente con ese nombre.</p>`) : '<p class="vacio">Aún no tienes clientes. Aparecen cuando alguien entra a tu tienda o cuando lo anotas.</p>'}`;
}

function vistaCliente(c) {
  const pedidos = estado.ventas.filter((p) => p.user_id === c.user_id);
  const pagos = estado.pagos.filter((g) => g.user_id === c.user_id);
  return `<button class="enlace" data-accion="cerrar-cliente">← Todos los clientes</button>
    <section class="bloque"><div class="mini-perfil">${avatar(c, 'grande')}<div><h3 class="grande">${esc(c.nombre)}</h3>
      <small>${c.anotado ? 'Anotado por ti, sin cuenta' : 'Tiene cuenta en la app'} · cliente desde ${new Date(c.desde).toLocaleDateString('es-CO', { day: 'numeric', month: 'short', year: 'numeric' })}</small>
      ${c.telefono ? `<small>Teléfono: <a href="tel:${esc(c.telefono)}">${esc(c.telefono)}</a></small>` : ''}
      ${c.correo ? `<small>Correo: ${esc(c.correo)}</small>` : ''}</div></div>
    <div class="botones"><button class="principal" data-accion="registrar-pedido" data-id="${c.user_id}">Registrar pedido</button>
      ${c.deuda ? `<button data-accion="abonar" data-id="${c.user_id}">Registrar pago</button>` : ''}
      ${c.anotado ? `<button data-accion="editar-cliente" data-id="${c.user_id}">Editar</button>` : ''}</div></section>
    <div class="datos">
      ${tarjeta('Debe', pesos(c.deuda))}
      ${tarjeta('Ha comprado', pesos(c.comprado))}
      ${tarjeta('Ha pagado', pesos(suma(pagos, (g) => g.monto)), n(pagos.length, 'pago', 'pagos'), 'cobrado')}
      ${tarjeta('Por entregar', String(c.pendientes), 'pedidos')}
    </div>
    <h2>Pedidos</h2>
    ${porMes(pedidos, (p) => pedidoFicha(p)) || bloque('', '<p class="suave">Aún no tiene pedidos.</p>')}
    ${bloque('Pagos', pagos.map((g) => `<div class="fila linea-simple"><small>${fecha(g.fecha)}</small><span class="valor">${pesos(g.monto)}</span></div>`).join('')
      || '<p class="suave">Aún no ha pagado.</p>')}`;
}

function vistaPedidos() {
  const pend = pendientes();
  return `<div class="botones"><button class="principal" data-accion="registrar-pedido">Registrar pedido</button>
      <button data-accion="agregar-cliente">Agregar cliente</button></div>`
    + (pend.length ? '' : '<p class="vacio">No hay pedidos por entregar. Los nuevos aparecen aquí solos.</p>')
    + pend.map((p) => `<article class="ficha">
    <div class="fila"><div>${persona(p)}</div><span class="valor">${pesos(p.total)}</span></div>
    ${listaItems(p)}<small>Pedido el ${fecha(p.creado)}</small>
    <div class="botones"><button class="principal" data-accion="entregar" data-id="${p.id}">Marcar entregado</button>
      <button class="peligro" data-accion="cancelar" data-id="${p.id}">Cancelar</button></div></article>`).join('');
}

function vistaStock() {
  return `<div class="botones"><button class="principal" data-accion="editar-pan">Agregar producto</button></div>
    ${estado.panes.length ? `<div class="rejilla">${estado.panes.map((b) => `<article class="pan ${disponible(b) ? '' : 'agotado'}"><div class="marco">${foto(b)}</div>
      <h3>${esc(b.nombre)}</h3><span class="valor">${pesos(b.precio)}</span>
      <small>En stock: ${b.stock}<br>Apartados: ${b.apartado}<br>Disponibles: ${disponible(b)}${b.activo ? '' : '<br><b>Oculto</b>'}</small>
      <div class="abajo"><button data-accion="editar-pan" data-id="${b.id}" aria-label="Editar ${esc(b.nombre)}">Editar</button></div></article>`).join('')}</div>`
      : '<p class="vacio">Agrega tu primer producto con su precio y cuántos tienes.</p>'}`;
}

function vistaDeudas() {
  const personas = new Map();
  for (const p of entregados()) {
    if (!personas.has(p.user_id)) personas.set(p.user_id, []);
    personas.get(p.user_id).push(p);
  }
  const lista = [...personas].map(([id, pedidos]) => ({ id, pedidos, deuda: suma(pedidos, debe) })).sort((a, b) => b.deuda - a.deuda);
  return `<section class="total"><span>Te deben en total</span><strong>${pesos(suma(lista, (x) => x.deuda))}</strong>
      <small>${lista.length} persona${lista.length === 1 ? '' : 's'}</small><br>${avisoPago(estado.tienda.pago)}</section>
    ${lista.map(({ id, pedidos, deuda }) => `<article class="ficha">
      <div class="fila"><div>${persona(pedidos[0])}</div><span class="valor">${pesos(deuda)}</span></div>
      <div class="botones"><button class="principal" data-accion="abonar" data-id="${id}">Registrar pago</button></div>
      <details data-persona="${id}" ${estado.abiertas.has(id) ? 'open' : ''}><summary>Ver entregas (${pedidos.length})</summary>
      ${pedidos.map((p) => `<div class="entrega">
        <div class="fila"><small>Entregado el ${fecha(p.entregado)}</small><span class="valor">${pesos(debe(p))}</span></div>
        ${listaItems(p)}${abono(p)}
        <div class="botones"><button data-accion="pagada" data-id="${p.id}">Marcar pagada</button>
        ${p.abonado ? '' : `<button data-accion="deshacer" data-id="${p.id}">Deshacer entrega</button>`}</div></div>`).join('')}
      </details></article>`).join('') || '<p class="vacio">Nadie te debe. Las entregas sin pagar aparecen aquí.</p>'}`;
}

// ---------- Cuenta ----------
const campoNick = (valor = '', nota = '') => `<label>Nickname${nota}<input name="nombre" maxlength="30" autocomplete="username" spellcheck="false" value="${esc(valor)}"></label>`;
const campoTelefono = (valor = '') => `<label>Teléfono (opcional)<input name="telefono" type="tel" maxlength="20" autocomplete="tel" value="${esc(valor)}"></label>`;

// Campo de contrasena con boton para verla
const campoClave = (nombre, texto, auto) => `<label for="c-${nombre}">${texto}</label>
  <div class="clave"><input id="c-${nombre}" name="${nombre}" type="password" autocomplete="${auto}" autocapitalize="none" spellcheck="false">
  <button type="button" data-ver aria-label="Mostrar contraseña"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
    <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/><path class="raya" d="M4 3l16 18"/></svg></button></div>`;

// Quien recibe una cuenta con contrasena temporal pone la suya antes de seguir. Si no, se cierra la sesion
async function estrenarClave(usuario) {
  while ($('dialogo').open) await new Promise((r) => setTimeout(r, 50)); // el de Entrar se esta cerrando
  const lista = await dialogo({
    titulo: 'Crea tu contraseña',
    cuerpo: `<p>Entraste con una contraseña temporal. Pon una que solo tú sepas.</p>${campoClave('nueva', 'Contraseña nueva', 'new-password')}`,
    aceptar: 'Guardar y entrar',
    alAceptar: async (f) => {
      if (f.nueva.value.length < 6) throw new Error('La contraseña debe tener al menos 6 caracteres');
      const tiendas = { ...usuario.user_metadata.tiendas, temporal: false };
      const { error } = await sb.auth.updateUser({ password: f.nueva.value, data: { tiendas } });
      if (error) throw error;
      usuario.user_metadata.tiendas = tiendas;
    },
  });
  if (!lista) await sb.auth.signOut({ scope: 'local' });
  return lista;
}

const cambiarClave = () => dialogo({
  titulo: 'Cambiar contraseña',
  cuerpo: `${campoClave('actual', 'Contraseña actual', 'current-password')}
    ${campoClave('clave', 'Contraseña nueva (mínimo 6 caracteres)', 'new-password')}
`,
  aceptar: 'Cambiar',
  alAceptar: async (f) => {
    if (f.clave.value.length < 6) throw new Error('La contraseña nueva debe tener al menos 6 caracteres');
    if (f.clave.value === f.actual.value) throw new Error('La contraseña nueva debe ser distinta de la actual');
    // Se pide la actual para que nadie la cambie desde un celular que quedo abierto
    // El correo interno sale del nickname de hoy: si lo cambio, el de la sesion es el viejo
    const email = estado.perfil ? correoDe(estado.perfil.nombre) : estado.usuario.email;
    const { error } = await sb.auth.signInWithPassword({ email, password: f.actual.value });
    if (error) throw error.message === 'Invalid login credentials' ? new Error('La contraseña actual no es correcta') : error;
    const cambio = await sb.auth.updateUser({ password: f.clave.value });
    if (cambio.error) throw cambio.error;
  },
});

function validarNick(nick) {
  if (nick.includes('@')) throw new Error('El nickname no puede llevar @');
  if (slug(nick).length < 2) throw new Error('El nickname debe tener al menos 2 letras o números');
}

// Acceso aparte: solo abre la sesion si la cuenta es superadmin. Se comprueba en otra conexion
function entrarSuper() {
  dialogo({
    titulo: 'Acceso de superadmin',
    cuerpo: `${campoNick()}${campoClave('clave', 'Contraseña', 'current-password')}
      <button type="button" class="enlace" data-olvide>Olvidé mi contraseña</button>`,
    aceptar: 'Entrar',
    alAbrir: (form) => { form.querySelector('[data-olvide]').onclick = () => olvide(form.elements.nombre.value); },
    alAceptar: async (f) => {
      const datos = { email: correoDe(f.nombre.value.trim()), password: f.clave.value };
      if (!f.nombre.value.trim() || !datos.password) throw new Error('Escribe tu nickname y tu contraseña');
      const otra = conexionAparte();
      const { data, error } = await otra.auth.signInWithPassword(datos);
      if (error) throw error;
      const perfil = await otra.from('pan_perfiles').select('*').eq('user_id', data.session.user.id).maybeSingle();
      await otra.auth.signOut({ scope: 'local' });
      if (perfil.error) throw perfil.error;
      if (perfil.data?.rol !== 'superadmin') throw new Error('Este acceso es solo para superadmins');
      const entrada = await sb.auth.signInWithPassword(datos);
      if (entrada.error) throw entrada.error;
    },
  });
}

function entrar(nueva = false) {
  dialogo({
    titulo: nueva ? 'Crear cuenta' : 'Entrar',
    cuerpo: `${campoNick('', nueva ? ' (no se puede repetir ni cambiar después)' : '')}
      ${nueva ? campoTelefono() : ''}
      ${campoClave('clave', 'Contraseña', nueva ? 'new-password' : 'current-password')}
      ${nueva ? '' : '<button type="button" class="enlace" data-olvide>Olvidé mi contraseña</button>'}
      <button type="button" class="enlace" data-cambiar ${PUEDE_CREAR ? '' : 'hidden'}>${nueva ? 'Ya tengo cuenta' : 'No tengo cuenta: crear una'}</button>`,
    aceptar: nueva ? 'Crear cuenta' : 'Entrar',
    alAbrir: (form) => {
      form.querySelector('[data-cambiar]').onclick = () => {
        $('dialogo').close();
        entrar(!nueva);
      };
      const o = form.querySelector('[data-olvide]');
      if (o) o.onclick = () => olvide(form.elements.nombre.value);
    },
    alAceptar: async (f) => {
      const nick = f.nombre.value.trim();
      const password = f.clave.value;
      if (!nick || !password) throw new Error('Escribe tu nickname y tu contraseña');
      if (!nueva) {
        const { error } = await sb.auth.signInWithPassword({ email: correoDe(nick), password });
        if (error) throw error;
        return;
      }
      validarNick(nick);
      if (!(await rpc('pan_nick_libre', { p_nombre: nick }))) throw new Error('User already registered');
      const { data, error } = await sb.auth.signUp({
        email: correoDe(nick), password, options: { data: { tiendas: { nombre: nick, telefono: f.telefono.value.trim() } } },
      });
      if (error) throw error;
      if (!data.session) throw new Error('No se pudo entrar: en Supabase hay que desactivar "Confirm email"');
    },
  });
}

// Olvide mi contrasena: llega un codigo al correo de la cuenta y con el se crea una nueva
async function olvide(nickEscrito = '') {
  $('dialogo').close();
  if (!CORREO_ACTIVO) {
    return dialogo({ titulo: 'Olvidé mi contraseña', cuerpo: '<p>Pídele al superadmin que te cree una contraseña temporal.</p>', aceptar: 'Entendido' });
  }
  let nick = nickEscrito.trim();
  const pedido = await dialogo({
    titulo: 'Olvidé mi contraseña',
    cuerpo: `<p class="suave">Te enviamos un código al correo que tienes guardado en tu perfil.</p>${campoNick(nick)}`,
    aceptar: 'Enviar código',
    alAceptar: async (f) => {
      nick = f.nombre.value.trim();
      if (!nick) throw new Error('Escribe tu nickname');
      const { data, error } = await sb.functions.invoke('enviar-acceso', { body: { tipo: 'codigo', nick } });
      if (error) throw new Error('El servicio de correo no responde. Inténtalo más tarde.');
      if (!data.ok) throw new Error(data.error);
    },
  });
  if (!pedido) return;
  await dialogo({
    titulo: 'Revisa tu correo',
    cuerpo: `<p class="suave">Si <b>${esc(nick)}</b> tiene correo en su perfil, te llegó un código de 6 números. Vence en 15 minutos.</p>
      <label>Código<input name="codigo" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="123456"></label>
      ${campoClave('nueva', 'Contraseña nueva (mínimo 6 caracteres)', 'new-password')}
      <p class="suave" style="margin-top:12px">¿No te llegó? Revisa la carpeta de spam. Si tu cuenta no tiene correo, pídele al superadmin una contraseña temporal.</p>`,
    aceptar: 'Cambiar y entrar',
    alAceptar: async (f) => {
      const codigo = f.codigo.value.replace(/\D/g, '');
      if (codigo.length !== 6) throw new Error('El código tiene 6 números');
      const motivo = await rpc('pan_codigo_usar', { p_nick: nick, p_codigo: codigo, p_clave: f.nueva.value });
      if (motivo) throw new Error(motivo);
      const { error } = await sb.auth.signInWithPassword({ email: correoDe(nick), password: f.nueva.value });
      if (error) throw error;
      avisar('Listo: ya tienes tu contraseña nueva');
    },
  });
}

const editarPerfil = (titulo = 'Mi teléfono', nota = '') => dialogo({
  titulo,
  cuerpo: (nota ? `<p class="error">${esc(nota)}</p>` : '') + (estado.perfil ? '' : campoNick(estado.usuario.user_metadata?.tiendas?.nombre))
    + campoTelefono(estado.perfil?.telefono), aceptar: 'Guardar',
  alAceptar: (f) => guardarPerfil(estado.perfil?.nombre ?? f.nombre.value, f.telefono.value),
});

// ---------- Panes ----------
// Reduce la foto antes de subirla: ahorra espacio y datos moviles
// Con "cuadrada" recorta el centro, para las fotos de perfil
async function reducirFoto(archivo, lado = 600, cuadrada = false) {
  let img;
  try { img = await createImageBitmap(archivo); } catch { throw new Error('No se pudo leer esa foto. Prueba con otra (JPG o PNG).'); }
  const corte = cuadrada ? Math.min(img.width, img.height) : 0;
  const [sx, sy, sw, sh] = cuadrada ? [(img.width - corte) / 2, (img.height - corte) / 2, corte, corte] : [0, 0, img.width, img.height];
  const escala = Math.min(1, lado / Math.max(sw, sh));
  const lienzo = document.createElement('canvas');
  lienzo.width = Math.max(1, Math.round(sw * escala));
  lienzo.height = Math.max(1, Math.round(sh * escala));
  const ctx = lienzo.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, lienzo.width, lienzo.height);
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, lienzo.width, lienzo.height);
  return new Promise((ok, mal) => lienzo.toBlob((b) => (b ? ok(b) : mal(new Error('No se pudo preparar la foto'))), 'image/jpeg', 0.75));
}

async function editarPan(id) {
  const b = estado.panes.find((x) => x.id === id);
  const fotos = sb.storage.from('pan-fotos');
  const guardado = await dialogo({
    titulo: b ? 'Editar producto' : 'Agregar producto',
    cuerpo: `<label>Nombre<input name="nombre" maxlength="60" value="${esc(b?.nombre)}"></label>
      <label>Precio<input name="precio" inputmode="numeric" data-miles value="${miles(b?.precio)}"></label>
      <label>Cantidad en stock<input name="stock" inputmode="numeric" value="${esc(b?.stock)}"></label>
      ${b?.apartado ? `<small>${b.apartado} apartados en pedidos por entregar</small>` : ''}
      <label>Foto (opcional)<input name="foto" type="file" accept="image/*"></label>
      <label class="marca"><input name="activo" type="checkbox" ${!b || b.activo ? 'checked' : ''}> Mostrar a los compradores</label>
      ${b ? '<button type="button" class="enlace" data-eliminar>Eliminar este producto</button>' : ''}`,
    aceptar: 'Guardar',
    alAbrir: (form) => {
      const eliminar = form.querySelector('[data-eliminar]');
      if (eliminar) eliminar.onclick = () => {
        $('dialogo').close();
        eliminarPan(b);
      };
    },
    alAceptar: async (f) => {
      const datos = {
        p_tienda: estado.tienda.id, p_id: b?.id ?? null, p_nombre: f.nombre.value, p_precio: entero(f.precio.value, 'Precio'),
        p_stock: entero(f.stock.value, 'Cantidad'), p_stock_visto: b?.stock ?? null,
        p_activo: f.activo.checked, p_foto: b?.foto ?? null,
      };
      const archivo = f.foto.files[0];
      if (archivo) {
        const ruta = `${estado.tienda.id}/${crypto.randomUUID()}.jpg`;
        const { error } = await fotos.upload(ruta, await reducirFoto(archivo), { contentType: 'image/jpeg', cacheControl: '31536000' });
        if (error) throw error;
        datos.p_foto = ruta;
      }
      try {
        await rpc('pan_guardar_pan', datos);
      } catch (e) {
        if (archivo) await fotos.remove([datos.p_foto]);
        throw e;
      }
      if (archivo && b?.foto) await fotos.remove([b.foto]);
    },
  });
  if (guardado) avisar('Producto guardado');
  await cargar();
}

async function eliminarPan(b) {
  const si = await confirmar('Eliminar producto', `Se eliminará ${b.nombre}. Las deudas que ya existen no cambian.`, 'Eliminar', async () => {
    await rpc('pan_eliminar_pan', { p_id: b.id });
    if (b.foto) await sb.storage.from('pan-fotos').remove([b.foto]);
  });
  if (si) avisar('Producto eliminado');
  await cargar();
}

// ---------- Acciones ----------
function mover(id, cuanto) {
  const b = estado.panes.find((x) => x.id === id);
  const n = Math.max(0, Math.min(disponible(b), 100, (estado.carrito[id] || 0) + cuanto));
  if (n) estado.carrito[id] = n; else delete estado.carrito[id];
  guardarCarrito();
  pintar();
  // pintar() reemplaza los botones: se devuelve el foco para quien usa teclado
  const raiz = $('carrito').open ? $('carrito') : $('app');
  const boton = (a) => raiz.querySelector(`[data-accion="${a}"][data-id="${id}"]:not(:disabled)`);
  (boton(cuanto > 0 ? 'mas' : 'menos') || boton(cuanto > 0 ? 'menos' : 'mas'))?.focus();
}

async function solicitar() {
  $('carrito').close(); // asi se ven el inicio de sesion y los avisos
  if (!estado.usuario) return entrar();
  if (!estado.perfil && !(await editarPerfil('¿Cuál será tu nickname?'))) return;
  const items = Object.entries(estado.carrito).map(([id, cantidad]) => ({ id, cantidad }));
  const sumado = pendientes().length > 0;
  await rpc('pan_solicitar', { p_tienda: estado.tienda.id, p_items: items, p_total: totalCarrito() });
  estado.carrito = {};
  guardarCarrito();
  estado.tab = 'cuenta';
  avisar(sumado ? 'Se sumó a tu pedido por entregar.' : 'Pedido enviado. Se suma a tu cuenta cuando te lo entreguen.');
}

async function abonar(id) {
  const suyos = entregados().filter((p) => p.user_id === id);
  const deuda = suma(suyos, debe);
  let queda;
  const si = await dialogo({
    titulo: `Pago de ${suyos[0].pan_perfiles.nombre}`,
    cuerpo: `<p>Debe ${pesos(deuda)}. Si paga menos, se descuenta de lo más antiguo.</p>
      <label>Valor recibido<input name="monto" inputmode="numeric" data-miles value="${miles(deuda)}"></label>
      <p class="suave" style="margin-top:12px">Las entregas que queden pagadas salen de Deudas y quedan en el historial de quien compró.</p>`,
    aceptar: 'Registrar pago',
    alAceptar: async (f) => { queda = await rpc('pan_abonar', { p_tienda: estado.tienda.id, p_user: id, p_monto: entero(f.monto.value, 'Valor') }); },
  });
  if (si) avisar(queda ? `Pago registrado. Aún debe ${pesos(queda)}.` : 'Pago registrado. Quedó al día.');
}

const acciones = {
  entrar: () => entrar(),
  registrar: () => entrar(true),
  'entrar-super': () => entrarSuper(),
  salir: async () => { const { error } = await sb.auth.signOut({ scope: 'local' }); if (error) throw error; },
  tab: (id) => {
    estado.tab = id; history.replaceState(null, '', '#' + id); pintar(); scrollTo(0, 0);
    if (['historial', 'resumen', 'clientes'].includes(id)) cargar();
  },
  carrito: () => $('carrito').showModal(),
  'cerrar-carrito': () => $('carrito').close(),
  mas: (id) => mover(id, 1),
  menos: (id) => mover(id, -1),
  modo: () => { estado.comprar = !estado.comprar; estado.tab = ''; pintar(); },
  copiar,
  'registrar-pedido': (id) => registrar(false, id),
  'agregar-cliente': () => registrar(true),
  periodo: (id) => { estado.periodo = id; pintar(); },
  'ver-cliente': (id) => { estado.verCliente = id; pintar(); scrollTo(0, 0); },
  'cerrar-cliente': () => { estado.verCliente = null; pintar(); },
  'editar-cliente': editarCliente,
  'nueva-tienda': nuevaTienda,
  'asignar-admin': asignarAdmin,
  'clave-admin': claveAdmin,
  'editar-usuario': editarUsuario,
  'limpiar-filtros': () => { estado.filtro = { estado: '', tienda: '', desde: '', hasta: '' }; pintar(); },
  'editar-tienda': async () => { if (await editarTienda()) avisar('Tienda guardada'); await cargar(); },
  'abrir-tienda': async (id) => {
    const t = estado.tiendas.find((x) => x.id === id);
    const hacer = () => rpc('pan_abrir_tienda', { p_tienda: id, p_activa: !t.activa });
    if (!t.activa) { await hacer(); avisar('Tienda abierta'); }
    else if (await confirmar('Cerrar tienda', `${t.nombre} dejará de recibir pedidos. Sus deudas no se borran y la puedes abrir de nuevo.`, 'Cerrar tienda', hacer)) avisar('Tienda cerrada');
    await cargar();
  },
  superadmin: async (id) => { if (await superadmin(id)) avisar('Cambio guardado'); await cargar(); },
  clave: async () => { if (await cambiarClave()) avisar('Contraseña cambiada'); },
  perfil: async () => { if (await editarPerfil()) pintar(); },
  tema: async (id) => {
    aplicarTema(id);
    estado.perfil.tema = id;
    pintar();
    await rpc('pan_guardar_tema', { p_tema: id });
  },
  'quitar-foto': async () => {
    const vieja = await rpc('pan_guardar_foto', { p_foto: null });
    if (vieja) await sb.storage.from('pan-fotos').remove([vieja]);
    avisar('Foto quitada');
    await cargar();
  },
  'editar-pan': editarPan,
  solicitar: async () => { await solicitar(); await cargar(); },
  abonar: async (id) => { await abonar(id); await cargar(); },
  entregar: async (id) => {
    await rpc('pan_entregar', { p_pedido: id });
    avisar('Entregado. Se descontó del stock y quedó en Deudas.');
    await cargar();
  },
  cancelar: async (id) => {
    if (await confirmar('Cancelar pedido', 'El pedido se elimina y los productos quedan disponibles otra vez.', 'Cancelar pedido',
      () => rpc('pan_cancelar', { p_pedido: id }))) avisar('Pedido cancelado');
    await cargar();
  },
  pagada: async (id) => {
    const p = estado.pedidos.find((x) => x.id === id);
    if (await confirmar('Marcar como pagada', `${p.pan_perfiles.nombre} pagó ${pesos(debe(p))}. Sale de Deudas y queda en su historial.`,
      'Sí, ya pagó', () => rpc('pan_pagar_entrega', { p_pedido: id }))) avisar('Marcada como pagada');
    await cargar();
  },
  deshacer: async (id) => {
    if (await confirmar('Deshacer entrega', 'El pedido vuelve a pendientes, el stock regresa y la deuda se quita.', 'Deshacer',
      () => rpc('pan_deshacer_entrega', { p_pedido: id }))) avisar('Entrega deshecha');
    await cargar();
  },
};

document.addEventListener('click', async (ev) => {
  const boton = ev.target.closest('[data-accion]');
  if (!boton || boton.disabled) return;
  boton.disabled = true; // evita el doble toque
  try {
    await acciones[boton.dataset.accion](boton.dataset.id);
  } catch (e) {
    avisar(mensajeError(e));
    await cargar();
  } finally {
    boton.disabled = false;
  }
});

$('carrito').addEventListener('click', (ev) => { if (ev.target === ev.currentTarget) ev.currentTarget.close(); });

// Pone el punto de mil mientras se escribe, sin mover el cursor de su sitio entre las cifras
document.addEventListener('input', (ev) => {
  const c = ev.target;
  if (!c.matches?.('input[data-miles]')) return;
  const cifras = c.value.slice(0, c.selectionStart ?? c.value.length).replace(/\D/g, '').length;
  const limpio = c.value.replace(/\D/g, '').replace(/^0+(?=\d)/, '').slice(0, 12);
  c.value = limpio ? miles(limpio) : '';
  let pos = 0;
  for (let vistas = 0; pos < c.value.length && vistas < cifras; pos++) if (/\d/.test(c.value[pos])) vistas++;
  c.setSelectionRange?.(pos, pos);
});

$('app').addEventListener('input', (ev) => {
  if (ev.target.id === 'busca') { estado.busca = ev.target.value; filtrar(); }
});

// Perfil: guardar datos, marcar que se esta escribiendo y subir la foto
$('app').addEventListener('submit', async (ev) => {
  if (ev.target.id !== 'perfil') return;
  ev.preventDefault();
  const boton = ev.target.querySelector('[type=submit]');
  boton.disabled = true;
  try {
    await guardarDatosPerfil(ev.target);
  } catch (e) {
    avisar(mensajeError(e));
  } finally {
    boton.disabled = false;
    await cargar();
  }
});
$('app').addEventListener('input', (ev) => { const f = ev.target.closest('#perfil'); if (f) f.dataset.editando = '1'; });
$('app').addEventListener('change', async (ev) => {
  if (!ev.target.matches('[data-foto-perfil]') || !ev.target.files[0]) return;
  avisar('Subiendo foto…');
  try {
    await cambiarFoto(ev.target.files[0]);
    avisar('Foto guardada');
  } catch (e) {
    avisar(mensajeError(e));
  }
  await cargar();
});

$('app').addEventListener('change', (ev) => {
  const form = ev.target.closest('#filtros');
  if (!form) return;
  estado.filtro[ev.target.name] = ev.target.value;
  pintar();
  form.isConnected || $('filtros')?.elements[ev.target.name]?.focus();
});

$('dialogo').addEventListener('click', (ev) => {
  const boton = ev.target.closest('[data-ver]');
  if (!boton) return;
  const campo = boton.previousElementSibling;
  const ver = campo.type === 'password';
  campo.type = ver ? 'text' : 'password';
  boton.classList.toggle('viendo', ver);
  boton.setAttribute('aria-label', ver ? 'Ocultar contraseña' : 'Mostrar contraseña');
});

// "toggle" no burbujea: se escucha en la fase de captura
document.addEventListener('toggle', (ev) => {
  const id = ev.target.dataset?.persona;
  if (id) estado.abiertas[ev.target.open ? 'add' : 'delete'](id);
}, true);

// ---------- Inicio ----------
if (!sb) {
  $('app').innerHTML = '<p class="vacio">Falta conectar la base de datos. Pon los datos de Supabase en <b>config.js</b>.</p>';
} else {
  sb.auth.onAuthStateChange((_evento, sesion) => {
    const usuario = sesion?.user ?? null;
    if (estado.usuario !== undefined && usuario?.id === estado.usuario?.id) return;
    // setTimeout: Supabase se bloquea si se hacen consultas dentro de este aviso
    setTimeout(() => cambiarUsuario(usuario).catch((e) => avisar(mensajeError(e))));
  });
  // Al volver a la app desde otra, el celular pudo haber cortado el tiempo real
  document.addEventListener('visibilitychange', () => { if (!document.hidden && estado.usuario !== undefined) cargar(); });
}
