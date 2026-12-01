import { Capacitor } from '@capacitor/core';
import { Directory, Filesystem } from '@capacitor/filesystem';
import type { ProjectDocument } from '../api';
import { offlineDb } from './db';
import { getApiUrl, getAuthToken, getServerUrl, isNativeApp } from './platform';

const MIME_BY_FORMAT: Record<ProjectDocument['format'], string> = {
  ifc: 'application/octet-stream',
  pdf: 'application/pdf',
  dwg: 'application/acad',
  dxf: 'application/dxf',
};

export function mimeForFormat(format: ProjectDocument['format']): string {
  return MIME_BY_FORMAT[format] ?? 'application/octet-stream';
}

export function buildRevisionLocalPath(projectId: string, revisionId: string, format: string): string {
  return `visor-offline/projects/${projectId}/${revisionId}.${format}`;
}

export function buildOutboxPhotoLocalPath(clientId: string, ext: string): string {
  const safeExt = ext.replace(/[^a-z0-9]/gi, '').toLowerCase() || 'jpg';
  return `visor-offline/outbox/${clientId}.${safeExt}`;
}

function parentDir(relPath: string): string {
  const idx = relPath.lastIndexOf('/');
  return idx > 0 ? relPath.slice(0, idx) : '';
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('No se pudo codificar el archivo.'));
    reader.onload = () => {
      const result = String(reader.result ?? '');
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.readAsDataURL(blob);
  });
}

export async function downloadUrlToLocalFile(opts: {
  apiPath: string;
  localPath: string;
  mimeType: string;
  expectedSizeBytes?: number;
  signal?: AbortSignal;
  onProgress?: (loadedBytes: number, totalBytes: number) => void;
}): Promise<{ sizeBytes: number }> {
  const url = getApiUrl(opts.apiPath);
  const token = getAuthToken();
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;

  if (isNativeApp()) {
    const dir = parentDir(opts.localPath);
    if (dir) {
      await Filesystem.mkdir({ path: dir, directory: Directory.Data, recursive: true }).catch(() => {});
    }
    const tmpPath = `${opts.localPath}.tmp`;
    let progressHandle: { remove: () => Promise<void> } | null = null;
    if (opts.onProgress) {
      progressHandle = await Filesystem.addListener('progress', (ev) => {
        if (ev.url === url) {
          opts.onProgress?.(ev.bytes, ev.contentLength || opts.expectedSizeBytes || ev.bytes);
        }
      });
    }

    try {
      await Filesystem.downloadFile({
        url,
        path: tmpPath,
        directory: Directory.Data,
        headers,
        progress: Boolean(opts.onProgress),
      });

      if (opts.signal?.aborted) {
        await Filesystem.deleteFile({ path: tmpPath, directory: Directory.Data }).catch(() => {});
        throw new DOMException('Descarga cancelada', 'AbortError');
      }

      await Filesystem.rename({
        from: tmpPath,
        to: opts.localPath,
        directory: Directory.Data,
        toDirectory: Directory.Data,
      });

      const stat = await Filesystem.stat({ path: opts.localPath, directory: Directory.Data });
      return { sizeBytes: stat.size || opts.expectedSizeBytes || 0 };
    } catch (err) {
      await Filesystem.deleteFile({ path: tmpPath, directory: Directory.Data }).catch(() => {});
      throw err;
    } finally {
      await progressHandle?.remove().catch(() => {});
    }
  }

  const res = await fetch(url, {
    credentials: getServerUrl() ? 'omit' : 'same-origin',
    headers,
    signal: opts.signal,
  });
  if (!res.ok) {
    throw new Error(`No se pudo descargar el archivo (HTTP ${res.status}).`);
  }
  const contentLength = Number(res.headers.get('content-length') || opts.expectedSizeBytes || 0);
  let blob: Blob;
  if (res.body && opts.onProgress) {
    const reader = res.body.getReader();
    const chunks: BlobPart[] = [];
    let received = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        received += value.byteLength;
        opts.onProgress(received, contentLength || received);
      }
    }
    blob = new Blob(chunks, { type: opts.mimeType });
  } else {
    blob = await res.blob();
    opts.onProgress?.(blob.size, contentLength || blob.size);
  }

  await offlineDb.putBlob({
    key: opts.localPath,
    blob,
    mimeType: opts.mimeType,
    sizeBytes: blob.size,
    updatedAt: new Date().toISOString(),
  });
  return { sizeBytes: blob.size };
}

export async function saveBinaryBlobToLocal(
  localPath: string,
  blob: Blob,
  mimeType: string,
): Promise<{ sizeBytes: number }> {
  if (isNativeApp()) {
    const dir = parentDir(localPath);
    if (dir) {
      await Filesystem.mkdir({ path: dir, directory: Directory.Data, recursive: true }).catch(() => {});
    }
    const data = await blobToBase64(blob);
    await Filesystem.writeFile({
      path: localPath,
      directory: Directory.Data,
      data,
    });
    return { sizeBytes: blob.size };
  }

  await offlineDb.putBlob({
    key: localPath,
    blob,
    mimeType,
    sizeBytes: blob.size,
    updatedAt: new Date().toISOString(),
  });
  return { sizeBytes: blob.size };
}

export async function localFileExists(localPath: string): Promise<boolean> {
  if (isNativeApp()) {
    try {
      await Filesystem.stat({ path: localPath, directory: Directory.Data });
      return true;
    } catch {
      return false;
    }
  }
  const rec = await offlineDb.getBlob(localPath);
  return rec !== null;
}

export async function readLocalFileAsFile(
  localPath: string,
  filename: string,
  mimeType: string,
): Promise<File | null> {
  if (isNativeApp()) {
    try {
      const { uri } = await Filesystem.getUri({ path: localPath, directory: Directory.Data });
      const res = await fetch(Capacitor.convertFileSrc(uri));
      if (!res.ok) return null;
      const blob = await res.blob();
      return new File([blob], filename, { type: mimeType || blob.type || 'application/octet-stream' });
    } catch {
      return null;
    }
  }
  const rec = await offlineDb.getBlob(localPath);
  if (!rec) return null;
  return new File([rec.blob], filename, { type: mimeType || rec.mimeType });
}

export async function getLocalFileDisplayUrl(localPath: string, mimeType: string): Promise<string | null> {
  if (isNativeApp()) {
    try {
      const { uri } = await Filesystem.getUri({ path: localPath, directory: Directory.Data });
      return Capacitor.convertFileSrc(uri);
    } catch {
      return null;
    }
  }
  const rec = await offlineDb.getBlob(localPath);
  if (!rec) return null;
  return URL.createObjectURL(new Blob([rec.blob], { type: mimeType || rec.mimeType }));
}

export async function deleteLocalFile(localPath: string): Promise<void> {
  if (isNativeApp()) {
    await Filesystem.deleteFile({ path: localPath, directory: Directory.Data }).catch(() => {});
  } else {
    await offlineDb.deleteBlob(localPath);
  }
}
