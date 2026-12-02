import * as pdfjs from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from 'pdfjs-dist';

pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 40;

// Topes seguros de píxeles para el tile visible (siempre cubre solo viewport + overscan, sin importar el zoom)
const MAX_DETAIL_PIXELS_DESKTOP = 16_000_000;
const MAX_DETAIL_PIXELS_MOBILE = 8_000_000;
const MAX_BASE_PIXELS_DESKTOP = 5_000_000;
const MAX_BASE_PIXELS_MOBILE = 2_500_000;
const MAX_CANVAS_DIM_DESKTOP = 8192;
const MAX_CANVAS_DIM_MOBILE = 4096;
const OVERSCAN_RATIO = 0.25;

function isTouchCompactDevice(): boolean {
  return typeof window !== 'undefined' && (window.innerWidth <= 820 || navigator.maxTouchPoints > 0);
}

export class PdfViewer {
  private document: PDFDocumentProxy | null = null;
  private currentPage: PDFPageProxy | null = null;
  private detailRenderTask: RenderTask | null = null;
  private baseRenderTask: RenderTask | null = null;
  private renderSeq = 0;
  private pageNumber = 1;
  private zoom = 1;
  private renderedZoom = 1;
  private baseWidth = 1;
  private baseHeight = 1;
  private fitScale = 1;
  // Región normalizada [0..1] actualmente dibujada en el canvas de detalle (#pdf-canvas)
  private tileU0 = 0;
  private tileV0 = 0;
  private tileU1 = 1;
  private tileV1 = 1;
  private hasDetailTile = false;
  // Cámara 2D libre (posición de la esquina superior izquierda del plano respecto a #plan-area)
  private panX = 0;
  private panY = 0;
  private detailTimer: number | null = null;
  private resizeTimer: number | null = null;
  private dragging = false;
  private dragStartX = 0;
  private dragStartY = 0;
  private dragOriginPanX = 0;
  private dragOriginPanY = 0;
  private lastContainerW = 0;
  private lastContainerH = 0;
  private readonly baseCanvas: HTMLCanvasElement;
  private readonly overlay: SVGSVGElement;
  private cameraMarker: { u: number; v: number; angleRad: number } | null = null;
  private calibrationPins: Array<{ label: string; u: number; v: number }> = [];
  private clickHandler: ((u: number, v: number, event: PointerEvent) => void) | null = null;
  private dragMoved = false;
  // Multi-touch (pinch-to-zoom con 2 dedos + doble toque)
  private readonly activePointers = new Map<number, { x: number; y: number }>();
  private pinchStartDist = 0;
  private pinchStartZoom = 1;
  private pinchStartCenter = { x: 0, y: 0 };
  private pinchStartPan = { x: 0, y: 0 };
  private wasPinching = false;
  private lastTapTime = 0;
  private lastTapPos = { x: 0, y: 0 };

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly container: HTMLElement,
    private readonly onChange: (page: number, pages: number, zoom: number) => void,
  ) {
    // Capa base de página completa para que al arrastrar/zoomear rápido nunca haya bordes blancos
    this.baseCanvas = document.createElement('canvas');
    this.baseCanvas.className = 'pdf-base-canvas';
    this.baseCanvas.setAttribute('aria-hidden', 'true');
    this.baseCanvas.hidden = this.canvas.hidden;
    this.canvas.before(this.baseCanvas);

    // Sincronizar visibilidad de la capa base cuando main.ts oculta/muestra #pdf-canvas (ej. cambio a DWG/DXF)
    const mo = new MutationObserver(() => {
      this.baseCanvas.hidden = this.canvas.hidden;
      if (this.canvas.hidden) {
        this.overlay.replaceChildren();
      }
    });
    mo.observe(this.canvas, { attributes: true, attributeFilter: ['hidden'] });

    this.overlay = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    this.overlay.classList.add('pdf-overlay');
    this.overlay.setAttribute('aria-hidden', 'true');
    this.container.append(this.overlay);
    this.bindInteractions();
  }

  setCameraMarker(marker: { u: number; v: number; angleRad: number } | null): void {
    this.cameraMarker = marker;
    this.drawOverlay();
  }

  setCalibrationPins(pins: Array<{ label: string; u: number; v: number }>): void {
    this.calibrationPins = pins;
    this.drawOverlay();
  }

  setClickHandler(cb: ((u: number, v: number, event: PointerEvent) => void) | null): void {
    this.clickHandler = cb;
  }

  getAspectRatio(): number {
    return this.baseHeight > 0 ? this.baseWidth / this.baseHeight : 1;
  }

  private drawOverlay(): void {
    if (!this.document || this.canvas.hidden) {
      this.overlay.replaceChildren();
      return;
    }
    const cw = this.container.clientWidth;
    const ch = this.container.clientHeight;
    if (cw <= 0 || ch <= 0) return;
    this.overlay.setAttribute('viewBox', `0 0 ${cw} ${ch}`);

    const planW = this.baseWidth * this.fitScale * this.zoom;
    const planH = this.baseHeight * this.fitScale * this.zoom;
    const ns = 'http://www.w3.org/2000/svg';
    const nodes: SVGElement[] = [];

    if (this.cameraMarker) {
      const { u, v, angleRad } = this.cameraMarker;
      const x = this.panX + u * planW;
      const y = this.panY + v * planH;
      const deg = (angleRad * 180) / Math.PI;

      const g = document.createElementNS(ns, 'g');
      g.setAttribute('transform', `translate(${x.toFixed(1)}, ${y.toFixed(1)}) rotate(${deg.toFixed(1)})`);

      // Cono de visión estilo Dalux (64° de apertura)
      const cone = document.createElementNS(ns, 'path');
      cone.setAttribute('d', 'M 0 0 L 58 -34 A 67 67 0 0 1 58 34 Z');
      cone.setAttribute('fill', 'rgba(108, 192, 74, 0.38)');
      cone.setAttribute('stroke', 'rgba(76, 158, 44, 0.55)');
      cone.setAttribute('stroke-width', '1');

      const dot = document.createElementNS(ns, 'circle');
      dot.setAttribute('cx', '0');
      dot.setAttribute('cy', '0');
      dot.setAttribute('r', '7');
      dot.setAttribute('fill', '#6cc04a');
      dot.setAttribute('stroke', '#ffffff');
      dot.setAttribute('stroke-width', '2.5');

      g.append(cone, dot);
      nodes.push(g);
    }

    for (const pin of this.calibrationPins) {
      const x = this.panX + pin.u * planW;
      const y = this.panY + pin.v * planH;
      const g = document.createElementNS(ns, 'g');
      g.setAttribute('transform', `translate(${x.toFixed(1)}, ${y.toFixed(1)})`);

      const c = document.createElementNS(ns, 'circle');
      c.setAttribute('r', '11');
      c.setAttribute('fill', '#d35400');
      c.setAttribute('stroke', '#ffffff');
      c.setAttribute('stroke-width', '2');

      const t = document.createElementNS(ns, 'text');
      t.setAttribute('text-anchor', 'middle');
      t.setAttribute('dominant-baseline', 'central');
      t.setAttribute('fill', '#ffffff');
      t.setAttribute('font-size', '12');
      t.setAttribute('font-weight', '700');
      t.textContent = pin.label;

      g.append(c, t);
      nodes.push(g);
    }

    this.overlay.replaceChildren(...nodes);
  }

  private isInsideUiOverlay(target: EventTarget | null): boolean {
    if (!(target instanceof Element)) return false;
    return Boolean(
      target.closest('#plans-drawer, #calib-banner, #pdf-controls, .plan-floating-bar, button, input, select, a, label'),
    );
  }

  private applyTransform(): void {
    const planW = this.baseWidth * this.fitScale * this.zoom;
    const planH = this.baseHeight * this.fitScale * this.zoom;

    // Capa base: página completa posicionada en (panX, panY) escalada por zoom
    this.baseCanvas.style.transform = `translate3d(${this.panX}px, ${this.panY}px, 0) scale(${this.zoom})`;

    // Capa de detalle: recorte de alta nitidez posicionado en su coordenada normalizada (tileU0, tileV0)
    if (this.hasDetailTile) {
      const scaleFactor = this.zoom / Math.max(0.0001, this.renderedZoom);
      const tx = this.panX + this.tileU0 * planW;
      const ty = this.panY + this.tileV0 * planH;
      this.canvas.style.transform = `translate3d(${tx}px, ${ty}px, 0) scale(${scaleFactor})`;
    }

    this.drawOverlay();
  }

  private isViewportCoveredByTile(): boolean {
    if (!this.hasDetailTile) return false;
    if (Math.abs(this.zoom - this.renderedZoom) / Math.max(0.01, this.renderedZoom) > 0.03) {
      return false;
    }
    const planW = this.baseWidth * this.fitScale * this.zoom;
    const planH = this.baseHeight * this.fitScale * this.zoom;
    if (planW <= 0 || planH <= 0) return true;

    const cw = this.container.clientWidth;
    const ch = this.container.clientHeight;
    const visU0 = Math.max(0, -this.panX / planW);
    const visV0 = Math.max(0, -this.panY / planH);
    const visU1 = Math.min(1, (cw - this.panX) / planW);
    const visV1 = Math.min(1, (ch - this.panY) / planH);
    const eps = 0.002;

    return (
      visU0 >= this.tileU0 - eps &&
      visV0 >= this.tileV0 - eps &&
      visU1 <= this.tileU1 + eps &&
      visV1 <= this.tileV1 + eps
    );
  }

  private scheduleDetailRender(delayMs = 85): void {
    if (this.detailTimer !== null) window.clearTimeout(this.detailTimer);
    this.detailTimer = window.setTimeout(() => {
      this.detailTimer = null;
      void this.renderDetail();
    }, delayMs);
  }

  private centerPlan(): void {
    const w = this.baseWidth * this.fitScale * this.zoom;
    const h = this.baseHeight * this.fitScale * this.zoom;
    this.panX = Math.round((this.container.clientWidth - w) / 2);
    this.panY = Math.round((this.container.clientHeight - h) / 2);
    this.applyTransform();
  }

  private clampPan(): void {
    // Permite arrastrar libremente en todas direcciones dejando siempre al menos 80px del plano visible
    const w = this.baseWidth * this.fitScale * this.zoom;
    const h = this.baseHeight * this.fitScale * this.zoom;
    const cw = this.container.clientWidth;
    const ch = this.container.clientHeight;
    const margin = 80;
    this.panX = Math.max(margin - w, Math.min(cw - margin, this.panX));
    this.panY = Math.max(margin - h, Math.min(ch - margin, this.panY));
  }

  private zoomAt(nextZoom: number, cursorX: number, cursorY: number): void {
    const clamped = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, nextZoom));
    if (Math.abs(clamped - this.zoom) < 0.0005) return;
    const ratio = clamped / this.zoom;
    this.panX = cursorX - (cursorX - this.panX) * ratio;
    this.panY = cursorY - (cursorY - this.panY) * ratio;
    this.zoom = clamped;
    this.clampPan();
    this.applyTransform();

    if (this.document) {
      this.onChange(this.pageNumber, this.document.numPages, this.zoom);
    }
    this.scheduleDetailRender(95);
  }

  private bindInteractions(): void {
    // Rueda del mouse: zoom centrado en el cursor; Shift+rueda o gesto lateral (deltaX sin Ctrl) mueve el plano
    this.container.addEventListener(
      'wheel',
      (e) => {
        if (!this.document || this.canvas.hidden) return;
        if (this.isInsideUiOverlay(e.target)) return;
        e.preventDefault();

        // Shift + rueda: desplazamiento lateral (o vertical si viene en deltaX)
        if (e.shiftKey && !e.ctrlKey) {
          const dx = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
          this.panX -= dx;
          this.clampPan();
          this.applyTransform();
          if (!this.isViewportCoveredByTile()) this.scheduleDetailRender(90);
          return;
        }

        // Scroll horizontal explícito (rueda inclinable o trackpad) sin pinch-zoom (ctrlKey)
        if (!e.ctrlKey && Math.abs(e.deltaX) > Math.abs(e.deltaY) && Math.abs(e.deltaX) > 0) {
          this.panX -= e.deltaX;
          this.panY -= e.deltaY;
          this.clampPan();
          this.applyTransform();
          if (!this.isViewportCoveredByTile()) this.scheduleDetailRender(90);
          return;
        }

        const rect = this.container.getBoundingClientRect();
        const cursorX = e.clientX - rect.left;
        const cursorY = e.clientY - rect.top;

        const factor = Math.exp(-e.deltaY * 0.0024);
        this.zoomAt(this.zoom * factor, cursorX, cursorY);
      },
      { passive: false },
    );

    // Evita autoscroll nativo del navegador al mantener presionada la rueda del ratón (botón central)
    this.container.addEventListener('mousedown', (e) => {
      if (e.button !== 1 || !this.document || this.canvas.hidden) return;
      if (this.isInsideUiOverlay(e.target)) return;
      e.preventDefault();
    });
    this.container.addEventListener('auxclick', (e) => {
      if (e.button !== 1 || !this.document || this.canvas.hidden) return;
      if (this.isInsideUiOverlay(e.target)) return;
      e.preventDefault();
    });

    this.container.style.touchAction = 'none';

    const getPinchMetrics = () => {
      const pts = [...this.activePointers.values()];
      const dx = pts[1].x - pts[0].x;
      const dy = pts[1].y - pts[0].y;
      return {
        dist: Math.max(1, Math.hypot(dx, dy)),
        cx: (pts[0].x + pts[1].x) / 2,
        cy: (pts[0].y + pts[1].y) / 2,
      };
    };

    // Arrastre libre (1 dedo / clic izquierdo o rueda) + pinch-to-zoom táctil (2 dedos)
    this.container.addEventListener('pointerdown', (e) => {
      if ((e.pointerType === 'mouse' && e.button !== 0 && e.button !== 1) || !this.document || this.canvas.hidden) {
        return;
      }
      if (this.isInsideUiOverlay(e.target)) return;
      e.preventDefault();
      this.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      this.container.setPointerCapture(e.pointerId);

      if (this.activePointers.size === 2) {
        this.dragging = false;
        this.wasPinching = true;
        this.dragMoved = true;
        const m = getPinchMetrics();
        const rect = this.container.getBoundingClientRect();
        this.pinchStartDist = m.dist;
        this.pinchStartZoom = this.zoom;
        this.pinchStartCenter = { x: m.cx - rect.left, y: m.cy - rect.top };
        this.pinchStartPan = { x: this.panX, y: this.panY };
        this.container.classList.remove('is-panning');
        return;
      }

      if (this.activePointers.size === 1) {
        this.dragging = true;
        this.dragMoved = false;
        this.wasPinching = false;
        this.dragStartX = e.clientX;
        this.dragStartY = e.clientY;
        this.dragOriginPanX = this.panX;
        this.dragOriginPanY = this.panY;
        this.container.classList.add('is-panning');
      }
    });

    this.container.addEventListener('pointermove', (e) => {
      if (!this.activePointers.has(e.pointerId)) return;
      this.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (this.activePointers.size >= 2 && this.pinchStartDist > 0) {
        const m = getPinchMetrics();
        const rect = this.container.getBoundingClientRect();
        const cx = m.cx - rect.left;
        const cy = m.cy - rect.top;
        const nextZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, this.pinchStartZoom * (m.dist / this.pinchStartDist)));
        const ratio = nextZoom / this.pinchStartZoom;
        this.zoom = nextZoom;
        this.panX = cx - (this.pinchStartCenter.x - this.pinchStartPan.x) * ratio;
        this.panY = cy - (this.pinchStartCenter.y - this.pinchStartPan.y) * ratio;
        this.clampPan();
        this.applyTransform();
        if (this.document) {
          this.onChange(this.pageNumber, this.document.numPages, this.zoom);
        }
        this.scheduleDetailRender(120);
        return;
      }

      if (!this.dragging) return;
      const dx = e.clientX - this.dragStartX;
      const dy = e.clientY - this.dragStartY;
      if (Math.hypot(dx, dy) > 6) this.dragMoved = true;
      this.panX = this.dragOriginPanX + dx;
      this.panY = this.dragOriginPanY + dy;
      this.clampPan();
      this.applyTransform();
      if (!this.isViewportCoveredByTile()) {
        this.scheduleDetailRender(120);
      }
    });

    const stopDrag = (e: PointerEvent) => {
      const hadPointer = this.activePointers.delete(e.pointerId);
      if (this.container.hasPointerCapture(e.pointerId)) {
        this.container.releasePointerCapture(e.pointerId);
      }

      // Al pasar de 2 dedos a 1 dedo, reanudar pan suave sin salto
      if (this.activePointers.size === 1) {
        const [rem] = this.activePointers.values();
        this.dragging = true;
        this.dragStartX = rem.x;
        this.dragStartY = rem.y;
        this.dragOriginPanX = this.panX;
        this.dragOriginPanY = this.panY;
        return;
      }

      const wasDragging = this.dragging;
      this.dragging = false;
      this.container.classList.remove('is-panning');
      const endedPinch = this.wasPinching;
      if (this.activePointers.size === 0) {
        this.wasPinching = false;
        this.pinchStartDist = 0;
      }
      if (!hadPointer && !wasDragging) return;
      if (endedPinch) {
        if (this.detailTimer !== null) {
          window.clearTimeout(this.detailTimer);
          this.detailTimer = null;
        }
        void this.renderDetail();
        return;
      }

      if (this.dragMoved) {
        if (!this.isViewportCoveredByTile()) {
          if (this.detailTimer !== null) {
            window.clearTimeout(this.detailTimer);
            this.detailTimer = null;
          }
          void this.renderDetail();
        }
        return;
      }

      if (!this.dragMoved && (e.pointerType !== 'mouse' || e.button === 0) && this.document) {
        // Doble toque táctil para volver a ajustar a pantalla
        if (e.pointerType === 'touch') {
          const now = Date.now();
          if (
            now - this.lastTapTime < 300 &&
            Math.hypot(e.clientX - this.lastTapPos.x, e.clientY - this.lastTapPos.y) < 32
          ) {
            this.lastTapTime = 0;
            void this.resetZoom();
            return;
          }
          this.lastTapTime = now;
          this.lastTapPos = { x: e.clientX, y: e.clientY };
        }
        if (this.clickHandler) {
          const rect = this.container.getBoundingClientRect();
          const planW = this.baseWidth * this.fitScale * this.zoom;
          const planH = this.baseHeight * this.fitScale * this.zoom;
          if (planW > 0 && planH > 0) {
            const u = (e.clientX - rect.left - this.panX) / planW;
            const v = (e.clientY - rect.top - this.panY) / planH;
            if (u >= 0 && u <= 1 && v >= 0 && v <= 1) {
              this.clickHandler(u, v, e);
            }
          }
        }
      }
    };
    this.container.addEventListener('pointerup', stopDrag);
    this.container.addEventListener('pointercancel', stopDrag);

    // Doble clic vuelve a encajar el plano centrado
    this.container.addEventListener('dblclick', (e) => {
      if (!this.document || this.canvas.hidden) return;
      if (this.isInsideUiOverlay(e.target)) return;
      void this.resetZoom();
    });

    // Reajustar al cambiar tamaño del panel (ej. Dividir <-> Solo Plano)
    const ro = new ResizeObserver(() => {
      if (!this.document || this.canvas.hidden) return;
      const w = this.container.clientWidth;
      const h = this.container.clientHeight;
      if (w < 40 || h < 40) return;
      if (Math.abs(w - this.lastContainerW) < 4 && Math.abs(h - this.lastContainerH) < 4) return;
      if (this.resizeTimer !== null) window.clearTimeout(this.resizeTimer);
      this.resizeTimer = window.setTimeout(() => {
        this.resizeTimer = null;
        void this.renderFull(true);
      }, 120);
    });
    ro.observe(this.container);
  }

  async open(file: File): Promise<number> {
    this.cancelRenders();
    this.currentPage = null;
    await this.document?.cleanup();
    this.document = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
    this.pageNumber = 1;
    this.zoom = 1;
    this.hasDetailTile = false;
    this.baseCanvas.hidden = false;
    this.container.classList.add('has-pdf');
    await this.renderFull(true);
    return this.document.numPages;
  }

  async changePage(delta: number): Promise<void> {
    if (!this.document) return;
    this.pageNumber = Math.max(1, Math.min(this.document.numPages, this.pageNumber + delta));
    this.currentPage = null;
    this.zoom = 1;
    this.hasDetailTile = false;
    await this.renderFull(true);
  }

  async changeZoom(factor: number): Promise<void> {
    if (!this.document) return;
    const cx = this.container.clientWidth / 2;
    const cy = this.container.clientHeight / 2;
    this.zoomAt(this.zoom * factor, cx, cy);
  }

  async resetZoom(): Promise<void> {
    if (!this.document) return;
    this.zoom = 1;
    await this.renderFull(true);
  }

  private cancelRenders(): void {
    if (this.detailTimer !== null) {
      window.clearTimeout(this.detailTimer);
      this.detailTimer = null;
    }
    this.detailRenderTask?.cancel();
    this.detailRenderTask = null;
    this.baseRenderTask?.cancel();
    this.baseRenderTask = null;
  }

  private async ensurePage(): Promise<PDFPageProxy | null> {
    if (!this.document) return null;
    if (this.currentPage && this.currentPage.pageNumber === this.pageNumber) {
      return this.currentPage;
    }
    this.currentPage = await this.document.getPage(this.pageNumber);
    return this.currentPage;
  }

  private async renderFull(recomputeFit: boolean): Promise<void> {
    const page = await this.ensurePage();
    if (!page || !this.document) return;

    const base = page.getViewport({ scale: 1 });
    this.baseWidth = base.width;
    this.baseHeight = base.height;

    if (recomputeFit) {
      const availW = Math.max(200, this.container.clientWidth - 24);
      const availH = Math.max(200, this.container.clientHeight - 24);
      this.lastContainerW = this.container.clientWidth;
      this.lastContainerH = this.container.clientHeight;
      this.fitScale = Math.max(0.15, Math.min(availW / base.width, availH / base.height));
      this.centerPlan();
    }

    await this.renderBaseLayer(page);
    await this.renderDetail();
  }

  private async renderBaseLayer(page: PDFPageProxy): Promise<void> {
    this.baseRenderTask?.cancel();
    const cssW = this.baseWidth * this.fitScale;
    const cssH = this.baseHeight * this.fitScale;
    const mobile = isTouchCompactDevice();
    const maxPixels = mobile ? MAX_BASE_PIXELS_MOBILE : MAX_BASE_PIXELS_DESKTOP;
    const maxDim = mobile ? 2560 : 3072;
    const desiredRatio = Math.min(Math.max(window.devicePixelRatio || 1, 1.5), 2);
    const maxByArea = Math.sqrt(maxPixels / Math.max(1, cssW * cssH));
    const maxByDim = maxDim / Math.max(1, cssW, cssH);
    const ratio = Math.max(0.5, Math.min(desiredRatio, maxByArea, maxByDim));

    const viewport = page.getViewport({ scale: this.fitScale });
    const offscreen = document.createElement('canvas');
    offscreen.width = Math.max(1, Math.round(viewport.width * ratio));
    offscreen.height = Math.max(1, Math.round(viewport.height * ratio));
    const offCtx = offscreen.getContext('2d');
    if (!offCtx) return;
    offCtx.imageSmoothingEnabled = true;
    offCtx.imageSmoothingQuality = 'high';

    const task = page.render({
      canvas: offscreen,
      canvasContext: offCtx,
      viewport,
      transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0],
    });
    this.baseRenderTask = task;
    try {
      await task.promise;
    } catch (error) {
      if (error instanceof Error && error.name === 'RenderingCancelledException') return;
      throw error;
    }
    if (this.baseRenderTask !== task) return;
    this.baseRenderTask = null;

    this.baseCanvas.width = offscreen.width;
    this.baseCanvas.height = offscreen.height;
    this.baseCanvas.style.width = `${cssW}px`;
    this.baseCanvas.style.height = `${cssH}px`;
    const ctx = this.baseCanvas.getContext('2d');
    if (ctx) ctx.drawImage(offscreen, 0, 0);
    this.applyTransform();
  }

  private async renderDetail(): Promise<void> {
    const page = await this.ensurePage();
    if (!page || !this.document) return;

    this.detailRenderTask?.cancel();
    const seq = ++this.renderSeq;

    const targetZoom = this.zoom;
    const cssScale = this.fitScale * targetZoom;
    const viewport = page.getViewport({ scale: cssScale });
    const planW = viewport.width;
    const planH = viewport.height;
    const cw = Math.max(1, this.container.clientWidth);
    const ch = Math.max(1, this.container.clientHeight);

    // Recortar al área visible + margen overscan para mantener nitidez vectorial a cualquier zoom (hasta 4000%)
    const overscanX = cw * OVERSCAN_RATIO;
    const overscanY = ch * OVERSCAN_RATIO;
    const cropLeft = Math.max(0, Math.floor(-this.panX - overscanX));
    const cropTop = Math.max(0, Math.floor(-this.panY - overscanY));
    const cropRight = Math.min(Math.ceil(planW), Math.ceil(cw - this.panX + overscanX));
    const cropBottom = Math.min(Math.ceil(planH), Math.ceil(ch - this.panY + overscanY));
    const cropW = Math.max(1, cropRight - cropLeft);
    const cropH = Math.max(1, cropBottom - cropTop);

    const mobile = isTouchCompactDevice();
    const maxPixels = mobile ? MAX_DETAIL_PIXELS_MOBILE : MAX_DETAIL_PIXELS_DESKTOP;
    const maxDim = mobile ? MAX_CANVAS_DIM_MOBILE : MAX_CANVAS_DIM_DESKTOP;
    const nativeDpr = window.devicePixelRatio || 1;
    const desiredRatio = Math.min(Math.max(nativeDpr, 1.5), mobile ? 2.75 : 3);
    const maxByArea = Math.sqrt(maxPixels / Math.max(1, cropW * cropH));
    const maxByDim = maxDim / Math.max(1, cropW, cropH);
    const ratio = Math.max(1, Math.min(desiredRatio, maxByArea, maxByDim));

    const offscreen = document.createElement('canvas');
    offscreen.width = Math.max(1, Math.round(cropW * ratio));
    offscreen.height = Math.max(1, Math.round(cropH * ratio));
    const offCtx = offscreen.getContext('2d');
    if (!offCtx) throw new Error('El navegador no pudo dibujar el plano.');
    offCtx.imageSmoothingEnabled = true;
    offCtx.imageSmoothingQuality = 'high';

    const task = page.render({
      canvas: offscreen,
      canvasContext: offCtx,
      viewport,
      transform: [ratio, 0, 0, ratio, -cropLeft * ratio, -cropTop * ratio],
    });
    this.detailRenderTask = task;
    try {
      await task.promise;
    } catch (error) {
      if (error instanceof Error && error.name === 'RenderingCancelledException') return;
      throw error;
    }
    if (seq !== this.renderSeq) return;
    this.detailRenderTask = null;

    this.canvas.width = offscreen.width;
    this.canvas.height = offscreen.height;
    this.canvas.style.width = `${cropW}px`;
    this.canvas.style.height = `${cropH}px`;
    const ctx = this.canvas.getContext('2d');
    if (ctx) ctx.drawImage(offscreen, 0, 0);

    this.renderedZoom = targetZoom;
    this.tileU0 = cropLeft / Math.max(1, planW);
    this.tileV0 = cropTop / Math.max(1, planH);
    this.tileU1 = (cropLeft + cropW) / Math.max(1, planW);
    this.tileV1 = (cropTop + cropH) / Math.max(1, planH);
    this.hasDetailTile = true;

    this.clampPan();
    this.applyTransform();
    this.onChange(this.pageNumber, this.document.numPages, this.zoom);
  }
}
