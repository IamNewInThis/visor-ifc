import { AcApDocManager, AcEdOpenMode } from '@mlightcad/cad-simple-viewer';
import { AcDbDatabaseConverterManager, AcDbFileType } from '@mlightcad/data-model';
import { AcDbLibreDwgConverter } from '@mlightcad/libredwg-converter';

export class CadViewer {
  private initialized = false;

  constructor(private readonly container: HTMLElement) {}

  async open(file: File): Promise<void> {
    if (!this.initialized) {
      const mtextRender = new URL('cad/mtext-renderer-worker.js', document.baseURI).href;
      const dwgParser = new URL('cad/libredwg-parser-worker.js', document.baseURI).href;
      AcDbDatabaseConverterManager.instance.register(
        AcDbFileType.DWG,
        new AcDbLibreDwgConverter({ convertByEntityType: false, useWorker: true, parserWorkerUrl: dwgParser }),
      );
      const ready = await AcApDocManager.checkWebworkerReadiness({ mtextRender, dwgParser });
      if (!ready) throw new Error('No se pudieron cargar los componentes locales de DWG/DXF.');
      AcApDocManager.createInstance({
        container: this.container,
        autoResize: true,
        baseUrl: new URL('cad-data/', document.baseURI).href,
        webworkerFileUrls: { mtextRender, dwgParser },
        useMainThreadDraw: true,
        disableExport: true,
      });
      this.initialized = true;
    }
    const manager = AcApDocManager.instance;
    await manager.closeDocument();
    const opened = await manager.openDocument(file.name, await file.arrayBuffer(), {
      mode: AcEdOpenMode.Read,
      progressiveRendering: true,
    });
    if (!opened) throw new Error('No se pudo abrir el plano CAD.');
  }
}
