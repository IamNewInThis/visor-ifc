# Visor IFC — prototipo local

Visor web independiente de Odoo para probar un modelo IFC junto con un plano PDF, DWG o DXF. Los archivos se abren desde el equipo en el navegador. El servidor de desarrollo escucha solo en `127.0.0.1`.

## Iniciar

Requiere Node.js 20.19+ o 22.12+.

```bash
npm install
npm run dev
```

Abrir `http://127.0.0.1:5173/`. Para comprobar la compilación: `npm run build`.

## Funciones actuales

- IFC: orbitar, zoom, seleccionar un elemento y consultar tipo, nombre, Express ID y GlobalId. En escritorio, **Shift + arrastrar** mira en 360° desde la posición actual de la cámara y vuelve a orbitar al soltar. El botón **Mirar 360°** deja la vista fija hasta pulsar **Volver a orbitar**, útil también en pantallas táctiles.
- PDF: navegar páginas y cambiar zoom.
- DWG/DXF: abrir y navegar el plano 2D.

Este es un prototipo de visualización. Aún no guarda incidencias, versiones o usuarios. Joaquín lleva por separado la integración con Odoo.

## Antes de distribuir

El soporte DWG usa LibreDWG (GPL-3.0). Revisar sus obligaciones de licencia antes de publicar o distribuir un producto cerrado. `npm audit` detectó dos avisos altos heredados de `lodash-es` mediante `@mlightcad/cad-simple-viewer`, sin actualización automática disponible al 27-11-2026. Mantener esta versión en uso local mientras se evalúa un reemplazo o corrección. También falta empaquetar fuentes CAD para validar textos complejos sin red.
