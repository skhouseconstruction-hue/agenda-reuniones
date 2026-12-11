# Inventario preliminar de almacenamiento local

Este documento registra los almacenes detectados en la inspección de solo lectura de `index.html` y `literatura.js`. Es un inventario técnico preliminar, no una autorización para migrarlos ni una especificación final de sus objetos.

## Datos JSON detectados

| Área provisional | Clave local | Tratamiento propuesto |
|---|---|---|
| Reuniones y actividades | `mi_agenda_reuniones_v1` | Candidato a módulo compartido; inspeccionar cada tipo de registro y sus relaciones antes de mapearlo. |
| Servicio | `mi_agenda_servicio_v1` | Candidato a módulo compartido; definir permisos y estructura por registro. |
| Perfil de servicio | `mi_agenda_servicio_perfil_v1` | Revisar si es configuración de organización, perfil individual o preferencia local. |
| Estudios | `mi_agenda_estudios_v1` | Candidato a módulo compartido; confirmar alcance y visibilidad. |
| Agenda personal | `miAgendaPersonalEntries_v1` | Por defecto debe permanecer privada por usuario; no publicar como información de organización. |
| Organizador | `miAgendaOrganizerRows_v1` | Determinar si es contenido de organización o privado; no asumirlo. |
| Literatura | `miAgendaLiteraturaRows_v1` | Determinar permisos y alcance antes de sincronizar. |

## Respaldos y preferencias que no deben tratarse como registros compartidos

- `mi_agenda_reuniones_backup_v1`
- `mi_agenda_servicio_backup_v1`
- `mi_agenda_estudios_backup_v1`
- `mi_agenda_servicio_vista_previa_inicio_v1`

Los respaldos son recuperación local, no una segunda copia que deba subirse como datos nuevos. La preferencia de inicio de vista previa es local.

## Almacenes IndexedDB detectados

| Base | Uso identificado | Trabajo pendiente |
|---|---|---|
| `mi_agenda_elder_files_v1` | Archivos adjuntos de reuniones de ancianos. | Inventariar claves, metadatos, tamaños y relaciones con registros. |
| `mi_agenda_next_visit_media_v1` | Medios adjuntos a elementos de próxima visita. | Inventariar ranuras, tipos MIME y vínculo con cada evento. |
| `miAgendaOrganizerFiles_v1` | Adjuntos del organizador. | Confirmar estructura de blobs y reglas de acceso. |
| `miAgendaLiteraturaFiles_v1` | Adjuntos de literatura. | Confirmar estructura de blobs y reglas de acceso. |

Los archivos deben migrarse a almacenamiento privado con políticas por organización/usuario y referencias estables en PostgreSQL. No deben serializarse como texto base64 dentro de `app_records`.

## Plan de migración seguro

1. Obtener un respaldo exportable y verificable de cada almacén antes de cualquier escritura remota.
2. Leer y validar cada estructura con datos de prueba; documentar IDs, fechas, referencias, adjuntos y posibles duplicados.
3. Definir qué módulos son compartidos y cuáles son privados. La agenda personal se considera privada salvo decisión expresa posterior.
4. Mapear los privilegios existentes de Voluntarios a las políticas de servidor; no crear un sistema paralelo de roles.
5. Implementar una importación idempotente por usuario y organización, con conteos, hashes, errores y reconciliación.
6. Probar la importación en un proyecto de pruebas vacío; nunca usar el proyecto remoto de producción como banco de pruebas.
7. Habilitar sincronización de lectura y escritura por módulo solo después de comparar los datos importados y validar permisos.
8. Mantener los datos locales y su recuperación intactos hasta confirmar que la sincronización central funciona en varios dispositivos.

## Límites de esta etapa

- No se modificaron `index.html`, `literatura.js` ni `sw.js`.
- No se leyó ni escribió el almacenamiento local de ningún usuario.
- No se conectó la aplicación a Supabase ni se aplicaron migraciones a un proyecto remoto.
- No se supone que todos los registros actuales sean visibles para toda la organización.
- Este inventario no sustituye el análisis de las funciones que crean, editan, eliminan y relacionan cada tipo de registro.
