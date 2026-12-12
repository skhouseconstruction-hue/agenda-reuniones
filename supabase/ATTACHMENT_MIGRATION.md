# Inventario y migración segura de adjuntos

Este documento describe las estructuras observadas en el código actual. No autoriza a publicar todos los archivos como contenido compartido: cada módulo debe conservar su alcance de privacidad y sus privilegios.

## Estructuras detectadas

| Área | Base IndexedDB / almacén | Clave local | Contenido | Estado de privacidad |
|---|---|---|---|---|
| Reunión de ancianos | `mi_agenda_elder_files_v1` / `files` | `String(event.id)` | Arreglo de adjuntos con nombre, MIME, tamaño y Blob/DataURL según la generación del registro. | Parte de `agenda`; asociable al registro existente. |
| Biblioteca general de Reunión | La misma base / `files` | `__meeting_category_attachment_library__` | Arreglo de archivos con Blob y fecha de agregado; no pertenece a un evento concreto. | Requiere decidir si es biblioteca compartida de la organización o privada del usuario. No importar como adjunto de evento. |
| Próxima visita | `mi_agenda_next_visit_media_v1` / `media` | `eventId|slot` | Arreglo de {name, type, size, blob}. Incluye imágenes y videos de las secciones y discursos dinámicos. | Módulo compartido `next_visit`; conservar el slot exacto. |
| Organizador | `miAgendaOrganizerFiles_v1` / `attachments` | ID de fila | File/Blob de cada pendiente. | `organizer` aún requiere aprobación de privacidad y permisos. |
| Literatura | `miAgendaLiteraturaFiles_v1` / `attachments` | IDs de programas y archivos | File/Blob; los metadatos de programas se guardan aparte en `miAgendaLiteraturaProgramas_v1`. | `literature` requiere aprobación de privacidad y permisos. |

## Particularidades que afectan la migración

- Las reuniones de ancianos conservan en el registro `elderFiles` únicamente metadatos; el binario está separado en IndexedDB.
- Existe una migración local antigua que mueve adjuntos DataURL de `events[].elderFiles` a IndexedDB y luego limpia el JSON. El importador debe tolerar ambos formatos sin descartar ninguno.
- Próxima visita utiliza múltiples slots por evento, incluidos slots dinámicos `extraSpeech_<id>_image` y `extraSpeech_<id>_video`. El slot no se puede perder al subir los archivos.
- La biblioteca general de Reunión usa un ID centinela y no tiene un registro padre. La tabla `record_attachments` está diseñada para adjuntos vinculados a un registro; esta biblioteca necesita un modelo separado y una decisión de privacidad.
- Organizador y Literatura no deben publicarse automáticamente en la organización. Su inventario existe, pero su ámbito de acceso no está aprobado.

## Contrato central de Storage

La migración añade `public.record_attachments`, vinculada mediante clave foránea a `app_records(organization_id, module_key, record_key)`. Cada archivo conserva:
- organización, módulo y registro padre;
- `attachment_key` (slot/campo, por ejemplo `weekImage`);
- ID de archivo estable;
- bucket privado y ruta del objeto;
- nombre, MIME, tamaño, fecha de modificación y usuario que lo cargó.

RLS usa el helper existente `private.has_module_permission`: ver para listar/descargar, crear para registrar/subir y eliminar para borrar. El bucket es privado, limita archivos a 50 MB y no permite reemplazo con upsert. La clave foránea usa RESTRICT para impedir que se borre un registro mientras queden metadatos de adjuntos.

## Secuencia de migración requerida

1. Crear y verificar un respaldo local completo de localStorage e IndexedDB.
2. Inventariar cada base, almacén, clave, número de archivos y tamaño total. No continuar si el navegador no permite un inventario completo.
3. Para `agenda` y `next_visit`, comprobar que cada evento padre ya existe en `app_records` antes de subir archivos.
4. Subir cada Blob a Storage con un ID estable e idempotente, conservando `attachment_key`.
5. Insertar metadatos; si falla, retirar el objeto recién subido y conservar la copia local.
6. Verificar descarga binaria y hash/tamaño del objeto desde un segundo dispositivo.
7. Solo después de verificar todos los adjuntos, habilitar lectura remota en los visores de cada módulo.
8. No eliminar blobs locales durante el piloto. La limpieza local será una etapa independiente, explícita y posterior a la reconciliación.

## Estado de esta entrega

- La tabla de metadatos, el bucket privado y el helper de acceso están preparados en la rama de la PR #37.
- Las pruebas unitarias y pgTAP están añadidas.
- La migración de los blobs existentes desde IndexedDB todavía no está conectada al asistente de respaldo.
- Los visores y controles actuales de Agenda y Próxima visita todavía leen IndexedDB local; no deben anunciarse como sincronizados entre dispositivos.
- La biblioteca general, Organizador y Literatura siguen bloqueados hasta definir su ámbito y permisos.
- La migración SQL nueva no se ha aplicado al proyecto Supabase de producción.
