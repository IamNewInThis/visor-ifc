// Dominio de incidencias del visor IFC.
// Sin dependencias de Three.js ni del DOM para poder reemplazar la persistencia (localStorage → Odoo) sin tocar las reglas.

export type IncidenciaEstado = 'abierta' | 'asignada' | 'lista_revision' | 'cerrada';
export type IncidenciaPrioridad = 'baja' | 'media' | 'alta';
export type IncidenciaRol = 'responsable' | 'revisor';
export type IncidenciaAccion = 'enviar' | 'comentar' | 'lista_revision' | 'aprobar' | 'devolver' | 'reabrir';

export interface IncidenciaVista {
  position: [number, number, number];
  target: [number, number, number];
}

export interface IncidenciaElemento {
  expressId: number;
  globalId: string;
  nombre: string;
  tipoIfc: string;
  nivel: string;
}

export interface IncidenciaEvento {
  id: string;
  fecha: string;
  autor: string;
  tipo: 'creada' | 'accion' | 'comentario';
  accion?: IncidenciaAccion;
  de?: IncidenciaEstado;
  a?: IncidenciaEstado;
  texto?: string;
}

export interface Incidencia {
  id: string;
  codigo: string;
  titulo: string;
  descripcion: string;
  disciplina: string;
  prioridad: IncidenciaPrioridad;
  estado: IncidenciaEstado;
  responsable: string;
  plazo: string | null;
  creadaPor: string;
  creadaEn: string;
  /** Revisión del archivo IFC donde se creó la incidencia (nombre + tamaño + fecha de modificación). */
  revision: string;
  archivo: string;
  elemento: IncidenciaElemento | null;
  vista: IncidenciaVista | null;
  eventos: IncidenciaEvento[];
}

export const ESTADO_LABEL: Record<IncidenciaEstado, string> = {
  abierta: 'Abierta',
  asignada: 'Asignada',
  lista_revision: 'Lista para revisión',
  cerrada: 'Cerrada',
};

export const PRIORIDAD_LABEL: Record<IncidenciaPrioridad, string> = {
  baja: 'Baja',
  media: 'Media',
  alta: 'Alta',
};

export const ROL_LABEL: Record<IncidenciaRol, string> = {
  responsable: 'Responsable',
  revisor: 'Revisor',
};

export const DISCIPLINAS = ['Arquitectura', 'Tabiquería', 'Estructura', 'MEP', 'Otra'] as const;

interface AccionDef {
  label: string;
  rol: IncidenciaRol | 'cualquiera';
  desde: IncidenciaEstado[];
  hacia: IncidenciaEstado | null;
  requiereTexto: boolean;
}

export const ACCIONES: Record<IncidenciaAccion, AccionDef> = {
  enviar: { label: 'Enviar al responsable', rol: 'revisor', desde: ['abierta'], hacia: 'asignada', requiereTexto: false },
  comentar: { label: 'Comentar', rol: 'cualquiera', desde: ['abierta', 'asignada', 'lista_revision', 'cerrada'], hacia: null, requiereTexto: true },
  lista_revision: { label: 'Marcar lista para revisión', rol: 'responsable', desde: ['asignada'], hacia: 'lista_revision', requiereTexto: false },
  aprobar: { label: 'Aprobar y cerrar', rol: 'revisor', desde: ['lista_revision'], hacia: 'cerrada', requiereTexto: false },
  devolver: { label: 'Devolver para corregir', rol: 'revisor', desde: ['lista_revision'], hacia: 'asignada', requiereTexto: true },
  reabrir: { label: 'Reabrir', rol: 'revisor', desde: ['cerrada'], hacia: 'asignada', requiereTexto: true },
};

export function makeId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** Acciones que el rol indicado puede ejecutar sobre la incidencia en su estado actual. */
export function accionesDisponibles(inc: Incidencia, rol: IncidenciaRol): IncidenciaAccion[] {
  return (Object.keys(ACCIONES) as IncidenciaAccion[]).filter((accion) => {
    const def = ACCIONES[accion];
    const rolOk = def.rol === 'cualquiera' || def.rol === rol;
    return rolOk && def.desde.includes(inc.estado);
  });
}

/**
 * Aplica una acción y devuelve una copia nueva de la incidencia con el evento agregado.
 * Lanza Error con mensaje en español si la acción no está permitida.
 */
export function aplicarAccion(
  inc: Incidencia,
  accion: IncidenciaAccion,
  rol: IncidenciaRol,
  autor: string,
  texto = '',
  fecha = new Date().toISOString(),
): Incidencia {
  const def = ACCIONES[accion];
  if (!accionesDisponibles(inc, rol).includes(accion)) {
    throw new Error(`«${def.label}» no está disponible para ${ROL_LABEL[rol].toLowerCase()} en estado ${ESTADO_LABEL[inc.estado].toLowerCase()}.`);
  }
  const textoLimpio = texto.trim();
  if (def.requiereTexto && !textoLimpio) {
    throw new Error('Escribe un comentario para esta acción.');
  }
  if (accion === 'enviar' && !inc.responsable.trim()) {
    throw new Error('Asigna un responsable antes de enviar la incidencia.');
  }

  const evento: IncidenciaEvento = accion === 'comentar'
    ? { id: makeId(), fecha, autor, tipo: 'comentario', texto: textoLimpio }
    : {
        id: makeId(),
        fecha,
        autor,
        tipo: 'accion',
        accion,
        de: inc.estado,
        a: def.hacia ?? inc.estado,
        texto: textoLimpio || undefined,
      };

  return {
    ...inc,
    estado: def.hacia ?? inc.estado,
    eventos: [...inc.eventos, evento],
  };
}

export function siguienteCodigo(lista: Incidencia[]): string {
  let max = 0;
  for (const inc of lista) {
    const n = Number(inc.codigo.replace(/\D/g, ''));
    if (Number.isFinite(n) && n > max) max = n;
  }
  return `INC-${String(max + 1).padStart(3, '0')}`;
}

export interface NuevaIncidenciaInput {
  titulo: string;
  descripcion: string;
  disciplina: string;
  prioridad: IncidenciaPrioridad;
  responsable: string;
  plazo: string | null;
  creadaPor: string;
  revision: string;
  archivo: string;
  elemento: IncidenciaElemento | null;
  vista: IncidenciaVista | null;
}

export function crearIncidencia(
  input: NuevaIncidenciaInput,
  existentes: Incidencia[],
  fecha = new Date().toISOString(),
): Incidencia {
  const titulo = input.titulo.trim();
  if (!titulo) throw new Error('El título es obligatorio.');
  const id = makeId();
  return {
    id,
    codigo: siguienteCodigo(existentes),
    titulo,
    descripcion: input.descripcion.trim(),
    disciplina: input.disciplina,
    prioridad: input.prioridad,
    estado: 'abierta',
    responsable: input.responsable.trim(),
    plazo: input.plazo || null,
    creadaPor: input.creadaPor,
    creadaEn: fecha,
    revision: input.revision,
    archivo: input.archivo,
    elemento: input.elemento,
    vista: input.vista,
    eventos: [{ id: makeId(), fecha, autor: input.creadaPor, tipo: 'creada' }],
  };
}

export interface FiltroIncidencias {
  estado: IncidenciaEstado | '';
  disciplina: string;
  responsable: string;
  nivel: string;
  texto: string;
}

export function filtroVacio(): FiltroIncidencias {
  return { estado: '', disciplina: '', responsable: '', nivel: '', texto: '' };
}

export function filtrarIncidencias(lista: Incidencia[], filtro: FiltroIncidencias): Incidencia[] {
  const q = filtro.texto.trim().toLowerCase();
  return lista.filter((inc) => {
    if (filtro.estado && inc.estado !== filtro.estado) return false;
    if (filtro.disciplina && inc.disciplina !== filtro.disciplina) return false;
    if (filtro.responsable && inc.responsable !== filtro.responsable) return false;
    if (filtro.nivel && (inc.elemento?.nivel ?? '') !== filtro.nivel) return false;
    if (q) {
      const texto = [inc.codigo, inc.titulo, inc.descripcion, inc.elemento?.nombre ?? '', inc.elemento?.globalId ?? '']
        .join(' ')
        .toLowerCase();
      if (!texto.includes(q)) return false;
    }
    return true;
  });
}

export function incidenciasDeElemento(lista: Incidencia[], globalId: string): Incidencia[] {
  if (!globalId) return [];
  return lista.filter((inc) => inc.elemento?.globalId === globalId);
}

export function toCsv(lista: Incidencia[]): string {
  const cols = ['Código', 'Título', 'Estado', 'Prioridad', 'Disciplina', 'Responsable', 'Plazo', 'Nivel', 'Elemento', 'GlobalId', 'Revisión', 'Creada'];
  const escape = (v: string) => `"${v.replace(/"/g, '""')}"`;
  const rows = lista.map((inc) => [
    inc.codigo,
    inc.titulo,
    ESTADO_LABEL[inc.estado],
    PRIORIDAD_LABEL[inc.prioridad],
    inc.disciplina,
    inc.responsable,
    inc.plazo ?? '',
    inc.elemento?.nivel ?? '',
    inc.elemento?.nombre ?? '',
    inc.elemento?.globalId ?? '',
    inc.revision,
    inc.creadaEn,
  ].map((v) => escape(String(v))).join(','));
  return [cols.map(escape).join(','), ...rows].join('\n');
}

// Persistencia: interfaz estable para reemplazar localStorage por la API de Odoo más adelante.
export interface IncidenciaRepository {
  listar(): Incidencia[];
  guardar(lista: Incidencia[]): void;
}

const STORAGE_KEY = 'visor-ifc:incidencias:v1';

export class LocalIncidenciaRepository implements IncidenciaRepository {
  listar(): Incidencia[] {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as Incidencia[]) : [];
    } catch {
      return [];
    }
  }

  guardar(lista: Incidencia[]): void {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(lista));
    } catch {
      // Cuota llena en el prototipo local: se mantiene el estado en memoria.
    }
  }
}
