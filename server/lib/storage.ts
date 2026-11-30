import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../db/index';

const UPLOADS_ROOT = path.join(DATA_DIR, 'uploads');
fs.mkdirSync(UPLOADS_ROOT, { recursive: true });

export interface StoredFile {
  storageKey: string;
  sizeBytes: number;
  sha256: string;
}

export function saveBufferToStorage(projectId: string, originalFilename: string, buffer: Buffer): StoredFile {
  const safeProject = projectId.replace(/[^a-zA-Z0-9_-]/g, '');
  const ext = path.extname(originalFilename).toLowerCase().replace(/[^a-z0-9.]/g, '') || '.bin';
  const fileId = crypto.randomUUID();
  const relDir = safeProject || 'general';
  const absDir = path.join(UPLOADS_ROOT, relDir);
  fs.mkdirSync(absDir, { recursive: true });

  const storageKey = `${relDir}/${fileId}${ext}`;
  const absPath = path.join(UPLOADS_ROOT, storageKey);
  fs.writeFileSync(absPath, buffer);

  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
  return { storageKey, sizeBytes: buffer.byteLength, sha256 };
}

export function resolveStoragePath(storageKey: string): string | null {
  const resolved = path.resolve(UPLOADS_ROOT, storageKey);
  if (!resolved.startsWith(UPLOADS_ROOT + path.sep)) return null;
  if (!fs.existsSync(resolved)) return null;
  return resolved;
}
