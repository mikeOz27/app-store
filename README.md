# App Store

Plataforma de tiendas para compañeros de trabajo: se pide, se entrega, se anota y se paga el día de pago. Página estática (GitHub Pages) + base de datos gratis (Supabase). La app no cobra.

**Cómo funciona**
1. El superadmin crea la tienda y después el usuario admin que la administra. El admin pone productos, precios y stock, y comparte el enlace (`.../?t=nombre-de-la-tienda`).
2. Los clientes abren ese enlace, crean su cuenta y solicitan productos. Quedan **apartados**: nadie más puede pedirlos, pero el stock no baja todavía.
3. El dueño marca **Entregado**: se descuenta del stock y el valor pasa a ser deuda.
4. El día de pago, en **Deudas** registra el pago (total o abono). Lo pagado sale de **Deudas** y queda en el **Historial** de quien compró.

Cada tienda es independiente: productos, pedidos, deudas y clientes no se ven entre tiendas.

## 1. Supabase

1. Crea un proyecto en <https://supabase.com> o usa uno que ya tengas. Todas las tablas empiezan por `pan_`, así que no se mezclan con otras, y la base solo acepta cuentas creadas en esta app, aunque el proyecto tenga las de otras.
2. En **SQL Editor → New query**, pega todo `supabase/schema.sql` y pulsa **Run**.
3. En **Authentication → Sign In / Providers → Email**, desactiva **Confirm email**. Es obligatorio: la app entra con nickname y por dentro usa un correo que no existe (`nickname@tiendas.invalid`). En un proyecto compartido, esto afecta a las dos apps.
4. En **Project Settings → API Keys**, copia la **Project URL** y la clave **anon / publishable** en `config.js`. Nunca la `service_role` / `secret`.

## 2. Publicar en GitHub Pages

1. Crea un repositorio llamado `app-store` y sube el contenido de esta carpeta a la rama `main`.
2. En **Settings → Pages → Deploy from a branch**, elige `main` y `/ (root)`, y guarda.
3. La app queda en `https://TU-USUARIO.github.io/app-store/`.

Si luego cambias `app.js`, `styles.css` o `config.js`, sube el número de `?v=` en `index.html` y en la segunda línea de `app.js` para que los celulares carguen la versión nueva.

## 3. Roles

| Rol | Qué ve |
|---|---|
| Cliente | En cada enlace, solo esa tienda: **Productos** y **Mi cuenta**. La misma cuenta sirve para varias tiendas, y en **Mis tiendas** ve lo que debe en cada una. |
| Admin de tienda | En su tienda: **Pedidos**, **Productos**, **Deudas** y **Ajustes** (enlace, nombre y día de pago). |
| Superadmin | **Tiendas** y **Usuarios**. Crea, cierra y administra cualquier tienda; con **Ver como cliente** también compra. |

El primer superadmin se pone una sola vez, en el **SQL Editor**, cuando ya tenga cuenta en la app. Esa primera cuenta se crea abriendo la app con `?alta` al final y pulsando **Crear cuenta**, abajo del todo. Después entra por **Superadmin**, en ese mismo sitio:

```sql
update public.pan_perfiles set rol = 'superadmin' where public.pan_nick(nombre) = public.pan_nick('MiNickname');
```

Para una tienda nueva: **Tiendas → Crear tienda**, y enseguida su admin (o después, con **Asignar admin**). Si aún no tiene cuenta, solo se pone su nickname: la app crea una contraseña temporal, la muestra una vez y abre el correo con el mensaje escrito. Al entrar hay que cambiarla. En **Ajustes** le pone el nombre a su tienda; el enlace usa ese nombre y los enlaces anteriores siguen sirviendo.

## Correo automático

Al crear un usuario, la app puede enviarle su nickname y contraseña temporal por correo con **Brevo**, la misma cuenta que usa VideoTk (comparten el cupo diario). La clave queda en Supabase, nunca en la página:

1. En Brevo, en **SMTP & API → API Keys**, genera una clave API. No es la clave SMTP de VideoTk.
2. En Supabase, en **Edge Functions**, crea una función llamada `enviar-acceso` y pega `supabase/functions/enviar-acceso/index.ts`.
3. En los secretos de **Edge Functions**, agrega `BREVO_API_KEY`, `CORREO_DESDE` (un remitente verificado en Brevo) y `APP_URL` (la dirección publicada, con `/` al final).
   `BREVO_API_KEY` puede ser la clave API (empieza por `xkeysib-`) o la SMTP (`xsmtpsib-`). Con la SMTP agrega también `BREVO_SMTP_USER`: el login que muestra Brevo en **SMTP & API → SMTP**.
4. Pon `CORREO_ACTIVO = true` en `config.js` y sube el número de versión (ver **Publicar en GitHub Pages**).

Solo puede enviar quien administra la tienda, hasta 20 correos por hora en cada una. Si algo falla, el motivo queda en los registros de la función.

## Ventas en persona

Si alguien compra sin usar la app, la admin pulsa **Pedidos → Registrar pedido**, elige el cliente (o lo anota ahí mismo) y marca si ya se lo entregó. Un cliente anotado es solo un nombre (y un teléfono opcional): no tiene cuenta ni contraseña y aparece como **Sin cuenta**.

## Panel de la admin

- **Resumen:** lo vendido, lo cobrado, lo que le deben y lo que falta entregar, por 7 días, 30 días, el mes o todo. Incluye ventas por día, lo más vendido, los mejores clientes y los últimos pagos.
- **Clientes:** cada cliente con lo que debe y lo que ha comprado. Al tocarlo se ven sus datos, sus pedidos y sus pagos, y se le puede registrar un pedido o un pago.

Los pagos se guardan desde esta versión; los anteriores no aparecen en el resumen.

## Notas

- **Perfil:** cada persona cambia su foto, nickname, teléfono, correo, tema y contraseña tocando su foto, arriba a la derecha.
- **Olvidé mi contraseña:** en la pantalla de entrar. Llega un código de 6 números al correo guardado en el perfil; vence en 15 minutos, admite 5 intentos y se pueden pedir 5 al día. Quien no tenga correo usa la opción siguiente.
- **Contraseña olvidada, sin correo:** el superadmin entra a **Usuarios → Correo y contraseña**, marca **Crearle otra contraseña temporal** y se la envía. La de un superadmin solo se cambia desde el **SQL Editor**:

```sql
update auth.users set encrypted_password = extensions.crypt('temporal123', extensions.gen_salt('bf'))
where id = (select user_id from public.pan_perfiles where public.pan_nick(nombre) = public.pan_nick('MiNickname'));
```

- **Pausa por inactividad:** el plan gratis pausa el proyecto tras cerca de una semana sin uso. Se reactiva desde el panel y no se pierden datos.
- **Entrega marcada por error:** en **Deudas → Ver entregas → Deshacer entrega**. No se puede si esa entrega ya tiene un abono.
- **Probar en el computador:** `python -m http.server 8000` dentro de la carpeta y abre <http://localhost:8000>. Con doble clic no funciona.
