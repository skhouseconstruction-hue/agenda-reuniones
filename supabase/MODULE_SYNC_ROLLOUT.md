# Sincronización segura de Agenda y Próxima visita

La integración está conectada mediante `supabase/app-sync-entry.mjs`. Con sesión y una sola organización activa, la sincronización automática se inicia al abrir la aplicación, al recuperar conexión, al volver a la pestaña y cada 30 segundos mientras la página permanece abierta. Los botones manuales siguen disponibles como respaldo.

El acceso a la sincronización se muestra dentro de **Configuración** de Mi Agenda. Desde allí se revisan primero las diferencias y después se elige publicar registros nuevos, descargar registros nuevos o sincronizar adjuntos. El panel no aparece como una pantalla global ni ejecuta transferencias al abrir la aplicación.

## Alcance actual

- Registros de `agenda` y `next_visit` (Próxima visita).
- Adjuntos de Reunión de ancianos y Próxima visita, conservando sus apartados/slots.
- Los demás almacenes locales (servicio, estudios, agenda personal, organizador, literatura y biblioteca general de Reunión) no se sincronizan en esta etapa.

## Comportamiento y protecciones

- La vista previa compara registros locales y remotos y clasifica los que existen solo en cada lado, los idénticos y los que tienen diferencias.
- La lectura se limita a 1,000 registros por módulo; si la consulta indica que hay más, se detiene para evitar una comparación incompleta.
- La publicación de registros nuevos usa INSERT; no actualiza ni elimina registros existentes.
- La descarga agrega únicamente registros que faltan y conserva el orden de los eventos locales.
- Cualquier conflicto bloquea las transferencias de registros hasta que se revise manualmente.\n- La capa de base de datos incorpora tombstones (`deleted_at`) y el adaptador convierte `removeRecord` en una eliminación lógica protegida por versión; no ejecuta `DELETE` físico.\n- La consulta normal excluye tombstones y existe una consulta separada para recuperarlos. Esta capacidad de backend aún no está conectada al registro local de eliminaciones ni al ciclo automático, por lo que las eliminaciones sincronizadas no están habilitadas en la interfaz.
- Cada transferencia requiere iniciar sesión, tener exactamente una organización activa, revisar diferencias y confirmar la acción.
- Antes de aplicar registros descargados, el bridge guarda y verifica un respaldo independiente en IndexedDB. Incluye los eventos, los adjuntos de Reunión de ancianos y los registros/Blobs de Próxima visita. Si no puede verificarlo, aborta la descarga.
- Los archivos se transfieren a Storage privado, con metadata protegida por RLS, límite de 50 MB por archivo y carga sin sobrescritura. Los archivos locales se conservan.
- La sincronización de adjuntos es aditiva: publica o descarga los archivos que faltan; no elimina los archivos locales.
- La sincronización automática publica solo registros locales faltantes y agrega solo registros remotos faltantes; los conflictos pausan el ciclo sin sobrescribir ni borrar información.
- Se reintenta al recuperar conexión, al volver a la aplicación y mediante revisión periódica cada 30 segundos.
- Los adjuntos se intentan sincronizar automáticamente después de verificar los registros. Si el bucket privado o la metadata no están instalados, los registros siguen sincronizándose y el estado informa que los adjuntos requieren atención.

## Mapeo de eventos

`event-module-mapper.mjs` separa el arreglo local de eventos usando el discriminador exacto `type === "Próxima visita"`. Mantiene IDs y objetos, rechaza IDs vacíos o duplicados y comprueba que los registros descargados correspondan al módulo correcto. La función de anexado conserva los eventos existentes y su orden.

## Adjuntos incluidos y excluidos

- Reunión de ancianos: adjuntos vinculados al evento.
- Próxima visita: imágenes y videos vinculados al evento y a su slot, incluidos slots dinámicos.
- Excluidos: biblioteca general de Reunión, Organizador y Literatura. Su alcance de privacidad y permisos necesita una decisión independiente.

## Sincronización automática

El motor está en `supabase/automatic-sync.mjs`. Evita ciclos simultáneos, no ejecuta transferencias sin conexión, pausa cuando detecta conflictos y conserva la política INSERT-only / append-only del sincronizador seguro. No implementa resolución automática de conflictos ni aplica todavía los tombstones a los almacenes locales. Las eliminaciones siguen fuera del flujo de sincronización hasta implementar y probar el registro local de cambios y la reconciliación por dispositivo.

## Validación pendiente

La validación automatizada de la rama incluye pruebas unitarias, pruebas de contrato PostgreSQL/migraciones locales y pruebas de navegador Chromium simuladas. Estas pruebas no sustituyen el piloto real entre un celular y una tablet.

Antes de fusionar o desplegar se debe comprobar con datos ficticios y la cuenta del propietario:
1. Publicar registros desde el primer dispositivo y descargarlos en el segundo.
2. Confirmar la transferencia binaria de PDF, imágenes y videos y la conservación de sus slots.
3. Verificar permisos de lectura, creación y eliminación de metadata/objetos.
4. Probar desconexiones, reintentos, duplicados y recuperación desde el respaldo.
5. Confirmar que los registros y adjuntos locales originales permanecen intactos.

No aplicar las migraciones a Supabase de producción ni fusionar a `main` hasta completar y aprobar ese piloto.
