# Mapeo funcional de módulos y permisos — Agenda-Reuniones

Estado: propuesta técnica basada en inspección del código de `main`. No activa sincronización ni cambia los datos locales.

## 1. Identificadores de módulos propuestos

Los valores de `module_key` deben ser estables, en minúsculas y sin depender del texto visible de la interfaz.

| Módulo de la aplicación | `module_key` propuesto | Fuente local / estructura observada | Alcance inicial propuesto |
|---|---|---|---|
| Agenda de reuniones | `agenda` | `mi_agenda_reuniones_v1`; arreglo de registros `events`. Cada evento tiene `id`, `type`, `date`, `time`, `speaker`, `congregation`, `place`, `notes` y campos opcionales por tipo. | Compartido con miembros autorizados de la organización. |
| Próxima visita | `next_visit` | Se guarda dentro del arreglo `events` como evento `type: "Próxima visita"`; el objeto `nextVisit` contiene discursos, secciones `prec` y `eld`, servicio por día y alimentos. | Compartido con miembros autorizados; revisar si algunos campos requieren permiso más restringido. |
| Servicio | `service` | `mi_agenda_servicio_v1`; arreglo `serviceRecords`. Cada fila observada incluye `id`, `type`, `date`, `hours`, `detail`, `publisherType`, `name` y `congregation`. | No compartir por defecto. Contiene registros identificables de personas; requiere decisión de privacidad y permisos específicos antes de sincronizar. |
| Perfil de servicio | `service_profile` | `mi_agenda_servicio_perfil_v1`; objeto `serviceProfile`. | Privado por usuario hasta confirmar si es perfil de organización. |
| Estudios | `studies` | `mi_agenda_estudios_v1`; arreglo `studyRecords`. | Clasificación pendiente: no sincronizar hasta inspeccionar el formulario y el contenido de cada registro. |
| Agenda personal | `personal_agenda` | `miAgendaPersonalEntries_v1`; arreglo `entries` independiente dentro de un cierre JavaScript. | Privado por usuario/dispositivo; nunca usar el módulo organizacional compartido por defecto. |
| Organizador | `organizer` | `miAgendaOrganizerRows_v1`; arreglo `rows`, con archivos en `miAgendaOrganizerFiles_v1`. | Clasificación pendiente; requiere revisar campos y quién debe verlos. |
| Literatura | `literature` | `miAgendaLiteraturaRows_v1`; arreglo `rows`, con archivos en `miAgendaLiteraturaFiles_v1`. | Clasificación pendiente; requiere revisar campos y permisos de administración. |

## 2. Tipos de evento dentro de Agenda

El código guarda estas categorías dentro del mismo arreglo `events`; por eso, en esta primera propuesta comparten `module_key = "agenda"` y se distinguen mediante `data.type`:

- `Reunión de ancianos`
- `Próxima visita`
- `Día especial`
- `Conmemoración`
- `Asamblea`
- `Reunión`
- `Salida a discursar`
- `Asignación`

No dividir estos tipos en tablas/módulos distintos hasta que se confirme que requieren permisos diferentes. La reunión de ancianos incluye metadatos de archivos en `elderFiles`; el binario está en IndexedDB `mi_agenda_elder_files_v1`.

## 3. Mapeo de identificadores y sincronización

- `record_key`: usar el `id` local existente convertido a texto, preservando exactamente su valor. No generar IDs nuevos durante la importación.
- `data`: guardar el objeto original del registro, con validación de tamaño, tipos y campos permitidos. No subir el arreglo completo como un solo registro.
- `version`: control de concurrencia del servidor; no reemplaza el ID ni la fecha local.
- Borrados: importar/replicar como operaciones explícitas y conservar cursor de `sync_changes`; nunca interpretar una ausencia temporal como orden de borrar.
- Fechas: conservar el valor original y distinguir fechas civiles locales de instantes con zona horaria. No convertir fechas de reunión a UTC sin analizar el formato de cada campo.
- Adjuntos: transferir blobs a almacenamiento privado separado; mantener metadatos y referencia de archivo en el registro. No incrustar base64 en `data`.
- Respaldos `*_backup_v1`: solo recuperación local; no importarlos como registros.
- Preferencia `mi_agenda_servicio_vista_previa_inicio_v1`: configuración local; no sincronizar.

## 4. Privilegios desde Voluntarios

El requisito funcional es que el administrador configure los privilegios dentro de la ficha de cada voluntario y que esos privilegios gobiernen la interfaz y el servidor. La base SQL ya tiene `member_privileges` con `module_key`, `can_view`, `can_create`, `can_update`, `can_delete` y `can_manage`; las políticas RLS consultan esos permisos.

**Hallazgo importante:** en la rama `main` inspeccionada de este repositorio no se encontró un módulo, pantalla ni estructura de datos identificable como `Voluntarios` o `Privilegios`. Por tanto, no es seguro conectar todavía `member_privileges` a una interfaz supuesta ni crear una pantalla paralela. La integración deberá reutilizar la ficha Voluntarios existente cuando su código fuente esté disponible en esta base de trabajo, o incorporar el módulo aprobado por separado.

Propuesta de claves de permiso para revisión, no activadas:
- `agenda`
- `next_visit`
- `service`
- `service_profile`
- `studies`
- `organizer`
- `literature`

El comodín `*` queda reservado para administrador explícito de la organización, no para asignarlo automáticamente a voluntarios. `Hombre clave` es un privilegio funcional de persona para la asignación de turnos; no debe convertirse por sí solo en permiso administrativo ni equivaler a `can_manage`.

## 5. Privacidad y brechas de esquema

La tabla actual `app_records` solo representa registros bajo una organización. No tiene propietario individual ni ámbito privado. La agenda personal, perfil individual y posiblemente registros de servicio/estudios no deben insertarse ahí hasta añadir y probar un modelo de propiedad y RLS por usuario.

Antes de habilitar estos módulos se necesita decidir:
1. Qué datos son compartidos por toda la organización y cuáles son privados.
2. Si el servicio y los estudios son visibles por la persona, por supervisores autorizados o por administradores.
3. Si el perfil de servicio es individual o de congregación.
4. Quién administra Organizador y Literatura.
5. Qué campos de eventos o adjuntos requieren restricciones adicionales.

## 6. Secuencia segura de implementación

1. Mantener intactos los almacenes locales y respaldos.
2. Aprobar este catálogo de módulos, su alcance y su privacidad.
3. Diseñar el modelo de registros privados y Storage privado antes de importar esos datos.
4. Integrar los privilegios en la ficha real de Voluntarios; probar las mismas decisiones en UI y RLS.
5. Crear un importador idempotente con conteos y reconciliación por `record_key`.
6. Probar con fixtures sintéticos y cuentas de roles distintos en Supabase local.
7. Hacer piloto en un proyecto remoto de pruebas con respaldo verificable.
8. Solo después activar sincronización por módulo, con lectura primero y escritura después.

No se ha activado ninguna de estas etapas contra datos reales. Este documento es un mapeo revisable, no una declaración de que los módulos ya estén conectados.
