import { Camera, CameraResultType, CameraSource } from '@capacitor/camera';
import { isNativeApp } from './platform';

const DEFAULT_MAX_DIM = 1600;
const DEFAULT_QUALITY = 0.82;

export async function compressImageFile(
  input: File | Blob,
  filenameHint = 'foto.jpg',
  maxDim = DEFAULT_MAX_DIM,
  quality = DEFAULT_QUALITY,
): Promise<File> {
  const mime = input.type || 'image/jpeg';
  if (!mime.startsWith('image/')) {
    return input instanceof File ? input : new File([input], filenameHint, { type: mime });
  }

  const baseName = (input instanceof File ? input.name : filenameHint).replace(/\.[^.]+$/, '') || 'foto';

  try {
    const objectUrl = URL.createObjectURL(input);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('No se pudo leer la imagen.'));
        el.src = objectUrl;
      });

      const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
      const width = Math.max(1, Math.round(img.naturalWidth * scale));
      const height = Math.max(1, Math.round(img.naturalHeight * scale));

      // Si ya es pequeña y JPEG liviano, no recomprimir
      if (scale === 1 && input.size <= 350 * 1024 && mime === 'image/jpeg') {
        return input instanceof File ? input : new File([input], `${baseName}.jpg`, { type: 'image/jpeg' });
      }

      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        return input instanceof File ? input : new File([input], `${baseName}.jpg`, { type: mime });
      }
      ctx.drawImage(img, 0, 0, width, height);

      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob((b) => resolve(b), 'image/jpeg', quality),
      );
      if (!blob) {
        return input instanceof File ? input : new File([input], `${baseName}.jpg`, { type: mime });
      }
      return new File([blob], `${baseName}.jpg`, { type: 'image/jpeg' });
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  } catch {
    return input instanceof File ? input : new File([input], `${baseName}.jpg`, { type: mime });
  }
}

export async function capturePhoto(source: 'camera' | 'gallery'): Promise<File | null> {
  if (isNativeApp()) {
    try {
      const photo = await Camera.getPhoto({
        source: source === 'camera' ? CameraSource.Camera : CameraSource.Photos,
        resultType: CameraResultType.Uri,
        quality: 85,
        width: DEFAULT_MAX_DIM,
        correctOrientation: true,
      });
      if (!photo.webPath) return null;
      const res = await fetch(photo.webPath);
      if (!res.ok) return null;
      const blob = await res.blob();
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      return await compressImageFile(blob, `obra-${stamp}.jpg`);
    } catch (err) {
      // Cancelación del usuario en diálogo de cámara no es un error
      const msg = err instanceof Error ? err.message.toLowerCase() : '';
      if (msg.includes('cancel') || msg.includes('no image')) return null;
      throw err;
    }
  }

  return new Promise<File | null>((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    if (source === 'camera') input.setAttribute('capture', 'environment');
    input.style.display = 'none';
    document.body.append(input);

    const cleanup = () => input.remove();

    input.addEventListener('change', async () => {
      const file = input.files?.[0];
      cleanup();
      if (!file) {
        resolve(null);
        return;
      }
      resolve(await compressImageFile(file, file.name));
    });
    input.addEventListener('cancel', () => {
      cleanup();
      resolve(null);
    });
    input.click();
  });
}
