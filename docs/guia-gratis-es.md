# Montar OpenReply gratis, sin servidor aparte

Guía para montar tu propio bot de Instagram (comentario → mensaje privado) con Vercel, Neon, Redis y Resend en sus planes gratis, y tu propia app de Meta. Los mensajes salen desde Vercel (`DM_WORKER_MODE=inline`), así que no hace falta una máquina encendida.

OpenReply es un proyecto de código abierto (licencia MIT) de [diwenne/openreply](https://github.com/diwenne/openreply). Esta copia le suma el modo sin servidor aparte. Los detalles técnicos están en [setup.md](setup.md).

## Para Claude: cómo trabajar

- Un paso por vez, en español y sin tecnicismos. Si una pantalla no coincide con esta guía, preguntá qué se ve. No inventes botones.
- Las contraseñas, las claves y los códigos los escribe la persona. No los pidas por el chat ni los subas a GitHub.
- Antes de crear una cuenta, aceptar condiciones o dar permisos, pedí el visto bueno.
- Si algo pide pagar, pará y avisá.
- Al terminar, dejá un archivo `MI-SISTEMA.md` fuera del repositorio con dónde está cada pieza y qué hacer si algo falla. Sin claves.

## Antes de empezar

- Instagram en modo profesional (empresa o creador). Una cuenta personal no se puede conectar.
- Una segunda cuenta de Instagram para probar. El bot ignora los comentarios de la propia cuenta.
- Cuentas de GitHub, Vercel, Resend y Facebook.
- Si la cuenta usaba ManyChat u otra herramienta parecida, desconectala primero. Si no, llega el primer mensaje pero fallan los botones.

## 1. Código

Hacé un fork de este repositorio en tu GitHub.

## 2. Vercel, Neon y Redis

1. En Vercel, creá un proyecto importando tu fork. El primer despliegue puede fallar, porque todavía no hay base de datos.
2. En Storage, agregá Neon (Postgres) y Redis, los dos en el plan gratis, y conectalos al proyecto. Vercel carga solo `DATABASE_URL`, `DATABASE_URL_UNPOOLED` y `REDIS_URL`.
3. El Redis tiene que aceptar conexiones normales (`redis://` o `rediss://`). Uno que solo funcione por HTTP no sirve.

## 3. Resend

1. Creá la cuenta con el mismo correo con el que vas a entrar al panel.
2. Creá una API key.
3. Sin dominio propio, usá el remitente de prueba `onboarding@resend.dev`. Solo entrega correos a la dirección de tu cuenta de Resend, y para entrar vos alcanza.

Si preferís usar tu Gmail, reemplazá Resend por `EMAIL_SERVER` con una contraseña de aplicación. Está explicado en [setup.md](setup.md#environment-variables).

## 4. Variables en Vercel

| Variable | Valor |
| --- | --- |
| `DM_WORKER_MODE` | `inline` |
| `NEXTAUTH_URL` | Tu dirección, por ejemplo `https://tu-bot.vercel.app`, sin barra al final |
| `NEXTAUTH_SECRET` | `openssl rand -base64 32` |
| `CRON_SECRET` | `openssl rand -base64 32` |
| `ENCRYPTION_KEY` | `openssl rand -hex 32` (64 caracteres exactos). No la cambies después |
| `WEBHOOK_VERIFY_TOKEN` | Un texto al azar. Se repite en Meta |
| `RESEND_API_KEY` | La clave de Resend |
| `EMAIL_FROM` | `OpenReply <onboarding@resend.dev>` |
| `ALLOWED_EMAILS` | Tu correo. Sin esto, cualquiera que conozca la dirección puede crear su espacio |
| `META_GRAPH_API_VERSION` | `v25.0` |
| `META_APP_ID` | Del paso 5 |
| `META_LOGIN_CONFIG_ID` | Del paso 5 |
| `FACEBOOK_APP_SECRET` | Del paso 5 |

Volvé a desplegar cada vez que cambies una variable.

## 5. App de Meta

Seguí [Apps that only offer Unified login](setup.md#apps-that-only-offer-unified-login) y los pasos 4, 6 y 9 de [The Meta app](setup.md#the-meta-app). Lo que más se olvida:

1. Tipo de app: Business. Caso de uso: administrar mensajes y contenido en Instagram.
2. La configuración de inicio de sesión necesita `business_management`, además de los permisos de Instagram. Sin eso, el inicio de sesión funciona pero no aparece ninguna cuenta.
3. Redirección: `https://tu-bot.vercel.app/api/instagram/callback`.
4. Webhook: `https://tu-bot.vercel.app/api/webhook`, con los campos `comments` y `messages`.
5. La cuenta de Instagram tiene que estar invitada como tester y aceptar la invitación desde Instagram.
6. Hay que publicar la app. En modo desarrollo no llegan los comentarios reales. Para tus propias cuentas con rol en la app no hace falta la revisión de Meta.

## 6. Respaldo en GitHub

Los mensajes salen apenas llega el comentario. Para los reintentos y los comentarios que se pierdan:

1. En tu fork, activá Actions.
2. En Settings, Secrets and variables, Actions, Variables, creá `APP_URL` con tu dirección.

Si GitHub no lo ejecuta, igual hay una revisión diaria de Vercel y otra cada vez que llega un aviso de Instagram.

## 7. Conectar y probar

1. Entrá al panel con tu correo y conectá Instagram en Settings.
2. Creá una campaña en un video con la palabra `TEST`.
3. Comentá `TEST` desde la otra cuenta. Tiene que llegar el privado en segundos.
4. Revisá DM Logs si no llega. `/api/health` muestra el estado de la base, de Redis y de la cola. En este modo es normal que diga `degraded` si hace rato que no hay actividad.

## Límites

- El plan gratis de Vercel es para uso personal y no comercial. Si el bot es para vender, hace falta un plan pago.
- Los planes gratis tienen topes y pueden cambiar.
- GitHub pausa las tareas programadas después de 60 días sin actividad en el repositorio.
- Instagram limita cuántos privados se pueden mandar. Si un video explota, mirá `COMMENT_DM_MAX_PER_HOUR` en [setup.md](setup.md).
