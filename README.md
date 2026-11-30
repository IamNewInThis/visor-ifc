# Visor IFC — prototipo full-stack (SQLite)

Visor web independiente de Odoo para gestionar obras, grupos de usuarios (estilo Dalux), modelos 3D (IFC), planos 2D (PDF, DWG, DXF) con revisiones, filtros BIM guardados e incidencias/observaciones/tareas con historial y adjuntos.

## Iniciar en desarrollo

Requiere Node.js 20.19+ o 22.12+.

```bash
npm install
npm run dev
```

Esto inicia en paralelo:
- **API + SQLite (`server/`)**: `http://127.0.0.1:3001` (base de datos en `data/visor-ifc.db` y archivos en `data/uploads/`).
- **Frontend Vite (`src/`)**: `http://127.0.0.1:5173` (con proxy `/api` → `:3001`).

Para comprobar tipos (frontend + backend) y compilación:

```bash
npm run build
```

### Usuario administrador inicial

Al arrancar por primera vez con la base vacía se crea automáticamente el usuario administrador y una obra piloto con grupos base:

- **Correo:** `admin@interhaus.local` (configurable con `ADMIN_EMAIL`)
- **Contraseña:** `admin1234` (configurable con `ADMIN_PASSWORD`)

## Funciones actuales

- **Auth y sesiones:** login con cookie `HttpOnly`, contraseñas con `scrypt` y flujo de invitación por enlace (`/#invite=<token>`).
- **Obras y grupos (N:M):** creación de obras, tarjetas de grupos personalizados con permisos (`Incidencias`, `Revisor`, `Archivos`, `Admin`), usuarios en estado *Invitado* hasta aceptar, y pertenencia a múltiples grupos.
- **Modelos 3D y planos 2D versionados:** subida y almacenamiento en disco + BDD (`documents` / `document_revisions`) sin sobrescribir revisiones anteriores.
- **Filtros BIM tipo Dalux:** búsqueda libre, filtros rápidos por categoría y nivel, filtros avanzados combinables, filtro desde propiedades del objeto, ocultar/aislar, **Colorize** con leyenda, enlace de vista (`Ctrl+L`) y filtros guardados en BDD con alcance *Personal*, *Grupo* u *Obra*.
- **Incidencias, observaciones y tareas:** flujo Abierta → Asignada → Lista para revisión → Cerrada (con Devolver y Reabrir), asignación a grupo y/o usuario, punto de vista 3D + `GlobalId`, historial, exportación CSV y fotos/adjuntos.

## Antes de distribuir

- Migrar el dialecto Drizzle de SQLite (`better-sqlite3`) a PostgreSQL (`node-postgres`) y añadir `Dockerfile` + `docker-compose`.
- El soporte DWG usa LibreDWG (GPL-3.0). Revisar sus obligaciones de licencia antes de publicar o distribuir un producto cerrado.
- `npm audit` reporta dos avisos altos heredados de `lodash-es` mediante `@mlightcad/cad-simple-viewer`; mantener en uso interno/local mientras se evalúa reemplazo o corrección.
