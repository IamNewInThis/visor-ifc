import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import {
  IfcAPI,
  IFCRELCONTAINEDINSPATIALSTRUCTURE,
  IFCRELDEFINESBYPROPERTIES,
} from 'web-ifc';
import type { IfcElementInfo, IfcPropertyEntry } from './ifcFilter';

export interface IfcSelection {
  expressId: number;
  globalId: string;
  name: string;
  type: string;
  storey: string;
  properties: IfcPropertyEntry[];
}

function readIfcValue(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  if (typeof raw === 'object' && 'value' in (raw as Record<string, unknown>)) {
    return readIfcValue((raw as Record<string, unknown>).value);
  }
  if (typeof raw === 'boolean') return raw ? 'Sí' : 'No';
  if (typeof raw === 'number') return Number.isInteger(raw) ? String(raw) : String(Number(raw.toFixed(4)));
  return String(raw).trim();
}

export class IfcViewer {
  private api: IfcAPI | null = null;
  private modelId: number | null = null;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(55, 1, 0.01, 100000);
  private readonly renderer: THREE.WebGLRenderer;
  private readonly controls: OrbitControls;
  private readonly model = new THREE.Group();
  private readonly raycaster = new THREE.Raycaster();
  private readonly pointer = new THREE.Vector2();
  private readonly resizeObserver: ResizeObserver;
  private readonly elements = new Map<number, IfcElementInfo>();
  private marked = new Set<number>();
  private readonly meshesByExpressId = new Map<number, THREE.Mesh[]>();
  private readonly originalColors = new WeakMap<THREE.Mesh, THREE.Color>();
  private selected: THREE.Mesh | null = null;
  private pointerStart: { x: number; y: number } | null = null;
  private readonly activeTouchPointers = new Set<number>();
  private multiTouchGesture = false;
  private lookPointer: { id: number; x: number; y: number } | null = null;
  private lookMode = false;
  private shortcutLook = false;
  private lookYaw = 0;
  private lookPitch = 0;
  private lookDistance = 1;
  // Planta ortográfica por nivel (calibración tipo "Map to 3D" de Dalux)
  private readonly planCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 100000);
  private readonly planControls: OrbitControls;
  private planHalfHeight = 10;
  private planMode: {
    storey: string;
    levelY: number;
    savedVisibility: Map<THREE.Object3D, boolean>;
    savedView: { position: [number, number, number]; target: [number, number, number] };
  } | null = null;

  constructor(
    private readonly container: HTMLElement,
    private readonly onSelect: (selection: IfcSelection | null) => void,
  ) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    const dprCap = window.innerWidth <= 820 ? 1.5 : 2;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, dprCap));
    this.renderer.domElement.style.touchAction = 'none';
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.container.append(this.renderer.domElement);
    this.scene.background = new THREE.Color('#cbd9d7');
    this.scene.add(this.model);
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x9eafb1, 1.1));
    const sun = new THREE.DirectionalLight(0xffffff, 1.5);
    sun.position.set(30, 70, 40);
    this.scene.add(sun);
    this.camera.position.set(10, 10, 10);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.screenSpacePanning = true;
    this.controls.mouseButtons = {
      LEFT: THREE.MOUSE.ROTATE,
      MIDDLE: THREE.MOUSE.PAN,
      RIGHT: THREE.MOUSE.PAN,
    };
    this.controls.addEventListener('change', () => this.render());
    // Planta: solo pan y zoom, sin rotación (vista cenital)
    this.planControls = new OrbitControls(this.planCamera, this.renderer.domElement);
    this.planControls.enableRotate = false;
    this.planControls.screenSpacePanning = true;
    this.planControls.mouseButtons = { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.PAN };
    this.planControls.enabled = false;
    this.planControls.addEventListener('change', () => this.render());
    // Evita autoscroll nativo del navegador al mantener presionada la rueda del ratón
    this.renderer.domElement.addEventListener('mousedown', (event) => {
      if (event.button === 1) event.preventDefault();
    });
    this.renderer.domElement.addEventListener('auxclick', (event) => {
      if (event.button === 1) event.preventDefault();
    });
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(this.container);
    this.renderer.domElement.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || !event.shiftKey || this.lookMode || this.modelId === null || this.planMode) return;
      // OrbitControls treats Shift + drag as pan. Capture this gesture first.
      event.preventDefault();
      event.stopImmediatePropagation();
      this.setLookMode(true);
      this.shortcutLook = true;
      this.startLookPointer(event);
    }, { capture: true });
    this.renderer.domElement.addEventListener('pointerdown', (event) => {
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      this.activeTouchPointers.add(event.pointerId);
      if (this.activeTouchPointers.size > 1) {
        this.multiTouchGesture = true;
        this.pointerStart = null;
        return;
      }
      this.multiTouchGesture = false;
      this.pointerStart = { x: event.clientX, y: event.clientY };
      if (this.lookMode) this.startLookPointer(event);
    });
    this.renderer.domElement.addEventListener('pointermove', (event) => this.moveLook(event));
    this.renderer.domElement.addEventListener('pointerup', (event) => {
      this.activeTouchPointers.delete(event.pointerId);
      if (this.lookPointer?.id !== event.pointerId && this.shortcutLook) return;
      this.lookPointer = null;
      if (!this.multiTouchGesture) {
        this.pick(event);
      }
      if (this.activeTouchPointers.size === 0) {
        this.multiTouchGesture = false;
      }
      if (this.shortcutLook) {
        this.shortcutLook = false;
        this.setLookMode(false);
      } else if (this.lookMode) {
        this.renderer.domElement.style.cursor = 'grab';
      }
    });
    this.renderer.domElement.addEventListener('pointercancel', (event) => {
      this.activeTouchPointers.delete(event.pointerId);
      if (this.activeTouchPointers.size === 0) this.multiTouchGesture = false;
      this.lookPointer = null;
      this.pointerStart = null;
      if (this.shortcutLook) {
        this.shortcutLook = false;
        this.setLookMode(false);
      }
    });
    this.resize();
  }

  private startLookPointer(event: PointerEvent): void {
    this.pointerStart = { x: event.clientX, y: event.clientY };
    this.lookPointer = { id: event.pointerId, x: event.clientX, y: event.clientY };
    this.renderer.domElement.setPointerCapture(event.pointerId);
    this.renderer.domElement.style.cursor = 'grabbing';
  }

  setLookMode(enabled: boolean): void {
    if (this.lookMode === enabled) return;
    this.lookMode = enabled;
    this.lookPointer = null;
    this.pointerStart = null;
    if (enabled) {
      this.lookDistance = Math.max(this.camera.position.distanceTo(this.controls.target), 1);
      const direction = this.camera.getWorldDirection(new THREE.Vector3());
      this.lookYaw = Math.atan2(direction.x, -direction.z);
      this.lookPitch = Math.asin(THREE.MathUtils.clamp(direction.y, -1, 1));
      this.controls.enabled = false;
    } else {
      const target = this.camera.position.clone().add(
        this.camera.getWorldDirection(new THREE.Vector3()).multiplyScalar(this.lookDistance),
      );
      this.controls.target.copy(target);
      this.controls.enabled = true;
      this.controls.update();
    }
    this.renderer.domElement.style.cursor = enabled ? 'grab' : '';
  }

  private moveLook(event: PointerEvent): void {
    if (!this.lookMode || this.lookPointer?.id !== event.pointerId) return;
    const dx = event.clientX - this.lookPointer.x;
    const dy = event.clientY - this.lookPointer.y;
    this.lookPointer.x = event.clientX;
    this.lookPointer.y = event.clientY;
    this.lookYaw += (dx / Math.max(this.renderer.domElement.clientWidth, 1)) * Math.PI * 2;
    this.lookPitch = THREE.MathUtils.clamp(
      this.lookPitch - (dy / Math.max(this.renderer.domElement.clientHeight, 1)) * Math.PI,
      -Math.PI / 2 + 0.01,
      Math.PI / 2 - 0.01,
    );
    const direction = new THREE.Vector3(
      Math.sin(this.lookYaw) * Math.cos(this.lookPitch),
      Math.sin(this.lookPitch),
      -Math.cos(this.lookYaw) * Math.cos(this.lookPitch),
    );
    this.camera.lookAt(this.camera.position.clone().add(direction));
    this.render();
  }

  async open(file: File): Promise<number> {
    this.clear();
    if (!this.api) {
      const api = new IfcAPI();
      api.SetWasmPath(new URL('wasm/', document.baseURI).href, true);
      await api.Init();
      this.api = api;
    }
    const api = this.api;
    const bytes = new Uint8Array(await file.arrayBuffer());
    const modelId = api.OpenModel(bytes);
    this.modelId = modelId;
    let count = 0;
    try {
      api.StreamAllMeshes(modelId, (flatMesh) => {
        for (let i = 0; i < flatMesh.geometries.size(); i += 1) {
          const placed = flatMesh.geometries.get(i);
          if (placed.geomType !== 0) continue;
          const rawGeometry = api.GetGeometry(modelId, placed.geometryExpressID);
          try {
            const vertices = api.GetVertexArray(rawGeometry.GetVertexData(), rawGeometry.GetVertexDataSize());
            const indices = api.GetIndexArray(rawGeometry.GetIndexData(), rawGeometry.GetIndexDataSize());
            if (vertices.length === 0 || indices.length === 0) continue;
            const positions = new Float32Array((vertices.length / 6) * 3);
            const normals = new Float32Array(positions.length);
            for (let vertex = 0, target = 0; vertex < vertices.length; vertex += 6, target += 3) {
              positions[target] = vertices[vertex];
              positions[target + 1] = vertices[vertex + 1];
              positions[target + 2] = vertices[vertex + 2];
              normals[target] = vertices[vertex + 3];
              normals[target + 1] = vertices[vertex + 4];
              normals[target + 2] = vertices[vertex + 5];
            }
            const geometry = new THREE.BufferGeometry();
            geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
            geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
            geometry.setIndex(Array.from(indices));
            const color = placed.color;
            const material = new THREE.MeshStandardMaterial({
              color: new THREE.Color().setRGB(color.x, color.y, color.z),
              transparent: color.w < 0.999,
              opacity: color.w,
              side: THREE.DoubleSide,
              roughness: 0.86,
            });
            const mesh = new THREE.Mesh(geometry, material);
            mesh.applyMatrix4(new THREE.Matrix4().fromArray(placed.flatTransformation));
            mesh.userData.expressId = flatMesh.expressID;
            this.originalColors.set(mesh, material.color.clone());
            const list = this.meshesByExpressId.get(flatMesh.expressID);
            if (list) list.push(mesh);
            else this.meshesByExpressId.set(flatMesh.expressID, [mesh]);
            this.model.add(mesh);
          } finally {
            rawGeometry.delete();
          }
        }
        count += 1;
      });
      if (this.model.children.length === 0) throw new Error('El IFC no contiene geometría 3D compatible con este visor.');
      this.buildIndex(api, modelId);
      this.fitModel();
      return count;
    } catch (error) {
      this.clear();
      throw error;
    }
  }

  private buildIndex(api: IfcAPI, modelId: number): void {
    const storeyByElement = new Map<number, string>();
    try {
      const relSpatialIds = api.GetLineIDsWithType(modelId, IFCRELCONTAINEDINSPATIALSTRUCTURE);
      for (let i = 0; i < relSpatialIds.size(); i += 1) {
        const rel = api.GetLine(modelId, relSpatialIds.get(i));
        const structureId = rel?.RelatingStructure?.value;
        if (typeof structureId !== 'number') continue;
        const structure = api.GetLine(modelId, structureId);
        const storeyName = readIfcValue(structure?.Name) || readIfcValue(structure?.LongName) || 'Sin nivel';
        const related = rel?.RelatedElements;
        if (Array.isArray(related)) {
          for (const item of related) {
            if (typeof item?.value === 'number') storeyByElement.set(item.value, storeyName);
          }
        }
      }
    } catch {
      // Ignore missing spatial relations
    }

    const propsByElement = new Map<number, IfcPropertyEntry[]>();
    try {
      const relPropIds = api.GetLineIDsWithType(modelId, IFCRELDEFINESBYPROPERTIES);
      const psetCache = new Map<number, IfcPropertyEntry[]>();
      for (let i = 0; i < relPropIds.size(); i += 1) {
        const rel = api.GetLine(modelId, relPropIds.get(i));
        const propDefId = rel?.RelatingPropertyDefinition?.value;
        if (typeof propDefId !== 'number') continue;

        let entries = psetCache.get(propDefId);
        if (!entries) {
          entries = [];
          const propDef = api.GetLine(modelId, propDefId);
          const psetName = readIfcValue(propDef?.Name) || 'Propiedades';
          if (Array.isArray(propDef?.HasProperties)) {
            for (const ref of propDef.HasProperties) {
              if (typeof ref?.value !== 'number') continue;
              const prop = api.GetLine(modelId, ref.value);
              const propName = readIfcValue(prop?.Name);
              const propVal = readIfcValue(prop?.NominalValue);
              if (propName && propVal) {
                entries.push({ pset: psetName, name: propName, value: propVal, key: `${psetName}.${propName}` });
              }
            }
          } else if (Array.isArray(propDef?.Quantities)) {
            for (const ref of propDef.Quantities) {
              if (typeof ref?.value !== 'number') continue;
              const qty = api.GetLine(modelId, ref.value);
              const qName = readIfcValue(qty?.Name);
              const qVal = readIfcValue(
                qty?.LengthValue ?? qty?.AreaValue ?? qty?.VolumeValue ?? qty?.CountValue ?? qty?.WeightValue,
              );
              if (qName && qVal) {
                entries.push({ pset: psetName, name: qName, value: qVal, key: `${psetName}.${qName}` });
              }
            }
          }
          psetCache.set(propDefId, entries);
        }

        if (entries.length === 0) continue;
        const related = rel?.RelatedObjects;
        if (Array.isArray(related)) {
          for (const item of related) {
            if (typeof item?.value !== 'number') continue;
            if (!this.meshesByExpressId.has(item.value)) continue;
            const list = propsByElement.get(item.value);
            if (list) list.push(...entries);
            else propsByElement.set(item.value, [...entries]);
          }
        }
      }
    } catch {
      // Ignore missing property relations
    }

    for (const expressId of this.meshesByExpressId.keys()) {
      const line = api.GetLine(modelId, expressId);
      const globalId = String(api.GetGuidFromExpressId(modelId, expressId) ?? '');
      const name = readIfcValue(line?.Name) || 'Sin nombre';
      const type = String(api.GetNameFromTypeCode(line?.type) ?? 'Elemento IFC');
      const storey = storeyByElement.get(expressId) ?? 'Sin nivel';
      const properties = propsByElement.get(expressId) ?? [];
      const propertyMap = new Map<string, string>();
      const searchParts = [name, type, globalId, storey, String(expressId)];
      for (const prop of properties) {
        if (!propertyMap.has(prop.key)) propertyMap.set(prop.key, prop.value);
        searchParts.push(prop.pset, prop.name, prop.value);
      }
      this.elements.set(expressId, {
        expressId,
        globalId,
        name,
        type,
        storey,
        properties,
        propertyMap,
        searchText: searchParts.join(' ').toLowerCase(),
      });
    }
  }

  getElements(): Map<number, IfcElementInfo> {
    return this.elements;
  }

  /** expressId de un elemento a partir de su GlobalId (para reabrir incidencias en el mismo modelo). */
  findExpressIdByGlobalId(globalId: string): number | null {
    if (!globalId) return null;
    for (const info of this.elements.values()) {
      if (info.globalId === globalId) return info.expressId;
    }
    return null;
  }

  /** Marca con un tono ámbar los elementos que tienen incidencias abiertas. */
  setMarkedIds(ids: Set<number>): void {
    this.marked = ids;
    for (const meshes of this.meshesByExpressId.values()) {
      for (const mesh of meshes) {
        this.refreshEmissive(mesh, mesh === this.selected);
      }
    }
    this.render();
  }

  private refreshEmissive(mesh: THREE.Mesh, selected: boolean): void {
    const expressId = mesh.userData.expressId as number;
    const material = mesh.material as THREE.MeshStandardMaterial;
    if (selected) material.emissive.setHex(0x1b777f);
    else if (this.marked.has(expressId)) material.emissive.setHex(0x6b3a12);
    else material.emissive.setHex(0);
  }

  /** Posición de cámara y objetivo de órbita, para guardar el punto de vista de una incidencia. */
  private onCameraMove:
    | ((pos: { x: number; y: number; z: number }, dir: { x: number; y: number; z: number }) => void)
    | null = null;
  private pickPointHandler: ((pt: { x: number; y: number; z: number }) => void) | null = null;

  setOnCameraMove(
    cb: ((pos: { x: number; y: number; z: number }, dir: { x: number; y: number; z: number }) => void) | null,
  ): void {
    this.onCameraMove = cb;
  }

  setPickPointMode(cb: ((pt: { x: number; y: number; z: number }) => void) | null): void {
    this.pickPointHandler = cb;
    this.renderer.domElement.style.cursor = cb ? 'crosshair' : '';
  }

  /** Niveles (plantas) disponibles en el modelo, ordenados. */
  getStoreys(): string[] {
    const set = new Set<string>();
    for (const info of this.elements.values()) set.add(info.storey);
    return [...set].sort((a, b) => a.localeCompare(b, 'es'));
  }

  isLevelPlanActive(): boolean {
    return this.planMode !== null;
  }

  /**
   * Cambia a una planta ortográfica cenital del nivel: solo se ven los elementos de ese nivel.
   * Devuelve la altura base del nivel (min Y de sus elementos) o null si no hay geometría.
   */
  enterLevelPlan(storey: string): { levelY: number } | null {
    if (this.modelId === null) return null;
    const ids = [...this.elements.values()].filter((e) => e.storey === storey).map((e) => e.expressId);
    const meshes = ids.flatMap((id) => this.meshesByExpressId.get(id) ?? []);
    if (meshes.length === 0) return null;

    const box = new THREE.Box3();
    for (const mesh of meshes) box.expandByObject(mesh);
    if (box.isEmpty()) return null;

    // Conservar la visibilidad original (filtros) y la vista 3D para restaurarlas al salir
    const savedVisibility = this.planMode?.savedVisibility ?? new Map<THREE.Object3D, boolean>(
      this.model.children.map((child) => [child, child.visible]),
    );
    const savedView = this.planMode?.savedView ?? this.getViewpoint();

    const storeyMeshes = new Set<THREE.Object3D>(meshes);
    for (const child of this.model.children) child.visible = storeyMeshes.has(child);

    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    this.planHalfHeight = (Math.max(size.x, size.z) / 2) * 1.12 + 0.5;
    this.planCamera.near = 0.1;
    this.planCamera.far = size.y + 1000;
    this.planCamera.zoom = 1;
    this.planCamera.up.set(0, 0, -1);
    this.planCamera.position.set(center.x, box.max.y + 100, center.z);
    this.planCamera.lookAt(center.x, box.min.y, center.z);
    this.applyPlanFrustum(Math.max(this.container.clientWidth, 1) / Math.max(this.container.clientHeight, 1));

    this.planMode = { storey, levelY: box.min.y, savedVisibility, savedView };
    this.controls.enabled = false;
    this.planControls.enabled = true;
    this.planControls.target.set(center.x, box.min.y, center.z);
    this.planControls.update();
    this.render();
    return { levelY: box.min.y };
  }

  /** Sale de la planta: restaura visibilidad (filtros) y la vista 3D previa. */
  exitLevelPlan(): void {
    if (!this.planMode) return;
    const { savedVisibility, savedView } = this.planMode;
    for (const [object, visible] of savedVisibility) object.visible = visible;
    this.planMode = null;
    this.planControls.enabled = false;
    this.controls.enabled = true;
    this.setViewpoint(savedView);
  }

  getCameraPose(): { pos: { x: number; y: number; z: number }; dir: { x: number; y: number; z: number } } {
    const dir = new THREE.Vector3();
    this.camera.getWorldDirection(dir);
    return {
      pos: { x: this.camera.position.x, y: this.camera.position.y, z: this.camera.position.z },
      dir: { x: dir.x, y: dir.y, z: dir.z },
    };
  }

  teleportTo(pos: { x: number; y: number; z: number }): void {
    const dir = new THREE.Vector3();
    this.camera.getWorldDirection(dir);
    dir.y = 0;
    if (dir.lengthSq() < 1e-4) dir.set(0, 0, -1);
    dir.normalize();
    this.camera.position.set(pos.x, pos.y, pos.z);
    this.controls.target.set(pos.x + dir.x * 2, pos.y, pos.z + dir.z * 2);
    this.camera.lookAt(this.controls.target);
    this.controls.update();
    this.render();
  }

  getViewpoint(): { position: [number, number, number]; target: [number, number, number] } {
    const p = this.camera.position;
    const t = this.controls.target;
    return { position: [p.x, p.y, p.z], target: [t.x, t.y, t.z] };
  }

  setViewpoint(view: { position: [number, number, number]; target: [number, number, number] }): void {
    this.camera.position.set(...view.position);
    this.controls.target.set(...view.target);
    this.camera.lookAt(this.controls.target);
    this.controls.update();
    this.render();
  }

  /** Centra la órbita en el elemento manteniendo la dirección de la cámara. */
  focusExpressId(expressId: number): void {
    const meshes = this.meshesByExpressId.get(expressId) ?? [];
    if (meshes.length === 0) return;
    const box = new THREE.Box3();
    for (const mesh of meshes) box.expandByObject(mesh);
    const center = box.getCenter(new THREE.Vector3());
    const radius = Math.max(box.getSize(new THREE.Vector3()).length() / 2, 0.5);
    const offset = this.camera.position.clone().sub(this.controls.target);
    const distance = Math.max(radius * 4, 2);
    offset.setLength(distance);
    this.controls.target.copy(center);
    this.camera.position.copy(center).add(offset);
    this.controls.update();
    this.render();
  }

  getSelectedExpressId(): number | null {
    return this.selected ? (this.selected.userData.expressId as number) : null;
  }

  applyVisibilityAndColors(
    visibleIds: Set<number>,
    colorByExpressId: Map<number, string> | null,
  ): void {
    const tempColor = new THREE.Color();
    for (const [expressId, meshes] of this.meshesByExpressId) {
      const visible = visibleIds.has(expressId);
      const hex = colorByExpressId?.get(expressId);
      for (const mesh of meshes) {
        mesh.visible = visible;
        const material = mesh.material as THREE.MeshStandardMaterial;
        if (hex) {
          tempColor.set(hex);
          material.color.copy(tempColor);
        } else {
          const orig = this.originalColors.get(mesh);
          if (orig) material.color.copy(orig);
        }
      }
    }
    if (this.selected && !this.selected.visible) {
      this.refreshEmissive(this.selected, false);
      this.selected = null;
      this.onSelect(null);
    }
    this.render();
  }

  private fitModel(): void {
    const box = new THREE.Box3().setFromObject(this.model);
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const radius = Math.max(size.length() / 2, 1);
    this.camera.position.copy(center).add(new THREE.Vector3(radius * 1.5, radius * 1.2, radius * 1.5));
    this.camera.near = Math.max(radius / 10000, 0.01);
    this.camera.far = Math.max(radius * 100, 1000);
    this.camera.updateProjectionMatrix();
    this.controls.target.copy(center);
    this.controls.update();
    this.render();
  }

  private pick(event: PointerEvent): void {
    if (!this.pointerStart || !this.api || this.modelId === null) return;
    const distance = Math.hypot(event.clientX - this.pointerStart.x, event.clientY - this.pointerStart.y);
    this.pointerStart = null;
    if (distance > 5) return;
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.set(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -((event.clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(this.pointer, this.activeCamera());
    const visibleMeshes = this.model.children.filter((c) => c.visible);
    const hit = this.raycaster.intersectObjects(visibleMeshes)[0];
    if (this.pickPointHandler) {
      if (hit) this.pickPointHandler({ x: hit.point.x, y: hit.point.y, z: hit.point.z });
      return;
    }
    this.selectMesh((hit?.object as THREE.Mesh | null) ?? null);
  }

  /** Selecciona un elemento por expressId y avisa al inspector. Devuelve false si no está visible. */
  selectByExpressId(expressId: number): boolean {
    const mesh = (this.meshesByExpressId.get(expressId) ?? []).find((m) => m.visible) ?? null;
    if (!mesh) return false;
    this.selectMesh(mesh);
    return true;
  }

  private selectMesh(mesh: THREE.Mesh | null): void {
    if (this.selected) this.refreshEmissive(this.selected, false);
    this.selected = mesh;
    if (!mesh) {
      this.onSelect(null);
      this.render();
      return;
    }
    this.refreshEmissive(mesh, true);
    const expressId = mesh.userData.expressId as number;
    const info = this.elements.get(expressId);
    if (info) {
      this.onSelect({
        expressId: info.expressId,
        globalId: info.globalId,
        name: info.name,
        type: info.type,
        storey: info.storey,
        properties: info.properties,
      });
    } else if (this.api && this.modelId !== null) {
      const api = this.api;
      const modelId = this.modelId;
      const line = api.GetLine(modelId, expressId);
      this.onSelect({
        expressId,
        globalId: String(api.GetGuidFromExpressId(modelId, expressId) ?? ''),
        name: String(line?.Name?.value ?? 'Sin nombre'),
        type: String(api.GetNameFromTypeCode(line?.type) ?? 'Elemento IFC'),
        storey: 'Sin nivel',
        properties: [],
      });
    }
    this.render();
  }

  private resize(): void {
    const width = Math.max(this.container.clientWidth, 1);
    const height = Math.max(this.container.clientHeight, 1);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.applyPlanFrustum(width / height);
    this.renderer.setSize(width, height);
    this.render();
  }

  private activeCamera(): THREE.Camera {
    return this.planMode ? this.planCamera : this.camera;
  }

  private applyPlanFrustum(aspect: number): void {
    const h = this.planHalfHeight;
    this.planCamera.left = -h * aspect;
    this.planCamera.right = h * aspect;
    this.planCamera.top = h;
    this.planCamera.bottom = -h;
    this.planCamera.updateProjectionMatrix();
  }

  private render(): void {
    this.renderer.render(this.scene, this.activeCamera());
    if (this.onCameraMove && !this.planMode) {
      const pose = this.getCameraPose();
      this.onCameraMove(pose.pos, pose.dir);
    }
  }

  private clear(): void {
    this.planMode = null;
    this.planControls.enabled = false;
    this.controls.enabled = true;
    this.onSelect(null);
    this.selected = null;
    this.elements.clear();
    this.meshesByExpressId.clear();
    for (const child of [...this.model.children]) {
      this.model.remove(child);
      const mesh = child as THREE.Mesh;
      mesh.geometry.dispose();
      (mesh.material as THREE.Material).dispose();
    }
    if (this.api && this.modelId !== null) this.api.CloseModel(this.modelId);
    this.modelId = null;
    this.render();
  }

  dispose(): void {
    this.clear();
    this.resizeObserver.disconnect();
    this.controls.dispose();
    this.renderer.dispose();
  }
}
