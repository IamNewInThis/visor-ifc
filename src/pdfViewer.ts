import * as pdfjs from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist';

pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

const MIN_ZOOM = 0.25;
const MAX_ZOOM = 12;
// Tope seguro de píxeles de canvas: en móvil evita cierres GPU/RAM en Android gama media
const MAX_CANVAS_PIXELS_DESKTOP = 24_000_000;
const MAX_CANVAS_PIXELS_MOBILE = 8_000_000;

function isTouchCompactDevice(): boolean {
  return typeof window !== 'undefined' && (window.innerWidth <= 820 || navigator.maxTouchPoints > 0);
}

export class PdfViewer {
  private document: PDFDocumentProxy | null = null;
  private renderTask: RenderTask | null = null;
  private pageNumber = 1;
  private zoom = 1;
  private renderedZoom = 1;
  private baseWidth = 1;
  private baseHeight = 1;
  private fitScale = 1;
  // Cámara 2D libre (posición de la esquina superior izquierda del plano respecto a #plan-area)
  private panX = 0;
  private panY = 0;
  private wheelTimer: number | null = null;
  private resizeTimer: number | null = null;
  private dragging = false;
  private dragStartX = 0;
  private dragStartY = 0;
  private dragOriginPanX = 0;
  private dragOriginPanY = 0;
  private lastContainerW = 0;
  private lastContainerH = 0;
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
    return Boolean(target.closest('#plans-drawer, button, input, select, a, label'));
  }

  private applyTransform(): void {
    const scaleFactor = this.zoom / Math.max(0.0001, this.renderedZoom);
    this.canvas.style.transform = `translate3d(${this.panX}px, ${this.panY}px, 0) scale(${scaleFactor})`;
    this.drawOverlay();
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

    if (this.wheelTimer !== null) window.clearTimeout(this.wheelTimer);
    this.wheelTimer = window.setTimeout(() => {
      this.wheelTimer = null;
      void this.render(false);
    }, 110);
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
          return;
        }

        // Scroll horizontal explícito (rueda inclinable o trackpad) sin pinch-zoom (ctrlKey)
        if (!e.ctrlKey && Math.abs(e.deltaX) > Math.abs(e.deltaY) && Math.abs(e.deltaX) > 0) {
          this.panX -= e.deltaX;
          this.panY -= e.deltaY;
          this.clampPan();
          this.applyTransform();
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
        if (this.wheelTimer !== null) window.clearTimeout(this.wheelTimer);
        this.wheelTimer = window.setTimeout(() => {
          this.wheelTimer = null;
          void this.render(false);
        }, 140);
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
        void this.render(false);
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
        void this.render(true);
      }, 120);
    });
    ro.observe(this.container);
  }

  async open(file: File): Promise<number> {
    this.renderTask?.cancel();
    await this.document?.cleanup();
    this.document = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
    this.pageNumber = 1;
    this.zoom = 1;
    this.container.classList.add('has-pdf');
    await this.render(true);
    return this.document.numPages;
  }

  async changePage(delta: number): Promise<void> {
    if (!this.document) return;
    this.pageNumber = Math.max(1, Math.min(this.document.numPages, this.pageNumber + delta));
    this.zoom = 1;
    await this.render(true);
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
    await this.render(true);
  }

  private async render(recomputeFit: boolean): Promise<void> {
    if (!this.document) return;
    this.renderTask?.cancel();
    const page = await this.document.getPage(this.pageNumber);
    const base = page.getViewport({ scale: 1 });
    this.baseWidth = base.width;
    this.baseHeight = base.height;

    if (recomputeFit) {
      const availW = Math.max(200, this.container.clientWidth - 36);
      const availH = Math.max(200, this.container.clientHeight - 36);
      this.lastContainerW = this.container.clientWidth;
      this.lastContainerH = this.container.clientHeight;
      this.fitScale = Math.max(0.15, Math.min(availW / base.width, availH / base.height));
    }

    const targetZoom = this.zoom;
    const cssScale = this.fitScale * targetZoom;
    const viewport = page.getViewport({ scale: cssScale });

    // Máxima nitidez respetando devicePixelRatio y el límite seguro de píxeles del canvas
    const mobile = isTouchCompactDevice();
    const maxPixels = mobile ? MAX_CANVAS_PIXELS_MOBILE : MAX_CANVAS_PIXELS_DESKTOP;
    const desiredRatio = Math.min(window.devicePixelRatio || 1, mobile ? 1.75 : 2.5);
    const maxRatioByArea = Math.sqrt(maxPixels / Math.max(1, viewport.width * viewport.height));
    const ratio = Math.max(1, Math.min(desiredRatio, maxRatioByArea));

    // Renderizar sobre canvas temporal para evitar parpadeo mientras dibuja PDF.js
    const offscreen = document.createElement('canvas');
    offscreen.width = Math.max(1, Math.floor(viewport.width * ratio));
    offscreen.height = Math.max(1, Math.floor(viewport.height * ratio));
    const offCtx = offscreen.getContext('2d');
    if (!offCtx) throw new Error('El navegador no pudo dibujar el plano.');
    offCtx.imageSmoothingEnabled = true;
    offCtx.imageSmoothingQuality = 'high';

    this.renderTask = page.render({
      canvas: offscreen,
      canvasContext: offCtx,
      viewport,
      transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0],
    });
    try {
      await this.renderTask.promise;
    } catch (error) {
      if (error instanceof Error && error.name === 'RenderingCancelledException') return;
      throw error;
    }

    this.canvas.width = offscreen.width;
    this.canvas.height = offscreen.height;
    this.canvas.style.width = `${viewport.width}px`;
    this.canvas.style.height = `${viewport.height}px`;
    const ctx = this.canvas.getContext('2d');
    if (ctx) ctx.drawImage(offscreen, 0, 0);

    this.renderedZoom = targetZoom;
    if (recomputeFit) {
      this.centerPlan();
    } else {
      this.clampPan();
      this.applyTransform();
    }
    this.onChange(this.pageNumber, this.document.numPages, this.zoom);
  }
}
