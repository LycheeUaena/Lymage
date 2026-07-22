/**
 * Natural sort key generation and image file filtering utilities.
 *
 * Natural sort ensures "2.jpg" comes before "10.jpg" by zero-padding
 * numeric segments in filenames. These keys are stored in the database
 * so SQL ORDER BY gives correct natural ordering without runtime parsing.
 */

/**
 * Supported image extensions (case-insensitive).
 * Ordered roughly by expected frequency for readability.
 */
export const IMAGE_EXTENSIONS = new Set([
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.gif',
  '.bmp',
  '.tiff',
  '.tif',
  '.avif',
  '.heic',
  '.heif',
]);

export const VIDEO_EXTENSIONS = new Set([
  '.mp4',
  '.mov',
  '.m4v',
  '.mkv',
  '.avi',
  '.webm',
  '.wmv',
  '.flv',
  '.mpeg',
  '.mpg',
  '.ts',
  '.m2ts',
]);

export type DiscoveredMediaType = 'image' | 'video';

/**
 * Directories that should always be skipped during scanning.
 */
const SKIP_DIRS = new Set([
  '.git',
  '.svn',
  '.hg',
  'node_modules',
  '__pycache__',
  '$recycle.bin',
  'system volume information',
  'lost+found',
]);

/**
 * Check if a filename has a supported image extension (case-insensitive).
 */
export function isImageFile(filename: string): boolean {
  return classifyMediaFile(filename, false) === 'image';
}

export function classifyMediaFile(
  filename: string,
  scanVideos: boolean,
): DiscoveredMediaType | null {
  const extension = getExtension(filename).toLowerCase();
  if (IMAGE_EXTENSIONS.has(extension)) return 'image';
  if (scanVideos && VIDEO_EXTENSIONS.has(extension)) return 'video';
  return null;
}

/**
 * Check if a directory/file name should be skipped during scanning.
 * Skips hidden files (dot-prefixed), system directories, etc.
 */
export function shouldSkipPath(name: string): boolean {
  const lowerName = name.toLowerCase();
  // Hidden files/directories (Unix dotfiles, Windows hidden marker)
  if (name.startsWith('.')) return true;

  // Known system directories
  if (SKIP_DIRS.has(lowerName)) return true;

  // Temporary files
  if (lowerName.endsWith('.tmp') || lowerName.endsWith('.temp')) return true;

  return false;
}

/**
 * Create a natural sort key from a filename.
 *
 * Strategy: Split the filename into segments alternating between
 * non-numeric and numeric parts. Zero-pad numeric parts to 10 digits
 * so lexicographic ordering matches numeric ordering.
 *
 * Examples:
 *   "2.jpg"        → "0000000002.jpg"
 *   "10.jpg"       → "0000000010.jpg"
 *   "photo 2.jpg"  → "photo 0000000002.jpg"
 *   "photo 10.jpg" → "photo 0000000010.jpg"
 *   "img1-2.jpg"   → "img0000000001-0000000002.jpg"
 */
export function createSortKey(filename: string): string {
  // Remove extension for processing, we'll append it back at the end
  const ext = getExtension(filename);
  const baseName = ext ? filename.slice(0, -ext.length) : filename;

  // Split into segments of digits and non-digits
  const segments = baseName.split(/(\d+)/);
  const padded = segments.map((seg, i) => {
    // Odd indices are numeric (even indices are non-numeric)
    if (i % 2 === 1) {
      // Numeric segment — zero-pad to 10 digits
      return seg.padStart(10, '0');
    }
    return seg;
  });

  return padded.join('') + ext;
}

/**
 * Extract the extension (including dot) from a filename, or empty string.
 */
function getExtension(filename: string): string {
  const dot = filename.lastIndexOf('.');
  if (dot === -1) return '';
  // Handle filenames like ".hidden" (no extension)
  return dot === 0 ? '' : filename.slice(dot);
}
