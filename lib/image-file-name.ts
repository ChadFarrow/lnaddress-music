import fs from 'fs';
import path from 'path';

// Accept only known image file names for a route that serves files from one
// folder: a plain name (letters, digits, '.', '_' and '-', no leading dot, no
// folder part) with an image extension.
export const IMAGE_FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.(png|jpe?g|gif|webp)$/i;

export const IMAGE_CONTENT_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};

export function isImageFileName(name: unknown): name is string {
  return (
    typeof name === 'string' &&
    IMAGE_FILE_NAME.test(name) &&
    path.basename(name) === name &&
    !name.includes('..')
  );
}

/**
 * The real path of the image `name` in `dir`, or null when the name is not a
 * known image file name, the file is missing or not a regular file, or its
 * real path (after links) is not inside the real `dir`.
 */
export function resolveImageFile(dir: string, name: unknown): string | null {
  if (!isImageFileName(name)) return null;
  try {
    const realDir = fs.realpathSync(dir);
    const realFile = fs.realpathSync(path.join(realDir, name));
    if (!realFile.startsWith(realDir + path.sep)) return null;
    if (!fs.statSync(realFile).isFile()) return null;
    return realFile;
  } catch {
    return null;
  }
}
