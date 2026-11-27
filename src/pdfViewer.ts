import * as pdfjs from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist';

pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export class PdfViewer {
  private document: PDFDocumentProxy | null = null;
  private renderTask: RenderTask | null = null;
  private pageNumber = 1;
  private zoom = 1;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly container: HTMLElement,
    private readonly onChange: (page: number, pages: number, zoom: number) => void,
  ) {}

  async open(file: File): Promise<number> {
    this.renderTask?.cancel();
    await this.document?.cleanup();
    this.document = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
    this.pageNumber = 1;
    this.zoom = 1;
    await this.render();
    return this.document.numPages;
  }

  async changePage(delta: number): Promise<void> {
    if (!this.document) return;
    this.pageNumber = Math.max(1, Math.min(this.document.numPages, this.pageNumber + delta));
    await this.render();
  }

  async changeZoom(factor: number): Promise<void> {
    if (!this.document) return;
    this.zoom = Math.max(0.5, Math.min(3, this.zoom * factor));
    await this.render();
  }

  private async render(): Promise<void> {
    if (!this.document) return;
    this.renderTask?.cancel();
    const page = await this.document.getPage(this.pageNumber);
    const base = page.getViewport({ scale: 1 });
    const fit = Math.min(1.5, Math.max(0.2, (this.container.clientWidth - 44) / base.width));
    const viewport = page.getViewport({ scale: fit * this.zoom });
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.floor(viewport.width * ratio);
    this.canvas.height = Math.floor(viewport.height * ratio);
    this.canvas.style.width = `${viewport.width}px`;
    this.canvas.style.height = `${viewport.height}px`;
    const context = this.canvas.getContext('2d');
    if (!context) throw new Error('El navegador no pudo dibujar el plano.');
    this.renderTask = page.render({
      canvas: this.canvas,
      canvasContext: context,
      viewport,
      transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0],
    });
    try {
      await this.renderTask.promise;
    } catch (error) {
      if (!(error instanceof Error && error.name === 'RenderingCancelledException')) throw error;
    }
    this.onChange(this.pageNumber, this.document.numPages, this.zoom);
  }
}
