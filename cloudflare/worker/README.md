# Backend de sincronización — Agenda de Reuniones

Esta carpeta es una base de trabajo aislada. No modifica `index.html`, `literatura.js`, el service worker ni la interfaz publicada.

## Componentes
- Cloudflare Worker: API JSON, sesiones, validación de origen, autorización por rol y sincronización versionada.
- D1: organizaciones, usuarios, membresías, sesiones, registros sincronizados y bitácora.
- La API limita cada carga a 64 KiB y entrega un feed incremental por módulo.
- Los cambios requieren versión esperada (`If-Match` o `expectedVersion`) para evitar sobrescribir silenciosamente ediciones concurrentes.

## Preparación
1. Crear una base D1 de pruebas en Cloudflare.
2. Copiar su ID real en `wrangler.toml`; nunca guardar credenciales ni tokens en Git.
3. Aplicar migraciones con Wrangler desde esta carpeta: `npx wrangler d1 migrations apply mi-agenda-sync-pruebas --remote`.
4. Configurar `APP_ORIGINS` con los orígenes exactos de la app.
5. Crear temporalmente el secreto `ADMIN_BOOTSTRAP_TOKEN`.
6. Desplegar a un Worker de pruebas, ejecutar el alta inicial y retirar inmediatamente el secreto.

## Rutas implementadas
- `GET /api/health`
- `POST /api/bootstrap-admin` (solo cuando existe el secreto y la tabla de usuarios está vacía)
- `POST /api/login`
- `GET /api/me`
- `POST /api/logout`
- `GET /api/sync?module=...&since=...&limit=...`
- `PUT /api/sync/:module/:id`
- `DELETE /api/sync/:module/:id`

Módulos admitidos: meetings, announcements, volunteers, shifts, literature y personal.

## Estado y límites importantes
- Esto es infraestructura inicial, no una integración terminada con la aplicación.
- Los datos existentes en localStorage e IndexedDB no se migran ni se modifican.
- El inicio de sesión aún debe conectarse a la interfaz de acceso existente.
- Las reglas de privilegios finos por voluntario todavía requieren un modelo de permisos específico; aquí se aplica únicamente el rol general de membresía.
- Los adjuntos requieren un diseño separado con R2 y metadatos D1; no se envían archivos al endpoint JSON.
- Antes de producción se necesitan pruebas automatizadas, pruebas de concurrencia/carga, política de respaldo/recuperación, revisión de seguridad y despliegue validado en la cuenta Cloudflare del propietario.

No reutilices un token de bootstrap ni lo compartas por chat. No despliegues a producción desde esta rama.
