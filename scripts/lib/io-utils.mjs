import {createHash} from 'node:crypto';
import {existsSync, readFileSync, statSync} from 'node:fs';
import path from 'node:path';

/**
 * Compute the lowercase hex SHA-256 digest of a Buffer or string.
 */
export function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

/**
 * Convert a platform-specific path string to POSIX forward slashes.
 */
export function posix(file) {
  return String(file).split(path.sep).join('/');
}

/**
 * Read and parse a UTF-8 JSON file, stripping an optional UTF-8 BOM.
 * Pass maxBytes to reject unexpectedly large files before reading.
 */
export function readJson(file, {maxBytes} = {}) {
  if (maxBytes !== undefined && statSync(file).size > maxBytes) {
    throw Error(`File exceeds ${maxBytes} bytes: ${file}`);
  }
  return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
}

/**
 * Verify a {file, sha256} reference relative to baseDir without throwing.
 * Returns {ok: true, abs, sha256} or {ok: false, reason, ...}.
 */
export function checkPin(baseDir, ref, label) {
  if (!ref || typeof ref !== 'object' || typeof ref.file !== 'string' || !/^[a-f0-9]{64}$/.test(ref.sha256 ?? '')) {
    return {ok: false, reason: `${label} is missing a valid {file, sha256} reference.`};
  }
  const abs = path.resolve(baseDir, ref.file);
  if (!existsSync(abs)) {
    return {ok: false, reason: `${label} file ${ref.file} does not exist.`};
  }
  const actual = sha256(readFileSync(abs));
  if (actual !== ref.sha256) {
    return {
      ok: false,
      stale: true,
      actual,
      expected: ref.sha256,
      abs,
      reason: `${label} digest mismatch (${ref.file} changed after receipt was signed).`,
    };
  }
  return {ok: true, abs, sha256: actual};
}

/**
 * Verify a {file, sha256} reference relative to baseDir, throwing on mismatch or missing file.
 */
export function assertPin(baseDir, ref, label) {
  if (!ref || typeof ref !== 'object' || typeof ref.file !== 'string' || !ref.file.trim() || !/^[a-f0-9]{64}$/.test(ref.sha256 ?? '')) {
    throw Error(`Pin ${label} as {file, sha256} from the project.`);
  }
  const abs = path.resolve(baseDir, ref.file);
  let bytes;
  try {
    bytes = readFileSync(abs);
  } catch {
    throw Error(`${label} file ${ref.file} cannot be read.`);
  }
  if (sha256(bytes) !== ref.sha256) {
    throw Error(`Evidence digest changed for ${ref.file} (${label}).`);
  }
  return abs;
}
